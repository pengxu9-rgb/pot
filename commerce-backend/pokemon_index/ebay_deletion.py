"""Offline, explicitly initialized SQLite account-deletion adapter.

This module does not discover a database, read credentials, expose HTTP, or grant
source permission. The caller supplies an already approved connection, resource
label and in-memory HMAC key. An uninitialized database is NOT protected. This
logical adapter is not wired to the notification worker or backup/read gates.
"""
from __future__ import annotations

from contextlib import contextmanager
from contextvars import ContextVar
import hashlib
import hmac
import json
import re
import sqlite3
import unicodedata

SOURCE = "ebay_us"
IDENTITY_SCHEMA = "pot.ebay-account-identities.v2"
SQL_SCHEMA = "pot.ebay-sql-deletion.v1"
PREFIX = "ebay_deletion_"
ADAPTER_TABLES = {PREFIX + value for value in ("config", "lineage", "tombstone", "journal", "capture_member", "capture_manifest")}
HEX = re.compile(r"[0-9a-f]{64}\Z")
FIELDS = ("source", "native_id", "observed_at", "title", "url", "seller_native_id",
          "status", "price_minor", "currency", "evidence_ref", "poll_reason",
          "native_created", "native_updated")
DELETE_ORDER = ("offer_visual_review", "visual_resolution_approval", "offer_media_snapshot",
                "marketplace_observation_quality", "landed_quote", "verified_sale",
                "resolution_record", "raw_item_blob", "ingest_receipt", "observation", "listing")
_ADMISSION = ContextVar("ebay_sql_import_admission", default=None)


class DeletionError(ValueError):
    """A fixed code, never a database row, key or SQLite exception payload."""


def _fail(code):
    raise DeletionError(code)


def _json(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


def _key(value):
    if isinstance(value, str):
        try:
            value = value.encode("utf-8")
        except UnicodeError:
            _fail("sql_deletion_key")
    if not isinstance(value, bytes) or not 32 <= len(value) <= 4096:
        _fail("sql_deletion_key")
    return value


def _mac(key, value):
    try:
        message = value.encode("utf-8")
    except UnicodeError:
        _fail("sql_deletion_identity")
    return hmac.new(_key(key), message, hashlib.sha256).hexdigest()


def identity_key_id(key):
    return _mac(key, "pot.ebay-account-key-binding.v1")


def identity_hash(value, key, kind="userId"):
    if (kind not in {"userId", "username", "eiasToken"} or not isinstance(value, str)
            or not 1 <= len(value) <= 1024 or any(ord(c) < 32 or ord(c) == 127 for c in value)):
        _fail("sql_deletion_identity")
    return _mac(key, "ebay-account-v2\0" + kind + "\0" + value)


def _exists(db, name):
    return db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,)).fetchone() is not None


def enabled(db):
    return _exists(db, PREFIX + "config")


def _resource(value):
    if not isinstance(value, str) or re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:/-]{1,255}", value) is None:
        _fail("sql_deletion_resource")
    return value


def _schema_sha(db):
    names = sorted(set(DELETE_ORDER) | ADAPTER_TABLES | {"marketplace_capture", "feed_job", "feed_budget"})
    definitions = []
    for name in names:
        row = db.execute("SELECT type,sql FROM sqlite_master WHERE name=?", (name,)).fetchone()
        definitions.append([name, tuple(row) if row is not None else None])
    return hashlib.sha256(_json(definitions).encode()).hexdigest()


def _configured(db, key, resource):
    if not enabled(db):
        _fail("sql_deletion_not_initialized")
    rows = db.execute("SELECT schema,key_id,resource,schema_sha,proof FROM ebay_deletion_config").fetchall()
    expected = (SQL_SCHEMA, identity_key_id(key), _resource(resource), _schema_sha(db))
    if (len(rows) != 1 or tuple(rows[0])[:4] != expected
            or rows[0][4] != _proof(key, resource, "config", expected)):
        _fail("sql_deletion_binding")
    if db.execute("PRAGMA foreign_keys").fetchone()[0] != 1:
        _fail("sql_deletion_foreign_keys")
    return identity_key_id(key)


