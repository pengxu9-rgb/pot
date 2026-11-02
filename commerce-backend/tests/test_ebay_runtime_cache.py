"""Synthetic process-local cache boundaries; sockets and DNS are forbidden."""
import copy
from contextlib import contextmanager, ExitStack
from datetime import datetime, timedelta, timezone
import hashlib
import struct
import threading
import unittest
from unittest.mock import Mock, patch
from urllib.parse import parse_qs, urlsplit
import zlib

from pokemon_index.approved_sources import ApprovedSources, SourceWiringError
from pokemon_index.commerce_loop import CommerceError
from pokemon_index.dispatch_budget import DispatchBudget
from pokemon_index.freshness_discovery import DiscoveryIndex
from pokemon_index.marketplace_crawl import Crawler, PublicHTMLFetch
from pokemon_index.seller_photo_store import SellerPhotoStore
from tests.live_offer_rehearsal import CARD, Pilot, TITLE
from tests.test_marketplace_crawl import FixtureFetch, MERCARI, STAMP, product_html


STAMP_TEXT = STAMP.isoformat()


def policy():
    return dict(mode='crawl_only', api_approved=False, crawl_approved=True,
                access_approval='synthetic-offline', photo_display_approved=True,
                partner_handoff_allowed=False)


def listing(source='mercari', native='m100', *, stamp=STAMP_TEXT, title='Synthetic card'):
    host = {'mercari': 'jp.mercari.com/item/', 'snkrdunk': 'snkrdunk.com/apparels/',
            'ebay_us': 'www.ebay.com/itm/'}[source]
    return dict(source=source, native_id=native, url='https://' + host + native,
                observed_at=stamp, scope='listing', title=title,
                seller={'id': 'synthetic-' + native}, listing_photos=[])


