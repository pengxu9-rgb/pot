from __future__ import annotations

import json
import hashlib
import re
import sqlite3
import unicodedata
from datetime import datetime, timedelta, timezone
from pathlib import Path
from statistics import median
from types import MappingProxyType
from typing import Any, Iterable

from . import number_conflicts, number_graph
from .languages import normalize_language, is_query_language_tag
from .card_rarity import OFFICIAL_ICON_RARITIES

STATUSES = {"on_sale", "trading", "sold_out", "gone"}
COMPONENTS = {"item", "domestic", "service", "international", "tax", "insurance", "fx_spread", "other"}
GRADE_RE = re.compile(r"(?<![A-Za-z])(PSA|BGS|CGC|ARS|PGC)\s*(10|9(?:\.5)?|8(?:\.5)?|7(?:\.5)?|6(?:\.5)?|[1-5](?:\.5)?)(?![\d.])", re.I)
GRADE_UNSAFE_RE = re.compile(
    r"(?:元|旧|former\s*|ex[- ]?)(?:PSA|BGS|CGC|ARS|PGC)|"
    r"(?:PSA|BGS|CGC|ARS|PGC)\s*(?:10|9(?:\.5)?|8(?:\.5)?|7(?:\.5)?|6(?:\.5)?|[1-5](?:\.5)?)"
    r"\s*(?:\+|狙える|狙い|候補|目指せ|レベル|相当|級|鑑定予定)|"
    r"ケースから出|ケースから取り出|ケース割|鑑定前|未鑑定|black\s*label|ブラックラベル|pristine|"
    r"cracked\s*(?:out|slab)|out\s*of\s*(?:the\s*)?slab", re.I)
SLAB_EVIDENCE_RE = re.compile(
    r"鑑定品|鑑定済|スラブ|ケース入り|ケース付き|graded\s*card|sealed\s*slab|"
    r"(?:cert(?:ificate)?|認証番号)\s*(?:no\.?|number|#|番号)?\s*\d{6,}", re.I)
FIRST_EDITION_RE = re.compile(r"(?:1st\s*(?:edition|ed\.?|刷)|初版|初回版)", re.I)
UNLIMITED_RE = re.compile(r"(?:unlimited|無制限版|無制限)", re.I)
SHADOWLESS_RE = re.compile(r"(?:shadowless|シャドーレス)", re.I)
NUMBER_RE = re.compile(r"(?<!\d)(\d{1,3}/\d{1,3})(?!\d)")
CARD_RE = re.compile(r"\b([A-Za-z][A-Za-z0-9-]{0,11})\s+(\d{1,3}/\d{1,3})\b")
BUNDLE_RE = re.compile(r"(?<!\d)(?:[2-9]|[1-9]\d+)枚|まとめ売り|連番|\d+枚組|[&＆]")
LANGUAGE_RE = {
    "ja": re.compile(r"日版|日本語|日文|\bJapanese\b", re.I),
    "en": re.compile(r"英語版|英文|\bEnglish\b", re.I),
    "ko": re.compile(r"韓国語|韓版|韓文|\bKorean\b", re.I),
    "zh": re.compile(r"簡体字|繁体字|中国語|中文|\bChinese\b", re.I),
}


def utcnow() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def parse_time(value: str) -> datetime:
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        raise ValueError("timestamps must include a UTC offset")
    return parsed.astimezone(timezone.utc)


class _CatalogCursor(sqlite3.Cursor):
    """Translate a rejected admitted-scope namespace change into its typed error."""

    def execute(self, sql, parameters=()):
        try:
            return super().execute(sql, parameters)
        except sqlite3.Error as exc:
            self.connection._catalog_guard_error(exc)
            raise

    def executemany(self, sql, parameters):
        try:
            return super().executemany(sql, parameters)
        except sqlite3.Error as exc:
            self.connection._catalog_guard_error(exc)
            raise

    def executescript(self, script):
        try:
            return super().executescript(script)
        except sqlite3.Error as exc:
            self.connection._catalog_guard_error(exc)
            raise


class _CatalogConnection(sqlite3.Connection):
    """Track the main handle and protect only an active immutable clone scope.

    Reviewed request code uses this connection's bound APIs. Deliberately calling
    base-class setters or rewriting Python guard attributes is outside this API
    boundary; this is not a sandbox for hostile in-process Python extensions.
    """

    def cursor(self, factory=_CatalogCursor):
        return super().cursor(factory)

    def _catalog_guard_error(self, exc=None):
        guard=getattr(self, '_catalog_clone_guard', None)
        if guard is not None and guard['invalid']:
            from .collector_runtime import CatalogSnapshotChanged
            raise CatalogSnapshotChanged() from exc

    def execute(self, sql, parameters=()):
        try:
            return super().execute(sql, parameters)
        except sqlite3.Error as exc:
            self._catalog_guard_error(exc)
            raise

    def executemany(self, sql, parameters):
        try:
            return super().executemany(sql, parameters)
        except sqlite3.Error as exc:
            self._catalog_guard_error(exc)
            raise

    def executescript(self, script):
        try:
            return super().executescript(script)
        except sqlite3.Error as exc:
            self._catalog_guard_error(exc)
            raise

    def deserialize(self, data, *, name='main'):
        guard=getattr(self, '_catalog_clone_guard', None)
        if guard is not None:
            guard['invalid']=True
            self._catalog_guard_error()
        return super().deserialize(data, name=name)

    def set_authorizer(self, authorizer_callback):
        guard=getattr(self, '_catalog_clone_guard', None)
        if guard is not None:
            guard['invalid']=True
            self._catalog_guard_error()
        result=super().set_authorizer(authorizer_callback)
        self._catalog_authorizer=authorizer_callback
        return result

    def _catalog_protect_clone(self, schema):
        if getattr(self, '_catalog_clone_guard', None) is not None:
            from .collector_runtime import CatalogSnapshotChanged
            raise CatalogSnapshotChanged()
        prior=getattr(self, '_catalog_authorizer', None)
        guard={'invalid':False, 'prior_authorizer':prior, 'schema':schema}
        def authorize(action, first, second, database, source):
            # SQLite deserialize prepares an internal ATTACH as well. Protect
            # every attachment identity, including memory clones and main, and
            # mark the scope before SQLite reports its authorization failure.
            forbidden=action in (sqlite3.SQLITE_ATTACH, sqlite3.SQLITE_DETACH)
            if database == schema:
                readonly={sqlite3.SQLITE_READ, sqlite3.SQLITE_SELECT, sqlite3.SQLITE_FUNCTION,
                    sqlite3.SQLITE_RECURSIVE, sqlite3.SQLITE_PRAGMA}
                forbidden=forbidden or action not in readonly
                if action == sqlite3.SQLITE_PRAGMA and second is not None:
                    forbidden=forbidden or first.lower() not in {
                        'table_info','table_xinfo','index_info','index_xinfo','index_list',
                        'foreign_key_list','integrity_check','quick_check'}
            if forbidden:
                guard['invalid']=True
                return sqlite3.SQLITE_DENY
            if prior is not None:
                return prior(action, first, second, database, source)
            return sqlite3.SQLITE_OK
        self._catalog_clone_guard=guard
        try:
            sqlite3.Connection.set_authorizer(self, authorize)
        except BaseException:
            self._catalog_clone_guard=None
            raise
        return guard

    def _catalog_check_clone_guard(self, guard):
        if getattr(self, '_catalog_clone_guard', None) is not guard or guard['invalid']:
            from .collector_runtime import CatalogSnapshotChanged
            raise CatalogSnapshotChanged()

    def _catalog_release_clone_guard(self, guard):
        try:
            sqlite3.Connection.set_authorizer(self, guard['prior_authorizer'])
        finally:
            self._catalog_clone_guard=None


def _open_catalog_database(path, readonly, timeout):
    main_path=None if str(path)==':memory:' else Path(path).resolve(strict=readonly)
    def inode():
        info=main_path.stat()
        return (str(main_path),info.st_dev,info.st_ino)
    before=inode() if main_path is not None and main_path.exists() else None
    if readonly:
        db=sqlite3.connect(f"{main_path.as_uri()}?mode=ro",uri=True,timeout=timeout,factory=_CatalogConnection)
    else:
        db=sqlite3.connect(path,timeout=timeout,factory=_CatalogConnection)
    try:
        # Force the actual main handle to open before comparing the pathname.
        db.execute('PRAGMA main.schema_version').fetchone()
        after=inode() if main_path is not None else None
        if before is not None and before!=after:
            raise ValueError('catalog file replaced while opening')
        # A newly created file had no pre-open inode witness. Mutable imports
        # remain supported, but acceleration requires reopening the final file.
        db._catalog_open_file_identity=after if before is not None else None
        return db
    except BaseException:
        db.close()
        raise


def connect(path: str | Path, *, readonly: bool = False, timeout: float = 5.0) -> sqlite3.Connection:
    db=_open_catalog_database(path,readonly,timeout)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys = ON")
    if readonly and not db.execute("SELECT 1 FROM sqlite_master WHERE name='discovery_card_facet'").fetchone():
        if db.execute("SELECT 1 FROM sqlite_master WHERE name='source_correction_evidence'").fetchone():
            db.close()
            raise ValueError('catalog correction view is missing; rebuild the snapshot')
        db.execute('CREATE TEMP VIEW discovery_card_facet AS SELECT * FROM card_facet')
    if readonly and not db.execute("SELECT 1 FROM sqlite_master WHERE name='effective_card_reference'").fetchone():
        if db.execute("SELECT 1 FROM sqlite_master WHERE name='source_correction_evidence'").fetchone():
            db.close()
            raise ValueError('catalog correction view is missing; rebuild the snapshot')
        db.execute('CREATE TEMP VIEW effective_card_reference AS SELECT * FROM card_reference')
    return db


def init_db(db: sqlite3.Connection) -> None:
    db.executescript(Path(__file__).with_name("schema.sql").read_text())
    db.execute('DROP VIEW IF EXISTS discovery_card_facet')
    db.execute('DROP VIEW IF EXISTS base_discovery_card_facet')
    db.execute('DROP VIEW IF EXISTS active_card_metadata_evidence')
    db.execute('DROP VIEW IF EXISTS active_provider_card_metadata_evidence')
    db.execute('DROP VIEW IF EXISTS active_pinned_publisher_metadata_evidence')
    db.execute('DROP VIEW IF EXISTS effective_card_reference')
    db.execute('DROP VIEW IF EXISTS active_source_correction_evidence')
    rarity_columns = {row[1]: row for row in db.execute("PRAGMA table_info(card_rarity_correction)")}
    if rarity_columns["original_rarity"][3]:
        # Earlier overlays corrected non-null values only. Preserve their evidence
        # while allowing a verified fill of a source's missing rarity.
        with db:
            db.execute("""CREATE TABLE card_rarity_correction_nullable (
                card_id TEXT PRIMARY KEY REFERENCES card(card_id),
                original_name TEXT NOT NULL, original_rarity TEXT,
                source_provenance TEXT NOT NULL, corrected_rarity TEXT NOT NULL,
                reference_provenance TEXT NOT NULL, official_url TEXT NOT NULL,
                official_page_sha256 TEXT NOT NULL, official_rarity_icon TEXT NOT NULL,
                applied_at TEXT NOT NULL)""")
            db.execute("""INSERT INTO card_rarity_correction_nullable
                (card_id,original_name,original_rarity,source_provenance,corrected_rarity,
                 reference_provenance,official_url,official_page_sha256,official_rarity_icon,applied_at)
                SELECT card_id,original_name,original_rarity,source_provenance,corrected_rarity,
                 reference_provenance,official_url,official_page_sha256,official_rarity_icon,applied_at
                FROM card_rarity_correction""")
            db.execute("DROP TABLE card_rarity_correction")
            db.execute("ALTER TABLE card_rarity_correction_nullable RENAME TO card_rarity_correction")
    policy_columns = {row[1] for row in db.execute("PRAGMA table_info(source_policy)")}
    if "price_statistics_allowed" not in policy_columns:
        db.execute("ALTER TABLE source_policy ADD COLUMN price_statistics_allowed INTEGER NOT NULL DEFAULT 0")
    if "media_ai_allowed" not in policy_columns:
        db.execute("ALTER TABLE source_policy ADD COLUMN media_ai_allowed INTEGER NOT NULL DEFAULT 0")
    if "cross_region_use_allowed" not in policy_columns:
        db.execute("ALTER TABLE source_policy ADD COLUMN cross_region_use_allowed INTEGER NOT NULL DEFAULT 0")
    if "partner_handoff_allowed" not in policy_columns:
        db.execute("ALTER TABLE source_policy ADD COLUMN partner_handoff_allowed INTEGER NOT NULL DEFAULT 0")
    if "partner_quote_store_allowed" not in policy_columns:
        db.execute("ALTER TABLE source_policy ADD COLUMN partner_quote_store_allowed INTEGER NOT NULL DEFAULT 0")
    if "photo_resolution_required" not in policy_columns:
        db.execute("ALTER TABLE source_policy ADD COLUMN photo_resolution_required INTEGER NOT NULL DEFAULT 0")
    db.execute("UPDATE source_policy SET photo_resolution_required=1 WHERE source='ebay_us'")
    card_columns = {row[1] for row in db.execute("PRAGMA table_info(card)")}
    if "rights_reference" not in card_columns:
        db.execute("ALTER TABLE card ADD COLUMN rights_reference TEXT NOT NULL DEFAULT 'unreviewed legacy import'")
    if "display_allowed" not in card_columns:
        db.execute("ALTER TABLE card ADD COLUMN display_allowed INTEGER NOT NULL DEFAULT 0")
    if "match_eligible" not in card_columns:
        db.execute("ALTER TABLE card ADD COLUMN match_eligible INTEGER NOT NULL DEFAULT 0")
    if "attributes_json" not in card_columns:
        db.execute("ALTER TABLE card ADD COLUMN attributes_json TEXT NOT NULL DEFAULT '{}'")
    # Rebuild the old default while preserving existing flags as historical
    # structural decisions. New rows are never implicitly eligible.
    if str(next(row[4] for row in db.execute("PRAGMA table_info(card)")
                if row[1] == "match_eligible")) == "1":
        db.commit()
        db.execute("PRAGMA foreign_keys=OFF")
        try:
            db.execute("BEGIN")
            with db:
                definition = db.execute("SELECT sql FROM sqlite_master WHERE name='card'").fetchone()[0]
                definition = re.sub(r"CREATE TABLE(?: IF NOT EXISTS)? [\"`]?card[\"`]?", "CREATE TABLE card_v2", definition, count=1, flags=re.I)
                definition = re.sub(r"(match_eligible\s+INTEGER\s+NOT\s+NULL\s+DEFAULT)\s+1", r"\1 0", definition, count=1, flags=re.I)
                db.execute(definition)
                db.execute("INSERT INTO card_v2 SELECT * FROM card")
                db.execute("DROP TABLE card")
                db.execute("ALTER TABLE card_v2 RENAME TO card")
                if db.execute("PRAGMA foreign_key_check").fetchone():
                    raise ValueError("card eligibility migration broke a foreign key")
        finally:
            db.execute("PRAGMA foreign_keys=ON")
    exception_columns = {row[1] for row in db.execute("PRAGMA table_info(card_identity_exception)")}
    if "source_provenance" not in exception_columns:
        db.execute("ALTER TABLE card_identity_exception ADD COLUMN source_provenance TEXT NOT NULL DEFAULT ''")
        db.execute("""UPDATE card_identity_exception SET source_provenance =
                   (SELECT provenance FROM card WHERE card.card_id=card_identity_exception.card_id)""")
    if "official_printing_type" not in exception_columns:
        db.execute("ALTER TABLE card_identity_exception ADD COLUMN official_printing_type TEXT")
        db.execute("""UPDATE card_identity_exception SET official_printing_type='prism_star'
                   WHERE corrected_rarity='Prism Star'""")
    # A prior positional insert into an upgraded table shifted these fields.
    # Repair only the exact, recognizable shape; fail closed on anything else.
    for broken in db.execute("""SELECT * FROM card_identity_exception
        WHERE official_url='Prism Star' AND corrected_name LIKE 'tcgdex:%'""").fetchall():
        if (not re.fullmatch(r"https://www\.pokemon-card\.com/card-search/details\.php/card/\d+",
                             broken["official_page_sha256"])
                or not re.fullmatch(r"[0-9a-f]{64}", broken["reason"])):
            raise ValueError("unrecognized shifted card exception; manual repair required")
        db.execute("""UPDATE card_identity_exception SET
            source_provenance=?, corrected_name=?, corrected_rarity='Prism Star',
            official_url=?, official_page_sha256=?, reason=?, applied_at=?,
            official_printing_type='prism_star' WHERE card_id=?""",
            (broken["corrected_name"], broken["corrected_rarity"],
             broken["official_page_sha256"], broken["reason"], broken["applied_at"],
             broken["source_provenance"], broken["card_id"]))
        db.execute("UPDATE card SET name=?, rarity='Prism Star' WHERE card_id=?",
                   (broken["corrected_rarity"], broken["card_id"]))
    observation_columns = {row[1] for row in db.execute("PRAGMA table_info(observation)")}
    if "native_created" not in observation_columns:
        db.execute("ALTER TABLE observation ADD COLUMN native_created TEXT")
    if "native_updated" not in observation_columns:
        db.execute("ALTER TABLE observation ADD COLUMN native_updated TEXT")
    relationship_columns = {row[1] for row in db.execute("PRAGMA table_info(card_relationship_assertion)")}
    if "reviewer" not in relationship_columns:
        db.execute("ALTER TABLE card_relationship_assertion ADD COLUMN reviewer TEXT")
    concept_columns = {row[1] for row in db.execute("PRAGMA table_info(bilingual_concept_revision)")}
    if "review_event_id" not in concept_columns:
        db.execute("ALTER TABLE bilingual_concept_revision ADD COLUMN review_event_id TEXT REFERENCES concept_review_event(event_id)")
    db.execute(
        """INSERT OR IGNORE INTO catalog_set_localized
        SELECT 'ja', set_code, name_ja, release_date_ja, official_card_count,
        provenance, rights_reference, display_allowed FROM catalog_set"""
    )
    number_graph.backfill_number_context(db)
    db.commit()
    db.executescript(Path(__file__).with_name('metadata_views.sql').read_text())


