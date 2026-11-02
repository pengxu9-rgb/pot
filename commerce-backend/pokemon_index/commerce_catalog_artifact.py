"""Minimized, externally pinned catalog facts for private identity comparison.

A generated manifest is not approval or a signature. Its digest must be supplied
by the reviewed build/operator. This profile preserves source display flags and
never grants image, public-display, inventory-join, purchase or provider access.
"""
from __future__ import annotations

import argparse
from contextlib import closing
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import stat
import tempfile
import time
from types import MappingProxyType

from .listing_evidence import FIELDS, catalog_identity_target, normalized

SCHEMA = "pokemon.commerce-catalog-artifact.v1"
PROFILE = "private_catalog_identity.v1"
SOURCE_SCHEMA = "pokemon.commerce-catalog-source-review.v1"
FILES = {"catalog.sqlite3", "manifest.json"}
MAX_DATABASE_BYTES = 128 * 1024 * 1024
MAX_SOURCE_BYTES = 1024 * 1024 * 1024
MAX_MANIFEST_BYTES = 64 * 1024
MAX_ROWS = 1_000_000
HEX = re.compile(r"[0-9a-f]{64}\Z")
COLUMNS = ("card_id", "language", "set_code", "collector_number", "variant", "provenance", "match_eligible", "display_allowed")
SQL = "CREATE TABLE card (card_id TEXT PRIMARY KEY NOT NULL, language TEXT NOT NULL, set_code TEXT NOT NULL, collector_number TEXT NOT NULL, variant TEXT NOT NULL, provenance TEXT NOT NULL, match_eligible INTEGER NOT NULL CHECK(match_eligible=1), display_allowed INTEGER NOT NULL CHECK(display_allowed IN (0,1))) WITHOUT ROWID"
PERMISSIONS = {"private_identity_comparison": True, "public_display": False, "images": False, "purchase": False, "auto_join": False}
COUNT_KEYS = {"source_rows", "exported_rows", "complete_identity_rows", "partial_identity_rows", "source_public_display_rows", "exported_public_display_rows", "excluded_ineligible", "excluded_held", "excluded_invalid"}


class ArtifactInvalid(ValueError):
    pass


def require(ok, label):
    if not ok:
        raise ArtifactInvalid(label)


