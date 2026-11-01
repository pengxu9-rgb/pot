"""Durable admission for explicit research actions, independent of process age.

Reserve before transport, never refund or replay an admitted action. Reservations
count until their last possible dispatch plus one hour, across all replicas.
Health checks do not contact storage or start an action. No source authority is
created by this module.
"""
import copy
import hashlib
import math
import re
import time
from .dispatch_budget import DispatchDenied
from .psa_gcs import GCSStore
from .psa_shared import StoreUnavailable

BUCKET = 'pivota-prod-pot-beta-state-388293626878'
KEY = 'research-budget/v1/snkrdunk.json'
POLICY = 'snkrdunk-user-action-v1:12:70:100:3600'


class ResearchStore(GCSStore):
    def __init__(self, **kwargs):
        # Keep PSA's location validator closed; reuse only its fixed-host I/O.
        super().__init__(BUCKET, 'psa-private/v1/'+'0'*64+'.json', **kwargs)
        self.key = KEY


class ResearchBudget:
    requests = 12
    seconds = 70
    rolling_limit = 100
    rolling_seconds = 3600

    def __init__(self, store, *, clock=time.time):
        self.store, self.clock = store, clock

    def acquire(self, owner, action, started, fingerprint):
        """A definite CAS conflict may retry admission, never transport work."""
        if (not isinstance(owner, str) or not re.fullmatch(r'[a-f0-9]{64}', owner)
                or not isinstance(action, str) or not re.fullmatch(r'[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}', action)
                or not isinstance(started, str) or not re.fullmatch(r'[0-9]{13}', started)
                or not re.fullmatch(r'[a-f0-9]{64}', fingerprint)):
            raise DispatchDenied('action required')
        start = int(started)/1000
        key = hashlib.sha256((owner+':'+action).encode()).hexdigest()
        try:
            for _ in range(3):
                held = self.store.read()
                now = self.clock()
                if not math.isfinite(now) or not now-75 <= start <= now+1:
                    raise DispatchDenied('action expired')
                # Missing/deleted storage cannot reset allowances. The operator
                # initializes the fixed ledger once, separately from runtime.
                if held is None:
                    raise StoreUnavailable()
                generation, state = held
                if (not isinstance(state, dict) or set(state) != {'schema','policy','last_clock','actions'}
                        or state['schema'] != 'pokemon.research-budget.v1' or state['policy'] != POLICY
                        or type(state['last_clock']) not in (int,float) or not math.isfinite(state['last_clock'])
                        or state['last_clock'] > now+1 or not isinstance(state['actions'],dict)
                        or len(state['actions']) > 100):
                    raise StoreUnavailable()
                now = max(now, state['last_clock'])
                state = copy.deepcopy(state)
                for name, row in list(state['actions'].items()):
                    if (not re.fullmatch(r'[a-f0-9]{64}',name) or not isinstance(row,dict)
                            or set(row) != {'expires','fingerprint','reserved','started'}
                            or type(row['started']) not in (int,float) or not math.isfinite(row['started'])
                            or not row['started'] < row['expires'] <= row['started']+self.seconds
                            or type(row['expires']) not in (int,float) or not math.isfinite(row['expires'])
                            or row['expires'] > state['last_clock']+self.seconds+1
                            or row['reserved'] != self.requests or type(row['reserved']) is not int
                            or not re.fullmatch(r'[a-f0-9]{64}',row['fingerprint'])):
                        raise StoreUnavailable()
                    if row['expires']+self.rolling_seconds <= now:
                        del state['actions'][name]
                if key in state['actions']:
                    raise DispatchDenied('action already admitted')
                if sum(row['reserved'] for row in state['actions'].values())+self.requests > self.rolling_limit:
                    raise DispatchDenied('shared allowance exhausted')
                expires = min(start+self.seconds, now+self.seconds)
                if expires <= now:
                    raise DispatchDenied('action expired')
                state['last_clock'] = now
                state['actions'][key] = {'expires':expires,'fingerprint':fingerprint,'reserved':self.requests,'started':start}
                if self.store.write(generation,state):
                    # An ambiguous/failed write must never lead to transport.
                    remaining = expires-self.clock()
                    if not 0 < remaining <= self.seconds+1:
                        raise DispatchDenied('action expired')
                    return {'expires':expires,'remaining':min(self.seconds,remaining)}
            raise DispatchDenied('shared budget unavailable')
        except DispatchDenied:
            raise
        except Exception:
            raise DispatchDenied('shared budget unavailable') from None
