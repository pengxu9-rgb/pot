"""Real shared guard + real parsers/loop; synthetic transports and no sockets."""
from contextlib import contextmanager, ExitStack
import copy
from datetime import timedelta
import json
import socket
import threading
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from pokemon_index.approved_sources import SourceWiringError
from pokemon_index.commerce_loop import CommerceError, FixtureCrawler
from pokemon_index.ebay_deletion_guard import SharedDeletionGuard, GATE
from pokemon_index.ebay_official import BrowseClient
from tests.ebay_guard_fixtures import Authority, Clock, KEY
from tests.live_offer_rehearsal import Pilot, CARD, TITLE


class MemoryGuardTests(unittest.TestCase):
    def setUp(self):
        self.stack=ExitStack();self.addCleanup(self.stack.close)
        for owner,name in ((socket.socket,'connect'),(socket.socket,'connect_ex'),(socket,'getaddrinfo')):
            self.stack.enter_context(patch.object(owner,name,side_effect=AssertionError('offline synthetic test')))
        self.authority,self.clock=Authority(),Clock()
        self.guard=SharedDeletionGuard(self.authority,KEY,clock=self.clock)

    @contextmanager
    def pilot(self):
        self.authority=Authority();self.guard=SharedDeletionGuard(self.authority,KEY,clock=self.clock)
        held={};after_response=[lambda *_:None]
        def transport(method,path,*,before_dispatch,**_kwargs):
            before_dispatch()
            if method=='POST':return {'access_token':'synthetic-memory-token','expires_in':3600}
            p=held['pilot']
            if '/search?' in path:result={'itemSummaries':copy.deepcopy(p.rows),'total':len(p.rows)}
            else:
                native=parse_qs(urlsplit(path).query)['legacy_item_id'][0]
                result=copy.deepcopy(next(row for row in p.rows if native in row['itemId']))
            after_response[0](path)
            return result
        def client(*args,**kwargs):
            kwargs['transport']=transport
            return BrowseClient(*args,**kwargs)
        with patch('pokemon_index.approved_sources._https_json',transport),patch('tests.live_offer_rehearsal.BrowseClient',client),\
                patch('tests.live_offer_rehearsal.SharedDeletionGuard',return_value=self.guard):
            p=Pilot();held['pilot']=p;p.after_response=after_response
            yield p

    def research(self,p):
        return p.loop.research('synthetic-owner',{'card_id':CARD,'query':TITLE,'platforms':['ebay_us']})

    def select(self,p,o):
        return p.loop.select('synthetic-owner',dict(card_id=CARD,offer_id=o['offer_id'],
            expected_observed_at=o['observed_at'],expected_price_minor=o['price_minor'],currency=o['currency']))

    def mercari_search(self, p):
        from pokemon_index.marketplace_crawl import Crawler, PublicHTMLFetch

        crawler = Crawler(PublicHTMLFetch(enabled=True), authorized_sources=('mercari',), dispatch_budget=p.budget)
        p.sources.crawler = crawler
        crawler.fetch.source_authorized = p.sources._crawl_authorizer
        p.sources.policies['mercari'] = {**p.sources.policies['ebay_us'], 'mode': 'crawl_only',
            'api_approved': False, 'crawl_approved': True}
        raw = FixtureCrawler(now=lambda: p.instant.isoformat())._listing('mercari')
        raw['url'] = 'https://jp.mercari.com/item/m123456789'
        raw['listing_photos'] = []
        return patch.object(crawler, 'search', return_value={'source': 'mercari', 'listings': [raw]})

    def test_real_guard_private_bindings_never_enter_public_dto_and_later_refresh_works(self):
        with self.pilot() as p:
            r=self.research(p);first=r['offers'][0];selected=self.select(p,first)
            self.assertIsNotNone(p.loop._offers[first['offer_id']]['deletion_receipt'])
            p.instant+=timedelta(seconds=1)
            h=p.loop.handoff('synthetic-owner',dict(selection_id=selected['selection_id'],forwarder='other',destination={'country':'HK'}))
            self.assertEqual(h['status'],'manual_handoff_required')
            encoded=json.dumps([r,selected,h])
            for name in ('deletion_receipt','capture_sha256','_identity','_proof',KEY):self.assertNotIn(name,encoded)

    def test_capture_lookup_accepts_the_loop_utc_timestamp_normalization_only(self):
        with self.pilot() as p:
            result=self.research(p);offer=result['offers'][0]
            record=p.loop._offers[offer['offer_id']]
            alias=copy.deepcopy(offer)
            alias['observed_at']=alias['observed_at'].replace('+00:00','Z')
            alias['source_provenance']['observed_at']=alias['observed_at']
            projected=p.sources.project_retained(alias,receipt=record['deletion_receipt'],snapshot=self.guard.snapshot())
            self.assertEqual(projected['native_id'],offer['native_id'])

    def test_remote_reads_never_hold_loop_adapter_cache_or_source_authority_locks(self):
        with self.pilot() as p:
            def inspect(_name):
                for lock in (p.loop._lock,p.sources._lock,p.sources._cache_lock,p.sources._revocation_lock):
                    self.assertFalse(lock._is_owned())
                self.assertTrue(p.loop._producer_lock.acquire(blocking=False))
                p.loop._producer_lock.release()
            self.authority.on_read=inspect
            r=self.research(p);self.select(p,r['offers'][0])

    def test_notification_between_provider_return_and_cache_commit_does_not_publish_or_retain(self):
        with self.pilot() as p:
            p.after_response[0]=lambda path:self.authority.add('synthetic_seller_0') if 'legacy_item_id=123456789013' in path else None
            result=self.research(p)
            self.assertEqual(result['offers'],[])
            self.assertEqual(p.sources.listings,{})
            self.assertEqual(p.loop._offers,{})

    def test_final_publish_rereads_after_readiness_and_purges_only_matching_account(self):
        with self.pilot() as p:
            result=self.research(p);first,other=result['offers']
            from pokemon_index.source_readiness import source_readiness
            def arrival(source):
                ready=source_readiness(source);self.authority.add('synthetic_seller_0');return ready
            with patch('pokemon_index.source_readiness.source_readiness',side_effect=arrival):
                final=p.loop._publish(copy.deepcopy(result))
            # v2 has no alias coverage: unmatched other account is withheld,
            # preserved rather than falsely deleted.
            self.assertEqual(final['offers'],[])
            self.assertNotIn(first['offer_id'],p.loop._offers)
            self.assertIn(other['offer_id'],p.loop._offers)
            self.assertNotIn(first['url'],p.sources.snapshots)
            self.assertIn(other['url'],p.sources.snapshots)

    def test_unknown_and_missing_lineage_withhold_without_deleting_other_seller(self):
        with self.pilot() as p:
            result=self.research(p);offer=result['offers'][0]
            p.loop._offers[offer['offer_id']].pop('deletion_receipt')
            with self.assertRaises(CommerceError):self.select(p,offer)
            self.assertIn(offer['offer_id'],p.loop._offers)
            self.authority.add('unmapped-userId',kind='userId')
            before=set(p.sources.listings)
            final=p.loop._publish(copy.deepcopy(result))
            self.assertEqual(final['offers'],[]);self.assertEqual(set(p.sources.listings),before)

    def test_guard_outage_and_restore_modes_deny_existing_ebay_selection(self):
        for mode in ('closed','replay','missing'):
            with self.subTest(mode=mode),self.pilot() as p:
                result=self.research(p);selected=self.select(p,result['offers'][0])
                original=copy.deepcopy(self.authority.rows[GATE])
                if mode=='missing':self.authority.rows.pop(GATE)
                else:self.authority.put(GATE,{**original['value'],'mode':mode})
                with self.assertRaises(CommerceError):
                    p.loop.handoff('synthetic-owner',dict(selection_id=selected['selection_id'],forwarder='other',destination={'country':'HK'}))
                self.authority.put(GATE,original['value'])

    def test_purge_cannot_restore_old_receipt_after_fresh_capture(self):
        with self.pilot() as p:
            result=self.research(p);old=result['offers'][0]
            old_record=p.loop._offers[old['offer_id']]
            p.sources.purge_listing('ebay_us',old['native_id'])
            p.instant+=timedelta(seconds=1)
            refreshed=self.research(p)
            with self.assertRaises(ValueError):
                p.sources.project_retained(old,receipt=old_record['deletion_receipt'],snapshot=self.guard.snapshot())
            self.assertTrue(refreshed['offers'])

    def test_pure_non_ebay_research_and_psa_do_not_touch_guard_with_ebay_already_retained(self):
        with self.pilot() as p:
            self.research(p)
            self.authority.calls.clear()
            self.authority.on_read=lambda _name:(_ for _ in ()).throw(AssertionError('non-eBay must not poll guard'))
            with self.mercari_search(p):
                result=p.loop.research('synthetic-owner',{'card_id':CARD,'query':TITLE,'platforms':['mercari']})
            self.assertEqual(len(result['offers']),1)
            p.loop.psa('synthetic-owner',{'certificate_number':'12345678'})
            self.assertEqual(self.authority.calls,[])

    def test_mixed_research_withholds_ebay_if_gate_fails_before_final_publication(self):
        for mode in ('closed', 'replay', 'missing', 'unreadable'):
            with self.subTest(mode=mode), self.pilot() as p, self.mercari_search(p):
                publish = p.loop._publish

                def gate_failure(result, **kwargs):
                    self.assertEqual({offer['source'] for offer in result['offers']}, {'ebay_us', 'mercari'})
                    if mode == 'missing':
                        del self.authority.rows[GATE]
                    elif mode == 'unreadable':
                        def unavailable(name):
                            if name == GATE:
                                raise OSError('synthetic gate read failure')
                        self.authority.on_read = unavailable
                    else:
                        self.authority.put(GATE, {**self.authority.rows[GATE]['value'], 'mode': mode})
                    return publish(result, **kwargs)

                with patch.object(p.loop, '_publish', side_effect=gate_failure):
                    result = p.loop.research('synthetic-owner', {'card_id': CARD, 'query': TITLE,
                        'platforms': ['ebay_us', 'mercari']})
                self.assertEqual([offer['source'] for offer in result['offers']], ['mercari'])
                self.assertEqual({row['source']: row['status'] for row in result['platforms']},
                    {'ebay_us': 'unavailable', 'mercari': 'researched'})
                readiness = {row['source']: row for row in result['source_readiness']}
                self.assertFalse(readiness['ebay_us']['listing_read_enabled'])
                self.assertTrue(readiness['mercari']['listing_read_enabled'])
                self.assertEqual(result['marketplace_connections'][0]['status'], 'configured_offline')
                retained_ebay = [row['offer'] for row in p.loop._offers.values() if row['offer']['source'] == 'ebay_us']
                self.assertTrue(retained_ebay)
                with self.assertRaises(CommerceError) as exc:
                    self.select(p, retained_ebay[0])
                self.assertEqual(exc.exception.status, 503)
                self.assertEqual(self.select(p, result['offers'][0])['offer']['source'], 'mercari')

    def test_closed_gate_before_research_marks_ebay_offline_without_dispatch(self):
        with self.pilot() as p, self.mercari_search(p):
            self.authority.put(GATE, {**self.authority.rows[GATE]['value'], 'mode': 'closed'})
            with patch.object(p.api, 'search', wraps=p.api.search) as search:
                result = p.loop.research('synthetic-owner', {'card_id': CARD, 'query': TITLE,
                    'platforms': ['ebay_us', 'mercari']})
            search.assert_not_called()
            self.assertEqual([offer['source'] for offer in result['offers']], ['mercari'])
            readiness = {row['source']: row for row in result['source_readiness']}
            self.assertFalse(readiness['ebay_us']['listing_read_enabled'])
            self.assertEqual(readiness['ebay_us']['blocker'], 'source_adapter_unavailable')
            self.assertTrue(readiness['mercari']['listing_read_enabled'])
            self.assertEqual(result['marketplace_connections'][0]['status'], 'configured_offline')
            ebay = next(row for row in result['platforms'] if row['source'] == 'ebay_us')
            self.assertEqual((ebay['status'], ebay['reason_code']), ('unavailable', 'source_adapter_unavailable'))

    def test_ebay_only_publication_still_fails_closed_if_gate_changes(self):
        with self.pilot() as p:
            publish = p.loop._publish

            def close_gate(result, **kwargs):
                self.assertTrue(result['offers'])
                self.authority.put(GATE, {**self.authority.rows[GATE]['value'], 'mode': 'closed'})
                return publish(result, **kwargs)

            with patch.object(p.loop, '_publish', side_effect=close_gate), self.assertRaises(CommerceError) as exc:
                self.research(p)
            self.assertEqual(exc.exception.status, 503)

    def test_certificate_and_psa_check_before_provider_and_after_wait(self):
        for operation in ('certificate','psa'):
            with self.subTest(operation=operation),self.pilot() as p:
                result=self.research(p);offer=result['offers'][0];calls=[]
                def provider(*_args,**_kwargs):
                    calls.append(True);self.authority.add('synthetic_seller_0')
                    return {'status':'synthetic'}
                if operation=='certificate':
                    target=patch.object(p.loop.certificate_reader,'read',side_effect=provider)
                    invoke=lambda:p.loop.read_certificate('synthetic-owner',dict(card_id=CARD,offer_id=offer['offer_id'],
                        expected_observed_at=offer['observed_at'],expected_price_minor=offer['price_minor'],currency=offer['currency']))
                else:
                    target=patch.object(p.loop.psa_client,'lookup',side_effect=provider)
                    invoke=lambda:p.loop.psa('synthetic-owner',{'certificate_number':'12345678','offer_id':offer['offer_id']})
                with target:
                    with self.assertRaises(CommerceError):invoke()
                self.assertEqual(calls,[True]);self.assertNotIn(offer['offer_id'],p.loop._offers)

    def test_background_sweep_is_pure_and_unknown_is_not_deleted(self):
        with self.pilot() as p:
            result=self.research(p);first,other=result['offers']
            self.authority.add('synthetic_seller_0');view=self.guard.snapshot();self.authority.calls.clear()
            counts=p.loop.sweep_ebay_deleted(view)
            self.assertEqual(counts['retained_removed'],1)
            self.assertEqual(self.authority.calls,[])
            self.assertNotIn(first['offer_id'],p.loop._offers);self.assertIn(other['offer_id'],p.loop._offers)

    def test_local_retention_cleanup_does_not_depend_on_working_shared_authority(self):
        with self.pilot() as p:
            offers=self.research(p)['offers'];self.select(p,offers[0])
            cached_at=p.sources._last_cache_time
            p.sources._cache_clock=lambda:cached_at+601
            p.instant+=timedelta(seconds=601)
            self.authority.calls.clear()
            self.authority.on_read=lambda _name:(_ for _ in ()).throw(AssertionError('local cleanup must not read authority'))
            counts=p.loop.purge_expired()
            self.assertEqual(counts,{'local_listings_expired':2,'retained_expired':3})
            self.assertEqual(p.sources.snapshots,{})
            self.assertEqual(p.loop._offers,{})
            self.assertEqual(p.loop._selections,{})
            self.assertEqual(self.authority.calls,[])

    def test_missing_binding_from_official_lookup_cannot_be_replaced_by_generic_seller_id(self):
        with self.pilot() as p:
            with patch.object(p.api,'deletion_binding',return_value=None):result=self.research(p)
            self.assertEqual(result['offers'],[]);self.assertEqual(p.sources.snapshots,{})

    def test_later_research_does_not_certify_an_old_record_missing_private_receipt(self):
        with self.pilot() as p:
            old=self.research(p)['offers'][0]
            p.loop._offers[old['offer_id']].pop('deletion_receipt')
            p.instant+=timedelta(seconds=1)
            fresh=self.research(p)
            self.assertTrue(fresh['offers'])
            self.assertIn(old['offer_id'],p.loop._offers)
            self.assertNotIn('deletion_receipt',p.loop._offers[old['offer_id']])
            with self.assertRaises(CommerceError):self.select(p,old)

    def test_private_receipt_cannot_be_transplanted_to_another_listing_before_provider(self):
        with self.pilot() as p:
            first,other=self.research(p)['offers']
            p.loop._offers[first['offer_id']]['deletion_receipt']=p.loop._offers[other['offer_id']]['deletion_receipt']
            with patch.object(p.loop.psa_client,'lookup') as invoked:
                with self.assertRaises(CommerceError):
                    p.loop.psa('synthetic-owner',{'certificate_number':'12345678','offer_id':first['offer_id']})
                invoked.assert_not_called()

    def test_same_native_history_and_current_account_deletion_are_capture_scoped_both_directions(self):
        for target in ('historical','current'):
            with self.subTest(target=target),self.pilot() as p:
                old=self.research(p)['offers'][0];old_selected=self.select(p,old)
                p.instant+=timedelta(seconds=1)
                p.rows[0]['seller']['username']='synthetic-other-B'
                current=self.research(p)['offers'][0];current_selected=self.select(p,current)
                before=copy.deepcopy(p.sources.snapshots[current['url']])
                old_receipt=p.loop._offers[old['offer_id']]['deletion_receipt']
                current_receipt=p.loop._offers[current['offer_id']]['deletion_receipt']
                self.authority.add('synthetic_seller_0' if target=='historical' else 'synthetic-other-B')
                view=self.guard.snapshot();counts=p.loop.sweep_ebay_deleted(view)
                deleted=old if target=='historical' else current
                preserved=current if target=='historical' else old
                deleted_selection=old_selected if target=='historical' else current_selected
                preserved_selection=current_selected if target=='historical' else old_selected
                self.assertNotIn(deleted['offer_id'],p.loop._offers)
                self.assertNotIn(deleted_selection['selection_id'],p.loop._selections)
                self.assertIn(preserved['offer_id'],p.loop._offers)
                self.assertIn(preserved_selection['selection_id'],p.loop._selections)
                self.assertEqual(counts['listings_removed'],int(target=='current'))
                if target=='historical':self.assertEqual(p.sources.snapshots[current['url']],before)
                else:self.assertNotIn(current['url'],p.sources.snapshots)
                final=p.loop._publish({'offers':[preserved]})
                self.assertEqual(final['offers'],[])
                self.assertIn(preserved['offer_id'],p.loop._offers)
                with self.assertRaises(ValueError):
                    p.sources.project_retained(deleted,receipt=old_receipt if target=='historical' else current_receipt,snapshot=view)
                self.assertIn(preserved['offer_id'],p.loop._offers)

    def test_deleted_evidence_cannot_start_certificate_or_psa_provider(self):
        for operation in ('certificate','psa'):
            with self.subTest(operation=operation),self.pilot() as p:
                offer=self.research(p)['offers'][0];self.authority.add('synthetic_seller_0')
                name='read' if operation=='certificate' else 'lookup'
                provider=p.loop.certificate_reader if operation=='certificate' else p.loop.psa_client
                with patch.object(provider,name) as invoked:
                    with self.assertRaises(CommerceError):
                        if operation=='certificate':p.loop.read_certificate('synthetic-owner',dict(card_id=CARD,offer_id=offer['offer_id'],
                            expected_observed_at=offer['observed_at'],expected_price_minor=offer['price_minor'],currency=offer['currency']))
                        else:p.loop.psa('synthetic-owner',{'certificate_number':'12345678','offer_id':offer['offer_id']})
                    invoked.assert_not_called()

    def test_handoff_notification_during_refresh_or_provider_wait_never_returns_quote(self):
        for arrival in ('refresh','provider'):
            with self.subTest(arrival=arrival),self.pilot() as p:
                offer=self.research(p)['offers'][0];selected=self.select(p,offer)
                p.instant+=timedelta(seconds=1)
                if arrival=='refresh':p.after_response[0]=lambda _path:self.authority.add('synthetic_seller_0')
                def quote(*_args,**_kwargs):
                    self.authority.add('synthetic_seller_0')
                    return dict(status='quote_ready_for_review',purchasable=False,order_created=False,purchase_action=None,
                        buyship={'expires_at':(p.instant+timedelta(minutes=5)).isoformat()})
                with patch.object(p.forwarder,'preview_before',side_effect=quote) as invoked:
                    with self.assertRaises(CommerceError):
                        p.loop.handoff('synthetic-owner',dict(selection_id=selected['selection_id'],forwarder='buyship',destination={'country':'HK'}))
                    self.assertEqual(invoked.call_count,int(arrival=='provider'))
                self.assertNotIn(selected['selection_id'],p.loop._selections)

    def test_concurrent_notification_while_final_snapshot_reads_never_returns_stale_offers(self):
        with self.pilot() as p:
            result=self.research(p);entered,release=threading.Event(),threading.Event();output=[];errors=[]
            once=[False]
            def waiting(_name):
                if not once[0]:
                    once[0]=True;entered.set()
                    if not release.wait(2):raise AssertionError('fixture not released')
            self.authority.on_read=waiting
            def publish():
                try:output.append(p.loop._publish(copy.deepcopy(result)))
                except CommerceError as error:errors.append(error)
            thread=threading.Thread(target=publish);thread.start()
            try:
                self.assertTrue(entered.wait(2));self.authority.add('synthetic_seller_0')
            finally:release.set();thread.join(3)
            self.assertFalse(thread.is_alive())
            self.assertTrue(errors or output and output[0]['offers']==[])
            self.assertFalse(output and output[0]['offers'])

    def test_staged_shared_read_cannot_overwrite_a_newer_capture_from_another_thread(self):
        with self.pilot() as p:
            entered,release=threading.Event(),threading.Event();counts={};errors=[]
            def delayed(name):
                thread=threading.current_thread().name
                if thread!='older-capture' or name!=GATE:return
                counts[thread]=counts.get(thread,0)+1
                if counts[thread]==3:
                    entered.set()
                    if not release.wait(3):raise AssertionError('staged fixture not released')
            self.authority.on_read=delayed
            def old():
                try:p.sources.search('ebay_us',TITLE)
                except ValueError as error:errors.append(error)
            thread=threading.Thread(target=old,name='older-capture');thread.start()
            try:
                self.assertTrue(entered.wait(2));p.instant+=timedelta(seconds=1)
                latest=p.sources.search('ebay_us',TITLE)
            finally:release.set();thread.join(3)
            self.assertFalse(thread.is_alive());self.assertEqual(len(errors),1)
            self.assertIn('rollback',str(errors[0]))
            for row in latest['listings']:
                self.assertEqual(p.sources.observations[row['url']].isoformat(),row['observed_at'])


if __name__=='__main__':unittest.main()