def initialize(db, *, key, resource):
    """Explicit operator setup only. Never auto-certifies existing observations."""
    if db.in_transaction:
        _fail("sql_deletion_active_transaction")
    kid, resource = identity_key_id(key), _resource(resource)
    if db.execute("PRAGMA foreign_keys").fetchone()[0] != 1:
        _fail("sql_deletion_foreign_keys")
    if not all(_exists(db, table) for table in ("listing", "observation", "source_policy")):
        _fail("sql_deletion_base_schema")
    if enabled(db):
        _configured(db, key, resource)
        return
    db.execute("BEGIN IMMEDIATE")
    try:
        statements = (
            "CREATE TABLE ebay_deletion_config (singleton INTEGER PRIMARY KEY CHECK(singleton=1), schema TEXT NOT NULL,key_id TEXT NOT NULL,resource TEXT NOT NULL,schema_sha TEXT NOT NULL,proof TEXT NOT NULL)",
            "CREATE TABLE ebay_deletion_lineage (source TEXT NOT NULL,native_id TEXT NOT NULL,observed_at TEXT NOT NULL,identity_hash TEXT NOT NULL,observation_sha TEXT NOT NULL,proof TEXT NOT NULL,PRIMARY KEY(source,native_id,observed_at))",
            "CREATE TABLE ebay_deletion_tombstone (identity_hash TEXT PRIMARY KEY,key_id TEXT NOT NULL,proof TEXT NOT NULL)",
            "CREATE TABLE ebay_deletion_journal (task_id TEXT PRIMARY KEY,task_sha TEXT NOT NULL,key_id TEXT NOT NULL,status TEXT NOT NULL,counts_json TEXT NOT NULL,proof TEXT NOT NULL)",
            "CREATE TABLE ebay_deletion_capture_member (capture_sha TEXT NOT NULL,source TEXT NOT NULL,native_id TEXT NOT NULL,observed_at TEXT NOT NULL,identity_hash TEXT NOT NULL,observation_sha TEXT NOT NULL,capture_meta_sha TEXT NOT NULL,proof TEXT NOT NULL,PRIMARY KEY(capture_sha,source,native_id,observed_at))",
            "CREATE TABLE ebay_deletion_capture_manifest (capture_sha TEXT PRIMARY KEY,capture_meta_sha TEXT NOT NULL,member_count INTEGER NOT NULL,member_sha TEXT NOT NULL,proof TEXT NOT NULL)",
        )
        for statement in statements:
            db.execute(statement)
        values = (SQL_SCHEMA, kid, resource, _schema_sha(db))
        db.execute("INSERT INTO ebay_deletion_config VALUES (1,?,?,?,?,?)", (*values, _proof(key, resource, "config", values)))
        db.commit()
    except BaseException:
        db.rollback()
        raise


def _observation(row):
    from .core import parse_time
    value = {field: row.get(field) for field in FIELDS}
    value["observed_at"] = parse_time(value["observed_at"]).isoformat()
    value["poll_reason"] = row.get("poll_reason", "discovery")
    for field in ("native_created", "native_updated"):
        if value[field] is not None:
            value[field] = str(value[field])
    return value


def _sha(row):
    return hashlib.sha256(_json(_observation(row)).encode("utf-8")).hexdigest()


def _proof(key, resource, kind, values):
    return _mac(key, SQL_SCHEMA + "\0" + resource + "\0" + kind + "\0" + _json(values))


def _validate_tombstones(db, key, resource):
    rows = db.execute("SELECT identity_hash,key_id,proof FROM ebay_deletion_tombstone LIMIT 10001").fetchall()
    if len(rows) > 10000:
        _fail("sql_deletion_scan_bound")
    result = set()
    for identity, kid, proof in rows:
        if (not isinstance(identity, str) or not HEX.fullmatch(identity) or kid != identity_key_id(key)
                or not hmac.compare_digest(str(proof), _proof(key, resource, "tombstone", [identity, kid]))):
            _fail("sql_deletion_tombstone_corrupt")
        result.add(identity)
    return result


