"""Synthetic, network-free bridge to Pot's active catalog implementation.

This fixture deliberately supplies native synthetic dex facts for its Japanese
Charizard rows. It is a parser/resolver countermodel, not a copy of live catalog
evidence. It does not replace catalog_chat_rehearsal's missing-affiliation case,
grant display rights, verify a physical copy, or create buying authority.
"""
from __future__ import annotations

from contextlib import closing
import hashlib
import json
from pathlib import Path
import socket
import sqlite3
import sys
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[2]
ACTIVE_CATALOG = ROOT / "catalog-backend"
sys.path.insert(0, str(ACTIVE_CATALOG))
from pokemon_index import core, collector_discovery, collector_journey

MODULES = (core, collector_discovery, collector_journey)
for module in MODULES:
    assert Path(module.__file__).resolve().is_relative_to(ACTIVE_CATALOG), (
        "chat identity tests must execute active catalog-backend modules"
    )

PROVENANCE = "synthetic:chat-identity-routing:native-dex"
RIGHTS = "synthetic:no-display"
JA_TARGETS = ["ja:SV4A:349/190:holo", "ja:SV4A:349/190:normal"]


def catalog():
    db = sqlite3.connect(":memory:")
    db.row_factory = sqlite3.Row
    core.init_db(db)
    rows = [
        ("en", "BASE1", "004/102", "normal", "Charizard", 6),
        ("ja", "SV4A", "349/190", "holo", "リザードンex", 6),
        ("ja", "SV4A", "349/190", "normal", "リザードンex", 6),
        ("en", "SV4A", "349/190", "holo", "Charizard ex", 6),
        ("ja", "SV4A", "348/190", "holo", "ピカチュウ", 25),
        ("en", "BASE1", "058/102", "normal", "Pikachu", 25),
        ("ja", "S12A", "013/172", "holo", "リザードンV", 6),
        ("ja", "SV4A", "350/190", "holo", "ミュウツー", 150),
        ("en", "MEW", "001/165", "normal", "Bulbasaur", 1),
    ]
    for language, code, number, variant, name, dex in rows:
        core.import_cards(db, [dict(
            language=language, set_code=code, collector_number=number,
            variant=variant, name=name, provenance=PROVENANCE,
            rights_reference=RIGHTS, match_eligible=True,
        )])
        db.execute("INSERT INTO card_facet VALUES (?,?,?,?,?)", (
            core.card_id(language, code, number, variant), "dex_id", str(dex),
            PROVENANCE, RIGHTS,
        ))
    return db


def source_identity():
    return {
        "fixture": "synthetic-native-dex-parser-resolver-countermodel",
        "live_catalog_evidence": False,
        "public_display_rights": False,
        "physical_copy_verified": False,
        "active_modules": {
            str(Path(module.__file__).resolve().relative_to(ROOT)): hashlib.sha256(
                Path(module.__file__).read_bytes()
            ).hexdigest() for module in MODULES
        },
    }


