"""Card printing search wording and English title checks for Mercari and SNKRDUNK. Offline fixtures."""
import copy
from datetime import datetime, timezone
import unittest
from unittest.mock import patch

from pokemon_index.commerce_loop import CommerceLoop
from pokemon_index.marketplace_query import SPECIES, TitleRule, english_card_search

EN_CARD = "en:SV03.5:199/165:holo"
EN_QUERY = "Charizard ex SV03.5 199/165"


class SearchWordingTests(unittest.TestCase):
    def test_an_english_card_is_searched_by_its_japanese_name_and_printed_number(self):
        mercari = english_card_search("mercari", EN_CARD, EN_QUERY)
        self.assertEqual(mercari.query, "リザードンex 199/165 英語版")
        self.assertEqual(mercari.rule.names, ("リザードン", "Charizard"))
        # SNKRDUNK searches product names; 英語版 is not added there, the title rule still requires it.
        self.assertEqual(english_card_search("snkrdunk", EN_CARD, EN_QUERY + " PSA 10").query, "リザードンex 199/165 PSA 10")
        self.assertEqual(english_card_search("mercari", EN_CARD, EN_QUERY + " PSA 10").query, "リザードンex 199/165 英語版 PSA 10")

    def test_mechanic_suffixes_and_unusual_species_names(self):
        for name, card, expected in (
                ("Charizard VMAX", "en:SWSH35:074/073:holo", "リザードンVMAX 074/073"),
                ("Charizard-GX", "en:SM115:009/068:holo", "リザードンGX 009/068"),
                ("Mewtwo V", "en:PGO:030/078:holo", "ミュウツーV 030/078"),
                ("Mew", "en:SV03.5:151/165:holo", "ミュウ 151/165"),
                ("Pikachu", "en:SV03.5:025/165:normal", "ピカチュウ 025/165"),
                ("Nidoran♀", "en:BASE1:055/102:normal", "ニドラン♀ 055/102"),
                ("Mr. Mime", "en:JU:006/064:holo", "バリヤード 006/064"),
                ("Type: Null", "en:SM2:114/145:normal", "タイプ:ヌル 114/145")):
            set_code, number = card.split(":")[1:3]
            with self.subTest(name):
                self.assertEqual(english_card_search("snkrdunk", card, f"{name} {set_code} {number}").query, expected)

    def test_a_name_that_is_not_a_plain_species_keeps_its_english_wording(self):
        for name in ("Dark Charizard", "Radiant Charizard", "Professor's Research", "Charizard & Braixen-GX", "Charizard ex ex"):
            with self.subTest(name):
                plan = english_card_search("mercari", "en:XY:001/100:holo", f"{name} XY 001/100")
                self.assertEqual((plan.query, plan.rule.names), (f"{name} 001/100 英語版", (name,)))

    def test_everything_else_keeps_the_request_query(self):
        for source, card, query in (
                ("ebay_us", EN_CARD, EN_QUERY), ("shopify", EN_CARD, EN_QUERY),
                ("mercari", "ja:SV2A:201/165:holo", "リザードンex SV2A 201/165"),
                ("mercari", EN_CARD, "Charizard ex 199/165"),           # set code missing: not the app's wording
                ("mercari", EN_CARD, "SV03.5 199/165"),                 # no name
                ("mercari", EN_CARD, EN_QUERY + " cheap"),              # extra words beyond a grade
                ("mercari", EN_CARD, EN_QUERY + " SV03.5 199/165"),     # repeated identity
                ("mercari", "en:SV03.5:199/165", EN_QUERY), ("mercari", None, EN_QUERY), ("mercari", EN_CARD, None)):
            with self.subTest(source=source, card=card, query=query):
                self.assertIsNone(english_card_search(source, card, query))

    def test_the_species_table_is_the_reviewed_file(self):
        self.assertEqual(len(SPECIES), 1025)
        self.assertEqual(SPECIES["charizard"], ("Charizard", "リザードン"))


class TitleRuleTests(unittest.TestCase):
    rule = TitleRule(("リザードン", "Charizard"))

    def test_english_copies_that_name_the_card_pass(self):
        for title in ("【英語版】リザードンex SIR 199/165 151", "Charizard ex 199/165 English PSA10",
                      "ポケモンカード 英語 リザードン ex SIR", "リザードンex 199/165 英語版 by メルカリ",
                      "ｃｈａｒｉｚａｒｄ ex 199/165 ＥＮＧＬＩＳＨ",
                      'Charizard ex SIR [MEW EN 199/165](Scarlet & Violet "151")'):  # SNKRDUNK's English product name
            with self.subTest(title):
                self.assertTrue(self.rule.matches(title))

    def test_japanese_unmarked_mixed_language_and_other_pokemon_fail(self):
        for title in ("リザードンex SAR 199/165",                       # no language: on these sites that is the Japanese printing
                      "リザードンex 199/165 英語版 日本語版 2枚",          # two languages
                      "Charizard ex 199/165 Korean English",
                      "リザードン 英語版 中国語",
                      "メガリザードンX ex 英語版",                        # another Pokémon whose name contains this one
                      "Charizardite English", "ヒトカゲ 英語版", "", None,
                      "リザードンex SAR [SV2a 201/165]",                   # SNKRDUNK's Japanese product name
                      "Charizard ex [MEW KR 199/165]", "Charizard ex EN 199/165",  # EN only counts inside the set bracket
                      "Charizard ex SIR [MEW EN 199/165] 日本語版"):
            with self.subTest(title):
                self.assertFalse(self.rule.matches(title))

    def test_a_short_name_inside_a_longer_one_does_not_count(self):
        mew = TitleRule(("ミュウ", "Mew"))
        self.assertFalse(mew.matches("ミュウツー 英語版"))
        self.assertFalse(mew.matches("Mewtwo English"))
        self.assertTrue(mew.matches("ミュウ ex 英語版 151/165"))


