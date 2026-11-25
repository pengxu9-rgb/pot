"""A listing title naming one mirror pattern contradicts a target of another finish (negative evidence only)."""
import unittest

from pokemon_index.listing_evidence import FIELDS, identity_evidence


def target(finish):
    value = {"card_id": f"ja:SV2A:025/165:{finish}", "language": "ja", "set_code": "SV2A",
             "collector_number": "025/165", "finish": finish, "edition": None, "evidence_ref": "catalog:synthetic"}
    assert set(FIELDS) <= set(value)
    return value


def evidence(title, finish):
    raw = {"title": title, "scope": "listing", "native_id": "synthetic-1"}
    return identity_evidence(raw, "snkrdunk", "https://snkrdunk.com/apparels/synthetic/used/1",
                             "2026-11-25T00:00:00+00:00", target(finish))


class TitleMirrorConflict(unittest.TestCase):
    def test_master_ball_mirror_title_conflicts_with_the_plain_card(self):
        # Live 25 Nov: this title sat among the plain card's offers as a 250,000 yen PSA 10 claim.
        result = evidence("Pikachu C: Master Ball Mirror[SV2a 025/165](Pokemon Card 151)", "normal")
        self.assertEqual(result["status"], "conflict")
        self.assertIn("finish", result["conflicting_fields"])
        self.assertNotIn("finish", result["missing_fields"])

    def test_japanese_pattern_names_conflict_too(self):
        self.assertEqual(evidence("ピカチュウ マスターボールミラー SV2a 025/165", "normal")["status"], "conflict")
        self.assertEqual(evidence("ピカチュウ モンスターボールミラー SV2a 025/165", "reverse_masterball")["status"], "conflict")

    def test_a_title_never_proves_a_printing_or_conflicts_without_a_clear_single_pattern(self):
        for title, finish in [
                ("Pikachu C: Master Ball Mirror[SV2a 025/165]", "reverse_masterball"),  # agrees: still only a candidate
                ("ピカチュウ C [SV2a 025/165]", "normal"),                                # no pattern named
                ("Pikachu not master ball SV2a 025/165", "normal"),                     # negated
                ("Pikachu master ball / poke ball set SV2a 025/165", "normal"),         # two patterns
                ("ピカチュウ ミラー SV2a 025/165", "reverse_pokeball")]:                 # generic mirror word
            with self.subTest(title=title, finish=finish):
                self.assertEqual(evidence(title, finish)["status"], "candidate")


if __name__ == "__main__":
    unittest.main()
