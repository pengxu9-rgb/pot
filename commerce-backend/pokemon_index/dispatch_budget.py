"""Shared, thread-safe source request budget; disabled until constructed explicitly.

Controls dispatch admission and checks deadline after return. It does not
interrupt blocked DNS/TLS/socket calls. Individual transports retain their own
timeouts; a hard cross-transport deadline requires a cancellation-aware client.
"""
import threading
import time
from contextlib import contextmanager
from contextvars import ContextVar

class DispatchDenied(ValueError): pass

def read_admission_blocker(budget):
    """Report the existing technical refusal without dispatching or renewing it."""
    try:
        budget.check()
    except DispatchDenied as error:
        return {"deadline exceeded":"source_read_deadline_elapsed",
                "shared allowance exhausted":"source_shared_allowance_exhausted",
                "shared budget unavailable":"source_shared_budget_unavailable"}.get(str(error), "source_window_closed")
    except ValueError:
        return "source_window_closed"
    return "source_request_allowance_exhausted" if budget.remaining <= 0 else None

class DispatchBudget:
    def __init__(self, *, max_requests, seconds, cancelled=lambda:False, clock=time.monotonic, lifecycle=None):
        if type(max_requests) is not int or not 1<=max_requests<=100 or not isinstance(seconds,(int,float)) or isinstance(seconds,bool) or not 0<seconds<=3600 or not callable(cancelled) or not callable(clock): raise ValueError('invalid dispatch budget')
        self._remaining=max_requests;self.clock=clock;self.cancelled=cancelled;self.deadline=clock()+seconds;self.lock=threading.RLock()
        self.lifecycle=lifecycle;self._action=ContextVar('research_action',default=None)
    @property
    def remaining(self):
        return self._action.get().remaining if self.lifecycle and self._action.get() else self.lifecycle.requests if self.lifecycle else self._remaining
    @remaining.setter
    def remaining(self,value):
        self._remaining=value
    @contextmanager
    def action(self,owner,identifier,started,fingerprint):
        if self.lifecycle is None:
            yield
            return
        # Capture the monotonic anchor BEFORE storage/scheduling waits. A grant
        # carries its absolute expiry; constructing local state must not restart
        # a relative timer after an arbitrarily long deschedule.
        anchor=self.clock()
        wall_anchor=self.lifecycle.clock()
        grant=self.lifecycle.acquire(owner,identifier,started,fingerprint)
        active=[True]
        def cancelled():
            wall=self.lifecycle.clock()
            return not active[0] or self.cancelled() or not wall_anchor-1 <= wall < grant['expires']
        local=DispatchBudget(max_requests=self.lifecycle.requests,seconds=grant['remaining'],clock=self.clock,
                             cancelled=cancelled)
        local.deadline=min(local.deadline,anchor+grant['expires']-wall_anchor)
        local.check()
        token=self._action.set(local)
        try:yield
        finally:
            active[0]=False
            self._action.reset(token)
    def check(self):
        if self.lifecycle:
            local=self._action.get()
            if self.cancelled():raise DispatchDenied('cancelled')
            # Idle readiness is advisory only; no lease, storage call or timer.
            return local.check() if local else self.lifecycle.seconds
        with self.lock:
            if self.cancelled():raise DispatchDenied('cancelled')
            remaining=self.deadline-self.clock()
            if remaining<=0:raise DispatchDenied('deadline exceeded')
            return remaining
    def consume(self):
        if self.lifecycle:
            local=self._action.get()
            if local is None:raise DispatchDenied('action required')
            return local.consume()
        with self.lock:
            self.check()
            if self.remaining<=0:raise DispatchDenied('budget exhausted')
            self.remaining-=1