def _required(row: dict[str, Any], *names: str) -> None:
    for name in names:
        if row.get(name) in (None, ""):
            raise ValueError(f"missing {name}")


def _policy(db: sqlite3.Connection, source: str, display: bool = False) -> sqlite3.Row:
    policy = db.execute("SELECT * FROM source_policy WHERE source=?", (source,)).fetchone()
    if not policy or not policy["ingest_allowed"]:
        raise ValueError(f"source {source!r} lacks an enabled ingest policy")
    if policy["expires_at"] and parse_time(policy["expires_at"]) <= datetime.now(timezone.utc):
        raise ValueError(f"source {source!r} permission has expired")
    if display and not policy["display_allowed"]:
        raise ValueError(f"source {source!r} cannot be displayed")
    return policy


def register_source(db: sqlite3.Connection, row: dict[str, Any]) -> None:
    _required(row, "source", "rights_reference", "retention_days")
    if row["source"].lower() == "snkrdunk" and row["rights_reference"] == "public_site":
        raise ValueError("SNKRDUNK public pages are not an ingest permission")
    if row["source"].lower() == "ebay_us" and int(row.get("listing_ttl_hours", 6)) > 6:
        raise ValueError("eBay displayed listing TTL cannot exceed six hours")
    if row.get("expires_at"):
        parse_time(row["expires_at"])
    db.execute(
        """INSERT INTO source_policy
        (source, rights_reference, ingest_allowed, display_allowed, price_statistics_allowed,
         cross_source_use_allowed, seller_analytics_allowed, retention_days,
         listing_ttl_hours, expires_at, media_ai_allowed, cross_region_use_allowed,
         photo_resolution_required, partner_handoff_allowed, partner_quote_store_allowed)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(source) DO UPDATE SET rights_reference=excluded.rights_reference,
        ingest_allowed=excluded.ingest_allowed, display_allowed=excluded.display_allowed,
        price_statistics_allowed=excluded.price_statistics_allowed,
        cross_source_use_allowed=excluded.cross_source_use_allowed,
        seller_analytics_allowed=excluded.seller_analytics_allowed,
        media_ai_allowed=excluded.media_ai_allowed,
        cross_region_use_allowed=excluded.cross_region_use_allowed,
        partner_handoff_allowed=excluded.partner_handoff_allowed,
        partner_quote_store_allowed=excluded.partner_quote_store_allowed,
        photo_resolution_required=excluded.photo_resolution_required,
        retention_days=excluded.retention_days, listing_ttl_hours=excluded.listing_ttl_hours,
        expires_at=excluded.expires_at""",
        (row["source"], row["rights_reference"], int(bool(row.get("ingest_allowed", False))),
         int(bool(row.get("display_allowed", False))),
         int(bool(row.get("price_statistics_allowed", False))),
         int(bool(row.get("cross_source_use_allowed", False))),
         int(bool(row.get("seller_analytics_allowed", False))), int(row["retention_days"]),
         int(row.get("listing_ttl_hours", 6)), row.get("expires_at"),
         int(bool(row.get("media_ai_allowed", False))),
         int(bool(row.get("cross_region_use_allowed", False))),
         int(row["source"] == "ebay_us" or bool(row.get("photo_resolution_required", False))),
         int(bool(row.get("partner_handoff_allowed", False))),
         int(bool(row.get("partner_quote_store_allowed", False)))),
    )
    if not row.get("partner_quote_store_allowed", False):
        for quote in db.execute(
                """SELECT source,native_id,destination,quoted_at,assumptions_json
                FROM landed_quote WHERE source=?""", (row["source"],)).fetchall():
            if json.loads(quote["assumptions_json"]).get("provider") == "buyship_partner_v1":
                db.execute("""DELETE FROM landed_quote WHERE source=? AND native_id=?
                           AND destination=? AND quoted_at=?""",
                           (quote["source"], quote["native_id"],
                            quote["destination"], quote["quoted_at"]))
    db.commit()


def card_id(language: str, set_code: str, number: str, variant: str) -> str:
    return ":".join((normalize_language(language), set_code.upper(), normalize_collector_number(number), variant.lower()))


def normalize_collector_number(number: str) -> str:
    match = re.fullmatch(r"(\d+)/(\d+)", str(number))
    if not match:
        return str(number)
    width = max(3, len(match.group(1)), len(match.group(2)))
    return f"{match.group(1).zfill(width)}/{match.group(2).zfill(width)}"


def _compact_identity_text(value: str) -> str:
    """Allow listing spacing/punctuation differences without changing card letters."""
    return re.sub(r"[\W_]+", "", unicodedata.normalize("NFKC", value).casefold())


def import_cards(db: sqlite3.Connection, rows: Iterable[dict[str, Any]]) -> int:
    count = 0
    for row in rows:
        _required(row, "language", "set_code", "collector_number", "name", "provenance",
                  "rights_reference")
        normalize_language(row["language"])
        variant = str(row.get("variant") or "standard").lower()
        if "match_eligible" in row and type(row["match_eligible"]) is not bool:
            raise ValueError("match_eligible must be an explicit boolean")
        number = normalize_collector_number(row["collector_number"])
        cid = card_id(row["language"], row["set_code"], number, variant)
        from . import variant_dimension_hold
        variant_dimension_hold.check_reimport(db,cid,row)
        exception = db.execute("SELECT source_provenance FROM card_identity_exception WHERE card_id=?",
                               (cid,)).fetchone()
        if exception and exception["source_provenance"] != row["provenance"]:
            raise ValueError("re-imported card source differs from its identity exception")
        rarity_correction = db.execute(
            "SELECT source_provenance, original_name, original_rarity FROM card_rarity_correction WHERE card_id=?",
            (cid,)).fetchone()
        if rarity_correction and (rarity_correction["source_provenance"] != row["provenance"]
                                  or rarity_correction["original_name"] != row["name"]
                                  or rarity_correction["original_rarity"] != row.get("rarity")):
            raise ValueError("re-imported card differs from its rarity correction source")
        previous = db.execute("SELECT provenance FROM card WHERE card_id=?", (cid,)).fetchone()
        scan_evidence = db.execute("SELECT 1 FROM card_multi_record_scan_evidence WHERE card_id=?",
                                   (cid,)).fetchone()
        if scan_evidence and (not previous or previous["provenance"] != row["provenance"]):
            raise ValueError("re-imported card source differs from multi-record scan evidence")
        if (previous and previous["provenance"] != row["provenance"]
                and number_conflicts.rule_for_card(
                    db, row["language"], row["set_code"], number, previous["provenance"])):
            raise ValueError("re-imported card source differs from its number conflict rule")
        number_alias = db.execute("SELECT evidence_json FROM card_number_alias_candidate WHERE card_id=?",
                                  (cid,)).fetchone()
        if number_alias:
            alias_evidence = json.loads(number_alias["evidence_json"])
            if (alias_evidence["source_provenance"] != row["provenance"]
                    or _compact_identity_text(alias_evidence["catalog_name"])
                    != _compact_identity_text(row["name"])):
                raise ValueError("re-imported card differs from its number alias evidence")
        secondary = db.execute("SELECT evidence_json FROM card_number_secondary_candidate WHERE card_id=?",
                               (cid,)).fetchone()
        if secondary:
            secondary_evidence = json.loads(secondary["evidence_json"])
            if (secondary_evidence["source_provenance"] != row["provenance"]
                    or _compact_identity_text(secondary_evidence["catalog_name"])
                    != _compact_identity_text(row["name"])):
                raise ValueError("re-imported card differs from its secondary number evidence")
        number_conflict = number_conflicts.rule_for_card(
            db, row["language"], row["set_code"], number, row["provenance"])
        db.execute(
            """INSERT INTO card
            (card_id, language, set_code, collector_number, variant, name, rarity,
             provenance, rights_reference, display_allowed, match_eligible, attributes_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(card_id) DO UPDATE SET
            name=COALESCE((SELECT corrected_name FROM card_identity_exception
                           WHERE card_id=excluded.card_id), excluded.name),
            rarity=COALESCE((SELECT corrected_rarity FROM card_identity_exception
                             WHERE card_id=excluded.card_id),
                            (SELECT corrected_rarity FROM card_rarity_correction
                             WHERE card_id=excluded.card_id), excluded.rarity),
            provenance=excluded.provenance,
            rights_reference=excluded.rights_reference,
            display_allowed=CASE WHEN EXISTS(SELECT 1 FROM card_identity_exception
                 WHERE card_id=excluded.card_id) THEN 0 ELSE excluded.display_allowed END,
            match_eligible=CASE WHEN EXISTS(SELECT 1 FROM card_identity_exception
                 WHERE card_id=excluded.card_id) THEN 0 ELSE excluded.match_eligible END,
            attributes_json=excluded.attributes_json""",
            (cid, row["language"].lower(), row["set_code"].upper(),
             number, variant, row["name"], row.get("rarity"), row["provenance"],
             row["rights_reference"], int(bool(row.get("display_allowed", False))),
             int(row.get("match_eligible", False) and bool(row.get("variant")) and number_conflict is None
                 and variant != "unverified_multi_record"),
             json.dumps(row.get("attributes", {}), ensure_ascii=False, sort_keys=True)),
        )
        number_graph.upsert_number_context(db, {
            "card_id": cid, "language": row["language"].lower(),
            "set_code": row["set_code"].upper(), "collector_number": number,
            "variant": variant,
        })
        count += 1
    db.commit()
    return count


def apply_card_rarity_corrections(db: sqlite3.Connection,
                                  rows: Iterable[dict[str, Any]]) -> int:
    """Apply official rarity icons to source-bound cards without changing eligibility."""
    fields = ("original_name", "original_rarity", "source_provenance",
              "corrected_rarity", "reference_provenance", "official_url",
              "official_page_sha256", "official_rarity_icon")
    count = 0
    with db:
        for row in rows:
            _required(row, "card_id", *(field for field in fields if field != "original_rarity"))
            if ("original_rarity" not in row
                    or row["original_rarity"] is not None and not isinstance(row["original_rarity"], str)):
                raise ValueError("rarity correction must record the original rarity, including null")
            if (OFFICIAL_ICON_RARITIES.get(row["official_rarity_icon"]) != row["corrected_rarity"]
                    or not re.fullmatch(r"https://www\.pokemon-card\.com/card-search/details\.php/card/\d+",
                                        row["official_url"])
                    or not re.fullmatch(r"[0-9a-f]{64}", row["official_page_sha256"])
                    or not row["source_provenance"].startswith("tcgdex:")
                    or not row["reference_provenance"].startswith("ptcg-database:")):
                raise ValueError("rarity correction lacks consistent official evidence")
            card = db.execute("SELECT name,rarity,provenance FROM card WHERE card_id=?",
                              (row["card_id"],)).fetchone()
            if (not card or card["name"] != row["original_name"]
                    or card["provenance"] != row["source_provenance"]
                    or db.execute("SELECT 1 FROM card_identity_exception WHERE card_id=?",
                                  (row["card_id"],)).fetchone()):
                raise ValueError("rarity correction does not bind an unambiguous source card")
            existing = db.execute("SELECT * FROM card_rarity_correction WHERE card_id=?",
                                  (row["card_id"],)).fetchone()
            expected = tuple(row[key] for key in fields)
            if existing:
                if tuple(existing[key] for key in fields) != expected:
                    raise ValueError("existing rarity correction differs")
            elif card["rarity"] != row["original_rarity"]:
                raise ValueError("rarity correction does not bind the original rarity")
            else:
                db.execute("""INSERT INTO card_rarity_correction
                    (card_id, original_name, original_rarity, source_provenance,
                     corrected_rarity, reference_provenance, official_url,
                     official_page_sha256, official_rarity_icon, applied_at)
                    VALUES (?,?,?,?,?,?,?,?,?,?)""",
                           (row["card_id"], *expected, utcnow()))
            db.execute("UPDATE card SET rarity=? WHERE card_id=?",
                       (row["corrected_rarity"], row["card_id"]))
            count += 1
    return count


def apply_card_identity_exceptions(db: sqlite3.Connection,
                                   rows: Iterable[dict[str, Any]]) -> int:
    """Apply source-bound corrections and keep corrected cards out of offer matching."""
    count = 0
    with db:
        for row in rows:
            _required(row, "card_id", "original_name", "source_provenance", "corrected_name", "official_url",
                      "official_page_sha256", "reason")
            if (not re.fullmatch(r"https://www\.pokemon-card\.com/card-search/details\.php/card/\d+",
                                 row["official_url"])
                    or not re.fullmatch(r"[0-9a-f]{64}", row["official_page_sha256"])):
                raise ValueError("identity exception lacks a valid official page reference")
            printing_type = row.get("official_printing_type")
            if printing_type not in {None, "prism_star"}:
                raise ValueError("unsupported official printing type")
            if printing_type == "prism_star" and row.get("corrected_rarity") != "Prism Star":
                raise ValueError("Prism Star printing type requires official rarity evidence")
            card = db.execute("SELECT name,provenance FROM card WHERE card_id=?",
                              (row["card_id"],)).fetchone()
            if (not card or card["name"] not in {row["original_name"], row["corrected_name"]}
                    or card["provenance"] != row["source_provenance"]
                    or not card["provenance"].startswith("tcgdex:")):
                raise ValueError("identity exception does not bind the pinned card")
            existing = db.execute("SELECT * FROM card_identity_exception WHERE card_id=?",
                                  (row["card_id"],)).fetchone()
            expected = (row["original_name"], row["source_provenance"],
                        row["corrected_name"], row.get("corrected_rarity"), printing_type,
                        row["official_url"], row["official_page_sha256"], row["reason"])
            if existing:
                actual = tuple(existing[key] for key in
                               ("original_name", "source_provenance", "corrected_name", "corrected_rarity",
                                "official_printing_type",
                                "official_url", "official_page_sha256", "reason"))
                if actual != expected:
                    raise ValueError("existing identity exception differs")
            else:
                db.execute("""INSERT INTO card_identity_exception
                    (card_id, original_name, source_provenance, corrected_name,
                     corrected_rarity, official_printing_type, official_url,
                     official_page_sha256, reason, applied_at)
                    VALUES (?,?,?,?,?,?,?,?,?,?)""",
                           (row["card_id"], *expected, utcnow()))
            db.execute("""UPDATE card SET name=?, rarity=COALESCE(?,rarity),
                       match_eligible=0, display_allowed=0 WHERE card_id=?""",
                       (row["corrected_name"], row.get("corrected_rarity"), row["card_id"]))
            count += 1
    return count


def import_sets(db: sqlite3.Connection, rows: Iterable[dict[str, Any]]) -> int:
    count = 0
    for row in rows:
        _required(row, "set_code", "provenance", "rights_reference")
        official = int(row.get("official_card_count", 0))
        if official < 0:
            raise ValueError("official card count cannot be negative")
        language = normalize_language(row.get("language") or "ja")
        set_code = str(row["set_code"]).upper()
        name = row.get("name", row.get("name_ja") if language == "ja" else None)
        release_date = row.get("release_date", row.get("release_date_ja") if language == "ja" else None)
        overlay = db.execute("SELECT evidence_json FROM catalog_release_evidence WHERE language=? AND set_code=?",
                             (language, set_code)).fetchone()
        if overlay:
            evidence = json.loads(overlay[0])
            if row["provenance"] != evidence["source_provenance"] or name not in {evidence["original_name"], evidence["name"]}:
                raise ValueError("re-imported release differs from its official overlay")
            name, release_date = evidence["name"], evidence["release_date"]
        values = (set_code, name, release_date, official, row["provenance"],
                  row["rights_reference"], int(bool(row.get("display_allowed", False))))
        db.execute(
            """INSERT INTO catalog_set_localized VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(language, set_code) DO UPDATE SET name=excluded.name,
            release_date=excluded.release_date,
            official_card_count=excluded.official_card_count,
            provenance=excluded.provenance, rights_reference=excluded.rights_reference,
            display_allowed=excluded.display_allowed""",
            (language, *values),
        )
        if language == "ja":
            db.execute(
                """INSERT INTO catalog_set VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(set_code) DO UPDATE SET name_ja=excluded.name_ja,
                release_date_ja=excluded.release_date_ja,
                official_card_count=excluded.official_card_count,
                provenance=excluded.provenance, rights_reference=excluded.rights_reference,
                display_allowed=excluded.display_allowed""",
                values,
            )
        count += 1
    db.commit()
    return count


def import_card_references(db: sqlite3.Connection, rows: Iterable[dict[str, Any]]) -> int:
    count = 0
    for row in rows:
        _required(row, "source", "source_jp_id", "name", "provenance", "rights_reference")
        db.execute(
            """INSERT INTO card_reference VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(source, native_id) DO UPDATE SET set_code=excluded.set_code,
            collector_number=excluded.collector_number, name=excluded.name,
            rarity=excluded.rarity, attributes_json=excluded.attributes_json,
            provenance=excluded.provenance, rights_reference=excluded.rights_reference,
            display_allowed=excluded.display_allowed""",
            (row["source"], str(row["source_jp_id"]), row.get("set_code"),
             row.get("collector_number"), row["name"], row.get("rarity"),
             json.dumps(row.get("attributes", {}), ensure_ascii=False, sort_keys=True),
             row["provenance"], row["rights_reference"],
             int(bool(row.get("display_allowed", False)))),
        )
        count += 1
    db.commit()
    return count


