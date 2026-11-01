"""Synthetic durable-budget lifecycle and actual loopback admission checks."""
import copy
import hashlib
import json
import threading
import unittest
import uuid
from contextvars import copy_context
from types import SimpleNamespace
from urllib.request import Request, urlopen
from urllib.error import HTTPError
from pokemon_index.dispatch_budget import DispatchBudget, DispatchDenied
from pokemon_index.research_budget import ResearchBudget, ResearchStore, KEY, BUCKET, POLICY
from pokemon_index.commerce_service import create_server

OWNER = 'a'*64
FINGERPRINT = 'b'*64


class Store:
    def __init__(self):
        self.generation=1; self.value={'schema':'pokemon.research-budget.v1','policy':POLICY,'last_clock':0,'actions':{}}; self.lock=threading.Lock(); self.reads=0
    def read(self):
        with self.lock:
            self.reads+=1
            return (str(self.generation),copy.deepcopy(self.value)) if self.value else None
    def write(self,generation,value):
        with self.lock:
            if generation != str(self.generation): return False
            self.generation+=1; self.value=copy.deepcopy(value); return True


class ResearchBudgetTests(unittest.TestCase):
    def setUp(self):
        self.wall=[1793500000.0]; self.mono=[0.0]; self.store=Store()
    def budget(self):
        return DispatchBudget(max_requests=12,seconds=70,clock=lambda:self.mono[0],
            lifecycle=ResearchBudget(self.store,clock=lambda:self.wall[0]))
    def action(self,budget,identifier=None,started=None):
        return budget.action(OWNER,identifier or str(uuid.uuid4()),started or str(int(self.wall[0]*1000)),FINGERPRINT)
    def test_warm_process_health_does_not_age_activate_or_write(self):
        budget=self.budget(); self.mono[0]=90000; self.wall[0]+=90000
        for _ in range(10): self.assertEqual(budget.check(),70)
        self.assertEqual(self.store.reads,0)
        with self.assertRaises(DispatchDenied): budget.consume()
        with self.action(budget):
            for _ in range(12): budget.consume()
            with self.assertRaises(DispatchDenied): budget.consume()
        self.assertEqual(budget.remaining,12)
    def test_action_clock_and_count_do_not_reset_by_check_or_retry(self):
        budget=self.budget(); identifier=str(uuid.uuid4()); start=str(int(self.wall[0]*1000))
        with self.action(budget,identifier,start):
            budget.consume(); self.mono[0]+=71
            with self.assertRaisesRegex(DispatchDenied,'deadline'): budget.check()
        with self.assertRaisesRegex(DispatchDenied,'already admitted'):
            with self.action(self.budget(),identifier,start): self.fail('retry dispatch')
        self.wall[0]+=4000
        with self.assertRaisesRegex(DispatchDenied,'expired'):
            with self.action(self.budget(),identifier,start): self.fail('old action recycled')
    def test_descheduled_after_admission_cannot_restart_relative_deadline(self):
        budget=self.budget(); calls=[0]
        def delayed_clock():
            calls[0]+=1
            if calls[0]==2:
                self.wall[0]+=71; self.mono[0]+=71
            return self.mono[0]
        budget.clock=delayed_clock
        with self.assertRaises(DispatchDenied):
            with self.action(budget): self.fail('expired grant admitted')
    def test_restart_replica_and_concurrency_share_conservative_rolling_cap(self):
        outcomes=[]
        def enter():
            try:
                with self.action(self.budget()): outcomes.append('allowed')
            except DispatchDenied: outcomes.append('blocked')
        threads=[threading.Thread(target=enter) for _ in range(14)]
        for t in threads:t.start()
        for t in threads:t.join()
        self.assertEqual(outcomes.count('allowed'),8)
        self.wall[0]+=3601
        with self.assertRaisesRegex(DispatchDenied,'shared allowance'):
            with self.action(self.budget()): self.fail('last possible dispatch lost')
        self.wall[0]+=70
        with self.action(self.budget()): pass
    def test_ambiguous_write_committed_but_lost_ack_never_dispatches_or_refunds(self):
        original=self.store.write
        def unknown(*args): original(*args); raise TimeoutError()
        self.store.write=unknown; identifier=str(uuid.uuid4())
        with self.assertRaisesRegex(DispatchDenied,'unavailable'):
            with self.action(self.budget(),identifier): self.fail('unknown write dispatch')
        self.store.write=original
        with self.assertRaisesRegex(DispatchDenied,'already admitted'):
            with self.action(self.budget(),identifier): self.fail('duplicate dispatch')
        self.assertEqual(sum(v['reserved'] for v in self.store.value['actions'].values()),12)
    def test_corrupt_policy_rollback_unavailable_and_expiry_during_storage_fail_closed(self):
        with self.action(self.budget()): pass
        self.wall[0]-=10
        with self.assertRaisesRegex(DispatchDenied,'unavailable'):
            with self.action(self.budget()): pass
        self.wall[0]+=10; self.store.value['policy']='changed'
        with self.assertRaisesRegex(DispatchDenied,'unavailable'):
            with self.action(self.budget()): pass
        self.store=Store(); original=self.store.write
        def slow(*args): value=original(*args); self.wall[0]+=71; return value
        self.store.write=slow
        with self.assertRaisesRegex(DispatchDenied,'expired'):
            with self.action(self.budget()): self.fail('late dispatch')
    def test_context_is_thread_local_and_closed_after_operation(self):
        budget=self.budget(); result=[]
        with self.action(budget):
            budget.consume()
            copied=copy_context()
            def other():
                try:budget.consume()
                except DispatchDenied:result.append('blocked')
            thread=threading.Thread(target=other);thread.start();thread.join()
            self.assertEqual(budget.remaining,11)
        self.assertEqual(result,['blocked'])
        with self.assertRaises(DispatchDenied):budget.consume()
        with self.assertRaisesRegex(DispatchDenied,'cancelled'):copied.run(budget.consume)
    def test_fixed_gcs_location_and_no_credential_io_on_construction(self):
        def forbidden(*a,**k):self.fail('unexpected metadata/storage I/O')
        store=ResearchStore(io=forbidden)
        self.assertEqual((store.bucket,store.key),(BUCKET,KEY))
    def test_missing_deleted_ledger_never_initializes_or_dispatches(self):
        self.store.value=None
        with self.assertRaisesRegex(DispatchDenied,'shared budget unavailable'):
            with self.action(self.budget()): self.fail('missing ledger reset')
        self.assertIsNone(self.store.value)
    def test_actual_http_user_action_scope_and_replay(self):
        budget=self.budget(); calls=[]
        def research(owner,payload):
            budget.consume();calls.append(payload)
            return {'remaining':budget.remaining}
        loop=SimpleNamespace(crawler=SimpleNamespace(budget=budget),research=research,
            read_certificate=research,select=research,handoff=research,psa=research)
        token='private-test-token-'+'a'*32
        with create_server(loop,token=token,port=0,research_only=True) as server:
            thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
            base='http://127.0.0.1:'+str(server.server_port)
            headers={'Content-Type':'application/json','Authorization':'Bearer '+token,'X-Commerce-Owner':OWNER,
                     'X-Commerce-Action':str(uuid.uuid4()),'X-Commerce-Action-Started':str(int(self.wall[0]*1000))}
            def post(h):
                req=Request(base+'/commerce/research',data=b'{"query":"card"}',headers=h)
                try:response=urlopen(req)
                except HTTPError as e:response=e
                with response:return response.code,json.load(response)
            self.assertEqual(post({k:v for k,v in headers.items() if k!='X-Commerce-Action'})[0],400)
            self.assertEqual(post(headers),(200,{'remaining':11,'forwarders':[]}))
            self.assertEqual(post(headers)[0],409)
            self.assertEqual(len(calls),1)
            server.shutdown();thread.join()

if __name__=='__main__':unittest.main()
