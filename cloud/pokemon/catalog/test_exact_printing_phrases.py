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
    def test_shiny_and_ball_finish_phrases(self):
        rows = [
            ('ja', 'SV4A', '236/190', 'holo', 'ピカチュウ', 'S'),
            ('en', 'SV04.5', '131/091', 'holo', 'Pikachu', 'Shiny rare'),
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
                    core.card_id(language, code, number, variant), 'dex_id', '25',
                    'synthetic:exact-search', 'synthetic:no-display'))
            revision = collector_journey.catalog_revision(db)
            check_exact_printing_phrases(lambda payload: collector_journey.replay(db, payload, revision=revision))


if __name__ == '__main__':
    unittest.main()
