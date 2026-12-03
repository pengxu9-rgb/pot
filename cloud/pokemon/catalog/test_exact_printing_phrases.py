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

    def test_explorer_search_by_species_and_rarity_without_a_number(self):
        jp = 'ja:SV4A:236/190:holo'
        en = 'en:SV04.5:131/091:holo'
        unmapped = 'ja:TEST:237/190:holo'
        trainer = 'en:TEST:001/100:normal'
        punctuation = 'en:TEST:004/100:normal'
        unown = 'en:TEST:005/100:normal'
        mime_jr = 'en:TEST:006/100:holo'
        shiny_scyther = 'en:SMA:SV1/094:standard'
        rows = [
            (jp, 'ピカチュウ', 'S', 25),
            (unmapped, 'ピカチュウ', 'S', 25),
            (en, 'Pikachu', 'Shiny rare', 25),
            ('ja:TEST:238/190:holo', 'ピカチュウ', 'C', 25),
            ('en:TEST:002/100:holo', 'Mewtwo', 'Shiny rare', 150),
            ('en:TEST:003/100:holo', 'Pikachu', 'Shiny rare', 26),
            (trainer, 'Shiny Charm', 'Uncommon', None),
            (punctuation, 'Imakuni?', 'Uncommon', None),
            (unown, 'Unown ?', 'Uncommon', 201),
            (mime_jr, 'Mime Jr.', 'Shiny rare', 439),
            ('en:SV2A:007/100:normal', 'Pikachu', 'C', 25),
            (shiny_scyther, 'Scyther', 'Shiny rare', 123),
            ('en:MEW:008/100:holo', 'Scyther', 'Shiny rare', 123),
            ('en:N:009/100:holo', 'Scyther', 'Shiny rare', 123),
            ('en:EX:010/100:holo', 'Scyther', 'Shiny rare', 123),
            ('en:TEST:011/100:normal', 'N', 'Uncommon', None),
        ]
        with closing(sqlite3.connect(':memory:')) as db:
            db.row_factory = sqlite3.Row
            core.init_db(db)
            for cid, name, rarity, dex in rows:
                language, code, number, variant = cid.split(':')
                core.import_cards(db, [dict(language=language, set_code=code, collector_number=number,
                    variant=variant, name=name, rarity=rarity, provenance='synthetic:explorer',
                    rights_reference='synthetic:no-display', match_eligible=True)])
                if dex is not None:
                    db.execute('INSERT INTO card_facet VALUES (?, ?, ?, ?, ?)',
                               (cid, 'dex_id', str(dex), 'synthetic:explorer', 'synthetic:no-display'))
            for query, expected in [
                ('ja shiny Pikachu', [jp]), ('Japanese shiny Pikachu', [jp]),
                ('Japanese shiny Pikachu?', [jp]), ('ja shiny Pikachu?', [jp]),
                ('Japanese shiny Pikachu.', [jp]), ('ja ピカチュウの色違い！', [jp]),
                ('日本語版 ピカチュウの色違い？', [jp]), ('ja ピカチュウの色違い？', [jp]),
                ('Japanese shiny Pikachu SV4A 236/190', [jp]), ('ja shiny Pikachu SV4A 236/190', [jp]),
                ('English shiny Pikachu SV4A 236/190', []), ('en shiny Pikachu SV4A 236/190', []),
                ('ja shiny Pikachu SV4a', [jp]), ('Japanese shiny Pikachu SV4a?', [jp]),
                ('ja shiny Pikachu SV2A', []), ('ja shiny Pikachu SV4a SV2A', []),
                ('ja shiny Pikachu unknownset', []), ('ja shiny Pikachu unknownset?', []),
                ('ja shiny Pikachu Mew', []), ('ja not shiny Pikachu?', []),
                ('Imakuni?', [punctuation]), ('Unown ?', [unown]),
                ('en shiny Mime Jr.', [mime_jr]), ('en shiny Mime Jr.?', [mime_jr]),
                ('English shiny Pikachu cards', [en]), ('en shiny ピカチュウ', [en]),
                ('shiny Pikachu English?', [en]), ('ja shiny Pikachu English?', []),
                ('shiny Scyther SMA', [shiny_scyther]), ('shiny Scyther sma?', [shiny_scyther]),
                ('shiny Scyther SMA TEST', []), ('shiny Scyther SMA unknown', []),
                ('shiny Scyther MEW', []), ('shiny Scyther N', []), ('shiny ex Scyther', []),
                ('日本語版 色違いのピカチュウ', [jp]), ('ja ピカチュウの色違い', [jp]),
                ('shiny Pikachu', [en, jp]), ('shiny Mew', []),
                ('en shiny ultra rare Pikachu', []), ('ja not shiny Pikachu', []),
                ('shiny Pikachu typo', []), ('ja shiny Pikachu 100/100', []),
                ('ja English shiny Pikachu', []), ('Shiny Charm', [trainer]),
                ('ja:SV4A:236/190:holo', [jp]), ('SV4a 236/190', [jp]),
            ]:
                with self.subTest(query=query):
                    result = core.catalog_search_internal(db, query)
                    self.assertEqual(sorted(c['card_id'] for c in result['cards']), sorted(expected))
                    self.assertEqual(result['total'], len(expected))
            self.assertEqual(core.catalog_search_internal(db, 'ja shiny Pikachu')['unmapped_rarity_ids'],
                             [unmapped])
            page = core.catalog_search_internal(db, 'shiny Pikachu', limit=1, offset=1)
            self.assertEqual(page['total'], 2)
            self.assertEqual([c['card_id'] for c in page['cards']], [jp])
            self.assertEqual(core.catalog_search_internal(db, 'shiny Pikachu', variant='normal')['total'], 0)
            self.assertEqual(core.catalog_search_internal(db, 'ピカチュウ')['total'], 3)


if __name__ == '__main__':
    unittest.main()