def import_card_facets(db: sqlite3.Connection, rows: Iterable[dict[str, Any]]) -> int:
    """Load internal character/artist facts with per-row source provenance."""
    count = 0
    with db:
        for row in rows:
            _required(row, "card_id", "facet_type", "value", "provenance", "rights_reference")
            facet_type, value = row["facet_type"], str(row["value"]).strip()
            if facet_type == "dex_id":
                if not re.fullmatch(r"[1-9]\d{0,3}", value):
                    raise ValueError("dex_id must be a positive integer below 10000")
            elif facet_type == "illustrator":
                if not value or len(value) > 160:
                    raise ValueError("invalid illustrator")
            else:
                raise ValueError("unsupported card facet")
            db.execute(
                """INSERT INTO card_facet VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(card_id, facet_type, value) DO UPDATE SET
                provenance=excluded.provenance, rights_reference=excluded.rights_reference""",
                (row["card_id"], facet_type, value, row["provenance"], row["rights_reference"]),
            )
            count += 1
    return count


def import_card_classifications(db: sqlite3.Connection, rows: Iterable[dict[str, Any]]) -> int:
    """Import category and subtype from a card-specific, pinned source."""
    allowed = {
        "Pokemon": {None},
        "Trainer": {None, "Item", "Stadium", "Supporter", "Tool"},
        "Energy": {None, "Normal", "Special"},
    }
    count = 0
    with db:
        for row in rows:
            _required(row, "card_id", "category", "provenance", "rights_reference")
            category, subtype = row["category"], row.get("subtype")
            if category not in allowed or subtype not in allowed[category]:
                raise ValueError("invalid card classification")
            current = db.execute(
                "SELECT category, subtype, provenance FROM card_classification WHERE card_id=?",
                (row["card_id"],),
            ).fetchone()
            if current and (current["category"], current["subtype"], current["provenance"]) != (
                    category, subtype, row["provenance"]):
                raise ValueError("conflicting card classification; review source before replacing")
            db.execute(
                """INSERT INTO card_classification VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(card_id) DO NOTHING""",
                (row["card_id"], category, subtype, row["provenance"], row["rights_reference"]),
            )
            count += 1
    return count


def import_bilingual_concepts(db: sqlite3.Connection, rows: Iterable[dict[str, Any]]) -> int:
    """Low-level concept import for fixtures and migrations; use review bundles in production."""
    count = 0
    fields = ("concept_id", "revision", "category", "name_ja", "name_en",
              "source_ja", "source_en", "rights_reference", "reviewer", "reviewed_at", "status")
    with db:
        for row in rows:
            _required(row, *fields)
            if row["category"] not in {"Pokemon", "Trainer", "Energy"}:
                raise ValueError("invalid concept category")
            if row["status"] not in {"approved", "withdrawn"}:
                raise ValueError("invalid concept status")
            if type(row["revision"]) is not int or row["revision"] < 1:
                raise ValueError("concept revision must be a positive integer")
            if any(not isinstance(row[field], str) or row[field] != row[field].strip()
                   or len(row[field]) > 500 for field in fields if field != "revision"):
                raise ValueError("invalid concept text")
            parse_time(row["reviewed_at"])
            values = tuple(row[field] for field in fields) + (row.get("review_event_id"),)
            latest = db.execute(
                "SELECT * FROM bilingual_concept_revision WHERE concept_id=? ORDER BY revision DESC LIMIT 1",
                (row["concept_id"],),
            ).fetchone()
            if latest and row["revision"] <= latest["revision"]:
                if row["revision"] == latest["revision"] and values == tuple(latest[field] for field in (*fields, "review_event_id")):
                    continue
                raise ValueError("stale or conflicting concept revision")
            db.execute(
                "INSERT INTO bilingual_concept_revision VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", values,
            )
            count += 1
    return count