class LocalCacheTests(unittest.TestCase):
    def setUp(self):
        self.stack = ExitStack()
        for name in ('socket.socket.connect', 'socket.socket.connect_ex', 'socket.getaddrinfo'):
            self.stack.enter_context(patch(name, side_effect=AssertionError('offline cache test')))
        self.addCleanup(self.stack.close)
        self.clock = [0.0]

    def route(self, **bounds):
        clock = bounds.pop('clock', lambda: self.clock[0])
        budget = DispatchBudget(max_requests=100, seconds=3600, clock=lambda: self.clock[0])
        crawler = Crawler(fetch=PublicHTMLFetch(enabled=True), authorized_sources=('mercari', 'snkrdunk', 'ebay_us'),
                          dispatch_budget=budget)
        route = ApprovedSources(policies={s: policy() for s in ('mercari', 'snkrdunk', 'ebay_us')},
            budget=budget, crawler=crawler, enabled=True,
            public_listing_urls=('https://jp.mercari.com/item/m100',), clock=clock, **bounds)
        return route, crawler

    def seed(self, route, crawler, rows):
        source = rows[0]['source']
        with patch.object(crawler, 'search', return_value={'source': source, 'listings': copy.deepcopy(rows)}):
            return route.search(source, 'Synthetic card', limit=len(rows))['listings']

    @contextmanager
    def memory_pilot(self):
        pilot = Pilot()
        def transport(method, path, *, before_dispatch, **_kwargs):
            before_dispatch()
            if method == 'POST': return {'access_token': 'synthetic-cache-token', 'expires_in': 3600}
            if '/search?' in path: return {'itemSummaries': copy.deepcopy(pilot.rows), 'total': len(pilot.rows)}
            native = parse_qs(urlsplit(path).query)['legacy_item_id'][0]
            return copy.deepcopy(next(row for row in pilot.rows if native in row['itemId']))
        pilot.api._transport = transport
        with patch('pokemon_index.approved_sources._https_json', transport): yield pilot

    def test_exact_source_and_listing_purge_preserves_other_sellers_and_platform(self):
        route, crawler = self.route()
        first, other = self.seed(route, crawler, [listing(), listing(native='m200')])
        cross = self.seed(route, crawler, [listing('snkrdunk', 'm100')])[0]
        before = {name: copy.deepcopy(getattr(route, name)) for name in
                  ('listings', 'observations', 'snapshots', 'native_urls')}
        self.assertEqual(route.purge_listing('mercari', 'm100'), 1)
        for name in ('listings', 'observations', 'snapshots'):
            expected = before[name]; expected.pop(first['url'])
            self.assertEqual(getattr(route, name), expected)
        expected = before['native_urls']; expected.pop(('mercari', 'm100'))
        self.assertEqual(route.native_urls, expected)
        with self.assertRaises(SourceWiringError): route.project_retained(first)
        self.assertEqual(route.project_retained(other), other)
        self.assertEqual(route.project_retained(cross), cross)
        self.assertEqual(route.purge_listing('mercari', 'not-cached'), 0)
        self.assertEqual(route.project_retained(other), other)

    def test_same_capture_cannot_reenter_after_purge_but_fresh_research_is_distinct(self):
        route, crawler = self.route()
        held = self.seed(route, crawler, [listing()])[0]
        route.purge_listing('mercari', 'm100')
        with self.assertRaisesRegex(SourceWiringError, 'withdrawn'): self.seed(route, crawler, [listing()])
        fresh = listing(stamp=(STAMP + timedelta(seconds=1)).isoformat())
        accepted = self.seed(route, crawler, [fresh])[0]
        with self.assertRaises(SourceWiringError): route.project_retained(held)
        self.assertEqual(route.project_retained(accepted), accepted)

    def test_expiry_is_bounded_exact_and_withdrawal_lives_for_full_selection_window(self):
        route, crawler = self.route(retention_seconds=600)
        old = self.seed(route, crawler, [listing()])[0]
        self.clock[0] = 590
        fresh = self.seed(route, crawler, [listing('snkrdunk', '200')])[0]
        self.clock[0] = 599.999
        self.assertEqual(route.project_retained(old), old)
        self.clock[0] = 600
        with self.assertRaises(SourceWiringError): route.project_retained(old)
        self.assertEqual(route.project_retained(fresh), fresh)
        self.assertNotIn(old['url'], route.snapshots)
        self.assertEqual(len(route._withdrawn), 1)
        self.clock[0] = 4199.999
        route.purge_expired()
        self.assertTrue(route._withdrawn)
        self.clock[0] = 4200
        route.purge_expired()
        # The original capture's withdrawal survives exactly one whole hour
        # after removal; a later expired listing has its own later horizon.
        digest = route._capture('mercari', 'm100', old['url'], STAMP)
        self.assertNotIn(digest, route._withdrawn)

    def test_capacity_refuses_whole_batch_without_evicting_other_sellers(self):
        route, crawler = self.route(max_entries=2)
        held = self.seed(route, crawler, [listing()])[0]
        before = copy.deepcopy(route.snapshots)
        with self.assertRaisesRegex(SourceWiringError, 'capacity'):
            self.seed(route, crawler, [listing(native='m200'), listing(native='m300')])
        self.assertEqual(route.snapshots, before)
        self.assertEqual(route.project_retained(held), held)
        bounded, fetcher = self.route(max_snapshot_bytes=1024)
        self.seed(bounded, fetcher, [listing()])
        before = copy.deepcopy(bounded.snapshots)
        with self.assertRaisesRegex(SourceWiringError, 'capacity'):
            self.seed(bounded, fetcher, [listing(native='m200'), listing(native='m300', title='x' * 2000)])
        self.assertEqual(bounded.snapshots, before)

    def test_withdrawal_capacity_never_evicts_live_proofs_and_only_withholds_affected_source(self):
        route, crawler = self.route(max_entries=1)
        for index in range(3):
            row = listing(native='m' + str(100 + index), stamp=(STAMP + timedelta(seconds=index)).isoformat())
            self.seed(route, crawler, [row])
            route.purge_listing('mercari', row['native_id'])
        self.assertEqual(len(route._withdrawn), 2)
        self.assertEqual(len(route._listing_withdrawals), 2)
        self.assertEqual(route.snapshots, {})
        with self.assertRaisesRegex(SourceWiringError, 'capacity'): self.seed(route, crawler, [listing(native='m999')])
        other = self.seed(route, crawler, [listing('snkrdunk', '100')])[0]
        self.assertEqual(route.project_retained(other), other)
        self.clock[0] = 3599.999
        route.purge_expired()
        self.assertIn('mercari', route._blocked_until)
        self.clock[0] = 3600
        route.purge_expired()
        self.assertNotIn('mercari', route._blocked_until)

    def test_purge_before_first_cache_commit_fences_inflight_search_onboard_and_detail(self):
        for operation in ('search', 'onboard', 'detail', 'before_commit'):
            with self.subTest(operation=operation):
                route, crawler = self.route()
                row = listing()
                if operation == 'detail': self.seed(route, crawler, [row])
                entered, release = threading.Event(), threading.Event()
                errors = []
                def waiting(*_args, **_kwargs):
                    entered.set()
                    if not release.wait(2): raise AssertionError('fixture was not released')
                    return {'source': 'mercari', 'listings': [copy.deepcopy(row)]} if operation == 'search' else copy.deepcopy(row)
                target = 'search' if operation in ('search', 'before_commit') else 'detail'
                def invoke():
                    try:
                        if operation in ('search', 'before_commit'): route.search('mercari', 'Synthetic card')
                        elif operation == 'onboard': route.onboard_url(row['url'])
                        else: route.detail(row['url'])
                    except Exception as error: errors.append(error)
                if operation == 'before_commit':
                    original = route._snapshot
                    def snapshot(*args):
                        entered.set()
                        if not release.wait(2): raise AssertionError('fixture was not released')
                        return original(*args)
                    context = patch.object(route, '_snapshot', side_effect=snapshot)
                    crawler.search = lambda *_args, **_kwargs: {'source': 'mercari', 'listings': [copy.deepcopy(row)]}
                else:
                    context = patch.object(crawler, target, side_effect=waiting)
                with context:
                    thread = threading.Thread(target=invoke)
                    thread.start()
                    try:
                        self.assertTrue(entered.wait(2))
                        self.assertEqual(route.purge_listing('mercari', 'm100'), int(operation == 'detail'))
                    finally:
                        release.set();thread.join(3)
                self.assertFalse(thread.is_alive())
                self.assertEqual(len(errors), 1)
                self.assertIsInstance(errors[0], SourceWiringError)
                self.assertEqual(route.listings, {})
                self.assertEqual(route.snapshots, {})

    def test_real_commerce_retained_publication_drops_only_purged_seller(self):
        with self.memory_pilot() as pilot:
            result = pilot.loop.research('synthetic-owner', {'card_id': CARD, 'query': TITLE, 'platforms': ['ebay_us']})
            first, other = result['offers']
            entered, release = threading.Event(), threading.Event()
            output, failures = [], []
            from pokemon_index.source_readiness import source_readiness
            def paused(route):
                ready = source_readiness(route);entered.set()
                if not release.wait(2): raise AssertionError('publication was not released')
                return ready
            def publish():
                try: output.append(pilot.loop._publish(copy.deepcopy(result)))
                except Exception as error: failures.append(error)
            with patch('pokemon_index.source_readiness.source_readiness', side_effect=paused):
                thread = threading.Thread(target=publish);thread.start()
                try:
                    self.assertTrue(entered.wait(2))
                    self.assertEqual(pilot.sources.purge_listing(first['source'], first['native_id']), 1)
                finally: release.set();thread.join(3)
            self.assertFalse(thread.is_alive());self.assertEqual(failures, [])
            self.assertEqual([row['offer_id'] for row in output[0]['offers']], [other['offer_id']])
            self.assertNotIn(first['offer_id'], pilot.loop._offers)
            self.assertIn(other['offer_id'], pilot.loop._offers)
            with self.assertRaises(CommerceError):
                pilot.loop.select('synthetic-owner', dict(card_id=CARD, offer_id=first['offer_id'],
                    expected_observed_at=first['observed_at'], expected_price_minor=first['price_minor'], currency=first['currency']))

    def test_real_commerce_expiry_removes_retained_selection_but_keeps_refreshed_other_seller(self):
        with self.memory_pilot() as pilot:
            pilot.sources._cache_clock = lambda: self.clock[0]
            pilot.sources.retention_seconds = 10
            first_result = pilot.loop.research('synthetic-owner', {'card_id': CARD, 'query': TITLE, 'platforms': ['ebay_us']})
            first = first_result['offers'][0]
            selection = pilot.loop.select('synthetic-owner', dict(card_id=CARD, offer_id=first['offer_id'],
                expected_observed_at=first['observed_at'], expected_price_minor=first['price_minor'], currency=first['currency']))
            self.clock[0] = 9
            pilot.instant += timedelta(seconds=1)
            pilot.rows = pilot.rows[1:]
            refreshed = pilot.loop.research('synthetic-owner', {'card_id': CARD, 'query': TITLE, 'platforms': ['ebay_us']})
            self.clock[0] = 10
            result = pilot.loop._publish({**refreshed, 'offers': [first, *refreshed['offers']]})
            self.assertEqual([row['offer_id'] for row in result['offers']], [refreshed['offers'][0]['offer_id']])
            self.assertNotIn(first['offer_id'], pilot.loop._offers)
            self.assertNotIn(selection['selection_id'], pilot.loop._selections)

    def test_descheduled_operation_cannot_outlive_withdrawal_digest(self):
        route, crawler = self.route()
        def delayed(*_args, **_kwargs):
            self.assertEqual(route.purge_listing('mercari', 'm100'), 0)
            self.clock[0] = 3600
            # Even if another trusted component renews dispatch admission,
            # cache operation age independently fences this old response.
            route.budget.deadline = 7200
            return {'source': 'mercari', 'listings': [listing()]}
        with patch.object(crawler, 'search', side_effect=delayed):
            with self.assertRaisesRegex(SourceWiringError, 'operation expired'):
                route.search('mercari', 'Synthetic card')
        self.assertEqual(route.listings, {})

    def test_inconsistent_native_binding_fails_without_deleting_either_source(self):
        route, crawler = self.route()
        held = self.seed(route, crawler, [listing()])[0]
        other = self.seed(route, crawler, [listing('snkrdunk', 'm100')])[0]
        route.native_urls[('mercari', 'm100')] = other['url']
        snapshots = copy.deepcopy(route.snapshots)
        with self.assertRaisesRegex(SourceWiringError, 'identity conflict'):
            route.purge_listing('mercari', 'm100')
        self.assertEqual(route.snapshots, snapshots)
        self.assertIn(held['url'], route.listings);self.assertIn(other['url'], route.listings)

    def test_clock_regression_and_invalid_bounds_fail_closed(self):
        route, crawler = self.route();held = self.seed(route, crawler, [listing()])[0]
        self.clock[0] = -1
        with self.assertRaisesRegex(SourceWiringError, 'clock'): route.project_retained(held)
        for bounds in ({'retention_seconds': True}, {'retention_seconds': float('nan')},
                       {'max_entries': 0}, {'max_snapshot_bytes': 0}, {'clock': None}):
            with self.subTest(bounds=bounds), self.assertRaises(SourceWiringError):
                self.route(**bounds)

    def test_raw_html_is_released_after_success_blocked_and_unexpected_failure(self):
        search = 'https://jp.mercari.com/search?keyword=Charizard'
        pages = {MERCARI: product_html(), search: '<a href="' + MERCARI + '">Card</a>'}
        crawler = Crawler(FixtureFetch(pages), now=lambda: STAMP)
        self.assertEqual(crawler.detail(MERCARI)['source'], 'mercari')
        self.assertEqual(crawler._html_cache, {});self.assertEqual(crawler._robots, {})
        self.assertEqual(len(crawler.search('mercari', 'Charizard')['listings']), 1)
        self.assertEqual(crawler._html_cache, {});self.assertEqual(crawler._robots, {})
        crawler.search('ebay_us', 'Synthetic')
        self.assertEqual(crawler._html_cache, {})
        for operation in ('detail', 'search'):
            def broken(*_args, **_kwargs):
                crawler._html_cache['synthetic'] = ('synthetic', 'seller-bearing HTML')
                raise RuntimeError('synthetic parser failure')
            with patch.object(crawler, '_detail' if operation == 'detail' else '_page', side_effect=broken):
                with self.assertRaises(RuntimeError):
                    crawler.detail(MERCARI) if operation == 'detail' else crawler.search('mercari', 'Charizard')
            self.assertEqual(crawler._html_cache, {})