def guard_observation_import(db, row, *, commit=False):
    """Called by the shared importer; initialized eBay writes require admission."""
    source = row.get("source")
    if not isinstance(source, str) or "ebay" not in unicodedata.normalize("NFKC", source).casefold() or not enabled(db):
        return
    if source != SOURCE:
        _fail("sql_deletion_source_unknown")
    admission = _ADMISSION.get()
    if admission is None or admission[0] is not db or admission[1] != _sha(row):
        _fail("sql_deletion_lineage_required")
    if commit:
        _fail("sql_deletion_import_transaction")


@contextmanager
def browse_import(db, row, raw_item, *, key, resource):
    """Admit one already normalized Browse item inside the caller's transaction.

    The identity domain comes only from Browse's explicit seller.username field,
    never from the generic legacy seller_native_id column or title/profile URL.
    """
    _configured(db, key, resource)
    if not db.in_transaction or row.get("source") != SOURCE:
        _fail("sql_deletion_import_transaction")
    seller = raw_item.get("seller") if isinstance(raw_item, dict) else None
    username = seller.get("username") if isinstance(seller, dict) else None
    if (not isinstance(username, str) or not 1 <= len(username) <= 128
            or username != username.strip() or row.get("seller_native_id") != username):
        _fail("sql_deletion_browse_identity_required")
    identity = identity_hash(username, key, "username")
    if identity in _validate_tombstones(db, key, resource):
        _fail("sql_deletion_tombstoned")
    sha = _sha(row)
    triple = (SOURCE, row["native_id"], _observation(row)["observed_at"])
    old = db.execute("SELECT * FROM observation WHERE source=? AND native_id=? AND observed_at=?", triple).fetchone()
    prior = db.execute("SELECT identity_hash,observation_sha,proof FROM ebay_deletion_lineage WHERE source=? AND native_id=? AND observed_at=?", triple).fetchone()
    values = [*triple, identity, sha]
    proof = _proof(key, resource, "lineage", values)
    # A previously unsigned row cannot acquire a proof through capture replay.
    if old is not None and (prior is None or tuple(prior) != (identity, sha, proof) or _sha(dict(old)) != sha):
        _fail("sql_deletion_legacy_lineage")
    token = _ADMISSION.set((db, sha))
    try:
        yield
        if not db.in_transaction:
            _fail("sql_deletion_import_transaction")
        actual = db.execute("SELECT * FROM observation WHERE source=? AND native_id=? AND observed_at=?", triple).fetchone()
        if actual is None or _sha(dict(actual)) != sha:
            _fail("sql_deletion_import_binding")
        db.execute("INSERT OR IGNORE INTO ebay_deletion_lineage VALUES (?,?,?,?,?,?)", (*values, proof))
        stored = db.execute("SELECT identity_hash,observation_sha,proof FROM ebay_deletion_lineage WHERE source=? AND native_id=? AND observed_at=?", triple).fetchone()
        if tuple(stored) != (identity, sha, proof):
            _fail("sql_deletion_lineage_corrupt")
    finally:
        _ADMISSION.reset(token)


