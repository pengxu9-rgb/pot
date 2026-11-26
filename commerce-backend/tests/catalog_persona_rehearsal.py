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
EN_IR = "en:SV03.5:173/165:holo"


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
        ("en", "SV03.5", "173/165", "holo", "Pikachu", "Illustration rare", 25),
        ("en", "SV08", "057/191", "holo", "Pikachu ex", "Double rare", 25),
        ("en", "SV03.5", "150/165", "holo", "Unown ?", "Common", 201),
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
         "ja:SV2A:025/165:reverse_pokeball", AR, EN_IR, "en:SV08:057/191:holo"]))

    # P1-5 clarification replies.
    r = replay(db, ask("how much is charizard ex 199/165 english"), reply("151"))
    check("bare release reply finds the card on its identity words", ids(r) == [SAR] and r["status"] != "followup_clarification_needed"
          and r["discovery"]["identity_lookup_query"] == "charizard ex 199/165 english")
    r = replay(db, ask("how much is charizard ex 199/165"), reply("151"))
    check("P0-4 bare 151 with no language is refused, not picked", r["status"] == "followup_clarification_needed"
          and r["scope_filters"] == {} and "names more than one release" in r["next_step"]["prompt"])
    r = replay(db, ask("how much is charizard ex 199/165"), reply("english, set code SV03.5"))
    check("compound release reply", ids(r) == [SAR] and r["scope_filters"] == {"language": "en", "set_code": "SV03.5"})
    for text in ["the 151 set", "from 151", "151 set please"]:
        r = replay(db, ask("how much is charizard ex 199/165"), reply(text))
        check("P0-4 language-ambiguous release reply is refused: " + text, r["status"] == "followup_clarification_needed"
              and r["scope_filters"] == {} and "names more than one release" in r["next_step"]["prompt"])
    r = replay(db, ask("japanese pikachu 025/165"), reply("the 151 set"))
    check("P0-4 the goal's language disambiguates the reply", r["scope_filters"] == {"set_code": "SV2A"}
          and sorted(ids(r)) == ["ja:SV2A:025/165:normal", "ja:SV2A:025/165:reverse_masterball", "ja:SV2A:025/165:reverse_pokeball"])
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

    # P0-1: a trailing price frame never removes the words after it.
    for q in ["english 199/165 from 151, how much is it for the pikachu ex",
              "english 025/165 from 151 how much would they be for the mew",
              "charizard ex 199/165 english from 151, how much is it for the mystery variant"]:
        r = replay(db, ask(q))
        kept = r["discovery"].get("identity_lookup_query") or q
        check("P0-1 words after a frame stay constraints: " + q, ids(r) == []
              and all(w in kept for w in q.split()[-2:]))
        r = replay(db, ask(q), reply("yes"))
        check("P0-1 yes cannot select after a dropped name: " + q, r["selected_catalog_target"] is None)
    q = "english 199/165 from 151, how much is it for the pikachu ex"
    identity = collector_discovery.identity_lookup_query(db, q, ["en"], "SV03.5")
    check("P0-1 the trailing frame leaves a following name in place", identity is not None
          and identity.endswith("how much is it for the pikachu ex"))
    saved = collector_discovery._TRAILING_FRAMES
    try:
        # Defence in depth: even an over-matching frame cannot drop a name.
        collector_discovery._TRAILING_FRAMES = (r'[\s,]*how\s+much\b.*$',) + saved[1:]
        check("P0-1 the removal guard refuses a retry that drops a name",
              collector_discovery.identity_lookup_query(db, q, ["en"], "SV03.5") is None)
    finally:
        collector_discovery._TRAILING_FRAMES = saved
    r = replay(db, ask("japanese pikachu from 151"), reply("025/165 173/165"))
    check("two numbers in one reply are refused", r["status"] == "followup_clarification_needed" and r["scope_filters"] == {})
    for q in ["english charizard ex 199/165 from 151, how much does it go for?",
              "charizard ex 199/165 from 151 in english",
              "hi! do you have the charizard ex 199/165 from 151 in english?",
              "english charizard ex 199/165 from the 151 set",
              "how much does it cost, english charizard ex 199/165 from 151"]:
        r = replay(db, ask(q))
        check("frame or phrasing around identity words: " + q, ids(r) == [SAR])

    # P0-2: a negated or excluded rarity never filters positively.
    for q in ["english charizard ex from 151 without the SAR", "japanese pikachu from 151 but no AR please",
              "japanese pikachu from 151 other than AR", "japanese pikachu from 151, not the illustration rare",
              "japanese pikachu from 151 except the AR", "ピカチュウ ポケモンカード151 AR以外"]:
        r = replay(db, ask(q))
        check("P0-2 negated rarity is refused: " + q, ids(r) == [] and r["discovery"]["requested_rarity"].get("negated") is True)
        r = replay(db, ask(q), reply("yes"))
        check("P0-2 yes cannot select a negated rarity: " + q, r["selected_catalog_target"] is None)

    # P0-3: a reply name must be the goal's own wording, not just its species.
    r = replay(db, ask("english pikachu from 151"), reply("pikachu ex 173/165"))
    check("P0-3 'pikachu ex' does not repeat 'pikachu'", r["status"] == "followup_clarification_needed"
          and r["scope_filters"] == {} and r["selected_catalog_target"] is None)
    r = replay(db, ask("english pikachu ex 173/165 from 151"))
    check("P0-3 the one-question form is a no-match", ids(r) == [])
    r = replay(db, ask("english pikachu from 151"), reply("pikachu 173/165"))
    check("P0-3 the goal's own name still narrows", ids(r) == [EN_IR] and r["scope_filters"] == {"collector_number": "173/165"})

    # P1-1: polite "sir" is not a rarity; "SIR" written as a code is.
    r = replay(db, ask("hello sir, looking for japanese pikachu from 151"))
    check("P1-1 polite sir is not SIR", "requested_rarity" not in r["discovery"] and len(ids(r)) == 4)
    r = replay(db, ask("english charizard ex SIR"))
    check("P1-1 SIR as a code still filters", ids(r) == [SAR])
    # P1-4: plural codes.
    r = replay(db, ask("english charizard ex SIRs"))
    check("P1-4 plural SIRs", ids(r) == [SAR])
    r = replay(db, ask("japanese pikachu IRs from 151"))
    check("P1-4 plural IRs", ids(r) == [AR])
    # P1-3: a rarity goal stays on the strict path instead of recommendations.
    r = replay(db, ask("Recommend Japanese pikachu AR cards"))
    check("P1-3 recommendation goal keeps the rarity", ids(r) == [AR] and r["recommendation"] is None)
    r = replay(db, ask("Recommend Japanese pikachu AR cards"),
               {"type": "preferences", "preferences": {"collecting": {"preferred_releases": [{"language": "ja", "set_code": "SV2A"}]}}})
    check("P1-3 preferences do not switch a rarity goal to recommendations", ids(r) == [AR] and r["recommendation"] is None)
    # P2 phrase edges.
    r = replay(db, ask("english charizard ex full art rare from 151"))
    check("full art rare is not AR, and is reported", "requested_rarity" not in r["discovery"]
          and r["discovery"]["unsupported_requested_rarity_words"] == ["full art"])
    # Rarity words outside the reviewed table are reported, never filter.
    r = replay(db, ask("english charizard ex ultra rare from 151"))
    check("ultra rare is reported, not silently dropped", sorted(ids(r)) == sorted(["en:SV03.5:006/165:holo", SAR])
          and r["discovery"]["unsupported_requested_rarity_words"] == ["ultra rare"]
          and r["explicit_pick_required"] == ["rarity_not_in_reviewed_table"] and "ultra rare" in r["next_step"]["prompt"])
    r = replay(db, ask("english charizard ex ultra rare from 151"), reply("yes"))
    check("a yes cannot confirm an unreviewed rarity", r["selected_catalog_target"] is None)
    r = replay(db, ask("english pikachu ex ultra rare"))
    check("single-card unreviewed rarity still needs an explicit pick", ids(r) == ["en:SV08:057/191:holo"]
          and r["explicit_pick_required"] == ["rarity_not_in_reviewed_table"])
    r = replay(db, ask("english pikachu ex ultra rare"), reply("yes"))
    check("a yes on the single card is refused, not an error", r["status"] == "followup_clarification_needed" and r["selected_catalog_target"] is None)
    r = replay(db, ask("english pikachu ex ultra rare"), {"type": "select", "card_id": "en:SV08:057/191:holo"})
    check("an explicit pick of that card works", r["status"] == "catalog_target_selected"
          and r["target_intent"]["unverified_requested_qualifiers"] == ["rarity_not_in_reviewed_table"])
    r = replay(db, ask("japanese pikachu CHR from 151"))
    check("CHR as a code is reported", r["discovery"]["unsupported_requested_rarity_words"] == ["chr"])
    r = replay(db, ask("is ur charizard ex from 151 english"))
    check("lowercase ur is not a rarity", "unsupported_requested_rarity_words" not in r["discovery"])
    r = replay(db, ask("how much is charizard ex SR 199/165 from 151 english"))
    check("with an exact number an unreviewed rarity word is reported but not blocking", ids(r) == [SAR]
          and r["explicit_pick_required"] == [] and r["discovery"]["unsupported_requested_rarity_words"] == ["sr"])
    r = replay(db, ask("english charizard ex SAR ultra rare"))
    check("a reviewed tier still filters beside a reported word", ids(r) == [SAR])
    # Sentence punctuation after a removed release goes with it.
    r = replay(db, ask("english charizard ex 199/165 from 151?"))
    check("'from 151?' finds the card", ids(r) == [SAR])
    q = "how much is unown ? 150/165 from 151 english"
    identity = collector_discovery.identity_lookup_query(db, q, ["en"], "SV03.5")
    check("a card title's own '?' stays a title word", identity == "unown ? 150/165 english")
    r = replay(db, ask(q))
    check("Unown ? still resolves", ids(r) == ["en:SV03.5:150/165:holo"])
    r = replay(db, ask("umbreon vmax alternate artwork evolving skies"))
    check("alternate artwork is reported", "alternate_art_not_catalogued" in r["explicit_pick_required"])
    for q in ["english charizard from 151 euros", "english pikachu from 151.50"]:
        r = replay(db, ask(q))
        check("a price after from is not a release: " + q, len({c["set_code"] for c in r["candidate_cards"]}) > 1)
    r = replay(db, ask("charizard ex AR SAR"))
    check("two rarities ask, not 'nothing exists'", r["discovery"]["status"] == "clarification_needed"
          and r["next_step"]["prompt"].startswith("Choose one rarity"))
    check("P1-2 rarity prefilter keeps evidence-only and pinned-code candidates", prefilter_selftest())

    # Alternate art is reported, never guessed.
    r = replay(db, ask("umbreon vmax alt art evolving skies"))
    check("alt art keeps every record", sorted(ids(r)) == sorted(["en:SWSH7:095/203:holo", ALT]))
    check("alt art is reported unsupported", r["discovery"]["unsupported_requested_qualifiers"] == ["alternate_art"])
    check("alt art needs an explicit pick, not a yes", r["explicit_pick_required"] == ["alternate_art_not_catalogued"]
          and r["selection_blockers"] == [] and r["selection_allowed"] is True
          and r["next_step"]["prompt"].startswith("The catalog has no alternate-art field"))
    picked = replay(db, ask("umbreon vmax alt art evolving skies"), {"type": "select", "card_id": ALT})
    check("an explicit pick of the shown alt art works and stays reported", picked["status"] == "catalog_target_selected"
          and picked["selected_catalog_target"]["card_id"] == ALT and picked["selection_blockers"] == []
          and picked["selection_allowed"] is True and picked["target_intent"]["unverified_requested_qualifiers"] == ["alternate_art"])
    r = replay(db, ask("umbreon vmax alt art evolving skies 215/203"), reply("yes"))
    check("yes after an exact number still selects (number is the identity)", r["status"] == "catalog_target_selected"
          and r["selected_catalog_target"]["card_id"] == ALT and r["target_intent"]["unverified_requested_qualifiers"] == ["alternate_art"])
    r = replay(db, ask("umbreon vmax alt art 215/203"), reply("yes"))
    check("yes without a release is still refused", r["status"] == "followup_clarification_needed" and r["selected_catalog_target"] is None)
    r = replay(db, ask("umbreon vmax alt art evolving skies"), reply("215/203"))
    check("printed number resolves the alt art", ids(r) == [ALT] and r["selection_allowed"])
    no_authority(r)
    return dict(source_identity(), selftest="PASS", checks=len(checks))