def png():
    def chunk(kind, body):
        return struct.pack('>I', len(body)) + kind + body + struct.pack('>I', zlib.crc32(kind + body) & 0xffffffff)
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', 1, 1, 8, 2, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(b'\x00\xff\x00\x00')) + chunk(b'IEND', b''))


def photo_fixture(source='mercari'):
    now = datetime(2026, 10, 21, tzinfo=timezone.utc)
    url = 'https://jp.mercari.com/item/m100'
    offer = dict(source=source, native_id='m100', url=url, scope='listing', listing_status='on_sale',
        availability='available', observed_at=now.isoformat(), fresh_until=(now + timedelta(minutes=10)).isoformat(),
        evidence_ref='synthetic:photo', listing_photos=[dict(url='https://static.mercdn.net/item/detail/synthetic.png',
            listing_url=url, evidence_ref='synthetic:photo', observed_at=now.isoformat(), role='listing_photo')])
    photo = offer['listing_photos'][0]
    approval = dict(owner='synthetic-owner', offer_id='synthetic-offer', source=source, listing_id='m100',
        listing_url=url, offer_observed_at=offer['observed_at'], photo_url=photo['url'], evidence_ref=photo['evidence_ref'],
        observed_at=photo['observed_at'], role=photo['role'], input_sha256=hashlib.sha256(png()).hexdigest(),
        grant_id='synthetic-grant', permitted_use='private_offer_comparison', expires_at=(now + timedelta(seconds=60)).isoformat())
    return now, offer, approval