def record_capture(db, capture_sha, rows, *, key, resource):
    """Record explicit per-item membership; a shared batch is never whole-deleted."""
    _configured(db, key, resource)
    if not db.in_transaction or not isinstance(capture_sha, str) or not HEX.fullmatch(capture_sha):
        _fail("sql_deletion_import_transaction")
    meta_sha = _capture_sha(db, capture_sha)
    expected_members = []
    for row in rows:
        triple = (SOURCE, row["native_id"], _observation(row)["observed_at"])
        lineage = db.execute("SELECT identity_hash,observation_sha,proof FROM ebay_deletion_lineage WHERE source=? AND native_id=? AND observed_at=?", triple).fetchone()
        if lineage is None:
            _fail("sql_deletion_lineage_required")
        identity, sha, proof = lineage
        if proof != _proof(key, resource, "lineage", [*triple, identity, sha]):
            _fail("sql_deletion_lineage_corrupt")
        values = [capture_sha, *triple, identity, sha, meta_sha]
        expected_members.append(values)
        member_proof = _proof(key, resource, "member", values)
        db.execute("INSERT OR IGNORE INTO ebay_deletion_capture_member VALUES (?,?,?,?,?,?,?,?)", (*values, member_proof))
        old = db.execute("SELECT * FROM ebay_deletion_capture_member WHERE capture_sha=? AND source=? AND native_id=? AND observed_at=?", values[:4]).fetchone()
        if tuple(old) != (*values, member_proof):
            _fail("sql_deletion_member_corrupt")
    # Commit to the ORIGINAL exact set independently of member rows. Valid
    # per-row MACs alone cannot detect a partially restored shared batch.
    manifest = [capture_sha, meta_sha, len(expected_members), _member_sha(expected_members)]
    manifest_proof = _proof(key, resource, "capture-manifest", manifest)
    db.execute("INSERT OR IGNORE INTO ebay_deletion_capture_manifest VALUES (?,?,?,?,?)", (*manifest, manifest_proof))
    old = db.execute("SELECT * FROM ebay_deletion_capture_manifest WHERE capture_sha=?", (capture_sha,)).fetchone()
    actual = _bounded(db, "SELECT * FROM ebay_deletion_capture_member WHERE capture_sha=?", (capture_sha,))
    if (tuple(old) != (*manifest, manifest_proof) or len(actual) != len(expected_members)
            or _member_sha([list(tuple(member)[:7]) for member in actual]) != manifest[3]):
        _fail("sql_deletion_capture_manifest_corrupt")


def _capture_sha(db, capture):
    row = db.execute("SELECT * FROM marketplace_capture WHERE capture_sha256=? AND source=?", (capture, SOURCE)).fetchone()
    if row is None:
        _fail("sql_deletion_member_corrupt")
    return hashlib.sha256(_json(tuple(row)).encode()).hexdigest()


def _member_sha(members):
    return hashlib.sha256(_json(sorted(members)).encode()).hexdigest()


def _dependencies(db):
    tables = [row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()]
    if len(tables) > 200:
        _fail("sql_deletion_scan_bound")
    known = set(DELETE_ORDER) | ADAPTER_TABLES | {"marketplace_capture"}
    for table in tables:
        quoted = '"' + table.replace('"', '""') + '"'
        for fk in db.execute("PRAGMA foreign_key_list(" + quoted + ")"):
            if fk[2] in known and table not in known:
                _fail("sql_deletion_unknown_dependency")
    for row in db.execute("SELECT tbl_name FROM sqlite_master WHERE type='trigger'"):
        if row[0] in known or row[0].startswith(PREFIX):
            _fail("sql_deletion_unknown_dependency")


def _bounded(db, sql, parameters=(), maximum=1000):
    rows = db.execute(sql + " LIMIT " + str(maximum + 1), parameters).fetchall()
    if len(rows) > maximum:
        _fail("sql_deletion_scan_bound")
    return rows


def _check_existing_foreign_keys(db):
    # Enabling foreign_keys does not revalidate rows restored while it was off.
    # Stop at the first violation; never retain or emit its table/row contents.
    cursor = db.execute("PRAGMA foreign_key_check")
    try:
        violation = cursor.fetchone()
    finally:
        cursor.close()
    if violation is not None:
        _fail("sql_deletion_existing_foreign_key_violation")


def _task(task, key):
    if (not isinstance(task, dict) or task.get("identitySchema") != IDENTITY_SCHEMA
            or task.get("identityKeyId") != identity_key_id(key)
            or not isinstance(task.get("id"), str) or not HEX.fullmatch(task["id"])):
        _fail("sql_deletion_task_binding")
    identities = task.get("identities")
    if (not isinstance(identities, list) or not 1 <= len(identities) <= 3
            or any(not isinstance(value, str) or not HEX.fullmatch(value) for value in identities)
            or len(set(identities)) != len(identities)):
        _fail("sql_deletion_task_binding")
    return hashlib.sha256(_json({"id": task["id"], "key": task["identityKeyId"],
        "schema": IDENTITY_SCHEMA, "identities": sorted(identities)}).encode()).hexdigest()


