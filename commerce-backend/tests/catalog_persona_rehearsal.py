"""Synthetic, network-free checks of the 2026-11-13 persona P1 catalog fixes.

Runs the ACTIVE catalog-backend modules against a tiny synthetic catalog with
native dex facts. It is a parser/resolver countermodel, not live catalog
evidence: the real-DB qualifier (cloud/pokemon/catalog/qualify_catalog_delta.py)
remains the release gate. No display rights, copies or prices are implied.
"""
from __future__ import annotations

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
        "persona tests must execute active catalog-backend modules")

P = "synthetic:persona-p1:native-dex"
R = "synthetic:no-display"
AR = "ja:SV2A:173/165:holo"
SAR = "en:SV03.5:199/165:holo"
JA_SAR = "ja:SV4A:349/190:holo"
ALT = "en:SWSH7:215/203:holo"


def catalog():
    db = sqlite3.connect(":memory:")
    db.row_factory = sqlite3.Row
    core.init_db(db)
    rows = [
        ("ja", "SV2A", "025/165", "normal", "ピカチュウ", "Common", 25),
        ("ja", "SV2A", "025/165", "reverse_masterball", "ピカチュウ", "Common", 25),
        ("ja", "SV2A", "025/165", "reverse_pokeball", "ピカチュウ", "Common", 25),
        ("ja", "SV2A", "173/165", "holo", "ピカチュウ", "Illustration rare", 25),
        ("en", "BASE1", "058/102", "normal", "Pikachu", "Common", 25),
        ("en", "BASE1", "004/102", "holo", "Charizard", "Rare Holo", 6),
        ("ja", "SV4A", "349/190", "holo", "リザードンex", "SAR", 6),
        ("en", "SV03.5", "006/165", "holo", "Charizard ex", "Double rare", 6),
        ("en", "SV03.5", "199/165", "holo", "Charizard ex", "Special illustration rare", 6),
        ("en", "SV03.5", "151/165", "holo", "Mew ex", "Double rare", 151),
        ("en", "SV01", "001/198", "normal", "Pineco", "Common", 204),
        ("en", "SWSH7", "095/203", "holo", "Umbreon VMAX", "Holo Rare VMAX", 197),
        ("en", "SWSH7", "215/203", "holo", "Umbreon VMAX", "Secret Rare", 197),
    ]
    for lang, code, num, var, name, rarity, dex in rows:
        core.import_cards(db, [dict(language=lang, set_code=code, collector_number=num, variant=var,
                                    name=name, rarity=rarity, provenance=P, rights_reference=R,
                                    match_eligible=True)])
        db.execute("INSERT INTO card_facet VALUES (?,?,?,?,?)",
                   (core.card_id(lang, code, num, var), "dex_id", str(dex), P, R))
    for lang, code, name in [("ja", "SV2A", "ポケモンカード151"), ("en", "SV03.5", "151"),
                             ("en", "SV01", "Scarlet & Violet"), ("en", "SWSH7", "Evolving Skies"),
                             ("en", "BASE1", "Base Set")]:
        db.execute("INSERT INTO catalog_set_localized(language,set_code,name,release_date,official_card_count,"
                   "provenance,rights_reference,display_allowed) VALUES (?,?,?,?,?,?,?,0)",
                   (lang, code, name, "2023-06-16", 165, P, R))
    db.execute("INSERT INTO catalog_vocabulary VALUES ('ja','SV2A','ポケモンカード151','set_name','{}')")
    # A one-word placeholder credit that a question can contain incidentally.
    db.execute("INSERT INTO card_facet VALUES (?,?,?,?,?)", ("en:BASE1:004/102:holo", "illustrator", "Japanese", P, R))
    return db


def replay(db, *turns, limit=10):
    return collector_journey.replay(db, {"turns": list(turns), "limit": limit})


def ask(q):
    return {"type": "ask", "question": q}


def reply(t):
    return {"type": "reply", "text": t}


def ids(result):
    return [c["card_id"] for c in result["candidate_cards"]]


def no_authority(result):
    assert result["purchase_ready"] is False and result["physical_copy_verified"] is False
    assert result["prices"] == [] and result["live_offers"] == []
    assert all(not c.get("display_allowed") for c in result["candidate_cards"])