class UnusedRetentionBoundaryTests(unittest.TestCase):
    def setUp(self):
        self.deny = patch('socket.socket.connect', side_effect=AssertionError('offline retention test'))
        self.deny.start();self.addCleanup(self.deny.stop)

    def test_photo_ebay_unknown_and_disguised_url_cannot_be_authorized(self):
        for source in ('ebay', 'ebay_us', 'EBAY_US', 'ｅｂａｙ', 'unknown'):
            authorize = Mock(return_value=True);store = SellerPhotoStore(authorize)
            now, offer, approval = photo_fixture(source)
            with self.subTest(source=source), self.assertRaises(ValueError):
                store.put_authorized('synthetic-owner', 'synthetic-offer', offer, 0, png(), approval, now.isoformat())
            self.assertEqual(store._records, {});authorize.assert_not_called()
        for url in ('https://www.e%62ay.com/itm/123456789012', 'https://ｗｗｗ.ｅｂａｙ.com/itm/123456789012',
                    'https://i.ebayimg.com/images/synthetic.png', 'https://ir.ebaystatic.com/synthetic.png',
                    'https://images.ebaycdn.net/synthetic.png', 'https://vi.vipr.ebaydesc.com/synthetic.png'):
            now, offer, approval = photo_fixture();offer['listing_photos'][0]['url'] = url
            approval['photo_url'] = url
            with self.subTest(url=url), self.assertRaises(ValueError):
                SellerPhotoStore(lambda *_: True).put_authorized('synthetic-owner', 'synthetic-offer', offer, 0, png(), approval, now.isoformat())

    def test_photo_expired_or_revoked_reads_release_bytes_and_preserve_live_other_owner(self):
        for operation in ('manifest', 'get', 'token_binding'):
            store = SellerPhotoStore(lambda *_: True);now, offer, approval = photo_fixture()
            token = store.put_authorized('synthetic-owner', 'synthetic-offer', offer, 0, png(), approval, now.isoformat())
            before = (now + timedelta(seconds=59.999)).isoformat()
            self.assertTrue(store.get(token, 'synthetic-owner', 'synthetic-offer', offer, before))
            with self.assertRaises(KeyError): store.get(token, 'other-owner', 'synthetic-offer', offer, before)
            self.assertIn(token, store._records)
            end = (now + timedelta(seconds=60)).isoformat()
            if operation == 'get':
                with self.assertRaises(KeyError): store.get(token, 'synthetic-owner', 'synthetic-offer', offer, end)
            elif operation == 'manifest': self.assertEqual(store.manifest('synthetic-owner', 'synthetic-offer', offer, end)['state'], 'unavailable')
            else: self.assertIsNone(store.token_binding(token, end))
            self.assertEqual(store._records, {})
        approved = [True];store = SellerPhotoStore(lambda *_: approved[0]);now, offer, approval = photo_fixture()
        store.put_authorized('synthetic-owner', 'synthetic-offer', offer, 0, png(), approval, now.isoformat())
        approved[0] = False
        self.assertEqual(store.purge_expired(now.isoformat()), 1)
        self.assertEqual(store._records, {})

    def test_discovery_rejects_whole_mixed_batch_and_preserves_other_sources(self):
        def observation(source, url='https://jp.mercari.com/item/m100'):
            return dict(source=source, listing_id='same-id', url=url, status='available',
                        price_minor=100, currency='JPY', observed_at=STAMP_TEXT)
        index = DiscoveryIndex(enabled=True)
        for bad in (observation('ebay_us'), observation('ｅｂａｙ'), observation('unknown'),
                    observation('mercari', 'https://www.e%62ay.com/itm/123456789012'),
                    observation('mercari', 'https://ir.ebaystatic.com/synthetic.png'),
                    observation('mercari', 'https://images.ebaycdn.net/synthetic.png'),
                    observation('mercari', 'https://vi.vipr.ebaydesc.com/synthetic.png')):
            with self.assertRaises(ValueError): index.ingest([observation('snkrdunk'), bad], now=STAMP_TEXT)
            self.assertEqual(index._records, {})
        self.assertEqual(index.ingest([observation('mercari'), observation('snkrdunk')], now=STAMP_TEXT), 2)
        self.assertEqual(index.get('mercari', 'same-id')['source'], 'mercari')
        self.assertEqual(index.get('snkrdunk', 'same-id')['source'], 'snkrdunk')
        with self.assertRaises(ValueError): index.get('ebay_us', 'same-id')
        self.assertEqual(len(index._records), 2)


if __name__ == '__main__':
    unittest.main()