def erase(db, task, *, key, resource):
    """Erase a bounded, proven homogeneous listing graph in one transaction.

    Every call re-scans, including duplicate tasks, so restored logical rows are
    not hidden by an earlier journal entry. complete is ALWAYS false: files,
    WAL, backups, in-memory state and worker integration are outside this API.
    """
    if db.in_transaction:
        _fail("sql_deletion_active_transaction")
    _configured(db, key, resource)
    task_sha = _task(task, key)
    counts = {table: 0 for table in (*DELETE_ORDER, "marketplace_capture")}
    reasons = set()
    try:
        db.execute("BEGIN IMMEDIATE")
    except sqlite3.Error:
        raise DeletionError("sql_deletion_busy_or_unavailable") from None
    try:
        _configured(db, key, resource)
        _dependencies(db)
        _check_existing_foreign_keys(db)
        old = db.execute("SELECT task_sha,key_id,status,counts_json,proof FROM ebay_deletion_journal WHERE task_id=?", (task["id"],)).fetchone()
        if old is not None:
            values = [task["id"], *tuple(old)[:4]]
            if (old[0] != task_sha or old[1] != identity_key_id(key)
                    or old[4] != _proof(key, resource, "journal", values)):
                _fail("sql_deletion_journal_conflict")
        tombstones = _validate_tombstones(db, key, resource)
        for identity in task["identities"]:
            kid = identity_key_id(key)
            db.execute("INSERT OR IGNORE INTO ebay_deletion_tombstone VALUES (?,?,?)",
                       (identity, kid, _proof(key, resource, "tombstone", [identity, kid])))
            tombstones.add(identity)
        targets = []
        target_identities = {}
        protected_natives = set()
        observed_keys = set()
        saw_username_match = False
        observations_scanned = 0
        listings = _bounded(db, "SELECT * FROM listing WHERE source=? ORDER BY native_id", (SOURCE,))
        for listing in listings:
            listing = dict(listing)
            triple_rows = _bounded(db, "SELECT * FROM observation WHERE source=? AND native_id=? ORDER BY observed_at", (SOURCE, listing["native_id"]))
            observations_scanned += len(triple_rows)
            if observations_scanned > 10000:
                _fail("sql_deletion_scan_bound")
            identities = set()
            valid = bool(triple_rows)
            observed_times = {row["observed_at"] for row in triple_rows}
            observed_keys.update((listing["native_id"], stamp) for stamp in observed_times)
            signed = {}
            for lineage in _bounded(db, "SELECT * FROM ebay_deletion_lineage WHERE source=? AND native_id=?", (SOURCE, listing["native_id"])):
                values = list(tuple(lineage)[:5])
                if (not isinstance(values[3], str) or not HEX.fullmatch(values[3])
                        or not isinstance(values[4], str) or not HEX.fullmatch(values[4])
                        or lineage[5] != _proof(key, resource, "lineage", values)):
                    _fail("sql_deletion_lineage_corrupt")
                signed[values[2]] = tuple(lineage)[3:]
            receipt_times = set()
            if _exists(db, "ingest_receipt"):
                receipt_times = {row[0] for row in _bounded(db, "SELECT observed_at FROM ingest_receipt WHERE source=? AND native_id=?", (SOURCE, listing["native_id"]))}
            if (set(signed) | receipt_times) - observed_times:
                # Missing business rows do not erase already signed evidence
                # of another seller in this listing's retained history.
                reasons.add("sql_history_incomplete")
                protected_natives.add(listing["native_id"])
                continue
            for observation in triple_rows:
                observation = dict(observation)
                triple = (SOURCE, listing["native_id"], observation["observed_at"])
                lineage = signed.get(observation["observed_at"])
                if lineage is None:
                    valid = False
                    continue
                identity, sha, proof = lineage
                if (not isinstance(identity, str) or not HEX.fullmatch(identity)
                        or sha != _sha(observation)
                        or identity != identity_hash(observation["seller_native_id"], key, "username")
                        or proof != _proof(key, resource, "lineage", [*triple, identity, sha])):
                    _fail("sql_deletion_lineage_corrupt")
                identities.add(identity)
                saw_username_match = saw_username_match or identity in task["identities"]
            if not valid:
                reasons.add("sql_legacy_or_missing_lineage")
                protected_natives.add(listing["native_id"])
                continue
            # Current listing fields must still be the latest signed snapshot.
            latest = dict(triple_rows[-1])
            if any(listing[field] != latest[field] for field in ("title", "url", "seller_native_id", "currency")) or listing["last_seen"] != latest["observed_at"]:
                reasons.add("sql_current_listing_binding_unknown")
                protected_natives.add(listing["native_id"])
                continue
            if len(identities) != 1:
                reasons.add("sql_mixed_seller_history")
                protected_natives.add(listing["native_id"])
            elif identities & tombstones:
                if _exists(db, "raw_item_blob") and db.execute("SELECT 1 FROM raw_item_blob WHERE source=? AND native_id=? LIMIT 1", (SOURCE, listing["native_id"])).fetchone():
                    # No current writer certifies eBay raw payload membership.
                    # A blob may contain a batch/other accounts; do not guess.
                    reasons.add("sql_raw_payload_scope_unknown")
                    protected_natives.add(listing["native_id"])
                else:
                    targets.append(listing["native_id"])
                    target_identities[listing["native_id"]] = next(iter(identities))
        if _exists(db, "raw_item_blob") and db.execute("SELECT 1 FROM raw_item_blob WHERE source=? LIMIT 1", (SOURCE,)).fetchone():
            reasons.add("sql_raw_payload_scope_unknown")
        for table in ("raw_item_blob", "ingest_receipt", "ebay_deletion_lineage"):
            if _exists(db, table) and db.execute("SELECT 1 FROM " + table + " r WHERE source=? AND NOT EXISTS (SELECT 1 FROM listing l WHERE l.source=r.source AND l.native_id=r.native_id) LIMIT 1", (SOURCE,)).fetchone():
                reasons.add("sql_orphan_scope_unknown")
        if _exists(db, "feed_job") and db.execute("SELECT 1 FROM feed_job WHERE source=? LIMIT 1", (SOURCE,)).fetchone():
            reasons.add("sql_feed_job_scope_unknown")
        known_tables = set(DELETE_ORDER) | {"source_policy", "marketplace_capture", "feed_job", "feed_budget"}
        for table, in db.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall():
            quoted = '"' + table.replace('"', '""') + '"'
            if "source" in {row[1] for row in db.execute("PRAGMA table_info(" + quoted + ")")}:
                for source, in _bounded(db, "SELECT DISTINCT source FROM " + quoted):
                    if (isinstance(source, str) and source != SOURCE
                            and "ebay" in unicodedata.normalize("NFKC", source).casefold()):
                        reasons.add("sql_source_domain_unknown")
                if table not in known_tables | ADAPTER_TABLES and db.execute("SELECT 1 FROM " + quoted + " WHERE source=? LIMIT 1", (SOURCE,)).fetchone():
                    reasons.add("sql_unmapped_source_table")
        # Validate all batch membership before deleting any graph.
        captured_history = {}
        members_scanned = 0
        if _exists(db, "marketplace_capture"):
            for capture, in _bounded(db, "SELECT capture_sha256 FROM marketplace_capture WHERE source=?", (SOURCE,)):
                # Membership proves returned-item history, never ownership of
                # arbitrary query/native_ids/cursor context. Batch bodies are
                # outside automatic deletion even for a homogeneous response.
                reasons.add("sql_capture_scope_requires_review")
                members = _bounded(db, "SELECT * FROM ebay_deletion_capture_member WHERE capture_sha=?", (capture,))
                members_scanned += len(members)
                if members_scanned > 10000:
                    _fail("sql_deletion_scan_bound")
                header = db.execute("SELECT * FROM ebay_deletion_capture_manifest WHERE capture_sha=?", (capture,)).fetchone()
                if header is None:
                    if members:
                        _fail("sql_deletion_capture_manifest_corrupt")
                    reasons.add("sql_capture_scope_unknown")
                    continue
                expected = list(tuple(header)[:4])
                if (expected[0] != capture or expected[1] != _capture_sha(db, capture)
                        or type(expected[2]) is not int or expected[2] != len(members)
                        or expected[3] != _member_sha([list(tuple(member)[:7]) for member in members])
                        or header[4] != _proof(key, resource, "capture-manifest", expected)):
                    _fail("sql_deletion_capture_manifest_corrupt")
                if not members:
                    reasons.add("sql_capture_scope_unknown")
                    continue
                member_ids = set()
                for member in members:
                    values = list(tuple(member)[:7])
                    if (values[1] != SOURCE or values[6] != _capture_sha(db, capture)
                            or tuple(member)[7] != _proof(key, resource, "member", values)):
                        _fail("sql_deletion_member_corrupt")
                    member_ids.add(values[4])
                    captured_history.setdefault(values[2], set()).add((values[3], values[4]))
                if member_ids & tombstones and not member_ids <= tombstones:
                    reasons.add("sql_shared_capture_requires_review")
        for native in targets:
            history = captured_history.get(native, set())
            if any((native, stamp) not in observed_keys for stamp, identity in history):
                reasons.add("sql_history_incomplete")
                protected_natives.add(native)
            if any(identity != target_identities[native] for stamp, identity in history):
                reasons.add("sql_mixed_seller_history")
                protected_natives.add(native)
        targets = [native for native in targets if native not in protected_natives]
        if listings and not saw_username_match:
            # v2 notification hashes are domain separated, but the task does not
            # expose whether the optional username was present. A userId-only
            # task cannot establish that username-only inventory is unrelated.
            reasons.add("sql_username_domain_coverage_unverified")
        deleted_rows = 0
        for native in targets:
            for table in DELETE_ORDER:
                if table == "raw_item_blob":
                    continue  # No certified item-only eBay raw writer exists.
                if _exists(db, table):
                    # A single native ID may have a large history: remain bounded.
                    rows = _bounded(db, "SELECT 1 FROM " + table + " WHERE source=? AND native_id=?", (SOURCE, native), maximum=10000)
                    deleted_rows += len(rows)
                    if deleted_rows > 10000:
                        _fail("sql_deletion_scan_bound")
                    counts[table] += db.execute("DELETE FROM " + table + " WHERE source=? AND native_id=?", (SOURCE, native)).rowcount
            db.execute("DELETE FROM ebay_deletion_lineage WHERE source=? AND native_id=?", (SOURCE, native))
        status = "awaiting_review" if reasons else "logical_scope_erased"
        encoded = _json(counts)
        values = [task["id"], task_sha, identity_key_id(key), status, encoded]
        db.execute("INSERT INTO ebay_deletion_journal VALUES (?,?,?,?,?,?) ON CONFLICT(task_id) DO UPDATE SET status=excluded.status,counts_json=excluded.counts_json,proof=excluded.proof",
                   (*values, _proof(key, resource, "journal", values)))
        db.commit()
    except BaseException as exc:
        db.rollback()
        if isinstance(exc, DeletionError):
            raise
        raise DeletionError("sql_deletion_transaction_failed") from None
    return {"schema": SQL_SCHEMA, "complete": False, "reviewRequired": True,
            "logicalScopeComplete": not reasons, "status": status, "counts": counts,
            "blockers": sorted(reasons),
            "unverified": ["worker_and_read_gate_integration", "memory_and_external_files", "wal_old_pages_and_backups"]}