def prefilter_selftest():
    """_rarity_candidates must be a superset of possible effective-rarity matches."""
    db = sqlite3.connect(":memory:")
    db.row_factory = sqlite3.Row
    core.init_db(db)
    for num, rarity in [("001/010", "Common"), ("002/010", "rare_ar"), ("003/010", "Common"), ("004/010", "Illustration rare")]:
        core.import_cards(db, [dict(language="ja", set_code="T1", collector_number=num, variant="holo", name="テスト",
                                    rarity=rarity, provenance=P, rights_reference=R, match_eligible=True)])
    db.execute("INSERT INTO card_metadata_evidence VALUES (?,?,?,?)",
               ("synthetic:evidence:1", "ja:T1:003/010:holo", 1, json.dumps({"official": {"rarity": "AR"}})))
    rows = list(db.execute("SELECT * FROM card ORDER BY card_id"))
    labels = dict((k, v) for k, _, v in collector_discovery.RARITY_EQUIVALENCE)["illustration_rare"]
    got = collector_discovery._rarity_candidates(db, rows, labels)
    return got == {"ja:T1:002/010:holo", "ja:T1:003/010:holo", "ja:T1:004/010:holo"}


def determinism(db):
    """Order-sensitive replies whose result must not depend on PYTHONHASHSEED."""
    cases = [[ask("how much is charizard ex 199/165"), reply("the 151 set")],
             [ask("how much is charizard ex 199/165"), reply("151")],
             [ask("pikachu 025/165"), reply("from 151")],
             [ask("japanese pikachu 025/165"), reply("the 151 set")],
             [ask("hi! looking for the japanese pikachu AR from 151, how much does it go for?"), reply("pikachu SV2A 173/165 japanese")]]
    out = []
    for turns in cases:
        r = replay(db, *turns)
        out.append([r["status"], r["scope_filters"], ids(r), (r.get("next_step") or {}).get("prompt")])
    return {"determinism": hashlib.sha256(json.dumps(out, ensure_ascii=False, sort_keys=True).encode()).hexdigest(), "cases": out}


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
            elif operation == "determinism":
                result = determinism(db)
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