def selftest(db):
    checks = []

    def check(name, condition):
        assert condition, name
        checks.append(name)

    # P1-3 rarity words are a hard qualifier over the reviewed equivalence.
    for q in ["hi! looking for the japanese pikachu AR from 151, how much does it go for?",
              "japanese pikachu illustration rare from 151", "japanese pikachu illustration rares from 151", "japanese pikachu art rare pokemon card 151",
              "ピカチュウ ポケモンカード151 アートレア"]:
        r = replay(db, ask(q))
        check("rarity AR: " + q, ids(r) == [AR] and r["discovery"]["requested_rarity"]["classes"] == ["illustration_rare"])
        check("rarity is not an illustrator: " + q, r["discovery"]["task"] != "artist_cards")
        check("tier match is labelled, not identity: " + q,
              r["candidate_cards"][0]["rarity_match"]["record_rarity"] == "Illustration rare"
              and r["discovery"]["requested_rarity"]["match_scope"].startswith("rarity_tier_only"))
        check("AR typed against a label is a tier equivalent: " + q,
              r["candidate_cards"][0]["rarity_match"]["basis"] == ("exact" if "illustration rare" in q else "reviewed_tier_equivalent"))
        no_authority(r)
    r = replay(db, ask("charizard ex SAR english"))
    check("rarity SAR", ids(r) == [SAR])
    check("SAR typed against an English label is a tier equivalent", r["candidate_cards"][0]["rarity_match"]["basis"] == "reviewed_tier_equivalent")
    r = replay(db, ask("japanese charizard ex SAR"))
    check("SAR typed against the official SAR code is exact", ids(r) == [JA_SAR]
          and r["candidate_cards"][0]["rarity_match"] == {"basis": "exact", "record_rarity": "SAR", "requested_tier": "special_illustration_rare"})
    r = replay(db, ask("charizard ex special illustration rare"))
    check("SIR phrase is not also AR", sorted(ids(r)) == sorted([SAR, JA_SAR]) and r["discovery"]["requested_rarity"]["classes"] == ["special_illustration_rare"])
    check("each card says how its own rarity matched", {c["card_id"]: c["rarity_match"]["basis"] for c in r["candidate_cards"]}
          == {SAR: "exact", JA_SAR: "reviewed_tier_equivalent"})
    check("no card is linked to another by the rarity tier", all(set(c["rarity_match"]) == {"basis", "record_rarity", "requested_tier"} for c in r["candidate_cards"]))
    r = replay(db, ask("japanese pikachu SAR from 151"))
    check("rarity no-match stays a no-match", ids(r) == [] and r["discovery"]["status"] == "no_match")
    r = replay(db, ask("charizard ex AR SAR"))
    check("two rarities are refused, not merged", ids(r) == [])
    r = replay(db, ask("umbreon vmax ultra rare"))
    check("unreviewed rarity words do not filter", sorted(ids(r)) == sorted(["en:SWSH7:095/203:holo", ALT]))
    r = replay(db, ask("sirfetch'd and pikachu"))
    check("SIR inside a name is not a rarity", "requested_rarity" not in r["discovery"])

    # P1-4 "from <numeric title>" is release context.
    r = replay(db, ask("how much is charizard ex 199/165 english from 151"))
    check("from 151 resolves the English release", ids(r) == [SAR] and r["discovery"]["task"] == "exact_coordinates")
    check("identity lookup keeps the name", r["discovery"].get("identity_lookup_query") == "charizard ex 199/165 english")
    r = replay(db, ask("english charizard ex 199/165 from 151 yen"))
    check("a price after from is not a release", ids(r) == [] and r["discovery"]["task"] == "need_release_scope")
    r = replay(db, ask("how much is charizard mystery ex 199/165 english from 151"))
    check("unknown title words stay hard constraints", ids(r) == [])
    r = replay(db, ask("how much is pikachu ex 199/165 english from 151"))
    check("wrong name at the coordinate stays a no-match", ids(r) == [])
    r = replay(db, ask("pikachu from 151"))
    check("ambiguous 151 across languages does not pick one", sorted(ids(r)) == sorted(
        ["en:BASE1:058/102:normal", "ja:SV2A:025/165:normal", "ja:SV2A:025/165:reverse_masterball",
         "ja:SV2A:025/165:reverse_pokeball", AR]))

    # P1-5 clarification replies.
    r = replay(db, ask("how much is charizard ex 199/165"), reply("151"))
    check("bare release reply finds the card on its identity words", ids(r) == [SAR] and r["status"] != "followup_clarification_needed"
          and r["discovery"]["identity_lookup_query"] == "charizard ex 199/165")
    r = replay(db, ask("how much is charizard ex 199/165"), reply("english, set code SV03.5"))
    check("compound release reply", ids(r) == [SAR] and r["scope_filters"] == {"language": "en", "set_code": "SV03.5"})
    r = replay(db, ask("how much is charizard ex 199/165"), reply("the 151 set in english"))
    check("compound prose release reply", ids(r) == [SAR])
    r = replay(db, ask("how much is charizard ex 199/165"), reply("scarlet & violet 151, set code MEW"))
    check("unrecognised MEW refuses the whole reply", r["status"] == "followup_clarification_needed" and ids(r) == [] and r["scope_filters"] == {})
    check("refusal names the unrecognised words", r["next_step"]["prompt"].startswith("“mew” is not a language"))
    r = replay(db, ask("how much is charizard ex 199/165"), reply("scarlet & violet 151"))
    check("two releases in one reply are refused", r["status"] == "followup_clarification_needed")
    goal = ask("hi! looking for the japanese pikachu AR from 151, how much does it go for?")
    r = replay(db, goal, reply("pikachu SV2A 173/165 japanese"))
    check("reply with the goal's own name narrows", ids(r) == [AR] and r["scope_filters"] == {"collector_number": "173/165"})
    r = replay(db, goal, reply("173/165"))
    check("number reply keeps the release and rarity", ids(r) == [AR] and r["discovery"]["task"] == "exact_coordinates")
    r = replay(db, goal, reply("english SV2A"))
    check("a reply contradicting the goal is refused", r["status"] == "followup_clarification_needed" and r["scope_filters"] == {})
    r = replay(db, goal, reply("english 173/165"))
    check("a contradicting part is not silently dropped", r["status"] == "followup_clarification_needed" and r["scope_filters"] == {})
    r = replay(db, goal, reply("charizard SV2A 173/165"))
    check("another character's name is refused", r["status"] == "followup_clarification_needed" and "charizard" in r["next_step"]["prompt"])
    r = replay(db, ask("how much is charizard ex 199/165 english from 151"), reply("charizard ex 199/165"))
    check("a reply that adds nothing stays unusable", r["status"] == "followup_clarification_needed")
    r = replay(db, goal, reply("any other pikachu cards from 151"))
    check("a new question as a reply is refused", r["status"] == "followup_clarification_needed")
    r = replay(db, goal, reply("yes"))
    check("yes selects the single shown AR", r["status"] == "catalog_target_selected" and r["selected_catalog_target"]["card_id"] == AR)

    # Alternate art is reported, never guessed.
    r = replay(db, ask("umbreon vmax alt art evolving skies"))
    check("alt art keeps every record", sorted(ids(r)) == sorted(["en:SWSH7:095/203:holo", ALT]))
    check("alt art is reported unsupported", r["discovery"]["unsupported_requested_qualifiers"] == ["alternate_art"])
    check("alt art blocks selection until a number is given", "alternate_art_not_catalogued" in r["selection_blockers"])
    r = replay(db, ask("umbreon vmax alt art evolving skies"), reply("215/203"))
    check("printed number resolves the alt art", ids(r) == [ALT] and r["selection_allowed"])
    no_authority(r)
    return dict(source_identity(), selftest="PASS", checks=len(checks))


def source_identity():
    return {
        "fixture": "synthetic-native-dex-persona-countermodel",
        "live_catalog_evidence": False, "public_display_rights": False, "physical_copy_verified": False,
        "active_modules": {str(Path(m.__file__).resolve().relative_to(ROOT)):
                           hashlib.sha256(Path(m.__file__).read_bytes()).hexdigest() for m in MODULES},
    }


def main():
    def deny(*_args, **_kwargs):
        raise AssertionError("offline persona bridge prohibits network")

    with patch.object(socket.socket, "connect", deny), patch.object(socket, "getaddrinfo", deny):
        request = json.load(sys.stdin) if not sys.stdin.isatty() else {"operation": "selftest"}
        db = catalog()
        try:
            operation = request["operation"]
            if operation == "selftest":
                result = selftest(db)
            elif operation == "replay":
                try:
                    result = collector_journey.replay(db, request["request"])
                except ValueError as error:
                    result = {"error": str(error)}
            else:
                raise ValueError("unsupported offline operation")
            print(json.dumps(result, ensure_ascii=False))
        finally:
            db.close()


if __name__ == "__main__":
    main()
