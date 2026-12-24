"""Search facts kept for one served snapshot: same results, never shared, never changed by a caller."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import os
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'catalog-backend'))
from pokemon_index import catalog_locale, collector_runtime as runtime, core

JA = 'ja:FIX:001/100:normal'
QUERIES = [
    ('Pikachu', {}), ('ピカチュウ', {}), ('Ｐｉｋａｃｈｕ', {}), ('ja Pikachu', {}), ('en Pikachu', {}), ('Pikachu ja en', {}),
    ('Pikachu FIX', {}), ('Pikachu 001/100', {}), ('Pikachu FIX 001/100', {}), ('Pikachu FIX 001/100 002/100', {}),
    ('テスト', {}), ('Pikchu', {}), ('nothing', {}), ('ja', {}), ('normal', {}), ('Prism Star', {}), ('プリズムスター', {}),
    ('Bulk', {'limit': 100}), ('Bulk', {'limit': 100, 'offset': 450}), ('Bulk', {'offset': 5000}), ('Bulk 7', {}),
    ('Pikachu', {'variant': 'holo'}), ('Pikachu', {'language': 'ja'}), ('Pikachu', {'set_code': 'fix'}),
    ('Pikachu', {'set_code': 'ALT'}), ('normal', {'set_code': 'FIX'}), ('Bulk', {'dex_id': 25}),
    ('Pikachu', {'dex_id': 25}), ('Pikachu', {'illustrator': 'Test Artist'}), ('Pikachu', {'illustrator': ''}),
    ('', {'printing_type': 'prism_star'}), ('Pikachu', {'with_source_scans': True}),
    ('shiny Pikachu', {}), ('en shiny Pikachu', {}), ('shiny Pikachu FIX', {}), (JA, {}),
]


def create_catalog(path, name_en='Pikachu'):
    """Synthetic cards; one Japanese card is found in English only through its reviewed name."""
    with closing(core.connect(path)) as db:
        core.init_db(db)
        rows = [('ja', 'FIX', '001/100', 'normal', 'ピカチュウ', 'C'), ('en', 'FIX', '001/100', 'normal', 'Pikachu', 'Common'),
                ('en', 'FIX', '002/100', 'holo', 'Pikachu', 'Shiny rare'), ('en', 'ALT', '003/100', 'holo', 'Star ◇', 'Rare')]
        rows += [('en', 'BULK', f'{n:03d}/700', 'normal', f'Bulk {n}', 'Common') for n in range(1, 621)]
        core.import_cards(db, [dict(language=language, set_code=code, collector_number=number, variant=variant, name=name,
            rarity=rarity, provenance='tcgdex:' + 'a' * 40 + ':data/FIX/001.ts:sha256:' + 'b' * 64,
            rights_reference='synthetic:no-display', match_eligible=True) for language, code, number, variant, name, rarity in rows])
        core.import_sets(db, [dict(language='ja', set_code='FIX', name_ja='テスト', provenance='synthetic',
                                   rights_reference='synthetic', official_card_count=100)])
        for cid in (JA, 'en:FIX:001/100:normal', 'en:FIX:002/100:holo'):
            db.execute('INSERT INTO card_facet VALUES (?,?,?,?,?)', (cid, 'dex_id', '25', 'synthetic', 'synthetic'))
        db.execute('INSERT INTO card_facet VALUES (?,?,?,?,?)', (JA, 'illustrator', 'Test Artist', 'synthetic', 'synthetic'))
        db.execute('INSERT INTO card_classification VALUES (?,?,?,?,?)', (JA, 'Pokemon', None, 'synthetic', 'synthetic'))
        db.execute('''INSERT INTO bilingual_concept_revision (concept_id,revision,category,name_ja,name_en,source_ja,source_en,
            rights_reference,reviewer,reviewed_at,status) VALUES ('pikachu',1,'Pokemon','ピカチュウ',?,'synthetic','synthetic',
            'synthetic','synthetic','2026-01-01T00:00:00Z','approved')''', (name_en,))
        row = dict(schema='pokemon.catalog-locale.v1', identity=catalog_locale.snapshot(db, JA),
            source=dict(provider='tcgdex', language='ja', region='JP', release_id='FIX:1', native_id='data/FIX/001.ts',
                source_variant='normal', revision='a' * 40, sha256='b' * 64, retrieved_at=None,
                retrieval_status='historical_snapshot_time_not_recorded', inspected_at='2026-01-01T00:00:00Z',
                rights_reference='synthetic:no-display', rights_status='metadata_internal_reviewed'),
            release_snapshot=dict(db.execute('SELECT * FROM catalog_set_localized').fetchone()),
            name_aliases=[dict(concept_id='pikachu', revision=1, name_ja='ピカチュウ', name_en=name_en,
                               category='Pokemon', review_event_id=None)],
            confidence=1.0, unresolved_conflicts=[], test_only=False, **{k: False for k in catalog_locale.FALSE_CLAIMS})
        row['evidence_id'] = 'catalog-locale:' + catalog_locale.digest(row)
        db.commit()
        assert catalog_locale.import_evidence(db, [row])['inserted'] == 1
    return path


class SearchSnapshotFactsTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='catalog-search-')
        self.addCleanup(self.temp.cleanup)
        self.path = create_catalog(Path(self.temp.name) / 'catalog.sqlite3')
        self.model = self.read_model(self.path)

    @staticmethod
    def read_model(path):
        with closing(core.connect(path, readonly=True)) as db:
            return runtime.CatalogReadModel(db)

    def served(self, query, model=None, path=None, trace=None, **options):
        """One search the way the HTTP service runs it: a new read-only connection each time."""
        with closing(core.connect(path or self.path, readonly=True)) as db:
            if trace is not None:
                db.set_trace_callback(trace.append)
            with (model or self.model).request(db):
                return core.catalog_search_internal(db, query, **options)

    def fresh(self, query, **options):
        """The same search with nothing kept: every card and name is read again."""
        with closing(core.connect(self.path, readonly=True)) as db:
            return core.catalog_search_internal(db, query, **options)

    def test_first_and_later_results_equal_a_fresh_read(self):
        for attempt in ('first', 'later'):
            for query, options in QUERIES:
                with self.subTest(query=query, options=options, attempt=attempt):
                    self.assertEqual(self.served(query, **options), self.fresh(query, **options))
        self.assertEqual([c['card_id'] for c in self.served('ja Pikachu')['cards']], [JA])
        self.assertEqual(self.served('Bulk')['total'], 620)

    def test_names_and_cards_are_read_once_for_a_snapshot(self):
        trace = []
        for query in ('Pikachu', 'ピカチュウ', 'nothing', 'Bulk 7'):
            self.served(query, trace=trace)
        self.assertEqual(sum('FROM catalog_locale_evidence e' in sql for sql in trace), 1)
        self.assertEqual(sum('ORDER BY c.set_code, c.collector_number, c.variant' in sql for sql in trace), 1)

    def test_two_snapshots_in_one_process_never_share(self):
        other = create_catalog(Path(self.temp.name) / 'other.sqlite3', name_en='Voltmouse')
        other_model = self.read_model(other)
        for _ in range(2):
            self.assertEqual(self.served('ja Pikachu')['total'], 1)
            self.assertEqual(self.served('ja Voltmouse')['total'], 0)
            self.assertEqual(self.served('ja Voltmouse', other_model, other)['total'], 1)
            self.assertEqual(self.served('ja Pikachu', other_model, other)['total'], 0)

    def test_a_replaced_file_is_refused_not_answered_from_memory(self):
        self.assertEqual(self.served('ja Pikachu')['total'], 1)
        os.replace(create_catalog(Path(self.temp.name) / 'next.sqlite3', name_en='Voltmouse'), self.path)
        with self.assertRaises(runtime.CatalogSnapshotChanged):
            self.served('ja Pikachu')
        self.assertEqual(self.served('ja Voltmouse', self.read_model(self.path))['total'], 1)

    def test_a_writable_database_is_always_read_again(self):
        self.served('ja Pikachu')
        with closing(core.connect(self.path)) as db:
            self.assertEqual(core.catalog_search_internal(db, 'ja Pikachu')['total'], 1)
            db.execute("UPDATE bilingual_concept_revision SET status='withdrawn'")
            self.assertEqual(core.catalog_search_internal(db, 'ja Pikachu')['total'], 0)
            db.execute("UPDATE card SET name='Renamed' WHERE card_id='en:FIX:001/100:normal'")
            self.assertEqual(core.catalog_search_internal(db, 'Renamed')['total'], 1)
            db.rollback()
            self.assertEqual(core.catalog_search_internal(db, 'ja Pikachu')['total'], 1)

    def test_callers_cannot_change_what_is_kept(self):
        expected = self.fresh('Pikachu')
        result = self.served('Pikachu')
        for card in result['cards']:
            card['name'] = 'changed'
            card['attributes']['changed'] = True
        result['cards'].clear()
        with closing(core.connect(self.path, readonly=True)) as db, self.model.request(db):
            names, texts = core._snapshot_search_facts(db)
            with self.assertRaises(TypeError):
                names[JA] = ('changed',)
            with self.assertRaises(AttributeError):
                names[JA].append('changed')
            with self.assertRaises(TypeError):
                texts[0] = ('changed', 'changed')
            with self.assertRaises(TypeError):
                texts[0][1] = 'changed'
        self.assertEqual(self.served('Pikachu'), expected)

    def test_an_unfinished_build_keeps_nothing(self):
        with patch.object(core, '_card_search_text', side_effect=runtime.CatalogDeadline()):
            with self.assertRaises(runtime.CatalogDeadline):
                self.served('Pikachu')
        self.assertFalse(hasattr(self.model, '_search_facts'))
        self.assertEqual(self.served('Pikachu'), self.fresh('Pikachu'))

    def test_a_file_changed_during_the_build_keeps_nothing(self):
        build = core._search_aliases

        def change_file(db, *args):
            os.utime(self.path, (1, 1))
            return build(db, *args)

        with patch.object(core, '_search_aliases', side_effect=change_file):
            with self.assertRaises(runtime.CatalogSnapshotChanged):
                self.served('Pikachu')
        self.assertFalse(hasattr(self.model, '_search_facts'))

    def test_simultaneous_first_searches_are_correct(self):
        expected = {query: self.fresh(query) for query in ('Pikachu', 'ピカチュウ', 'Bulk', 'nothing')}
        for _ in range(3):
            model, barrier = self.read_model(self.path), threading.Barrier(4)

            def run(query):
                barrier.wait(10)
                return query, self.served(query, model)

            with ThreadPoolExecutor(4) as pool:
                self.assertEqual(dict(pool.map(run, expected)), expected)

    def test_a_catalog_over_the_size_limit_is_not_kept(self):
        with patch.object(core, '_MAX_KEPT_CARDS', 10):
            for _ in range(2):
                self.assertEqual(self.served('Pikachu'), self.fresh('Pikachu'))
        self.assertFalse(hasattr(self.model, '_search_facts'))


if __name__ == '__main__':
    unittest.main()