def canonical(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()


def exact(value, keys):
    return type(value) is dict and set(value) == set(keys)


def text(value, maximum=256):
    return type(value) is str and 0 < len(value) <= maximum and value.strip() == value and not re.search(r"[\x00-\x1f\x7f]", value)


def identity(path, *, readonly=False, maximum=MAX_DATABASE_BYTES):
    st = os.lstat(path)
    require(stat.S_ISREG(st.st_mode) and not stat.S_ISLNK(st.st_mode) and st.st_nlink == 1, "artifact must be a regular unlinked file")
    require(0 < st.st_size <= maximum, "artifact byte bound")
    require(not readonly or st.st_mode & 0o222 == 0, "artifact must be read-only")
    return st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns


def read_file(path, *, maximum=MAX_MANIFEST_BYTES, readonly=False):
    before = identity(path, readonly=readonly, maximum=maximum)
    fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    with os.fdopen(fd, "rb") as stream:
        st = os.fstat(stream.fileno())
        require((st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns) == before, "file replaced before read")
        raw = stream.read(maximum + 1)
    require(len(raw) <= maximum and identity(path, readonly=readonly, maximum=maximum) == before, "file changed during read")
    return raw, before


def file_hash(path, *, maximum=MAX_DATABASE_BYTES, readonly=False):
    before = identity(path, readonly=readonly, maximum=maximum)
    value = hashlib.sha256()
    fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    with os.fdopen(fd, "rb") as stream:
        st = os.fstat(stream.fileno())
        require((st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns) == before, "file replaced before hash")
        while block := stream.read(1024 * 1024):
            value.update(block)
    require(identity(path, readonly=readonly, maximum=maximum) == before, "file changed during hash")
    return value.hexdigest(), before


def decode(raw):
    def pairs(items):
        result = {}
        for key, value in items:
            require(key not in result, "duplicate JSON field")
            result[key] = value
        return result
    try:
        return json.loads(raw, object_pairs_hook=pairs, parse_constant=lambda _: require(False, "nonfinite JSON"))
    except (ValueError, UnicodeError, RecursionError) as exc:
        raise ArtifactInvalid("invalid manifest JSON") from exc


def no_sidecars(path):
    for suffix in ("-wal", "-shm", "-journal"):
        require(not os.path.lexists(str(path) + suffix), "database sidecar is forbidden")


def connect_snapshot(raw):
    """Parse the exact immutable bytes whose external digest was checked.

    Reopening a pathname after hashing would permit an ancestor replacement to
    supply different SQLite contents even if the original files were restored.
    """
    require(type(raw) is bytes and 0 < len(raw) <= MAX_SOURCE_BYTES, "snapshot byte bound")
    db = sqlite3.connect(":memory:", timeout=0.1)
    try:
        require(hasattr(db, "deserialize"), "SQLite memory deserialization required")
        db.deserialize(raw)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA query_only=ON")
        db.execute("PRAGMA trusted_schema=OFF")
        expiry = time.monotonic() + 30
        db.set_progress_handler(lambda: int(time.monotonic() > expiry), 10000)
        return db
    except BaseException:
        db.close()
        raise


def directory_identity(path):
    st = os.lstat(path)
    require(stat.S_ISDIR(st.st_mode) and not stat.S_ISLNK(st.st_mode), "regular directory required")
    return st.st_dev, st.st_ino, st.st_mtime_ns, st.st_ctime_ns


def policy_sha256():
    # Bind the private profile and dimension decoder to the reviewed source.
    digest = hashlib.sha256(b"pokemon.private-catalog-policy.v1")
    for name in ("commerce_catalog_artifact.py", "listing_evidence.py"):
        digest.update(name.encode()); digest.update((Path(__file__).parent / name).read_bytes())
    return digest.hexdigest()


def valid_source_row(row):
    if (not all(text(row[k], 2048 if k == "provenance" else 256) for k in COLUMNS[:6])
            or type(row["match_eligible"]) is not int or row["match_eligible"] != 1
            or type(row["display_allowed"]) is not int or row["display_allowed"] not in (0, 1)):
        return False
    parts = row["card_id"].split(":")
    return (len(parts) == 4 and parts[3] == row["variant"]
            and all((normalized(field, parts[i]) == normalized(field, row[field])
                     if normalized(field, parts[i]) is not None and normalized(field, row[field]) is not None
                     else parts[i] == row[field]) for i, field in enumerate(FIELDS[:3])))


def source_review(path, expected_sha):
    require(type(expected_sha) is str and HEX.fullmatch(expected_sha), "external source-review digest required")
    raw, _ = read_file(path)
    require(hashlib.sha256(raw).hexdigest() == expected_sha, "source review pin mismatch")
    value = decode(raw)
    keys = {"schema", "profile", "kind", "label", "passed", "source_sha256", "source_bytes", "source_rows", "logical_sha256", "runtime_revision", "prior_review_sha256", "checker_source_sha256"}
    require(exact(value, keys) and value["schema"] == SOURCE_SCHEMA and value["profile"] == PROFILE and value["passed"] is True, "unreviewed source")
    require(value["kind"] in {"reviewed_catalog", "synthetic_fixture"} and text(value["label"], 100), "source profile")
    require(all(type(value[k]) is str and HEX.fullmatch(value[k]) for k in ("source_sha256", "logical_sha256", "runtime_revision", "prior_review_sha256", "checker_source_sha256")), "source digest")
    require(type(value["source_bytes"]) is int and 0 < value["source_bytes"] <= MAX_SOURCE_BYTES and type(value["source_rows"]) is int and 0 < value["source_rows"] <= MAX_ROWS, "source bounds")
    return value


def build(source, review_path, review_sha, output):
    """Read only the qualified snapshot, then write a new minimal artifact."""
    source, output = Path(source).absolute(), Path(output).absolute()
    require(not output.exists() and not output.is_symlink(), "output already exists")
    require(output.parent.is_dir() and not output.parent.is_symlink(), "output parent required")
    review = source_review(review_path, review_sha)
    no_sidecars(source)
    source_raw, before = read_file(source, maximum=MAX_SOURCE_BYTES)
    source_sha = hashlib.sha256(source_raw).hexdigest()
    require(source_sha == review["source_sha256"] and before[2] == review["source_bytes"], "source database pin mismatch")
    temp = Path(tempfile.mkdtemp(prefix=".commerce-catalog-", dir=output.parent))
    try:
        database = temp / "catalog.sqlite3"
        counts = dict.fromkeys(COUNT_KEYS, 0)
        parent_before = directory_identity(source.parent)
        with closing(connect_snapshot(source_raw)) as src, closing(sqlite3.connect(database)) as dst:
            require(src.execute("PRAGMA quick_check").fetchone()[0] == "ok", "source integrity")
            shape = src.execute("SELECT type,sql FROM sqlite_master WHERE name='card'").fetchone()
            require(shape is not None and shape["type"] == "table" and "VIRTUAL" not in shape["sql"].upper(), "source card table required")
            require(set(COLUMNS) <= {r[1] for r in src.execute("PRAGMA table_info(card)")}, "source card columns")
            held = set()
            if src.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='catalog_identity_quarantine'").fetchone():
                for row in src.execute("SELECT record_json FROM catalog_identity_quarantine"):
                    raw = row[0]
                    require(type(raw) is str and len(raw) <= 1024 * 1024, "quarantine record bound")
                    record = decode(raw)
                    cid = record.get("identity", {}).get("card_id") if type(record) is dict and type(record.get("identity")) is dict else None
                    require(text(cid), "invalid quarantine identity")
                    held.add(cid)
            if src.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='card_identity_exception'").fetchone():
                for row in src.execute("SELECT card_id FROM card_identity_exception"):
                    require(text(row[0]), "invalid held exception identity")
                    held.add(row[0])
            dst.execute("PRAGMA page_size=4096")
            dst.execute("PRAGMA journal_mode=DELETE")
            dst.execute("PRAGMA application_id=1347376195")
            dst.execute("PRAGMA user_version=1")
            dst.execute(SQL)
            for row in src.execute("SELECT " + ",".join(COLUMNS) + " FROM card ORDER BY card_id"):
                counts["source_rows"] += 1
                require(counts["source_rows"] <= MAX_ROWS, "source row bound")
                counts["source_public_display_rows"] += int(row["display_allowed"] == 1)
                if row["match_eligible"] != 1:
                    counts["excluded_ineligible"] += 1
                elif row["card_id"] in held:
                    counts["excluded_held"] += 1
                elif not valid_source_row(row):
                    counts["excluded_invalid"] += 1
                else:
                    values = dict(row)
                    values["provenance"] = "source-provenance:sha256:" + hashlib.sha256(row["provenance"].encode()).hexdigest()
                    dst.execute("INSERT INTO card VALUES(?,?,?,?,?,?,?,?)", tuple(values[k] for k in COLUMNS))
                    counts["exported_rows"] += 1
                    complete = all(catalog_identity_target(values)[k] is not None for k in FIELDS)
                    counts["complete_identity_rows" if complete else "partial_identity_rows"] += 1
                    counts["exported_public_display_rows"] += row["display_allowed"]
            require(counts["source_rows"] == review["source_rows"], "source row count differs")
            dst.commit()
            require(dst.execute("PRAGMA integrity_check").fetchone()[0] == "ok", "output integrity")
        no_sidecars(source)
        require(identity(source, maximum=MAX_SOURCE_BYTES) == before and directory_identity(source.parent) == parent_before, "source changed during export")
        after_sha, _ = file_hash(source, maximum=MAX_SOURCE_BYTES)
        require(after_sha == source_sha, "source bytes changed during export")
        digest, db_identity = file_hash(database)
        manifest = {"schema": SCHEMA, "profile": PROFILE, "created_at": datetime.now(timezone.utc).isoformat(),
                    "schema_sha256": hashlib.sha256(SQL.encode()).hexdigest(), "policy_sha256": policy_sha256(),
                    "database": {"file": "catalog.sqlite3", "bytes": db_identity[2], "sha256": digest},
                    "source": {"kind": review["kind"], "label": review["label"], "database_sha256": source_sha, "review_sha256": review_sha,
                               "logical_sha256": review["logical_sha256"], "runtime_revision": review["runtime_revision"]},
                    "counts": counts, "permissions": PERMISSIONS}
        (temp / "manifest.json").write_bytes(canonical(manifest) + b"\n")
        for file in temp.iterdir():
            file.chmod(0o444)
        manifest_sha = hashlib.sha256((temp / "manifest.json").read_bytes()).hexdigest()
        validate(temp, manifest_sha, allow_fixture=review["kind"] == "synthetic_fixture")
        temp.chmod(0o555)
        os.rename(temp, output)
        return {"artifact": str(output), "manifest_sha256": manifest_sha, "counts": counts, "permissions": PERMISSIONS}
    except BaseException:
        if temp.exists():
            temp.chmod(0o700)
            shutil.rmtree(temp)
        raise


def _load(directory, expected_sha, *, allow_fixture=False):
    require(type(expected_sha) is str and HEX.fullmatch(expected_sha), "external manifest digest required")
    directory = Path(directory).absolute()
    require(directory.resolve(strict=True) == directory, "noncanonical artifact directory")
    dir_before = directory_identity(directory)
    require({p.name for p in directory.iterdir()} == FILES, "unexpected artifact files")
    raw, manifest_id = read_file(directory / "manifest.json", readonly=True)
    require(hashlib.sha256(raw).hexdigest() == expected_sha, "manifest pin mismatch")
    manifest = decode(raw)
    require(exact(manifest, {"schema", "profile", "source", "database", "counts", "permissions", "created_at", "schema_sha256", "policy_sha256"}) and manifest["schema"] == SCHEMA and manifest["profile"] == PROFILE, "artifact profile")
    require(manifest["permissions"] == PERMISSIONS and all(type(v) is bool for v in manifest["permissions"].values()), "artifact grants forbidden rights")
    require(manifest["schema_sha256"] == hashlib.sha256(SQL.encode()).hexdigest() and manifest["policy_sha256"] == policy_sha256(), "schema policy mismatch")
    require(text(manifest["created_at"], 40) and datetime.fromisoformat(manifest["created_at"].replace("Z", "+00:00")).tzinfo is not None, "artifact timestamp")
    meta = manifest["database"]
    require(exact(meta, {"file", "bytes", "sha256"}) and meta["file"] == "catalog.sqlite3" and type(meta["bytes"]) is int and 0 < meta["bytes"] <= MAX_DATABASE_BYTES and type(meta["sha256"]) is str and HEX.fullmatch(meta["sha256"]), "database manifest")
    origin = manifest["source"]
    require(exact(origin, {"kind", "label", "database_sha256", "review_sha256", "logical_sha256", "runtime_revision"}) and origin["kind"] in ({"reviewed_catalog", "synthetic_fixture"} if allow_fixture else {"reviewed_catalog"}) and text(origin["label"], 100), "source kind")
    require(all(type(origin[k]) is str and HEX.fullmatch(origin[k]) for k in ("database_sha256", "review_sha256", "logical_sha256", "runtime_revision")), "source provenance")
    counts = manifest["counts"]
    require(exact(counts, COUNT_KEYS) and all(type(n) is int and 0 <= n <= MAX_ROWS for n in counts.values()), "count bounds")
    require(counts["source_rows"] == counts["exported_rows"] + counts["excluded_ineligible"] + counts["excluded_held"] + counts["excluded_invalid"] and counts["exported_rows"] == counts["complete_identity_rows"] + counts["partial_identity_rows"] and counts["exported_public_display_rows"] <= counts["source_public_display_rows"] <= counts["source_rows"], "count consistency")
    database = directory / "catalog.sqlite3"
    no_sidecars(database)
    database_raw, database_id = read_file(database, readonly=True, maximum=MAX_DATABASE_BYTES)
    digest = hashlib.sha256(database_raw).hexdigest()
    require(digest == meta["sha256"] and database_id[2] == meta["bytes"], "database pin mismatch")
    rows = complete = public = 0
    targets = {}
    with closing(connect_snapshot(database_raw)) as db:
        objects = [tuple(r) for r in db.execute("SELECT type,name,tbl_name,sql FROM sqlite_master ORDER BY type,name")]
        require(objects == [("table", "card", "card", SQL)], "database schema contains unapproved objects")
        require(db.execute("PRAGMA application_id").fetchone()[0] == 1347376195 and db.execute("PRAGMA user_version").fetchone()[0] == 1 and db.execute("PRAGMA quick_check").fetchone()[0] == "ok", "database integrity/profile")
        for row in db.execute("SELECT " + ",".join(COLUMNS) + " FROM card"):
            rows += 1
            require(rows <= MAX_ROWS and valid_source_row(row), "invalid exported identity")
            require(bool(re.fullmatch(r"source-provenance:sha256:[0-9a-f]{64}", row["provenance"])), "raw provenance leaked")
            target = catalog_identity_target(row)
            complete += int(all(target[k] is not None for k in FIELDS))
            targets[row["card_id"]] = MappingProxyType(target)
            public += row["display_allowed"]
    require((rows, complete, public) == (counts["exported_rows"], counts["complete_identity_rows"], counts["exported_public_display_rows"]), "row counts differ")
    require(identity(database, readonly=True) == database_id, "database changed during validation")
    # Metadata services may update ctime after a new manifest is created.
    # Reauthenticate the entire immutable input, rather than ignoring change.
    final_raw, final_manifest_id = read_file(directory / "manifest.json", readonly=True)
    require(final_raw == raw and hashlib.sha256(final_raw).hexdigest() == expected_sha
            and final_manifest_id[:4] == manifest_id[:4], "manifest changed during validation")
    manifest_id = final_manifest_id
    require(directory_identity(directory) == dir_before, "artifact directory changed during validation")
    return manifest, database_id, manifest_id, MappingProxyType(targets)


def validate(directory, expected_sha, *, allow_fixture=False):
    return _load(directory, expected_sha, allow_fixture=allow_fixture)[:3]


class ReviewedPrivateCatalogLookup:
    """Private metadata comparison only; does not change legacy public gates."""
    def __init__(self, directory, expected_sha, *, allow_fixture=False):
        self.directory = Path(directory).absolute()
        self.manifest, self._db_id, self._manifest_id, self._targets = _load(self.directory, expected_sha, allow_fixture=allow_fixture)
        self._dir_id = directory_identity(self.directory)
        self.database = self.directory / "catalog.sqlite3"
        self.expected_sha = expected_sha
        self._database_sha256 = self.manifest["database"]["sha256"]
        self._counts = MappingProxyType(dict(self.manifest["counts"]))
        self._permissions = MappingProxyType(dict(self.manifest["permissions"]))

    def _unchanged(self):
        require(directory_identity(self.directory) == self._dir_id and {p.name for p in self.directory.iterdir()} == FILES, "artifact directory changed")
        require(identity(self.database, readonly=True) == self._db_id and identity(self.directory / "manifest.json", readonly=True, maximum=MAX_MANIFEST_BYTES) == self._manifest_id, "reviewed artifact changed")

    def __call__(self, card_id):
        require(text(card_id), "invalid catalog key")
        self._unchanged()
        row = self._targets.get(card_id)
        result = dict(row) if row else None
        self._unchanged()
        return result

    def health(self):
        self._unchanged()
        result = {"profile": PROFILE, "manifest_sha256": self.expected_sha,
                  "database_sha256": self._database_sha256, "counts": dict(self._counts),
                  "permissions": dict(self._permissions), "verified_memory": True}
        self._unchanged()
        return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    export = sub.add_parser("build")
    for name in ("source", "source-review", "source-review-sha256", "output"):
        export.add_argument("--" + name, required=True)
    check = sub.add_parser("verify")
    check.add_argument("directory")
    check.add_argument("--manifest-sha256", required=True)
    args = parser.parse_args()
    if args.command == "build":
        print(json.dumps(build(args.source, args.source_review, args.source_review_sha256, args.output)))
    else:
        manifest, _, _ = validate(args.directory, args.manifest_sha256)
        print(json.dumps({"passed": True, "schema": manifest["schema"], "profile": PROFILE, "counts": manifest["counts"], "permissions": PERMISSIONS}))


if __name__ == "__main__":
    main()