def import_concept_review_bundle(db: sqlite3.Connection, bundle: dict[str, Any]) -> dict[str, int]:
    """Atomically retain attributed decisions and their approved name aliases."""
    if bundle.get("schema") != "pokemon.concept_review_bundle.v1":
        raise ValueError("unsupported concept review bundle")
    events = bundle.get("review_events")
    concepts = bundle.get("concept_revisions")
    if not isinstance(events, list) or not isinstance(concepts, list):
        raise ValueError("bundle needs review_events and concept_revisions lists")
    prepared = {}
    for event in events:
        if not isinstance(event, dict) or event.get("schema") != "pokemon.concept_review.v1":
            raise ValueError("invalid concept review event")
        payload = {key: value for key, value in event.items() if key != "event_id"}
        digest = hashlib.sha256(json.dumps(payload, ensure_ascii=False, sort_keys=True).encode()).hexdigest()
        if event.get("event_id") != digest:
            raise ValueError("concept review event digest mismatch")
        proposal, review = event.get("proposal"), event.get("review")
        if not isinstance(proposal, dict) or not isinstance(review, dict):
            raise ValueError("concept review needs proposal and decision evidence")
        _required(proposal, "proposal_id", "source_snapshot_sha256", "category", "name_ja",
                  "name_en", "source_ja", "source_en", "ja_provenance", "en_provenance",
                  "rights_reference")
        snapshot = proposal.get("source_snapshot")
        if not isinstance(snapshot, dict) or not isinstance(snapshot.get("frozen"), dict):
            raise ValueError("concept review lacks complete source snapshot")
        snapshot_digest = hashlib.sha256(json.dumps(
            snapshot, ensure_ascii=False, sort_keys=True).encode()).hexdigest()
        if snapshot_digest != proposal["source_snapshot_sha256"] or any(
                proposal.get(key) != value for key, value in snapshot["frozen"].items()):
            raise ValueError("concept source snapshot mismatch")
        for side in ("ja", "en"):
            if proposal[f"{side}_provenance"] != snapshot[f"{side}_provenance"]:
                raise ValueError("concept card provenance mismatch")
        _required(review, "decision", "reviewer", "reviewed_at", "evidence_note")
        if review["decision"] not in {"approve", "reject", "uncertain"}:
            raise ValueError("invalid concept review decision")
        revision = review.get("review_revision")
        if type(revision) is not int or revision < 1:
            raise ValueError("concept review needs positive review_revision")
        parse_time(review["reviewed_at"])
        if (not isinstance(review["reviewer"], str) or not review["reviewer"].strip()
                or review["reviewer"] != review["reviewer"].strip()
                or not isinstance(review["evidence_note"], str)
                or not review["evidence_note"].strip()):
            raise ValueError("concept review needs attributed evidence")
        if review["decision"] == "approve" and any(
                review.get(field) is not True for field in
                ("ja_identity_checked", "en_identity_checked", "translation_checked")):
            raise ValueError("approved concept needs three identity attestations")
        if event["event_id"] in prepared:
            raise ValueError("duplicate concept review event")
        prepared[event["event_id"]] = event
    approved_ids = {event_id for event_id, event in prepared.items()
                    if event["review"]["decision"] == "approve"}
    if {row.get("review_event_id") for row in concepts} != approved_ids:
        raise ValueError("every approval must map to exactly one concept revision")
    if len(concepts) != len(approved_ids):
        raise ValueError("duplicate concept revision for one approval")
    count_events = count_concepts = 0
    with db:
        for event_id, event in prepared.items():
            proposal, review = event["proposal"], event["review"]
            record = json.dumps(event, ensure_ascii=False, sort_keys=True)
            existing = db.execute(
                "SELECT record_json FROM concept_review_event WHERE event_id=?", (event_id,)
            ).fetchone()
            if existing:
                if existing["record_json"] != record:
                    raise ValueError("conflicting concept review event")
                continue
            latest = db.execute(
                "SELECT MAX(review_revision) FROM concept_review_event WHERE proposal_id=?",
                (proposal["proposal_id"],),
            ).fetchone()[0]
            if latest is not None and review["review_revision"] <= latest:
                raise ValueError("stale concept review revision")
            db.execute("""INSERT INTO concept_review_event VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                       (event_id, proposal["proposal_id"], review["review_revision"],
                        proposal["source_snapshot_sha256"], review["decision"],
                        review["reviewer"], review["reviewed_at"], record))
            count_events += 1
        for row in concepts:
            event = prepared[row["review_event_id"]]
            proposal, review = event["proposal"], event["review"]
            expected = {
                "category": proposal["category"], "name_ja": proposal["name_ja"],
                "name_en": proposal["name_en"], "source_ja": proposal["source_ja"],
                "source_en": proposal["source_en"],
                "rights_reference": proposal["rights_reference"],
                "reviewer": review["reviewer"], "reviewed_at": review["reviewed_at"],
                "status": "approved",
            }
            if any(row.get(key) != value for key, value in expected.items()):
                raise ValueError("alias does not match retained review evidence")
            _required(row, "concept_id", "revision")
            if type(row["revision"]) is not int or row["revision"] < 1:
                raise ValueError("invalid concept revision")
            values = tuple(row[key] for key in (
                "concept_id", "revision", "category", "name_ja", "name_en",
                "source_ja", "source_en", "rights_reference", "reviewer",
                "reviewed_at", "status", "review_event_id"))
            existing = db.execute(
                "SELECT * FROM bilingual_concept_revision WHERE concept_id=? ORDER BY revision DESC LIMIT 1",
                (row["concept_id"],),
            ).fetchone()
            if existing and row["revision"] <= existing["revision"]:
                if row["revision"] == existing["revision"] and values == tuple(
                        existing[key] for key in (
                            "concept_id", "revision", "category", "name_ja", "name_en",
                            "source_ja", "source_en", "rights_reference", "reviewer",
                            "reviewed_at", "status", "review_event_id")):
                    continue
                raise ValueError("stale or conflicting concept revision")
            db.execute("INSERT INTO bilingual_concept_revision VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", values)
            count_concepts += 1
    return {"review_events": count_events, "concept_revisions": count_concepts}


def catalog_status(db: sqlite3.Connection) -> dict[str, Any]:
    """Inventory of the internal identity seed, including its display gate."""
    from . import number_evidence,source_image_facts,coverage_qualification,product_text
    totals = db.execute(
        """SELECT COUNT(*) AS printings, COUNT(DISTINCT language || ':' || set_code) AS sets,
        SUM(CASE WHEN display_allowed=1 THEN 1 ELSE 0 END) AS display_approved,
        SUM(CASE WHEN match_eligible=1 THEN 1 ELSE 0 END) AS match_eligible
        FROM card"""
    ).fetchone()
    sets = [dict(row) for row in db.execute(
        """SELECT c.language, c.set_code, MAX(s.name) AS name,
        MAX(s.release_date) AS release_date,
        MAX(CASE WHEN c.language='ja' THEN s.name END) AS name_ja,
        MAX(CASE WHEN c.language='ja' THEN s.release_date END) AS release_date_ja,
        COUNT(*) AS printings, COUNT(DISTINCT c.collector_number) AS collector_numbers,
        SUM(CASE WHEN c.display_allowed=1 THEN 1 ELSE 0 END) AS display_approved,
        SUM(CASE WHEN c.match_eligible=1 THEN 1 ELSE 0 END) AS match_eligible
        FROM card c LEFT JOIN catalog_set_localized s
        ON s.language=c.language AND s.set_code=c.set_code
        GROUP BY c.language, c.set_code ORDER BY c.language, c.set_code"""
    )]
    references = db.execute("SELECT COUNT(*) FROM card_reference").fetchone()[0]
    facet_coverage = {row["facet_type"]: row["cards"] for row in db.execute(
        "SELECT facet_type, COUNT(DISTINCT card_id) AS cards FROM discovery_card_facet GROUP BY facet_type"
    )}
    printing_type_coverage = {row["official_printing_type"]: row["cards"] for row in db.execute(
        """SELECT official_printing_type, COUNT(*) AS cards FROM card_identity_exception
           WHERE official_printing_type IS NOT NULL GROUP BY official_printing_type""")}
    from . import source_mechanic,variant_dimension_hold,catalog_media,catalog_source_images
    result = {"printings": totals["printings"], "sets": totals["sets"],
            "reference_records": references,
            "facet_coverage": facet_coverage,
            "official_printing_type_coverage": printing_type_coverage,
            "display_approved": totals["display_approved"] or 0,
            "match_eligible": totals["match_eligible"] or 0, "set_coverage": sets,
            "coverage_qualification": coverage_qualification.status(db),
            "product_text": product_text.status(db),
            "number_reading_evidence": number_evidence.status(db),
            "source_image_facts": source_image_facts.status(db),
            "source_mechanic_bindings": source_mechanic.status(db),
            "variant_dimension_holds": variant_dimension_hold.status(db),
            "source_scan_coverage": catalog_media.status(db),
            "catalog_source_image_coverage": catalog_source_images.status(db),
            "scope": "internal catalog inventory; not a public display authorization"}
    from . import source_family_advisory
    admission=source_family_advisory.status(db)
    if admission is not None:result["source_family_admission"]=admission
    return result


def _catalog_card_dict(row: sqlite3.Row) -> dict[str, Any]:
    card = dict(row)
    card["attributes"] = json.loads(card.pop("attributes_json"))
    return card


# Exact species spelling in National Pokédex order. This independent runtime seals a
# fixed source roster. The rehearsal compares every entry with the reviewed PokeAPI
# file commerce-backend/pokemon_index/pokemon-species-names-en-ja-v1.json.
# This vocabulary describes words in a request; it supplies no printing affiliation.
_SPECIES_NAMES_EN_JA = """Bulbasaur/フシギダネ|Ivysaur/フシギソウ|Venusaur/フシギバナ|Charmander/ヒトカゲ|Charmeleon/リザード
Charizard/リザードン|Squirtle/ゼニガメ|Wartortle/カメール|Blastoise/カメックス|Caterpie/キャタピー
Metapod/トランセル|Butterfree/バタフリー|Weedle/ビードル|Kakuna/コクーン|Beedrill/スピアー
Pidgey/ポッポ|Pidgeotto/ピジョン|Pidgeot/ピジョット|Rattata/コラッタ|Raticate/ラッタ
Spearow/オニスズメ|Fearow/オニドリル|Ekans/アーボ|Arbok/アーボック|Pikachu/ピカチュウ
Raichu/ライチュウ|Sandshrew/サンド|Sandslash/サンドパン|Nidoran♀/ニドラン♀|Nidorina/ニドリーナ
Nidoqueen/ニドクイン|Nidoran♂/ニドラン♂|Nidorino/ニドリーノ|Nidoking/ニドキング|Clefairy/ピッピ
Clefable/ピクシー|Vulpix/ロコン|Ninetales/キュウコン|Jigglypuff/プリン|Wigglytuff/プクリン
Zubat/ズバット|Golbat/ゴルバット|Oddish/ナゾノクサ|Gloom/クサイハナ|Vileplume/ラフレシア
Paras/パラス|Parasect/パラセクト|Venonat/コンパン|Venomoth/モルフォン|Diglett/ディグダ
Dugtrio/ダグトリオ|Meowth/ニャース|Persian/ペルシアン|Psyduck/コダック|Golduck/ゴルダック
Mankey/マンキー|Primeape/オコリザル|Growlithe/ガーディ|Arcanine/ウインディ|Poliwag/ニョロモ
Poliwhirl/ニョロゾ|Poliwrath/ニョロボン|Abra/ケーシィ|Kadabra/ユンゲラー|Alakazam/フーディン
Machop/ワンリキー|Machoke/ゴーリキー|Machamp/カイリキー|Bellsprout/マダツボミ|Weepinbell/ウツドン
Victreebel/ウツボット|Tentacool/メノクラゲ|Tentacruel/ドククラゲ|Geodude/イシツブテ|Graveler/ゴローン
Golem/ゴローニャ|Ponyta/ポニータ|Rapidash/ギャロップ|Slowpoke/ヤドン|Slowbro/ヤドラン
Magnemite/コイル|Magneton/レアコイル|Farfetch’d/カモネギ|Doduo/ドードー|Dodrio/ドードリオ
Seel/パウワウ|Dewgong/ジュゴン|Grimer/ベトベター|Muk/ベトベトン|Shellder/シェルダー
Cloyster/パルシェン|Gastly/ゴース|Haunter/ゴースト|Gengar/ゲンガー|Onix/イワーク
Drowzee/スリープ|Hypno/スリーパー|Krabby/クラブ|Kingler/キングラー|Voltorb/ビリリダマ
Electrode/マルマイン|Exeggcute/タマタマ|Exeggutor/ナッシー|Cubone/カラカラ|Marowak/ガラガラ
Hitmonlee/サワムラー|Hitmonchan/エビワラー|Lickitung/ベロリンガ|Koffing/ドガース|Weezing/マタドガス
Rhyhorn/サイホーン|Rhydon/サイドン|Chansey/ラッキー|Tangela/モンジャラ|Kangaskhan/ガルーラ
Horsea/タッツー|Seadra/シードラ|Goldeen/トサキント|Seaking/アズマオウ|Staryu/ヒトデマン
Starmie/スターミー|Mr. Mime/バリヤード|Scyther/ストライク|Jynx/ルージュラ|Electabuzz/エレブー
Magmar/ブーバー|Pinsir/カイロス|Tauros/ケンタロス|Magikarp/コイキング|Gyarados/ギャラドス
Lapras/ラプラス|Ditto/メタモン|Eevee/イーブイ|Vaporeon/シャワーズ|Jolteon/サンダース
Flareon/ブースター|Porygon/ポリゴン|Omanyte/オムナイト|Omastar/オムスター|Kabuto/カブト
Kabutops/カブトプス|Aerodactyl/プテラ|Snorlax/カビゴン|Articuno/フリーザー|Zapdos/サンダー
Moltres/ファイヤー|Dratini/ミニリュウ|Dragonair/ハクリュー|Dragonite/カイリュー|Mewtwo/ミュウツー
Mew/ミュウ|Chikorita/チコリータ|Bayleef/ベイリーフ|Meganium/メガニウム|Cyndaquil/ヒノアラシ
Quilava/マグマラシ|Typhlosion/バクフーン|Totodile/ワニノコ|Croconaw/アリゲイツ|Feraligatr/オーダイル
Sentret/オタチ|Furret/オオタチ|Hoothoot/ホーホー|Noctowl/ヨルノズク|Ledyba/レディバ
Ledian/レディアン|Spinarak/イトマル|Ariados/アリアドス|Crobat/クロバット|Chinchou/チョンチー
Lanturn/ランターン|Pichu/ピチュー|Cleffa/ピィ|Igglybuff/ププリン|Togepi/トゲピー
Togetic/トゲチック|Natu/ネイティ|Xatu/ネイティオ|Mareep/メリープ|Flaaffy/モココ
Ampharos/デンリュウ|Bellossom/キレイハナ|Marill/マリル|Azumarill/マリルリ|Sudowoodo/ウソッキー
Politoed/ニョロトノ|Hoppip/ハネッコ|Skiploom/ポポッコ|Jumpluff/ワタッコ|Aipom/エイパム
Sunkern/ヒマナッツ|Sunflora/キマワリ|Yanma/ヤンヤンマ|Wooper/ウパー|Quagsire/ヌオー
Espeon/エーフィ|Umbreon/ブラッキー|Murkrow/ヤミカラス|Slowking/ヤドキング|Misdreavus/ムウマ
Unown/アンノーン|Wobbuffet/ソーナンス|Girafarig/キリンリキ|Pineco/クヌギダマ|Forretress/フォレトス
Dunsparce/ノコッチ|Gligar/グライガー|Steelix/ハガネール|Snubbull/ブルー|Granbull/グランブル
Qwilfish/ハリーセン|Scizor/ハッサム|Shuckle/ツボツボ|Heracross/ヘラクロス|Sneasel/ニューラ
Teddiursa/ヒメグマ|Ursaring/リングマ|Slugma/マグマッグ|Magcargo/マグカルゴ|Swinub/ウリムー
Piloswine/イノムー|Corsola/サニーゴ|Remoraid/テッポウオ|Octillery/オクタン|Delibird/デリバード
Mantine/マンタイン|Skarmory/エアームド|Houndour/デルビル|Houndoom/ヘルガー|Kingdra/キングドラ
Phanpy/ゴマゾウ|Donphan/ドンファン|Porygon2/ポリゴン２|Stantler/オドシシ|Smeargle/ドーブル
Tyrogue/バルキー|Hitmontop/カポエラー|Smoochum/ムチュール|Elekid/エレキッド|Magby/ブビィ
Miltank/ミルタンク|Blissey/ハピナス|Raikou/ライコウ|Entei/エンテイ|Suicune/スイクン
Larvitar/ヨーギラス|Pupitar/サナギラス|Tyranitar/バンギラス|Lugia/ルギア|Ho-Oh/ホウオウ
Celebi/セレビィ|Treecko/キモリ|Grovyle/ジュプトル|Sceptile/ジュカイン|Torchic/アチャモ
Combusken/ワカシャモ|Blaziken/バシャーモ|Mudkip/ミズゴロウ|Marshtomp/ヌマクロー|Swampert/ラグラージ
Poochyena/ポチエナ|Mightyena/グラエナ|Zigzagoon/ジグザグマ|Linoone/マッスグマ|Wurmple/ケムッソ
Silcoon/カラサリス|Beautifly/アゲハント|Cascoon/マユルド|Dustox/ドクケイル|Lotad/ハスボー
Lombre/ハスブレロ|Ludicolo/ルンパッパ|Seedot/タネボー|Nuzleaf/コノハナ|Shiftry/ダーテング
Taillow/スバメ|Swellow/オオスバメ|Wingull/キャモメ|Pelipper/ペリッパー|Ralts/ラルトス
Kirlia/キルリア|Gardevoir/サーナイト|Surskit/アメタマ|Masquerain/アメモース|Shroomish/キノココ
Breloom/キノガッサ|Slakoth/ナマケロ|Vigoroth/ヤルキモノ|Slaking/ケッキング|Nincada/ツチニン
Ninjask/テッカニン|Shedinja/ヌケニン|Whismur/ゴニョニョ|Loudred/ドゴーム|Exploud/バクオング
Makuhita/マクノシタ|Hariyama/ハリテヤマ|Azurill/ルリリ|Nosepass/ノズパス|Skitty/エネコ
Delcatty/エネコロロ|Sableye/ヤミラミ|Mawile/クチート|Aron/ココドラ|Lairon/コドラ
Aggron/ボスゴドラ|Meditite/アサナン|Medicham/チャーレム|Electrike/ラクライ|Manectric/ライボルト
Plusle/プラスル|Minun/マイナン|Volbeat/バルビート|Illumise/イルミーゼ|Roselia/ロゼリア
Gulpin/ゴクリン|Swalot/マルノーム|Carvanha/キバニア|Sharpedo/サメハダー|Wailmer/ホエルコ
Wailord/ホエルオー|Numel/ドンメル|Camerupt/バクーダ|Torkoal/コータス|Spoink/バネブー
Grumpig/ブーピッグ|Spinda/パッチール|Trapinch/ナックラー|Vibrava/ビブラーバ|Flygon/フライゴン
Cacnea/サボネア|Cacturne/ノクタス|Swablu/チルット|Altaria/チルタリス|Zangoose/ザングース
Seviper/ハブネーク|Lunatone/ルナトーン|Solrock/ソルロック|Barboach/ドジョッチ|Whiscash/ナマズン
Corphish/ヘイガニ|Crawdaunt/シザリガー|Baltoy/ヤジロン|Claydol/ネンドール|Lileep/リリーラ
Cradily/ユレイドル|Anorith/アノプス|Armaldo/アーマルド|Feebas/ヒンバス|Milotic/ミロカロス
Castform/ポワルン|Kecleon/カクレオン|Shuppet/カゲボウズ|Banette/ジュペッタ|Duskull/ヨマワル
Dusclops/サマヨール|Tropius/トロピウス|Chimecho/チリーン|Absol/アブソル|Wynaut/ソーナノ
Snorunt/ユキワラシ|Glalie/オニゴーリ|Spheal/タマザラシ|Sealeo/トドグラー|Walrein/トドゼルガ
Clamperl/パールル|Huntail/ハンテール|Gorebyss/サクラビス|Relicanth/ジーランス|Luvdisc/ラブカス
Bagon/タツベイ|Shelgon/コモルー|Salamence/ボーマンダ|Beldum/ダンバル|Metang/メタング
Metagross/メタグロス|Regirock/レジロック|Regice/レジアイス|Registeel/レジスチル|Latias/ラティアス
Latios/ラティオス|Kyogre/カイオーガ|Groudon/グラードン|Rayquaza/レックウザ|Jirachi/ジラーチ
Deoxys/デオキシス|Turtwig/ナエトル|Grotle/ハヤシガメ|Torterra/ドダイトス|Chimchar/ヒコザル
Monferno/モウカザル|Infernape/ゴウカザル|Piplup/ポッチャマ|Prinplup/ポッタイシ|Empoleon/エンペルト
Starly/ムックル|Staravia/ムクバード|Staraptor/ムクホーク|Bidoof/ビッパ|Bibarel/ビーダル
Kricketot/コロボーシ|Kricketune/コロトック|Shinx/コリンク|Luxio/ルクシオ|Luxray/レントラー
Budew/スボミー|Roserade/ロズレイド|Cranidos/ズガイドス|Rampardos/ラムパルド|Shieldon/タテトプス
Bastiodon/トリデプス|Burmy/ミノムッチ|Wormadam/ミノマダム|Mothim/ガーメイル|Combee/ミツハニー
Vespiquen/ビークイン|Pachirisu/パチリス|Buizel/ブイゼル|Floatzel/フローゼル|Cherubi/チェリンボ
Cherrim/チェリム|Shellos/カラナクシ|Gastrodon/トリトドン|Ambipom/エテボース|Drifloon/フワンテ
Drifblim/フワライド|Buneary/ミミロル|Lopunny/ミミロップ|Mismagius/ムウマージ|Honchkrow/ドンカラス
Glameow/ニャルマー|Purugly/ブニャット|Chingling/リーシャン|Stunky/スカンプー|Skuntank/スカタンク
Bronzor/ドーミラー|Bronzong/ドータクン|Bonsly/ウソハチ|Mime Jr./マネネ|Happiny/ピンプク
Chatot/ペラップ|Spiritomb/ミカルゲ|Gible/フカマル|Gabite/ガバイト|Garchomp/ガブリアス
Munchlax/ゴンベ|Riolu/リオル|Lucario/ルカリオ|Hippopotas/ヒポポタス|Hippowdon/カバルドン
Skorupi/スコルピ|Drapion/ドラピオン|Croagunk/グレッグル|Toxicroak/ドクロッグ|Carnivine/マスキッパ
Finneon/ケイコウオ|Lumineon/ネオラント|Mantyke/タマンタ|Snover/ユキカブリ|Abomasnow/ユキノオー
Weavile/マニューラ|Magnezone/ジバコイル|Lickilicky/ベロベルト|Rhyperior/ドサイドン|Tangrowth/モジャンボ
Electivire/エレキブル|Magmortar/ブーバーン|Togekiss/トゲキッス|Yanmega/メガヤンマ|Leafeon/リーフィア
Glaceon/グレイシア|Gliscor/グライオン|Mamoswine/マンムー|Porygon-Z/ポリゴンＺ|Gallade/エルレイド
Probopass/ダイノーズ|Dusknoir/ヨノワール|Froslass/ユキメノコ|Rotom/ロトム|Uxie/ユクシー
Mesprit/エムリット|Azelf/アグノム|Dialga/ディアルガ|Palkia/パルキア|Heatran/ヒードラン
Regigigas/レジギガス|Giratina/ギラティナ|Cresselia/クレセリア|Phione/フィオネ|Manaphy/マナフィ
Darkrai/ダークライ|Shaymin/シェイミ|Arceus/アルセウス|Victini/ビクティニ|Snivy/ツタージャ
Servine/ジャノビー|Serperior/ジャローダ|Tepig/ポカブ|Pignite/チャオブー|Emboar/エンブオー
Oshawott/ミジュマル|Dewott/フタチマル|Samurott/ダイケンキ|Patrat/ミネズミ|Watchog/ミルホッグ
Lillipup/ヨーテリー|Herdier/ハーデリア|Stoutland/ムーランド|Purrloin/チョロネコ|Liepard/レパルダス
Pansage/ヤナップ|Simisage/ヤナッキー|Pansear/バオップ|Simisear/バオッキー|Panpour/ヒヤップ
Simipour/ヒヤッキー|Munna/ムンナ|Musharna/ムシャーナ|Pidove/マメパト|Tranquill/ハトーボー
Unfezant/ケンホロウ|Blitzle/シママ|Zebstrika/ゼブライカ|Roggenrola/ダンゴロ|Boldore/ガントル
Gigalith/ギガイアス|Woobat/コロモリ|Swoobat/ココロモリ|Drilbur/モグリュー|Excadrill/ドリュウズ
Audino/タブンネ|Timburr/ドッコラー|Gurdurr/ドテッコツ|Conkeldurr/ローブシン|Tympole/オタマロ
Palpitoad/ガマガル|Seismitoad/ガマゲロゲ|Throh/ナゲキ|Sawk/ダゲキ|Sewaddle/クルミル
Swadloon/クルマユ|Leavanny/ハハコモリ|Venipede/フシデ|Whirlipede/ホイーガ|Scolipede/ペンドラー
Cottonee/モンメン|Whimsicott/エルフーン|Petilil/チュリネ|Lilligant/ドレディア|Basculin/バスラオ
Sandile/メグロコ|Krokorok/ワルビル|Krookodile/ワルビアル|Darumaka/ダルマッカ|Darmanitan/ヒヒダルマ
Maractus/マラカッチ|Dwebble/イシズマイ|Crustle/イワパレス|Scraggy/ズルッグ|Scrafty/ズルズキン
Sigilyph/シンボラー|Yamask/デスマス|Cofagrigus/デスカーン|Tirtouga/プロトーガ|Carracosta/アバゴーラ
Archen/アーケン|Archeops/アーケオス|Trubbish/ヤブクロン|Garbodor/ダストダス|Zorua/ゾロア
Zoroark/ゾロアーク|Minccino/チラーミィ|Cinccino/チラチーノ|Gothita/ゴチム|Gothorita/ゴチミル
Gothitelle/ゴチルゼル|Solosis/ユニラン|Duosion/ダブラン|Reuniclus/ランクルス|Ducklett/コアルヒー
Swanna/スワンナ|Vanillite/バニプッチ|Vanillish/バニリッチ|Vanilluxe/バイバニラ|Deerling/シキジカ
Sawsbuck/メブキジカ|Emolga/エモンガ|Karrablast/カブルモ|Escavalier/シュバルゴ|Foongus/タマゲタケ
Amoonguss/モロバレル|Frillish/プルリル|Jellicent/ブルンゲル|Alomomola/ママンボウ|Joltik/バチュル
Galvantula/デンチュラ|Ferroseed/テッシード|Ferrothorn/ナットレイ|Klink/ギアル|Klang/ギギアル
Klinklang/ギギギアル|Tynamo/シビシラス|Eelektrik/シビビール|Eelektross/シビルドン|Elgyem/リグレー
Beheeyem/オーベム|Litwick/ヒトモシ|Lampent/ランプラー|Chandelure/シャンデラ|Axew/キバゴ
Fraxure/オノンド|Haxorus/オノノクス|Cubchoo/クマシュン|Beartic/ツンベアー|Cryogonal/フリージオ
Shelmet/チョボマキ|Accelgor/アギルダー|Stunfisk/マッギョ|Mienfoo/コジョフー|Mienshao/コジョンド
Druddigon/クリムガン|Golett/ゴビット|Golurk/ゴルーグ|Pawniard/コマタナ|Bisharp/キリキザン
Bouffalant/バッフロン|Rufflet/ワシボン|Braviary/ウォーグル|Vullaby/バルチャイ|Mandibuzz/バルジーナ
Heatmor/クイタラン|Durant/アイアント|Deino/モノズ|Zweilous/ジヘッド|Hydreigon/サザンドラ
Larvesta/メラルバ|Volcarona/ウルガモス|Cobalion/コバルオン|Terrakion/テラキオン|Virizion/ビリジオン
Tornadus/トルネロス|Thundurus/ボルトロス|Reshiram/レシラム|Zekrom/ゼクロム|Landorus/ランドロス
Kyurem/キュレム|Keldeo/ケルディオ|Meloetta/メロエッタ|Genesect/ゲノセクト|Chespin/ハリマロン
Quilladin/ハリボーグ|Chesnaught/ブリガロン|Fennekin/フォッコ|Braixen/テールナー|Delphox/マフォクシー
Froakie/ケロマツ|Frogadier/ゲコガシラ|Greninja/ゲッコウガ|Bunnelby/ホルビー|Diggersby/ホルード
Fletchling/ヤヤコマ|Fletchinder/ヒノヤコマ|Talonflame/ファイアロー|Scatterbug/コフキムシ|Spewpa/コフーライ
Vivillon/ビビヨン|Litleo/シシコ|Pyroar/カエンジシ|Flabébé/フラベベ|Floette/フラエッテ
Florges/フラージェス|Skiddo/メェークル|Gogoat/ゴーゴート|Pancham/ヤンチャム|Pangoro/ゴロンダ
Furfrou/トリミアン|Espurr/ニャスパー|Meowstic/ニャオニクス|Honedge/ヒトツキ|Doublade/ニダンギル
Aegislash/ギルガルド|Spritzee/シュシュプ|Aromatisse/フレフワン|Swirlix/ペロッパフ|Slurpuff/ペロリーム
Inkay/マーイーカ|Malamar/カラマネロ|Binacle/カメテテ|Barbaracle/ガメノデス|Skrelp/クズモー
Dragalge/ドラミドロ|Clauncher/ウデッポウ|Clawitzer/ブロスター|Helioptile/エリキテル|Heliolisk/エレザード
Tyrunt/チゴラス|Tyrantrum/ガチゴラス|Amaura/アマルス|Aurorus/アマルルガ|Sylveon/ニンフィア
Hawlucha/ルチャブル|Dedenne/デデンネ|Carbink/メレシー|Goomy/ヌメラ|Sliggoo/ヌメイル
Goodra/ヌメルゴン|Klefki/クレッフィ|Phantump/ボクレー|Trevenant/オーロット|Pumpkaboo/バケッチャ
Gourgeist/パンプジン|Bergmite/カチコール|Avalugg/クレベース|Noibat/オンバット|Noivern/オンバーン
Xerneas/ゼルネアス|Yveltal/イベルタル|Zygarde/ジガルデ|Diancie/ディアンシー|Hoopa/フーパ
Volcanion/ボルケニオン|Rowlet/モクロー|Dartrix/フクスロー|Decidueye/ジュナイパー|Litten/ニャビー
Torracat/ニャヒート|Incineroar/ガオガエン|Popplio/アシマリ|Brionne/オシャマリ|Primarina/アシレーヌ
Pikipek/ツツケラ|Trumbeak/ケララッパ|Toucannon/ドデカバシ|Yungoos/ヤングース|Gumshoos/デカグース
Grubbin/アゴジムシ|Charjabug/デンヂムシ|Vikavolt/クワガノン|Crabrawler/マケンカニ|Crabominable/ケケンカニ
Oricorio/オドリドリ|Cutiefly/アブリー|Ribombee/アブリボン|Rockruff/イワンコ|Lycanroc/ルガルガン
Wishiwashi/ヨワシ|Mareanie/ヒドイデ|Toxapex/ドヒドイデ|Mudbray/ドロバンコ|Mudsdale/バンバドロ
Dewpider/シズクモ|Araquanid/オニシズクモ|Fomantis/カリキリ|Lurantis/ラランテス|Morelull/ネマシュ
Shiinotic/マシェード|Salandit/ヤトウモリ|Salazzle/エンニュート|Stufful/ヌイコグマ|Bewear/キテルグマ
Bounsweet/アマカジ|Steenee/アママイコ|Tsareena/アマージョ|Comfey/キュワワー|Oranguru/ヤレユータン
Passimian/ナゲツケサル|Wimpod/コソクムシ|Golisopod/グソクムシャ|Sandygast/スナバァ|Palossand/シロデスナ
Pyukumuku/ナマコブシ|Type: Null/タイプ：ヌル|Silvally/シルヴァディ|Minior/メテノ|Komala/ネッコアラ
Turtonator/バクガメス|Togedemaru/トゲデマル|Mimikyu/ミミッキュ|Bruxish/ハギギシリ|Drampa/ジジーロン
Dhelmise/ダダリン|Jangmo-o/ジャラコ|Hakamo-o/ジャランゴ|Kommo-o/ジャラランガ|Tapu Koko/カプ・コケコ
Tapu Lele/カプ・テテフ|Tapu Bulu/カプ・ブルル|Tapu Fini/カプ・レヒレ|Cosmog/コスモッグ|Cosmoem/コスモウム
Solgaleo/ソルガレオ|Lunala/ルナアーラ|Nihilego/ウツロイド|Buzzwole/マッシブーン|Pheromosa/フェローチェ
Xurkitree/デンジュモク|Celesteela/テッカグヤ|Kartana/カミツルギ|Guzzlord/アクジキング|Necrozma/ネクロズマ
Magearna/マギアナ|Marshadow/マーシャドー|Poipole/ベベノム|Naganadel/アーゴヨン|Stakataka/ツンデツンデ
Blacephalon/ズガドーン|Zeraora/ゼラオラ|Meltan/メルタン|Melmetal/メルメタル|Grookey/サルノリ
Thwackey/バチンキー|Rillaboom/ゴリランダー|Scorbunny/ヒバニー|Raboot/ラビフット|Cinderace/エースバーン
Sobble/メッソン|Drizzile/ジメレオン|Inteleon/インテレオン|Skwovet/ホシガリス|Greedent/ヨクバリス
Rookidee/ココガラ|Corvisquire/アオガラス|Corviknight/アーマーガア|Blipbug/サッチムシ|Dottler/レドームシ
Orbeetle/イオルブ|Nickit/クスネ|Thievul/フォクスライ|Gossifleur/ヒメンカ|Eldegoss/ワタシラガ
Wooloo/ウールー|Dubwool/バイウールー|Chewtle/カムカメ|Drednaw/カジリガメ|Yamper/ワンパチ
Boltund/パルスワン|Rolycoly/タンドン|Carkol/トロッゴン|Coalossal/セキタンザン|Applin/カジッチュ
Flapple/アップリュー|Appletun/タルップル|Silicobra/スナヘビ|Sandaconda/サダイジャ|Cramorant/ウッウ
Arrokuda/サシカマス|Barraskewda/カマスジョー|Toxel/エレズン|Toxtricity/ストリンダー|Sizzlipede/ヤクデ
Centiskorch/マルヤクデ|Clobbopus/タタッコ|Grapploct/オトスパス|Sinistea/ヤバチャ|Polteageist/ポットデス
Hatenna/ミブリム|Hattrem/テブリム|Hatterene/ブリムオン|Impidimp/ベロバー|Morgrem/ギモー
Grimmsnarl/オーロンゲ|Obstagoon/タチフサグマ|Perrserker/ニャイキング|Cursola/サニゴーン|Sirfetch’d/ネギガナイト
Mr. Rime/バリコオル|Runerigus/デスバーン|Milcery/マホミル|Alcremie/マホイップ|Falinks/タイレーツ
Pincurchin/バチンウニ|Snom/ユキハミ|Frosmoth/モスノウ|Stonjourner/イシヘンジン|Eiscue/コオリッポ
Indeedee/イエッサン|Morpeko/モルペコ|Cufant/ゾウドウ|Copperajah/ダイオウドウ|Dracozolt/パッチラゴン
Arctozolt/パッチルドン|Dracovish/ウオノラゴン|Arctovish/ウオチルドン|Duraludon/ジュラルドン|Dreepy/ドラメシヤ
Drakloak/ドロンチ|Dragapult/ドラパルト|Zacian/ザシアン|Zamazenta/ザマゼンタ|Eternatus/ムゲンダイナ
Kubfu/ダクマ|Urshifu/ウーラオス|Zarude/ザルード|Regieleki/レジエレキ|Regidrago/レジドラゴ
Glastrier/ブリザポス|Spectrier/レイスポス|Calyrex/バドレックス|Wyrdeer/アヤシシ|Kleavor/バサギリ
Ursaluna/ガチグマ|Basculegion/イダイトウ|Sneasler/オオニューラ|Overqwil/ハリーマン|Enamorus/ラブトロス
Sprigatito/ニャオハ|Floragato/ニャローテ|Meowscarada/マスカーニャ|Fuecoco/ホゲータ|Crocalor/アチゲータ
Skeledirge/ラウドボーン|Quaxly/クワッス|Quaxwell/ウェルカモ|Quaquaval/ウェーニバル|Lechonk/グルトン
Oinkologne/パフュートン|Tarountula/タマンチュラ|Spidops/ワナイダー|Nymble/マメバッタ|Lokix/エクスレッグ
Pawmi/パモ|Pawmo/パモット|Pawmot/パーモット|Tandemaus/ワッカネズミ|Maushold/イッカネズミ
Fidough/パピモッチ|Dachsbun/バウッツェル|Smoliv/ミニーブ|Dolliv/オリーニョ|Arboliva/オリーヴァ
Squawkabilly/イキリンコ|Nacli/コジオ|Naclstack/ジオヅム|Garganacl/キョジオーン|Charcadet/カルボウ
Armarouge/グレンアルマ|Ceruledge/ソウブレイズ|Tadbulb/ズピカ|Bellibolt/ハラバリー|Wattrel/カイデン
Kilowattrel/タイカイデン|Maschiff/オラチフ|Mabosstiff/マフィティフ|Shroodle/シルシュルー|Grafaiai/タギングル
Bramblin/アノクサ|Brambleghast/アノホラグサ|Toedscool/ノノクラゲ|Toedscruel/リククラゲ|Klawf/ガケガニ
Capsakid/カプサイジ|Scovillain/スコヴィラン|Rellor/シガロコ|Rabsca/ベラカス|Flittle/ヒラヒナ
Espathra/クエスパトラ|Tinkatink/カヌチャン|Tinkatuff/ナカヌチャン|Tinkaton/デカヌチャン|Wiglett/ウミディグダ
Wugtrio/ウミトリオ|Bombirdier/オトシドリ|Finizen/ナミイルカ|Palafin/イルカマン|Varoom/ブロロン
Revavroom/ブロロローム|Cyclizar/モトトカゲ|Orthworm/ミミズズ|Glimmet/キラーメ|Glimmora/キラフロル
Greavard/ボチ|Houndstone/ハカドッグ|Flamigo/カラミンゴ|Cetoddle/アルクジラ|Cetitan/ハルクジラ
Veluza/ミガルーサ|Dondozo/ヘイラッシャ|Tatsugiri/シャリタツ|Annihilape/コノヨザル|Clodsire/ドオー
Farigiraf/リキキリン|Dudunsparce/ノココッチ|Kingambit/ドドゲザン|Great Tusk/イダイナキバ|Scream Tail/サケブシッポ
Brute Bonnet/アラブルタケ|Flutter Mane/ハバタクカミ|Slither Wing/チヲハウハネ|Sandy Shocks/スナノケガワ|Iron Treads/テツノワダチ
Iron Bundle/テツノツツミ|Iron Hands/テツノカイナ|Iron Jugulis/テツノコウベ|Iron Moth/テツノドクガ|Iron Thorns/テツノイバラ
Frigibax/セビエ|Arctibax/セゴール|Baxcalibur/セグレイブ|Gimmighoul/コレクレー|Gholdengo/サーフゴー
Wo-Chien/チオンジェン|Chien-Pao/パオジアン|Ting-Lu/ディンルー|Chi-Yu/イーユイ|Roaring Moon/トドロクツキ
Iron Valiant/テツノブジン|Koraidon/コライドン|Miraidon/ミライドン|Walking Wake/ウネルミナモ|Iron Leaves/テツノイサハ
Dipplin/カミッチュ|Poltchageist/チャデス|Sinistcha/ヤバソチャ|Okidogi/イイネイヌ|Munkidori/マシマシラ
Fezandipiti/キチキギス|Ogerpon/オーガポン|Archaludon/ブリジュラス|Hydrapple/カミツオロチ|Gouging Fire/ウガツホムラ
Raging Bolt/タケルライコ|Iron Boulder/テツノイワオ|Iron Crown/テツノカシラ|Terapagos/テラパゴス|Pecharunt/モモワロウ"""
_SPECIES_PAIRS = [pair.split("/") for pair in _SPECIES_NAMES_EN_JA.replace("\n", "|").split("|")]
_SPECIES_BY_SPELLING = {
    unicodedata.normalize("NFKC", name).casefold(): (dex, language)
    for dex, pair in enumerate(_SPECIES_PAIRS, 1)
    for language, name in zip(("en", "ja"), pair)
}


_MAX_SPECIES_TERMS = max(len(name.split()) for name in _SPECIES_BY_SPELLING) + 1


# A printed title can include an owner, mechanic or qualifier outside the
# species grammar. Read its names longest first: ミュウツー is one name. A
# Japanese prefix is not positive literal evidence; _literal_species checks
# boundaries separately when the printing lacks a current dex assertion.
def _printed_name_pattern(language):
    names = sorted((name for name, (_, lang) in _SPECIES_BY_SPELLING.items()
                    if lang == language), key=len, reverse=True)
    words = "|".join(map(re.escape, names))
    if language == "en":
        words = r"(?<![a-z0-9])(?:" + words + r")(?![a-z0-9])"
    return re.compile(words)


_PRINTED_NAME_PATTERNS = tuple(_printed_name_pattern(lang) for lang in ("ja", "en"))


def _printed_species_ids(title):
    title = unicodedata.normalize("NFKC", title).casefold()
    return {_SPECIES_BY_SPELLING[match[0]][0] for pattern in _PRINTED_NAME_PATTERNS
            for match in pattern.finditer(title)}


def _exact_species_title(title):
    """One complete species name with an optional printed mechanic."""
    title = unicodedata.normalize("NFKC", title).casefold().strip()
    if title in _SPECIES_BY_SPELLING:
        return (*_SPECIES_BY_SPELLING[title], None)
    match = re.fullmatch(r"(.+?)([ -]*)(v-union|vmax|vstar|ex|gx|v)", title)
    if match:
        species = _SPECIES_BY_SPELLING.get(match[1])
        if species and (species[1] == "ja" or match[2]):
            return (*species, match[3])
    return None


def _species_title_terms(terms):
    """Group a complete species spelling, leaving every other term as a constraint."""
    grouped = []
    species = {}
    start = 0
    while start < len(terms):
        for end in range(min(len(terms), start + _MAX_SPECIES_TERMS), start, -1):
            phrase = " ".join(terms[start:end])
            identity = _exact_species_title(phrase)
            if identity is not None:
                grouped.append(phrase)
                species[phrase] = identity
                start = end
                break
        else:
            grouped.append(terms[start])
            start += 1
    return grouped, species


def _literal_species(text, dex, language):
    spelling = _SPECIES_PAIRS[dex - 1][0 if language == "en" else 1]
    spelling = unicodedata.normalize("NFKC", spelling).casefold()
    # Japanese kana have no spaces. A prefix of ミュウツー is never a literal ミュウ.
    letters = r"\u30a0-\u30ff" if language == "ja" else "a-z0-9"
    return re.search(f"(?<![{letters}])" + re.escape(spelling) + f"(?![{letters}])", text) is not None


def _catalog_subject_matches(db, row, requested_dex, *, literal_name=False, affiliations=None):
    """Current source-bound subject retrieval; never grants copy authority."""
    current={int(r[0]) for r in db.execute("""SELECT f.value FROM discovery_card_facet f
        WHERE f.card_id=? AND f.facet_type='dex_id' AND (
          (f.provenance=? AND f.rights_reference=? AND f.rights_reference!='')
          OR EXISTS (SELECT 1 FROM active_card_metadata_evidence e
                     WHERE e.card_id=f.card_id AND e.evidence_id=f.provenance))""",
        (row['card_id'],row['provenance'],row['rights_reference']))
        if isinstance(r[0],str) and re.fullmatch(r'[1-9][0-9]{0,3}',r[0])}
    requested=set(requested_dex)
    if current:return current==requested
    if affiliations is None:
        from . import collector_character_affiliation
        affiliations=collector_character_affiliation.affiliations(db)
    derived=affiliations.get(row['card_id'],{}).get('dex_id')
    return requested == {derived} if derived is not None else literal_name


# Source variant vocabulary, not synonyms for the Trainer card titles. A
# standalone clarification reply has no title ambiguity.
_BALL_FINISH = re.compile(
    r'(?<![a-z0-9_])(?P<ball>master\s*ball|pok[ée]\s*ball|マスターボール|モンスターボール|'
    r'大师球|大師球|精灵球|精靈球)(?:\s*(?:mirror|reverse(?:\s+holo)?|ミラー))?(?![a-z0-9_])')
_SHINY_RARITY = re.compile(r'\bshiny(?:\s+(?:(?:ultra\s+)?rare(?:\s+vmax|\s+v)?|rarity))?\b|の?色(?:違|ちが)い(?:の)?')
_SHINY_RARITY_LABELS = {'shiny rare', 'shiny ultra rare', 'shiny rare v', 'shiny rare vmax'}
_SHINY_RARITY_FILTERS = {'shiny'} | _SHINY_RARITY_LABELS
_PRINTING_LANGUAGE_NAMES = {'japanese': 'ja', '日本語': 'ja', '日本語版': 'ja',
                            'english': 'en', '英語': 'en', '英語版': 'en'}
PRINTED_NUMBER = re.compile(r'(?<![a-z0-9/])(?:[a-z]{1,4})?\d{1,3}/[a-z0-9-]{1,32}(?![a-z0-9/-])', re.I)
PRINTING_ID_IN_QUESTION = re.compile(r'\b(ja|en):([a-z0-9.\-]+):([^\s:]+):([a-z0-9_\-]+)', re.I)


def has_printing_qualifier(text):
    return bool(_BALL_FINISH.search(text) or _SHINY_RARITY.search(text))


def shiny_rarity_filter(phrase):
    label = ' '.join(phrase.split()).removeprefix('の')
    if label in _SHINY_RARITY_LABELS:
        return label
    if label in {'shiny', 'shiny rarity', '色違い', '色違いの', '色ちがい', '色ちがいの'}:
        return 'shiny'
    return None


def ball_finish_variant(phrase):
    match = _BALL_FINISH.fullmatch(phrase)
    if not match:
        return None
    master = match['ball'].startswith(('master', 'マスター', '大师', '大師'))
    return 'reverse_masterball' if master else 'reverse_pokeball'


def _printing_title_constraints(terms, *, identified_printing=False, known_sets=()):
    text = ' '.join(terms)
    # Read an attached sentence mark as punctuation only after a known
    # shiny search term. Preserve printed titles such as "Unown ?",
    # "Imakuni?" and the period in "Mime Jr.".
    if len(text) > 1 and text[-1] in '?!.。' and not text[-2].isspace():
        question = text[:-1]
        remainder, qualifiers = _SHINY_RARITY.subn(' ', question)
        if qualifiers:
            grouped, species = _species_title_terms(_BALL_FINISH.sub(' ', remainder).split())
            if grouped and (grouped[-1] in species or grouped[-1] in known_sets
                            or grouped[-1] in _PRINTING_LANGUAGE_NAMES or grouped[-1] in {'card', 'cards'}):
                text = question
    balls = list(_BALL_FINISH.finditer(text))
    shiny = {shiny_rarity_filter(m[0]) for m in _SHINY_RARITY.finditer(text)}
    if not balls and not shiny:
        return terms, set(), set()
    rest = _BALL_FINISH.sub(' ', _SHINY_RARITY.sub(' ', text))
    # Require a separate, recognized species before treating words that can
    # be part of a card title (Master Ball, Shiny Charm) as descriptions.
    # Leave all other title words for the strict subject matcher below.
    if not identified_printing and not _species_title_terms(rest.split())[1]:
        return terms, set(), set()
    return rest.split(), {ball_finish_variant(m[0]) for m in balls}, shiny


def _shiny_rarity_status(db, row, requested):
    from . import card_metadata
    rarity = card_metadata.effective_rarity(db, row['card_id'], row['rarity'])
    if rarity and rarity.casefold() in _SHINY_RARITY_LABELS:
        return 'matched' if requested <= {'shiny', rarity.casefold()} else 'different'
    if requested == {'shiny'} and row['language'] == 'ja' and rarity == 'S':
        # SV4a's publisher pairs this specific Pikachu with its ordinary
        # version. Keep the source rarity S; do not generalize S across sets
        # or infer the appearance, authenticity or condition of a seller copy.
        # https://www.pokemon-card.com/info/004133.html
        # https://www.pokemon-card.com/card-search/details.php/card/45022
        if row['card_id'] == 'ja:SV4A:236/190:holo' and row['name'] == 'ピカチュウ':
            return 'matched'
        return 'unmapped'
    return 'different'


_CARD_ROWS_SQL = """SELECT c.*, s.name AS set_name, e.official_printing_type,
        CASE WHEN c.language='ja' THEN s.name END AS set_name_ja FROM card c
        LEFT JOIN catalog_set_localized s
        ON s.language=c.language AND s.set_code=c.set_code
        LEFT JOIN card_identity_exception e ON e.card_id=c.card_id"""
_CARD_SEARCH_SQL = _CARD_ROWS_SQL + """
        WHERE (? IS NULL OR c.set_code=?) AND (? IS NULL OR c.variant=?)
        AND (? IS NULL OR (c.set_code=? AND c.collector_number=?))
        AND (? IS NULL OR e.official_printing_type=?)
        AND (? IS NULL OR EXISTS (SELECT 1 FROM discovery_card_facet f WHERE f.card_id=c.card_id
            AND f.facet_type='dex_id' AND f.value=?))
        AND (? IS NULL OR EXISTS (SELECT 1 FROM discovery_card_facet f WHERE f.card_id=c.card_id
            AND f.facet_type='illustrator' AND lower(f.value)=lower(?)))
        ORDER BY c.set_code, c.collector_number, c.variant"""
_MAX_KEPT_CARDS = 200000


def _search_aliases(db, set_code=None):
    from . import catalog_locale, product_text
    aliases = catalog_locale.search_aliases(db, set_code=set_code)
    for cid, names in product_text.search_aliases(db).items():
        aliases.setdefault(cid, []).extend(names)
    return aliases


def _card_search_text(row, aliases):
    return unicodedata.normalize(
        "NFKC", f"{row['name']} {row['set_name'] or ''} {row['set_code']} {row['collector_number']} "
        f"{row['language']} {row['variant']} {row['official_printing_type'] or ''} "
        f"{' '.join(aliases.get(row['card_id'], []))} "
        f"{'プリズムスター Prism Star' if row['official_printing_type'] == 'prism_star' else ''}"
    ).casefold()


def _snapshot_search_facts(db):
    """Every card's alternate names and search text, built once per served snapshot.

    They live on the read model, which stands for one verified read-only file, so
    they cannot reach another snapshot. Returns None when the database can change.
    """
    from . import collector_runtime
    model = collector_runtime._trusted_snapshot_model(db)
    if model is None:
        return None
    facts = getattr(model, '_search_facts', None)
    if facts is None:
        aliases = MappingProxyType({cid: tuple(names) for cid, names in _search_aliases(db).items()})
        # The search query itself, unfiltered: this order is the result order.
        texts = tuple((row['card_id'], _card_search_text(row, aliases))
                      for row in db.execute(_CARD_SEARCH_SQL, (None,) * 13))
        facts = (aliases, texts)
        # Raises if the snapshot changed during the build, so nothing is kept then.
        collector_runtime._trusted_snapshot_model(db)
        if len(texts) <= _MAX_KEPT_CARDS:
            model._search_facts = facts
    return facts


def _cards_by_id(db, ids):
    for start in range(0, len(ids), 500):
        part = ids[start:start + 500]
        rows = {row['card_id']: row for row in db.execute(
            _CARD_ROWS_SQL + ' WHERE c.card_id IN (' + ','.join('?' for _ in part) + ')', part)}
        yield from (rows[cid] for cid in part)


def catalog_search_internal(db: sqlite3.Connection, query: str, *,
                            set_code: str | None = None, variant: str | None = None,
                            language: str | None = None,
                            printing_type: str | None = None,
                            dex_id: int | None = None, illustrator: str | None = None,
                            limit: int = 20, offset: int = 0,
                            with_source_scans: bool = False,
                            question_intent: bool = False,
                            collector_number: str | None = None,
                            requested_rarity: str | None = None) -> dict[str, Any]:
    """Search internal card metadata without weakening public display controls."""
    if not 1 <= limit <= 100 or offset < 0:
        raise ValueError("limit must be 1–100 and offset cannot be negative")
    if type(with_source_scans) is not bool:raise ValueError('source scan filter must be boolean')
    if type(question_intent) is not bool:raise ValueError('question intent must be boolean')
    if requested_rarity is not None and requested_rarity not in _SHINY_RARITY_FILTERS:
        raise ValueError('unsupported exact-printing rarity filter')
    normalized = unicodedata.normalize("NFKC", query).strip()
    printing_id = PRINTING_ID_IN_QUESTION.search(normalized)
    if printing_id:
        # An ID is one opaque catalog identity. Its collector number need not
        # follow the grammar used to recognize free-standing numeric coordinates.
        normalized = normalized[:printing_id.start()] + ' ' + normalized[printing_id.end():]
    if printing_id or collector_number or re.search(r'\d/\w', normalized):
        normalized = normalized.rstrip(' .?!。')
    if question_intent:
        # Only bounded command/genre syntax is removed. Every supplied title
        # word and qualifier remains a constraint; unknown words cannot cause
        # an exact request to fall back to recommendations.
        normalized=re.sub(r'^(?:please\s+)?(?:recommend|suggest|find|show(?:\s+me)?|search(?:\s+for)?|inspect(?:\s+catalog(?:\s+record)?)?)\s+','',normalized,flags=re.I)
        normalized=re.sub(r'\b(?:Japanese|English)\b',' ',normalized,flags=re.I)
        from . import collector_discovery
        if collector_discovery._character_ids(db,collector_discovery._norm(normalized)):
            normalized=re.sub(r'\bcards?\b',' ',normalized,flags=re.I)
    if dex_id is not None and (type(dex_id) is not int or not 1 <= dex_id <= 9999):
        raise ValueError("dex_id must be a positive integer below 10000")
    if printing_type not in {None, "prism_star"}:
        raise ValueError("unsupported official printing type")
    if not normalized and not (printing_id or set_code or printing_type or dex_id or illustrator):
        raise ValueError("a query, set code, printing type, dex ID or illustrator is required")
    terms = [normalize_collector_number(term) for term in normalized.casefold().split()]
    known_languages = {r[0] for r in db.execute('SELECT DISTINCT language FROM card')} | {'en', 'ja'}
    known_set_tokens = {r[0].casefold() for r in db.execute('SELECT DISTINCT set_code FROM card')}
    # Preserve legacy set-code retrieval when a code also spells a language.
    # Explicit language= always provides an unambiguous language constraint.
    requested_languages = {term for term in terms if term not in known_set_tokens
                           and (term in known_languages or is_query_language_tag(term))}
    ambiguous_set_tokens = {term for term in terms if term in known_set_tokens
                            and (term in known_languages or is_query_language_tag(term))}
    terms = [term for term in terms if term not in requested_languages]
    # Consume coordinate occurrences by position, not every word that happens
    # to name a release. In "Mew MEW 001/165", the first Mew is still a name.
    number_positions=[i for i,term in enumerate(terms)
                      if PRINTED_NUMBER.fullmatch(term)]
    coordinate_code=None;coordinate_number=None;coordinate_positions=set()
    ambiguous_coordinates=len(number_positions)>1
    if len(number_positions)==1:
        i=number_positions[0]
        previous=terms[i-1] if i else None
        if set_code:
            coordinate_code=set_code.upper()
            if not question_intent:
                if previous==set_code.casefold():coordinate_positions.add(i-1)
                if i+1<len(terms) and terms[i+1]==set_code.casefold():coordinate_positions.add(i+1)
            if question_intent:
                # Explicit followups replace the old coordinate occurrence,
                # not the old NAME. Protect names that also spell set codes
                # (Mew/MEW) and title suffixes when they occur only once.
                original=[j for j in (i-1,i+1) if 0<=j<len(terms) and terms[j] in known_set_tokens]
                if len(original)==1:
                    j=original[0];word=terms[j]
                    name_word=(word in {'ex','v','vmax','vstar','gx'} or db.execute(
                        'SELECT 1 FROM card WHERE lower(name)=? LIMIT 1',(word,)).fetchone() is not None)
                    if not (name_word and terms.count(word)==1):coordinate_positions.add(j)
        else:
            adjacent=[j for j in (i-1,i+1) if 0<=j<len(terms) and terms[j] in known_set_tokens]
            if len(adjacent)==1:
                j=adjacent[0];coordinate_code=terms[j].upper();coordinate_positions.add(j)
            else:ambiguous_coordinates=True
        if coordinate_code:
            coordinate_number=terms[i].upper();coordinate_positions.add(i)
    if printing_id:
        coordinate_code = printing_id[2].upper()
        coordinate_number = normalize_collector_number(printing_id[3].upper())
        ambiguous_coordinates = bool(number_positions or (collector_number is not None and
            normalize_collector_number(collector_number).upper() != coordinate_number))
    elif collector_number is not None:
        provided_number=normalize_collector_number(collector_number).upper()
        if not PRINTED_NUMBER.fullmatch(provided_number):raise ValueError('invalid collector number')
        coordinate_code=set_code.upper() if set_code else coordinate_code
        coordinate_number=provided_number
        if coordinate_code:
            coordinate_positions.update(number_positions)
            ambiguous_coordinates=False if len(number_positions)<=1 else True
        else:ambiguous_coordinates=True
    replaced_finish=set()
    if question_intent and variant and number_positions:
        replaced_finish={i for i,term in enumerate(terms) if i>max(number_positions)
                         and term in {'holo','holographic','normal','non-holo'}}
    title_terms=[term for i,term in enumerate(terms) if i not in coordinate_positions|replaced_finish]
    exact_coordinates=coordinate_code is not None
    species_terms={};affiliations={}
    exact_species = {}
    ball_variants = set()
    rarity_filters = {requested_rarity} if requested_rarity else set()
    unconfirmed_rarities = set()
    qualified_terms, parsed_balls, parsed_shiny = _printing_title_constraints(
        title_terms, identified_printing=bool(printing_id), known_sets=known_set_tokens)
    # A species plus a supported rarity is an identity search even when the
    # shopper doesn't know the collector number. Other free text stays literal.
    qualified_search = exact_coordinates or bool(parsed_shiny)
    named_sets = set()
    if qualified_search:
        from . import collector_discovery, collector_character_affiliation
        title_terms, ball_variants = qualified_terms, parsed_balls
        requested_languages.update(_PRINTING_LANGUAGE_NAMES[t] for t in title_terms if t in _PRINTING_LANGUAGE_NAMES)
        title_terms = [t for t in title_terms if t not in _PRINTING_LANGUAGE_NAMES
                       and not (parsed_shiny and t in {'card', 'cards'})]
        if requested_rarity is None:
            rarity_filters = parsed_shiny
        title_terms, exact_species = _species_title_terms(title_terms)
        if not exact_coordinates:
            # Codes such as SMA and SV4A constrain the set. A species, title,
            # mechanic or finish that also spells a set code keeps its meaning.
            possible_sets = known_set_tokens.intersection(title_terms).difference(exact_species)
            possible_sets -= {'ex', 'v', 'vmax', 'vstar', 'gx', 'v-union', 'no', 'not', 'without'}
            named_sets = {code for code in possible_sets if db.execute(
                'SELECT 1 FROM card WHERE name=? COLLATE NOCASE OR variant=? LIMIT 1',
                (code, code)).fetchone() is None}
            title_terms = [t for t in title_terms if t not in named_sets]
        for term in title_terms:
            if term in exact_species:
                continue
            mentions=collector_discovery._character_mentions(db,term,maximal=False,current_only=True)
            ids={dex for dex,start,end,_ in mentions if start==0 and end==len(term)}
            if len(ids)==1:species_terms[term]=next(iter(ids))
        # Some reviewed source records intentionally have no native dex fact.
        # Reuse their qualified source-name derivations solely for retrieval.
        if exact_species or species_terms:affiliations=collector_character_affiliation.affiliations(db)
    # A source title or an accepted title alias must contain one of the
    # requested species spellings before doing the full subject-evidence checks.
    species_spellings = {unicodedata.normalize('NFKC', spelling).casefold()
                         for dex, _, _ in exact_species.values() for spelling in _SPECIES_PAIRS[dex-1]}
    if language is not None:
        requested_languages.add(normalize_language(language))
    alias_code = coordinate_code or set_code
    facts = None if alias_code else _snapshot_search_facts(db)
    aliases, texts = facts or (_search_aliases(db, alias_code), None)
    if texts is not None and not qualified_search and not variant and printing_type is None \
            and dex_id is None and illustrator is None:
        # Same text test as matches() below, which still decides every card.
        candidates = _cards_by_id(db, [cid for cid, text in texts if all(term in text for term in terms)])
    else:
        candidates = db.execute(_CARD_SEARCH_SQL,
            (set_code.upper() if set_code else None, set_code.upper() if set_code else None,
             variant.lower() if variant else None, variant.lower() if variant else None,
             coordinate_code,coordinate_code,coordinate_number,
             printing_type, printing_type,
             dex_id, str(dex_id) if dex_id is not None else None,
             illustrator, illustrator),
        )
    def matches(row: sqlite3.Row) -> bool:
        if ambiguous_coordinates:return False
        if named_sets and named_sets != {row['set_code'].casefold()}:return False
        if rarity_filters and not qualified_search:return False
        if printing_id and (row['language'] != printing_id[1].lower() or row['variant'] != printing_id[4].lower()):
            return False
        if ball_variants and not (question_intent and variant):
            if ball_variants != {row['variant']}:return False
        if ambiguous_set_tokens and ambiguous_set_tokens != {row['set_code'].casefold()}:
            return False
        if requested_languages and requested_languages != {row['language']}:
            return False
        if not qualified_search:
            text = _card_search_text(row, aliases)
            return all(term in text for term in terms)
        title_text=unicodedata.normalize('NFKC',row['name']+' '+' '.join(aliases.get(row['card_id'],[]))).casefold()
        if species_spellings and not any(spelling in title_text for spelling in species_spellings):
            return False
        source_species = _exact_species_title(row['name']) if exact_species else None
        printed_ids = _printed_species_ids(row['name']) if exact_species and not source_species else set()
        for term in title_terms:
            if term in exact_species:
                dex, language, suffix = exact_species[term]
                if suffix and not collector_discovery.name_has_suffix(row['name'], row['language'], suffix):
                    return False
                if source_species:
                    if dex != source_species[0]:
                        return False
                    literal = language == source_species[1]
                else:
                    # A contradictory or multi-species title cannot become a
                    # single-species hit even if a current facet says otherwise.
                    if printed_ids and printed_ids != {dex}:
                        return False
                    literal = _literal_species(title_text, dex, language)
                    if not printed_ids and not literal:
                        return False
                if not _catalog_subject_matches(db, row, [dex], literal_name=literal, affiliations=affiliations):
                    return False
            elif term in {'holo', 'normal', 'reverse_holo'}:
                if term != row['variant'].casefold():
                    return False
            elif term in {'ex','v','vmax','vstar','gx'}:
                if not collector_discovery.name_has_suffix(row['name'],row['language'],term):return False
            elif term in species_terms:
                if not _catalog_subject_matches(db,row,[species_terms[term]],
                    literal_name=collector_discovery._mentioned(title_text,term),affiliations=affiliations):return False
            elif not (collector_discovery._mentioned(title_text,term) or term==row['variant'].casefold()):
                return False
        if rarity_filters:
            rarity_status = _shiny_rarity_status(db, row, rarity_filters)
            if rarity_status == 'unmapped':unconfirmed_rarities.add(row['card_id'])
            return rarity_status == 'matched'
        return True
    found = [_catalog_card_dict(row) for row in candidates if matches(row)]
    before_filter=len(found)
    if with_source_scans:
        from . import catalog_media
        scanned=catalog_media.current_ids(db)
        found=[card for card in found if card['card_id'] in scanned]
    return {"query": query, "set_code": set_code.upper() if set_code else None,
            "variant": variant.lower() if variant else None,
            "printing_type": printing_type, "dex_id": dex_id,
            "illustrator": illustrator, "total": len(found),
            **({"ball_finish_variants": sorted(ball_variants)} if ball_variants else {}),
            **({"requested_rarity": next(iter(rarity_filters)) if len(rarity_filters)==1 else 'multiple',
                "unmapped_rarity_ids": sorted(unconfirmed_rarities)} if rarity_filters else {}),
            "with_source_scans":with_source_scans,"total_before_source_scan_filter":before_filter,
            "offset": offset, "cards": [_with_metadata(db,c) for c in found[offset:offset + limit]],
            "scope": "internal metadata only; display_allowed controls public APIs"}


def _with_metadata(db, card):
    from . import card_metadata,coordinate_family,printing_evidence,source_corrections,catalog_locale,coverage_qualification,product_text
    captions = product_text.context(db, card['card_id'])
    if captions: card['publisher_product_text'] = captions
    qualification = coverage_qualification.context(db, card['card_id'])
    if qualification: card['coverage_qualification'] = qualification
    localized = catalog_locale.context(db, card["card_id"])
    if localized: card["localization_evidence"] = localized
    corrected=source_corrections.context(db,card['card_id'])
    if corrected:card['source_corrections']=corrected
    printing=printing_evidence.context(db,card['card_id'])
    if printing:card['printing_source_evidence']=printing
    artist=source_corrections.printed_artist(db,card['card_id'])
    if artist:card['printed_artist_credit']=artist
    family=coordinate_family.context(db,card['card_id'])
    if family:card['official_coordinate_family']=family
    evidence = card_metadata.context(db, card['card_id'])
    if evidence:
        card['official_metadata'] = evidence
        if evidence['status']=='official_coordinate_metadata_supported' and evidence['official']['rarity']:
            card['source_rarity'] = card['rarity']
            card['rarity'] = evidence['official']['rarity']
    from . import provider_card_metadata
    provider = provider_card_metadata.context(db, card['card_id'])
    if provider:
        card['provider_metadata'] = provider
        if card['rarity'] is None and provider['provider']['rarity'] is not None:
            card['source_rarity'] = None
            card['rarity'] = provider['provider']['rarity']
    from . import pinned_publisher_metadata
    pinned = pinned_publisher_metadata.context(db, card['card_id'])
    if pinned:
        card['pinned_publisher_metadata'] = pinned
        projection = pinned['publisher']
        if projection['rarity_status']=='exact_source_code_projected':
            if card['rarity'] != pinned['identity']['rarity']:
                raise ValueError('publisher rarity projection cannot replace another authority')
            card['source_rarity'] = card['rarity']
            card['rarity'] = projection['rarity_label']
    from . import official_anchored_details
    supplemental = official_anchored_details.context(db,card['card_id'])
    if supplemental: card['official_anchored_details'] = supplemental
    from . import source_family_advisory
    source_family=source_family_advisory.context(db,card['card_id'])
    if source_family is not None:card['source_family_advisory']=source_family
    from . import catalog_media,variant_dimension_hold
    hold=variant_dimension_hold.context(db,card['card_id'])
    if hold:card['variant_dimension_hold']=hold
    card['media_availability']=catalog_media.availability(db,card['card_id'])
    from . import quality_warnings
    title_warning=quality_warnings.context(db,card['card_id'])
    if title_warning:card['title_review']=title_warning
    return card


def catalog_card_internal(db: sqlite3.Connection, cid: str) -> dict[str, Any]:
    from . import source_image_facts,catalog_source_images
    row = db.execute("""SELECT c.*,e.official_printing_type FROM card c
                      LEFT JOIN card_identity_exception e ON e.card_id=c.card_id
                      WHERE c.card_id=?""", (cid,)).fetchone()
    if not row:
        raise ValueError("unknown card")
    units = [dict(unit) for unit in db.execute(
        """SELECT * FROM priceable_unit WHERE card_id=?
        ORDER BY grade_company, grade_value, condition_bucket""", (cid,)
    )]
    siblings = [dict(card) for card in db.execute(
        """SELECT card_id, variant FROM card WHERE language=? AND set_code=?
        AND collector_number=? ORDER BY variant""",
        (row["language"], row["set_code"], row["collector_number"]),
    )]
    references = []
    for reference in db.execute(
        """SELECT * FROM effective_card_reference WHERE set_code=? AND collector_number=?
        ORDER BY source, native_id LIMIT 20""",
        (row["set_code"] if row["language"] == "ja" else "", row["collector_number"]),
    ):
        item = dict(reference)
        item["attributes"] = json.loads(item.pop("attributes_json"))
        references.append(item)
    facets = [dict(facet) for facet in db.execute(
        """SELECT facet_type, value, provenance, rights_reference FROM discovery_card_facet
        WHERE card_id=? ORDER BY facet_type, value""", (cid,)
    )]
    exception = db.execute("SELECT * FROM card_identity_exception WHERE card_id=?", (cid,)).fetchone()
    rarity_correction = db.execute(
        "SELECT * FROM card_rarity_correction WHERE card_id=?", (cid,)).fetchone()
    return {"card": _with_metadata(db, _catalog_card_dict(row)),
            "number_context": number_graph.card_number_context(db, cid),
            "source_image_facts": source_image_facts.context(db, cid),
            "catalog_source_image": catalog_source_images.context(db, cid),
            "primary_image": catalog_source_images.primary_image(db, cid),
            "identity_exception": dict(exception) if exception else None,
            "rarity_correction": dict(rarity_correction) if rarity_correction else None,
            "variants_at_number": siblings,
            "set": ({**dict(set_row),
                     "name_ja": set_row["name"] if row["language"] == "ja" else None,
                     "release_date_ja": set_row["release_date"] if row["language"] == "ja" else None}
                    if (set_row := db.execute(
                "SELECT * FROM catalog_set_localized WHERE language=? AND set_code=?",
                (row["language"], row["set_code"])
            ).fetchone()) else None),
            "reference_records": references,
            "discovery_facets": facets,
            "observed_priceable_units": units,
            "scope": "internal metadata only; public APIs still enforce display permission"}


def _unit(db: sqlite3.Connection, cid: str, company: str, grade: str, condition: str) -> str:
    from . import variant_dimension_hold
    if variant_dimension_hold.held(db,cid):raise ValueError('card has an unresolved variant-dimension hold')
    unit_id = "|".join((cid, company, grade, condition))
    db.execute("INSERT OR IGNORE INTO priceable_unit VALUES (?, ?, ?, ?, ?)",
               (unit_id, cid, company, grade, condition))
    return unit_id


def resolve(db: sqlite3.Connection, row: dict[str, Any]) -> tuple[str | None, str]:
    source = row.get("source")
    policy = db.execute("SELECT photo_resolution_required FROM source_policy WHERE source=?",
                        (source,)).fetchone() if source else None
    if (source == "ebay_us" or (policy and policy["photo_resolution_required"])
            or row.get("resolution_gate") == "photo_required"):
        return None, "unresolved"
    title = unicodedata.normalize("NFKC", str(row["title"]))
    if row.get("card_id"):
        cid = str(row["card_id"])
        method = "explicit"
    else:
        if BUNDLE_RE.search(title):
            return None, "unresolved"
        title_languages = {language for language, pattern in LANGUAGE_RE.items()
                           if pattern.search(title)}
        requested_language = str(row["language"]).lower() if row.get("language") else None
        if len(title_languages) > 1 or (requested_language and title_languages
                                        and requested_language not in title_languages):
            return None, "unresolved"
        requested_language = requested_language or next(iter(title_languages), None)
        numbers = {normalize_collector_number(number) for number in NUMBER_RE.findall(title)}
        if len(numbers) != 1:
            return None, "unresolved"
        set_codes = [value[0] for value in db.execute("SELECT DISTINCT set_code FROM card")]
        mentioned_sets = {code for code in set_codes if re.search(
            rf"(?<![A-Za-z0-9]){re.escape(code)}(?![A-Za-z0-9])", title, re.I)}
        for alias in db.execute("SELECT language,set_code,alias,alias_kind FROM catalog_vocabulary"):
            if requested_language and alias["language"] != requested_language:
                continue
            token = unicodedata.normalize("NFKC", alias["alias"])
            matched = (bool(re.search(r"(?<![A-Za-z0-9])" + re.escape(token) + r"(?![A-Za-z0-9])", title,re.I))
                       if alias["alias_kind"] == "printed_code" else token.casefold() in title.casefold())
            if matched:
                mentioned_sets.add(alias["set_code"])
        # Marketplace "MA" can mean the artwork rarity. The printed set name
        # is stronger evidence for M2a than that short token.
        if ("MEGAドリーム" in title.upper() or "メガドリーム" in title) and "M2A" in set_codes:
            mentioned_sets = {"M2A"}
        elif "M2A" in mentioned_sets:
            mentioned_sets.discard("MA")
        if len(mentioned_sets) > 1:
            return None, "unresolved"
        if not mentioned_sets:
            return None, "unresolved"
        number_marks = ",".join("?" for _ in numbers)
        set_marks = ",".join("?" for _ in mentioned_sets)
        choices = db.execute(
            f"""SELECT card_id, language, variant, name FROM card
                WHERE set_code IN ({set_marks}) AND collector_number IN ({number_marks})
                AND match_eligible=1 AND (? IS NULL OR language=?)""",
            (*sorted(mentioned_sets), *sorted(numbers), requested_language, requested_language),
        ).fetchall()
        if not choices or len({choice["language"] for choice in choices}) != 1:
            return None, "unresolved"
        if len({choice["card_id"].rsplit(":", 1)[0] for choice in choices}) != 1:
            return None, "unresolved"
        lower = title.lower()
        first_edition = bool(FIRST_EDITION_RE.search(title))
        unlimited = bool(UNLIMITED_RE.search(title))
        shadowless = bool(SHADOWLESS_RE.search(title))
        if sum((first_edition, unlimited, shadowless)) > 1:
            return None, "unresolved"
        if row.get("variant"):
            variant = str(row["variant"]).lower()
        elif "マスターボール" in title or "masterball" in lower or "master ball" in lower:
            variant = "reverse_masterball"
        elif "モンスターボール" in title or "pokeball" in lower or "poke ball" in lower:
            variant = "reverse_pokeball"
        elif "ミラー" in title or "reverse" in lower:
            reverse = [choice["variant"] for choice in choices
                       if choice["variant"].startswith("reverse")]
            variant = reverse[0] if len(reverse) == 1 else None
        elif ("ノンホロ" in title or "non-holo" in lower or "non holo" in lower):
            variant = "normal"
        elif "ホロ" in title or "holo" in lower:
            variant = "holo"
        elif len(choices) == 1:
            variant = choices[0]["variant"]
        else:
            variant = None
        family = [choice for choice in choices if variant and (
            choice["variant"] == variant or choice["variant"].startswith(variant + "_"))]
        if first_edition:
            selected = [choice for choice in family if "_1st_edition" in choice["variant"]]
        elif unlimited:
            selected = [choice for choice in family if "_unlimited" in choice["variant"]]
        elif shadowless:
            selected = [choice for choice in family if "shadowless" in choice["variant"]]
        elif row.get("variant"):
            selected = [choice for choice in choices if choice["variant"] == variant]
        elif any(any(mark in choice["variant"] for mark in
                     ("_1st_edition", "_unlimited", "shadowless")) for choice in family):
            # A plain "holo" title cannot distinguish vintage editions.
            selected = []
        else:
            selected = [choice for choice in choices if choice["variant"] == variant]
        if len(selected) != 1:
            return None, "unresolved"
        if _compact_identity_text(selected[0]["name"]) not in _compact_identity_text(title):
            return None, "unresolved"
        cid = selected[0]["card_id"]
        method = "exact"
    if not db.execute("SELECT 1 FROM card WHERE card_id=? AND match_eligible=1", (cid,)).fetchone():
        return None, "unresolved"
    grade_mentions = list(GRADE_RE.finditer(title))
    if GRADE_UNSAFE_RE.search(title) or len(grade_mentions) > 1:
        return None, "unresolved"
    grade_match = grade_mentions[0] if grade_mentions else None
    if grade_match and not SLAB_EVIDENCE_RE.search(title):
        return None, "unresolved"
    company = grade_match.group(1).upper() if grade_match else "RAW"
    grade = grade_match.group(2) if grade_match else "raw"
    condition = str(row.get("condition_bucket") or ("graded" if grade_match else "unknown")).lower()
    if company == "RAW" and condition == "graded":
        raise ValueError("raw listing cannot have graded condition")
    return _unit(db, cid, company, grade, condition), method


def import_observations(db: sqlite3.Connection, rows: Iterable[dict[str, Any]], *,
                        commit: bool = True) -> dict[str, int]:
    counts = {"imported": 0, "unresolved": 0}
    for row in rows:
        _required(row, "source", "native_id", "title", "url", "observed_at", "status", "currency", "evidence_ref")
        _policy(db, row["source"])
        observed_at = parse_time(row["observed_at"]).isoformat()
        if row["status"] not in STATUSES:
            raise ValueError(f"invalid status: {row['status']}")
        poll_reason = row.get("poll_reason", "discovery")
        if poll_reason not in {"discovery", "tracking", "panel", "auction_end"}:
            raise ValueError(f"invalid poll reason: {poll_reason}")
        price = row.get("price_minor")
        if price is not None and (type(price) is not int or not 0 <= price < 2**63):
            raise ValueError("price must be nonnegative integer minor currency units")
        unit_id, method = resolve(db, row)
        existing = db.execute("SELECT unit_id, resolution_method FROM listing WHERE source=? AND native_id=?",
                              (row["source"], row["native_id"])).fetchone()
        if existing and existing['unit_id']:
            _reject_held_unit(db,existing['unit_id'])
        if existing and existing["resolution_method"] == "human":
            unit_id, method = existing["unit_id"], "human"
        if existing and existing["unit_id"] and unit_id and existing["unit_id"] != unit_id:
            raise ValueError(f"listing {row['source']}:{row['native_id']} changed priceable unit; review required")
        db.execute(
            """INSERT INTO listing VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(source, native_id) DO UPDATE SET
              title=excluded.title, url=excluded.url, seller_native_id=excluded.seller_native_id,
              unit_id=COALESCE(excluded.unit_id, listing.unit_id),
              resolution_method=CASE WHEN excluded.unit_id IS NULL THEN listing.resolution_method ELSE excluded.resolution_method END,
              last_seen=CASE WHEN excluded.last_seen > listing.last_seen THEN excluded.last_seen ELSE listing.last_seen END,
              current_status=CASE WHEN excluded.last_seen >= listing.last_seen THEN excluded.current_status ELSE listing.current_status END,
              current_price_minor=CASE WHEN excluded.last_seen >= listing.last_seen THEN excluded.current_price_minor ELSE listing.current_price_minor END""",
            (row["source"], row["native_id"], row["title"], row["url"], row.get("seller_native_id"),
             unit_id, method, observed_at, observed_at, row["status"],
             int(price) if price is not None else None, row["currency"]),
        )
        db.execute("""INSERT OR IGNORE INTO observation
                   (source, native_id, observed_at, title, url, seller_native_id,
                    status, price_minor, currency, evidence_ref, poll_reason,
                    native_created, native_updated)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                   (row["source"], row["native_id"], observed_at, row["title"], row["url"],
                    row.get("seller_native_id"), row["status"], int(price) if price is not None else None,
                    row["currency"], row["evidence_ref"], poll_reason,
                    str(row["native_created"]) if row.get("native_created") is not None else None,
                    str(row["native_updated"]) if row.get("native_updated") is not None else None))
        if not existing or (existing["unit_id"] is None and unit_id is not None):
            db.execute("""INSERT INTO resolution_record
                (source, native_id, unit_id, method, rule_version, resolved_at)
                VALUES (?, ?, ?, ?, ?, ?)""",
                (row["source"], row["native_id"], unit_id, method, "deterministic-v1", observed_at))
        counts["imported"] += 1
        counts["unresolved"] += unit_id is None
    if commit:
        db.commit()
    return counts