class Clock:
    def __init__(self):
        self.instant = datetime.now(timezone.utc).replace(microsecond=0)

    def __call__(self):
        return self.instant.isoformat()


def row(native, title):
    return {"source": "mercari", "native_id": native, "url": f"https://jp.mercari.com/item/{native}", "title": title,
            "price_minor": 52000, "currency": "JPY", "availability": "in_stock", "status": "on_sale",
            "grade_company": "RAW", "grade_value": "raw", "scope": "listing", "certificate_number_claim": None,
            "marketplace_quality": {}, "evidence_ref": "test:evidence"}


class Producer:
    def __init__(self, clock, rows, status="ok"):
        self.clock, self.rows, self.status, self.calls = clock, rows, status, []
        self.limits = []

    def search(self, source, query, limit=5):
        self.calls.append((source, query))
        self.limits.append(limit)
        rows = [copy.deepcopy(r) | {"source": source, "observed_at": self.clock()} for r in self.rows]
        return {"status": self.status, "message": "public_html_research", "listings": rows[:limit]}

    def detail(self, url):
        raise AssertionError("not used")


class ResearchTests(unittest.TestCase):
    def setUp(self):
        self.clock = Clock()
        for target in ("socket.create_connection", "socket.socket.connect"):
            guard = patch(target, side_effect=AssertionError("no external calls"))
            guard.start()
            self.addCleanup(guard.stop)

    def research(self, rows, card=EN_CARD, query=EN_QUERY, platforms=("mercari",), status="ok"):
        producer = Producer(self.clock, rows, status)
        report = CommerceLoop(producer, now=self.clock).research(
            "owner-a", {"card_id": card, "query": query, "platforms": list(platforms)})
        return producer, report

    def test_research_sends_the_japanese_wording_and_drops_listings_that_fail_the_rule(self):
        rows = [row("m1", "【英語版】リザードンex SIR 199/165"), row("m2", "リザードンex SAR 199/165"),
                row("m3", "メガリザードンX ex 199/165 英語版")]
        producer, report = self.research(rows)
        self.assertEqual(producer.calls, [("mercari", "リザードンex 199/165 英語版")])
        self.assertEqual([offer["native_id"] for offer in report["offers"]], ["m1"])
        self.assertEqual(report["platforms"][0]["status"], "ok")

    def test_when_every_listing_fails_the_rule_the_source_says_no_matching_listing(self):
        producer, report = self.research([row("m2", "リザードンex SAR 199/165")])
        self.assertEqual(report["offers"], [])
        self.assertEqual((report["platforms"][0]["status"], report["platforms"][0]["reason_code"]), ("blocked", "query_mapping_required"))
        # A partial read keeps its own status: some pages could not be read, so "no match" is not established.
        _, partial = self.research([row("m2", "リザードンex SAR 199/165")], status="partial")
        self.assertEqual(partial["platforms"][0]["status"], "partial")

    def test_japanese_mirror_variants_reach_each_source_before_its_listing_limit(self):
        platforms = ("snkrdunk", "mercari")
        query = "ピカチュウ SV2A 025/165 PSA 10"
        for variant, suffix in (("normal", ""), ("reverse_masterball", " マスターボールミラー"),
                                ("reverse_pokeball", " モンスターボールミラー")):
            with self.subTest(variant=variant):
                producer, _ = self.research([], card=f"ja:SV2A:025/165:{variant}", query=query, platforms=platforms)
                self.assertEqual(producer.calls, [(source, query + suffix) for source in platforms])
                self.assertEqual(producer.limits, [3, 3])
        different = "ピカチュウ SV2A 173/165"
        producer, _ = self.research([], card="ja:SV2A:025/165:reverse_masterball", query=different, platforms=platforms)
        self.assertEqual(producer.calls, [(source, different) for source in platforms])

    def test_team_rocket_dark_charizard_keeps_english_and_japanese_copies_separate(self):
        rows = [row("m1", "わるいリザードン(英語版) 21/82 PSA9"),
                row("m2", "わるいリザードン 21/82 日本語版"), row("m3", "リザードン 英語版 21/82")]
        producer, report = self.research(rows, card="en:BASE5:021/082:normal", query="Dark Charizard BASE5 021/082")
        self.assertEqual(producer.calls, [("mercari", "わるいリザードン 21/82 英語版")])
        self.assertEqual([offer["native_id"] for offer in report["offers"]], ["m1"])
        producer, _ = self.research([], card="en:BASE5:021/082:normal", query="Dark Charizard BASE5 021/082",
                                    platforms=("snkrdunk",))
        self.assertEqual(producer.calls, [("snkrdunk", "わるいリザードン 21/82")])
        plan = english_card_search("mercari", "en:BASE5:004/082:holo", "Dark Charizard BASE5 004/082")
        self.assertEqual(plan.query, "わるいリザードン 4/82 英語版")

    def test_a_japanese_card_and_shopify_are_unchanged(self):
        producer, report = self.research([row("m2", "リザードンex SAR 201/165")], card="ja:SV2A:201/165:holo",
                                         query="リザードンex SV2A 201/165")
        self.assertEqual(producer.calls, [("mercari", "リザードンex SV2A 201/165")])
        self.assertEqual(len(report["offers"]), 1)
        producer, _ = self.research([row("m1", "【英語版】リザードンex SIR 199/165")], platforms=("snkrdunk", "mercari"))
        self.assertEqual(producer.calls, [("snkrdunk", "リザードンex 199/165"), ("mercari", "リザードンex 199/165 英語版")])


if __name__ == "__main__":
    unittest.main()