def selftest(db):
    positives = {
        "ja Charizard ex SV4A 349/190": JA_TARGETS,
        "ja リザードンex 349/190 SV4A": JA_TARGETS,
        "ja Mewtwo SV4A 350/190": ["ja:SV4A:350/190:holo"],
        "ja Mewtwo SV4A 350/190 holo": ["ja:SV4A:350/190:holo"],
        "ja ミュウツー SV4A 350/190 holo": ["ja:SV4A:350/190:holo"],
        "ja Charizard ex SV4A 349/190 normal": ["ja:SV4A:349/190:normal"],
        "en Charizard ex SV4A 349/190": ["en:SV4A:349/190:holo"],
    }
    for query, expected in positives.items():
        result = core.catalog_search_internal(db, query, limit=12)
        assert sorted(card["card_id"] for card in result["cards"]) == sorted(expected), query
        assert all(not card["display_allowed"] for card in result["cards"]), query
    negatives = [
        "ja Pikachu ex SV4A 349/190",
        "ja Charizard ex SV4A 348/190",
        "ja Charizard V SV4A 349/190",
        "ja Charizard mystery ex SV4A 349/190",
        "ja en Charizard ex SV4A 349/190",
        "fr Charizard ex SV4A 349/190",
        "ja Charizard ex SV4A 349/190 not Pikachu",
        "ja Charizard ex SV4A 349/190 or 348/190",
        "ja Charizard ex FAKE 349/190",
        "en Mew MEW 001/165",
        "ja Mew SV4A 350/190",
        "ja ミュウ SV4A 350/190",
        "ja Mewtwo ex SV4A 350/190",
        "ja Mewtwo mystery SV4A 350/190",
        "ja Mewtwo SV4A 350/190 normal",
        "ja Mewtwo SV4A 350/190 holo normal",
        "ja Mewtwo SV4A 350/190 holo mystery",
    ]
    for query in negatives:
        result = core.catalog_search_internal(db, query, limit=12)
        assert result["total"] == 0 and not result["cards"], query
    journey = collector_journey.replay(db, {
        "turns": [{"type": "ask", "question": "Recommend Japanese Charizard ex SV4A 349/190"}],
        "limit": 5,
    })
    assert sorted(card["card_id"] for card in journey["candidate_cards"]) == sorted(JA_TARGETS)
    assert journey["discovery"]["task"] == "exact_coordinates"
    assert journey["recommendation"] is None
    assert journey["target_intent"] is None
    assert journey["purchase_ready"] is False
    assert journey["physical_copy_verified"] is False
    names_path = ROOT / "commerce-backend/pokemon_index/pokemon-species-names-en-ja-v1.json"
    species = json.loads(names_path.read_text())["records"]
    assert len(species) == 1025 and len(core._SPECIES_BY_SPELLING) == 2050
    for dex, english, japanese in species:
        assert core._exact_species_title(english) == (dex, "en", None)
        assert core._exact_species_title(japanese) == (dex, "ja", None)

    target = "ja:SV4A:350/190:holo"
    def printed_fixture(printed, facets):
        # Each evidence state has its own connection, including all request caches.
        fresh = catalog()
        fresh.execute("UPDATE card SET name=? WHERE card_id=?", (printed, target))
        fresh.execute("DELETE FROM card_facet WHERE card_id=? AND facet_type='dex_id'", (target,))
        fresh.executemany("INSERT INTO card_facet VALUES (?, 'dex_id', ?, ?, ?)",
                          [(target, *facet) for facet in facets])
        return fresh

    for printed in ("ミュウツーV-UNION", "ミュウツー LV.X", "研究者のミュウツー", "サカキのミュウツー LV.X"):
        for facts, cross_language, native in [
            ([("150", PROVENANCE, RIGHTS)], [target], [target]),
            ([("151", PROVENANCE, RIGHTS)], [], []),
            ([], [], [target]),
        ]:
            with closing(printed_fixture(printed, facts)) as fresh:
                for subject, expected in (("Mew", []), ("ミュウ", []), ("Mewtwo", cross_language), ("ミュウツー", native)):
                    lookup = core.catalog_search_internal(fresh, f"ja {subject} SV4A 350/190 holo")
                    assert [c["card_id"] for c in lookup["cards"]] == expected, (printed, facts, subject)
                replay = collector_journey.replay(fresh, {"turns": [{"type": "ask",
                    "question": "Japanese ミュウ SV4A 350/190"}], "limit": 5})
                assert not replay["candidate_cards"] and replay["target_intent"] is None, (printed, facts)
    with closing(printed_fixture("ミュウツー & ミュウ", [("151", PROVENANCE, RIGHTS)])) as fresh:
        assert core.catalog_search_internal(fresh, "ja ミュウ SV4A 350/190 holo")["cards"] == []
    for facets in [
        [], [("150", "old source", RIGHTS)], [("150", PROVENANCE, "other rights")],
        [("151", PROVENANCE, RIGHTS)], [("150", PROVENANCE, RIGHTS), ("151", PROVENANCE, RIGHTS)],
    ]:
        with closing(printed_fixture("ミュウツー", facets)) as fresh:
            ask = {"turns": [{"type": "ask", "question": "Japanese Mewtwo SV4A 350/190"}], "limit": 5}
            rejected = collector_journey.replay(fresh, ask)
            assert rejected["candidate_cards"] == [] and rejected["target_intent"] is None, facets
            assert not rejected["purchase_ready"] and not rejected["physical_copy_verified"], facets
    return dict(source_identity(), selftest="PASS", positive_queries=len(positives),
                negative_queries=len(negatives), exact_journey=True,
                explicit_printing_choice_required=True)


def main():
    def deny(*_args, **_kwargs):
        raise AssertionError("offline chat identity bridge prohibits network")

    with patch.object(socket.socket, "connect", deny), patch.object(socket, "getaddrinfo", deny):
        request = json.load(sys.stdin)
        db = catalog()
        try:
            try:
                operation = request["operation"]
                if operation == "replay":
                    result = collector_journey.replay(db, request["request"])
                elif operation == "search":
                    result = core.catalog_search_internal(
                        db, request["query"], limit=12, **request.get("query_params", {}))
                elif operation == "source":
                    result = source_identity()
                elif operation == "selftest":
                    result = selftest(db)
                else:
                    raise ValueError("unsupported offline operation")
            except ValueError as error:
                result = {"error": str(error)}
            print(json.dumps(result, ensure_ascii=False))
        finally:
            db.close()


if __name__ == "__main__":
    main()