def archive_raw_item(db: sqlite3.Connection, row: dict[str, Any], raw_item: dict[str, Any],
                     endpoint: str) -> None:
    """Keep the exact item payload until its source's retention limit expires."""
    _policy(db, row["source"])
    payload = json.dumps(raw_item, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    digest = hashlib.sha256(payload.encode("utf-8")).hexdigest()
    if row["evidence_ref"] != f"mercari-gateway:sha256:{digest}":
        raise ValueError("raw item does not match observation evidence hash")
    db.execute(
        """INSERT OR IGNORE INTO raw_item_blob
           (source, native_id, observed_at, endpoint, sha256, payload_json)
           VALUES (?, ?, ?, ?, ?, ?)""",
        (row["source"], row["native_id"], row["observed_at"], endpoint, digest, payload),
    )


def override_resolution(db: sqlite3.Connection, source: str, native_id: str, unit_id: str,
                        reviewer: str, reason: str) -> None:
    _required({"reviewer": reviewer, "reason": reason}, "reviewer", "reason")
    policy = _policy(db, source)
    if policy["photo_resolution_required"]:
        raise ValueError("photo-gated source requires snapshot-bound visual approval")
    if not db.execute("SELECT 1 FROM listing WHERE source=? AND native_id=?", (source, native_id)).fetchone():
        raise ValueError("unknown listing")
    if not db.execute("SELECT 1 FROM priceable_unit WHERE unit_id=?", (unit_id,)).fetchone():
        raise ValueError("unknown priceable unit")
    _reject_held_unit(db,unit_id)
    db.execute("UPDATE listing SET unit_id=?, resolution_method='human' WHERE source=? AND native_id=?",
               (unit_id, source, native_id))
    db.execute("""INSERT INTO resolution_record
        (source, native_id, unit_id, method, rule_version, resolved_at, reviewer, reason)
        VALUES (?, ?, ?, 'human', 'manual-v1', ?, ?, ?)""",
        (source, native_id, unit_id, utcnow(), reviewer, reason))
    db.commit()


def import_quotes(db: sqlite3.Connection, rows: Iterable[dict[str, Any]]) -> int:
    count = 0
    with db:
        for row in rows:
            _required(row, "source", "native_id", "destination", "currency", "components", "quoted_at", "expires_at", "evidence_ref")
            _policy(db, row["source"])
            _reject_held_listing(db,row['source'],row['native_id'])
            quoted_at = parse_time(row["quoted_at"]).isoformat()
            expires_at = parse_time(row["expires_at"]).isoformat()
            if expires_at <= quoted_at:
                raise ValueError("quote expires before it was issued")
            components = row["components"]
            if not isinstance(components, dict) or set(components) != COMPONENTS:
                raise ValueError("quote requires every landed-cost component; use explicit zero when not applicable")
            if any(type(value) is not int or value < 0 for value in components.values()):
                raise ValueError("quote components must be nonnegative minor currency units")
            total = sum(components.values())
            values = (row["source"], row["native_id"], row["destination"], row["currency"],
                      json.dumps(components, sort_keys=True), total, quoted_at, expires_at,
                      row["evidence_ref"], json.dumps(row.get("assumptions", {}), sort_keys=True))
            existing = db.execute(
                """SELECT source,native_id,destination,currency,components_json,total_minor,
                quoted_at,expires_at,evidence_ref,assumptions_json FROM landed_quote
                WHERE source=? AND native_id=? AND destination=? AND quoted_at=?""",
                (row["source"], row["native_id"], row["destination"], quoted_at)).fetchone()
            if existing:
                if tuple(existing) != values:
                    raise ValueError("quote evidence changed at the same quoted_at timestamp")
                continue
            db.execute("INSERT INTO landed_quote VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", values)
            count += 1
    return count


def import_verified_sales(db: sqlite3.Connection, rows: Iterable[dict[str, Any]]) -> int:
    count = 0
    for row in rows:
        _required(row, "source", "native_id", "settled_at", "paid_minor", "currency", "evidence_ref")
        _policy(db, row["source"])
        settled_at = parse_time(row["settled_at"]).isoformat()
        _reject_held_listing(db,row['source'],row['native_id'])
        if type(row["paid_minor"]) is not int or not 0 <= row["paid_minor"] < 2**63:
            raise ValueError("paid amount must be nonnegative integer minor currency units")
        db.execute("INSERT OR IGNORE INTO verified_sale VALUES (?, ?, ?, ?, ?, ?)",
                   (row["source"], row["native_id"], settled_at, int(row["paid_minor"]),
                    row["currency"], row["evidence_ref"]))
        count += 1
    db.commit()
    return count


def discover(db: sqlite3.Connection, query: str, limit: int = 20) -> list[dict[str, Any]]:
    terms = [term for term in query.lower().split() if term]
    rows = db.execute("SELECT * FROM card WHERE display_allowed=1 ORDER BY set_code, collector_number").fetchall()
    matches = []
    for row in rows:
        text = f"{row['name']} {row['set_code']} {row['collector_number']} {row['language']} {row['variant']}".lower()
        if all(term in text for term in terms):
            matches.append(dict(row))
        if len(matches) >= limit:
            break
    return matches


def discover_intent(db: sqlite3.Connection, query: str, limit: int = 20) -> dict[str, Any]:
    """Conservative structured discovery. An LLM can later produce the same constraints."""
    grade = GRADE_RE.search(query)
    numbered = CARD_RE.search(query)
    language = None
    lower = query.lower()
    if re.search(r"\b(jp|japanese)\b|日版|日文", lower):
        language = "ja"
    elif re.search(r"\b(en|english)\b|英版|英文", lower):
        language = "en"
    if numbered:
        rows = db.execute(
            """SELECT * FROM card WHERE display_allowed=1 AND set_code=? AND collector_number=?
            AND (? IS NULL OR language=?) ORDER BY language, variant LIMIT ?""",
            (numbered.group(1).upper(), normalize_collector_number(numbered.group(2)), language, language, limit),
        ).fetchall()
        reason = "exact set code and collector number"
    else:
        cleaned = GRADE_RE.sub(" ", query)
        cleaned = re.sub(r"\b(jp|japanese|en|english)\b|日版|日文|英版|英文", " ", cleaned, flags=re.I)
        terms = [part for part in cleaned.lower().split() if part]
        rows = [row for row in db.execute("SELECT * FROM card WHERE display_allowed=1 ORDER BY set_code, collector_number")
                if (not language or row["language"] == language)
                and all(term in f"{row['name']} {row['set_code']} {row['collector_number']}".lower()
                        for term in terms)][:limit]
        reason = "name and metadata tokens"
    candidates = []
    for row in rows:
        units = units_for_card(db, row["card_id"])
        if grade:
            units = [unit for unit in units if unit["grade_company"] == grade.group(1).upper()
                     and unit["grade_value"] == grade.group(2)]
        candidates.append({"card": dict(row), "matching_units": units, "match_reason": reason})
    return {"query": query, "constraints": {"language": language,
            "set_code": numbered.group(1).upper() if numbered else None,
            "collector_number": numbered.group(2) if numbered else None,
            "grade_company": grade.group(1).upper() if grade else None,
            "grade_value": grade.group(2) if grade else None},
            "candidates": candidates, "abstained": not bool(candidates)}


def _displayable(db: sqlite3.Connection, source: str) -> bool:
    try:
        _policy(db, source, display=True)
        return True
    except ValueError:
        return False


def _reject_held_unit(db,unit_id):
    from . import variant_dimension_hold
    unit=db.execute('SELECT card_id FROM priceable_unit WHERE unit_id=?',(unit_id,)).fetchone()
    if unit and variant_dimension_hold.held(db,unit['card_id']):raise ValueError('card has an unresolved variant-dimension hold')


def _reject_held_listing(db,source,native_id):
    listing=db.execute('SELECT unit_id FROM listing WHERE source=? AND native_id=?',(source,native_id)).fetchone()
    if listing and listing['unit_id']:_reject_held_unit(db,listing['unit_id'])


def _require_card_display(db: sqlite3.Connection, cid: str) -> None:
    from . import variant_dimension_hold
    if variant_dimension_hold.held(db,cid):
        raise ValueError('card has an unresolved variant-dimension hold')
    card = db.execute("SELECT display_allowed FROM card WHERE card_id=?", (cid,)).fetchone()
    if not card:
        raise ValueError("unknown card")
    if not card["display_allowed"]:
        raise ValueError("catalog source is not approved for display")


def units_for_card(db: sqlite3.Connection, card: str) -> list[dict[str, Any]]:
    _require_card_display(db, card)
    return [dict(row) for row in db.execute(
        "SELECT * FROM priceable_unit WHERE card_id=? ORDER BY grade_company, grade_value, condition_bucket",
        (card,),
    ).fetchall()]


def offers(db: sqlite3.Connection, card: str, destination: str | None = None,
           now: str | None = None, unit_id: str | None = None,
           source_filter: str | None = None) -> list[dict[str, Any]]:
    _require_card_display(db, card)
    now = parse_time(now or utcnow()).isoformat()
    rows = db.execute(
        """SELECT l.*, u.grade_company, u.grade_value, u.condition_bucket
        FROM listing l JOIN priceable_unit u ON u.unit_id=l.unit_id
        WHERE u.card_id=? AND (? IS NULL OR l.unit_id=?)
          AND (? IS NULL OR l.source=?)
        ORDER BY l.last_seen DESC""", (card, unit_id, unit_id, source_filter, source_filter)
    ).fetchall()
    result = []
    for row in rows:
        if not _displayable(db, row["source"]):
            continue
        snapshot = db.execute(
            """SELECT title, url, seller_native_id, status, price_minor, currency, observed_at FROM observation
            WHERE source=? AND native_id=? AND observed_at<=?
            ORDER BY observed_at DESC LIMIT 1""",
            (row["source"], row["native_id"], now),
        ).fetchone()
        if not snapshot or snapshot["status"] != "on_sale":
            continue
        policy = _policy(db, row["source"], display=True)
        if policy["photo_resolution_required"] and not _visual_approval(
                db, row["source"], row["native_id"], snapshot["observed_at"],
                row["unit_id"], now):
            continue
        if parse_time(snapshot["observed_at"]) < parse_time(now) - timedelta(hours=policy["listing_ttl_hours"]):
            continue
        item = dict(row)
        item["title"] = snapshot["title"]
        item["url"] = snapshot["url"]
        item["seller_native_id"] = snapshot["seller_native_id"]
        item["current_status"] = snapshot["status"]
        item["current_price_minor"] = snapshot["price_minor"]
        item["currency"] = snapshot["currency"]
        item["last_seen"] = snapshot["observed_at"]
        item["quote"] = None
        if destination:
            quote = db.execute(
                """SELECT * FROM landed_quote WHERE source=? AND native_id=? AND destination=?
                AND expires_at>? AND quoted_at<=? AND quoted_at>=?
                ORDER BY quoted_at DESC LIMIT 1""",
                (row["source"], row["native_id"], destination, now, now, snapshot["observed_at"]),
            ).fetchone()
            if quote:
                item["quote"] = dict(quote)
                item["quote"]["components"] = json.loads(item["quote"].pop("components_json"))
                item["quote"]["assumptions"] = json.loads(item["quote"].pop("assumptions_json"))
                if (item["quote"]["assumptions"].get("provider") == "buyship_partner_v1"
                        and (not policy["partner_handoff_allowed"]
                             or not policy["partner_quote_store_allowed"])):
                    item["quote"] = None
        result.append(item)
    sources = {item["source"] for item in result}
    if len(sources) > 1 and any(not _policy(db, source)["cross_source_use_allowed"] for source in sources):
        raise ValueError("cross-source offer display or comparison lacks permission")
    return result


def _visual_approval(db: sqlite3.Connection, source: str, native_id: str,
                     observed_at: str, unit_id: str, as_of: str | None = None) -> bool:
    row = db.execute("""SELECT approved_at FROM visual_resolution_approval
        WHERE source=? AND native_id=? AND observed_at=? AND unit_id=?""",
        (source, native_id, observed_at, unit_id)).fetchone()
    return bool(row and (as_of is None or parse_time(row["approved_at"]) <= parse_time(as_of)))


def seller_overlap(db: sqlite3.Connection, source: str, unit_ids: list[str],
                   now: str | None = None) -> dict[str, Any]:
    policy = _policy(db, source, display=True)
    if not policy["seller_analytics_allowed"]:
        raise ValueError("seller analytics lacks permission")
    if not unit_ids:
        raise ValueError("at least one priceable unit is required")
    for unit_id in set(unit_ids):
        unit = db.execute("SELECT card_id FROM priceable_unit WHERE unit_id=?", (unit_id,)).fetchone()
        if not unit:
            raise ValueError("unknown priceable unit")
        _require_card_display(db, unit["card_id"])
    instant = parse_time(now or utcnow())
    placeholders = ",".join("?" for _ in unit_ids)
    rows = db.execute(
        f"""SELECT seller_native_id, unit_id, native_id FROM listing
        WHERE source=? AND seller_native_id IS NOT NULL
        AND unit_id IN ({placeholders})""", (source, *unit_ids)
    ).fetchall()
    sellers: dict[str, set[str]] = {}
    for row in rows:
        snapshot = db.execute(
            """SELECT status, observed_at FROM observation WHERE source=? AND native_id=?
            AND observed_at<=? ORDER BY observed_at DESC LIMIT 1""",
            (source, row["native_id"], instant.isoformat()),
        ).fetchone()
        if (snapshot and snapshot["status"] == "on_sale"
                and parse_time(snapshot["observed_at"]) >= instant - timedelta(hours=policy["listing_ttl_hours"])
                and (not policy["photo_resolution_required"] or _visual_approval(
                    db, source, row["native_id"], snapshot["observed_at"], row["unit_id"],
                    instant.isoformat()))):
            sellers.setdefault(row["seller_native_id"], set()).add(row["unit_id"])
    ranking = [{"seller_native_id": seller, "matched_units": sorted(units),
                "coverage": len(units) / len(set(unit_ids))}
               for seller, units in sellers.items()]
    ranking.sort(key=lambda item: (-item["coverage"], item["seller_native_id"]))
    return {"source": source, "requested_units": unit_ids, "sellers": ranking,
            "meaning": "inventory overlap only; not a trust or fulfilment score"}


def recommend(db: sqlite3.Connection, unit_id: str, destination: str, now: str | None = None) -> dict[str, Any]:
    unit = db.execute("SELECT * FROM priceable_unit WHERE unit_id=?", (unit_id,)).fetchone()
    if not unit:
        raise ValueError("unknown priceable unit")
    _require_card_display(db, unit["card_id"])
    active = offers(db, unit["card_id"], destination, now, unit_id)
    quoted = [item for item in active if quote_matches_current_offer(item)]
    currencies = {item["quote"]["currency"] for item in quoted}
    if len(currencies) > 1:
        return {"unit_id": unit_id, "destination": destination, "recommendation": None,
                "recommendation_type": "none",
                "reason": "quotes have different destination currencies", "offers": active}
    quoted.sort(key=lambda item: (item["quote"]["total_minor"], item["last_seen"]))
    return {"unit_id": unit_id, "destination": destination,
            "recommendation": quoted[0] if quoted else None,
            "recommendation_type": "price_only" if quoted else "none",
            "reason": "lowest current complete landed quote" if quoted else "no current landed quote",
            "offers": active}


def quote_matches_current_offer(offer: dict[str, Any]) -> bool:
    quote = offer.get("quote")
    if not quote:
        return False
    assumptions = quote["assumptions"]
    if assumptions.get("provider") == "buyship_partner_v1":
        return (assumptions.get("unit_id") == offer["unit_id"]
                and assumptions.get("source_url") == offer["url"]
                and assumptions.get("source_observed_at") == offer["last_seen"]
                and assumptions.get("source_price_minor") == offer["current_price_minor"]
                and (assumptions.get("source_currency") == offer["currency"]
                     or (offer["current_price_minor"] is None
                         and assumptions.get("source_currency") is None))
                and all(isinstance(assumptions.get(key), str) and assumptions[key].strip()
                        for key in ("quote_id", "reference_id", "variant_key")))
    if offer.get("current_price_minor") is None:
        return False
    return (type(assumptions.get("source_price_minor")) is int
            and assumptions["source_price_minor"] == offer["current_price_minor"]
            and assumptions.get("source_currency") == offer["currency"]
            and all(isinstance(assumptions.get(key), str) and assumptions[key].strip()
                    for key in ("fx_rate_ref", "fee_schedule_ref", "tax_basis")))


def index_for_unit(db: sqlite3.Connection, unit_id: str, date: str,
                   as_of: str | None = None) -> dict[str, Any]:
    unit = db.execute("SELECT card_id FROM priceable_unit WHERE unit_id=?", (unit_id,)).fetchone()
    if not unit:
        raise ValueError("unknown priceable unit")
    _require_card_display(db, unit["card_id"])
    start = datetime.fromisoformat(date).replace(tzinfo=timezone.utc)
    end = start + timedelta(days=1)
    knowledge_cutoff = parse_time(as_of or utcnow())
    snapshot_cutoff = min(end, knowledge_cutoff)
    by_currency: dict[str, list[int]] = {}
    transition_prices: dict[str, list[int]] = {}
    actual: dict[str, list[int]] = {}
    listing_ids = db.execute("""SELECT DISTINCT source, native_id FROM resolution_record
        WHERE unit_id=? AND resolved_at<=?""", (unit_id, knowledge_cutoff.isoformat())).fetchall()
    contributing_sources: set[str] = set()
    for listing in listing_ids:
        resolution = db.execute("""SELECT unit_id FROM resolution_record
            WHERE source=? AND native_id=? AND resolved_at<=?
            ORDER BY resolved_at DESC, id DESC LIMIT 1""",
            (listing["source"], listing["native_id"], knowledge_cutoff.isoformat())).fetchone()
        if not resolution or resolution["unit_id"] != unit_id:
            continue
        if not _displayable(db, listing["source"]):
            continue
        policy = _policy(db, listing["source"], display=True)
        if not policy["price_statistics_allowed"]:
            continue
        history = db.execute("""SELECT * FROM observation
            WHERE source=? AND native_id=? AND observed_at<=?
            ORDER BY observed_at""", (listing["source"], listing["native_id"],
                                       knowledge_cutoff.isoformat())).fetchall()
        eligible = [row for row in history if parse_time(row["observed_at"]) < end]
        if eligible:
            latest = eligible[-1]
            if (latest["status"] == "on_sale" and latest["price_minor"] is not None
                    and parse_time(latest["observed_at"]) >= snapshot_cutoff - timedelta(hours=policy["listing_ttl_hours"])
                    and (not policy["photo_resolution_required"] or _visual_approval(
                        db, listing["source"], listing["native_id"], latest["observed_at"],
                        unit_id, knowledge_cutoff.isoformat()))):
                by_currency.setdefault(latest["currency"], []).append(latest["price_minor"])
                contributing_sources.add(listing["source"])
        for offset, (prev, current) in enumerate(zip(history, history[1:])):
            if prev["status"] == "on_sale" and current["status"] in ("trading", "sold_out"):
                timestamp = parse_time(current["observed_at"])
                reverted = any(later["status"] == "on_sale" for later in history[offset + 2:])
                if (start <= timestamp < end and prev["price_minor"] is not None and not reverted
                        and (not policy["photo_resolution_required"] or _visual_approval(
                            db, listing["source"], listing["native_id"], prev["observed_at"],
                            unit_id, knowledge_cutoff.isoformat()))):
                    transition_prices.setdefault(prev["currency"], []).append(prev["price_minor"])
                    contributing_sources.add(listing["source"])
        sales = db.execute(
            """SELECT paid_minor, currency, settled_at FROM verified_sale
            WHERE source=? AND native_id=? AND settled_at>=? AND settled_at<?
            AND settled_at<=?""",
            (listing["source"], listing["native_id"], start.isoformat(), end.isoformat(),
             knowledge_cutoff.isoformat()),
        ).fetchall()
        for row in sales:
            if policy["photo_resolution_required"]:
                last_on_sale = db.execute("""SELECT observed_at FROM observation
                    WHERE source=? AND native_id=? AND status='on_sale'
                    AND observed_at<=? ORDER BY observed_at DESC LIMIT 1""",
                    (listing["source"], listing["native_id"], row["settled_at"])).fetchone()
                if not last_on_sale or not _visual_approval(
                        db, listing["source"], listing["native_id"],
                        last_on_sale["observed_at"], unit_id,
                        knowledge_cutoff.isoformat()):
                    continue
            actual.setdefault(row["currency"], []).append(row["paid_minor"])
            contributing_sources.add(listing["source"])
    if len(contributing_sources) > 1 and any(
            not _policy(db, source)["cross_source_use_allowed"]
            for source in contributing_sources):
        raise ValueError("cross-source index lacks permission")
    series = {}
    for name, groups in (("ask", by_currency), ("last_list_at_transition", transition_prices),
                         ("verified_paid", actual)):
        series[name] = {currency: {"median_minor": median(values), "n": len(values)}
                        for currency, values in groups.items()}
    return {"unit_id": unit_id, "date": date, "as_of": knowledge_cutoff.isoformat(),
            "series": series,
            "definitions": {"ask": "current active listing prices",
                            "last_list_at_transition": "last observed list price before trading or sold_out; not a paid price",
                            "verified_paid": "payment or settlement evidence supplied by an authorized source"}}


def purge_expired(db: sqlite3.Connection, now: str | None = None) -> dict[str, int]:
    instant = parse_time(now or utcnow())
    removed = {"observation": 0, "raw_item_blob": 0, "verified_sale": 0, "landed_quote": 0,
               "offer_visual_review": 0, "offer_media_snapshot": 0,
               "visual_resolution_approval": 0,
               "resolution_record": 0, "listing": 0}
    for policy in db.execute("SELECT * FROM source_policy").fetchall():
        cutoff = (instant - timedelta(days=policy["retention_days"])).isoformat()
        for table in ("visual_resolution_approval", "offer_visual_review", "offer_media_snapshot"):
            cursor = db.execute(f"DELETE FROM {table} WHERE source=? AND observed_at<?",
                                (policy["source"], cutoff))
            removed[table] += cursor.rowcount
        for table, column in (("observation", "observed_at"), ("raw_item_blob", "observed_at"),
                              ("verified_sale", "settled_at"),
                              ("landed_quote", "quoted_at")):
            cursor = db.execute(f"DELETE FROM {table} WHERE source=? AND {column}<?", (policy["source"], cutoff))
            removed[table] += cursor.rowcount
        eligible = """l.source=? AND l.last_seen<?
            AND NOT EXISTS (SELECT 1 FROM observation o
                            WHERE o.source=l.source AND o.native_id=l.native_id)
            AND NOT EXISTS (SELECT 1 FROM landed_quote q
                            WHERE q.source=l.source AND q.native_id=l.native_id)
            AND NOT EXISTS (SELECT 1 FROM verified_sale s
                            WHERE s.source=l.source AND s.native_id=l.native_id)"""
        cursor = db.execute(
            f"""DELETE FROM resolution_record WHERE source=? AND native_id IN
                (SELECT l.native_id FROM listing l WHERE {eligible})""",
            (policy["source"], policy["source"], cutoff),
        )
        removed["resolution_record"] += cursor.rowcount
        cursor = db.execute(
            f"""DELETE FROM listing WHERE source=? AND last_seen<?
                AND NOT EXISTS (SELECT 1 FROM observation o
                                WHERE o.source=listing.source AND o.native_id=listing.native_id)
                AND NOT EXISTS (SELECT 1 FROM landed_quote q
                                WHERE q.source=listing.source AND q.native_id=listing.native_id)
                AND NOT EXISTS (SELECT 1 FROM verified_sale s
                                WHERE s.source=listing.source AND s.native_id=listing.native_id)""",
            (policy["source"], cutoff),
        )
        removed["listing"] += cursor.rowcount
    db.commit()
    return removed
