"""Exercise the production catalog journey with a small, offline printing catalog."""
from contextlib import closing
from pathlib import Path
import sqlite3
import sys
import unittest

from qualify_catalog_delta import check_exact_printing_phrases

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'catalog-backend'))
from pokemon_index import collector_journey, core


class ExactPrintingSearchTests(unittest.TestCase):
    def test_qualified_shiny_v_ids_cannot_broaden_to_the_set(self):
        prefix = 'en:SWSH4.5SV:'
        v = prefix + 'SV105/00122:holo'
        vmax = prefix + 'SV106/00122:holo'
        with closing(sqlite3.connect(':memory:')) as db:
            db.row_factory = sqlite3.Row
            core.init_db(db)
            for number, name, rarity in [('SV105/00122', 'Rillaboom V', 'Shiny rare V'),
                                         ('SV106/00122', 'Rillaboom VMAX', 'Shiny rare VMAX')]:
                core.import_cards(db, [dict(language='en', set_code='SWSH4.5SV',
                    collector_number=number, variant='holo', name=name, rarity=rarity,
                    provenance='synthetic:exact-search', rights_reference='synthetic:no-display',
                    match_eligible=True)])
            revision = collector_journey.catalog_revision(db)
            for number, expected in [('SV105/00122', [v]), ('SV106/00122', [])]:
                question = 'English shiny Rillaboom V SWSH4.5SV ' + number
                result = collector_journey.replay(db, {'turns': [
                    {'type': 'ask', 'question': question}]}, revision=revision)
                self.assertEqual(result['discovery']['task'], 'exact_coordinates')
                self.assertEqual([c['card_id'] for c in result['candidate_cards']], expected)
            for cid, phrase, expected in [
                (v, 'shiny', [v]), (v, 'shiny rare V?', [v]),
                (vmax, 'shiny rare VMAX', [vmax]), (v, 'shiny rare VMAX', []),
                (vmax, 'shiny rare V', []), (v, 'Master Ball mirror', []),
                (v, 'not shiny', []),
            ]:
                with self.subTest(printing=cid, qualifier=phrase):
                    result = collector_journey.replay(db, {'turns': [
                        {'type': 'ask', 'question': cid + ' ' + phrase}]}, revision=revision)
                    self.assertEqual([c['card_id'] for c in result['candidate_cards']], expected)
                    self.assertIsNone(result['target_intent'])
            for reply, expected in [('shiny rare V?', [v]), ('shiny rare VMAX?', [])]:
                result = collector_journey.replay(db, {'turns': [
                    {'type': 'ask', 'question': v}, {'type': 'reply', 'text': reply}]}, revision=revision)
                self.assertEqual([c['card_id'] for c in result['candidate_cards']], expected)

    def test_shiny_and_ball_finish_phrases(self):
        rows = [
            ('ja', 'SV4A', '236/190', 'holo', 'ピカチュウ', 'S'),
            ('ja', 'TEST', '237/190', 'holo', 'ピカチュウ', 'S'),
            ('en', 'SV04.5', '131/091', 'holo', 'Pikachu', 'Shiny rare'),
            ('en', 'SV04.5', '216/091', 'holo', 'Mew ex', 'Shiny Ultra Rare'),
            ('ja', 'SV2A', '025/165', 'normal', 'ピカチュウ', 'C'),
            ('ja', 'SV2A', '025/165', 'reverse_masterball', 'ピカチュウ', 'C'),
            ('ja', 'SV2A', '025/165', 'reverse_pokeball', 'ピカチュウ', 'C'),
        ]
        with closing(sqlite3.connect(':memory:')) as db:
            db.row_factory = sqlite3.Row
            core.init_db(db)
            for language, code, number, variant, name, rarity in rows:
                core.import_cards(db, [dict(language=language, set_code=code, collector_number=number,
                    variant=variant, name=name, rarity=rarity, provenance='synthetic:exact-search',
                    rights_reference='synthetic:no-display', match_eligible=True)])
                db.execute('INSERT INTO card_facet VALUES (?, ?, ?, ?, ?)', (
                    core.card_id(language, code, number, variant), 'dex_id', '151' if name == 'Mew ex' else '25',
                    'synthetic:exact-search', 'synthetic:no-display'))
            revision = collector_journey.catalog_revision(db)
            check_exact_printing_phrases(lambda payload: collector_journey.replay(db, payload, revision=revision))
            unknown_rarity = core.catalog_search_internal(db, '色違いのピカチュウ TEST 237/190')
            self.assertEqual(unknown_rarity['cards'], [])
            self.assertEqual(unknown_rarity['total'], 0)


if __name__ == '__main__':
    unittest.main()
