"""Default-off source routing for already-approved, guarded adapter instances.

No credentials or permissions are created here. CommerceLoop retains server-owned listing bindings. Adapter operations through this module are serialized. It refuses renderers, custom HTML fetchers and unbudgeted
adapters. In-flight transport operations are not hard-cancellable.
"""
from copy import deepcopy
import json
import hashlib
import math
import time
import weakref
from datetime import datetime, timezone
from functools import wraps
from dataclasses import dataclass
from threading import RLock
from .dispatch_budget import DispatchBudget,DispatchDenied
from .ebay_official import BrowseClient,_https_json
from .marketplace_crawl import Crawler,PublicHTMLFetch,canonical_product_url

class SourceWiringError(ValueError): pass

class EbayDeletionUnavailable(SourceWiringError):
 """The request could not obtain a trustworthy eBay deletion snapshot."""

_ADAPTER_LOCK=RLock()

@dataclass(frozen=True)
class _CaptureReceipt:
 binding: object
 capture: str
 epoch: int
 issuer: int
 def __deepcopy__(self,memo): return self

@dataclass
class _Prepared:
 result: object
 commit: tuple
 captures: list
 source: str

def _serialized(method):
 @wraps(method)
 def wrapped(self,*args,**kwargs):
  source=args[0] if method.__name__=='search' and args else (kwargs.get('source') if method.__name__=='search' else None)
  if method.__name__!='search':
   url=args[0] if args else kwargs.get('url')
   try: source=canonical_product_url(url)[0]
   except ValueError: raise SourceWiringError('invalid listing URL') from None
  self.deletion_snapshot(source)
  if not self._lock.acquire(timeout=0.1): raise SourceWiringError('source adapter busy')
  try: prepared=method(self,*args,**kwargs)
  finally: self._lock.release()
  # Shared storage is never read while holding adapter, cache, source or
  # CommerceLoop state locks. Ordinary notification writes need not change
  # the restore-gate generation, so this must be a fresh complete snapshot.
  view=self.deletion_snapshot(source)
  if not self._lock.acquire(timeout=0.1): raise SourceWiringError('source adapter busy')
  try:
   self._authorize_dispatch(source,self._method(source))
   self._commit_cache(*prepared.commit,captures=prepared.captures,snapshot=view)
  finally: self._lock.release()
  return prepared.result
 return wrapped

def _cache_locked(method):
 @wraps(method)
 def wrapped(self,*args,**kwargs):
  with self._cache_lock:
   return method(self,*args,**kwargs)
 return wrapped

class ApprovedSources:
 def __init__(self, *, policies, budget, crawler=None, ebay_client=None, enabled=False, public_listing_urls=(),
              retention_seconds=600, max_entries=2000, max_snapshot_bytes=16*1024*1024, clock=time.monotonic,deletion_guard=None):
  if enabled is not True: raise SourceWiringError('source routing disabled')
  if type(budget) is not DispatchBudget: raise SourceWiringError('guarded budget required')
  if not isinstance(policies,dict) or not policies: raise SourceWiringError('policy required')
  if (type(retention_seconds) not in (int,float) or not math.isfinite(retention_seconds) or not 0<retention_seconds<=3600
      or type(max_entries) is not int or not 1<=max_entries<=10000
      or type(max_snapshot_bytes) is not int or not 1<=max_snapshot_bytes<=64*1024*1024 or not callable(clock)):
   raise SourceWiringError('invalid source cache bounds')
  self.retention_seconds,self.max_entries,self.max_snapshot_bytes=retention_seconds,max_entries,max_snapshot_bytes
  self._cache_clock,self._last_cache_time=clock,None
  self.policies=deepcopy(policies)
  for source,p in self.policies.items():
   if source not in {'ebay_us','mercari','snkrdunk'} or not isinstance(p,dict) or set(p)!={'mode','api_approved','crawl_approved','access_approval','photo_display_approved','partner_handoff_allowed'} or p['mode'] not in {'disabled','api_only','crawl_only','api_preferred'} or type(p['api_approved']) is not bool or type(p['crawl_approved']) is not bool or type(p['partner_handoff_allowed']) is not bool or type(p['photo_display_approved']) is not bool or not isinstance(p['access_approval'],str) or not __import__('re').fullmatch(r'[A-Za-z0-9._:-]{3,128}',p['access_approval']): raise SourceWiringError('invalid policy')
  needs_api=any(source=='ebay_us' and p['mode'] in {'api_only','api_preferred'} and p['api_approved'] for source,p in self.policies.items())
  needs_crawl=any((p['mode']=='crawl_only' or (p['mode']=='api_preferred' and source!='ebay_us')) and p['crawl_approved'] for source,p in self.policies.items())
  if needs_crawl and crawler is None: raise SourceWiringError('guarded crawler required')
  if needs_api and ebay_client is None: raise SourceWiringError('guarded approved API client required')
  self.crawler,self.api,self.budget=crawler,ebay_client,budget
  self.deletion_guard=deletion_guard if deletion_guard is not None else getattr(ebay_client,'deletion_guard',None)
  if self.deletion_guard is not None and ebay_client is not None and getattr(ebay_client,'deletion_guard',None) is not self.deletion_guard:
   raise SourceWiringError('eBay deletion guard differs from adapter')
  if not isinstance(public_listing_urls,(list,tuple)) or len(public_listing_urls)>32 or len(set(public_listing_urls))!=len(public_listing_urls):
   raise SourceWiringError('invalid server URL allowlist')
  for url in public_listing_urls:
   source,_,canonical=canonical_product_url(url)
   if url!=canonical or source not in self.policies: raise SourceWiringError('invalid server URL allowlist')
  self.public_listing_urls=frozenset(public_listing_urls)
  self._lock=_ADAPTER_LOCK
  # Publication already holds source authority. A separate short cache lock
  # avoids waiting for an in-flight adapter whose dispatch needs that authority.
  self._cache_lock=RLock()
  self._revocation_lock=RLock(); self._revoked=set()
  self._crawl_authorizer=self._authorize_crawl_dispatch
  self._api_authorizer=lambda:self._authorize_dispatch('ebay_us','api')
  if self.crawler is not None: self.crawler.fetch.source_authorized=self._crawl_authorizer
  if self.api is not None: self.api.source_authorized=self._api_authorizer
  self._guard()
  self.listings={}; self.observations={}; self.snapshots={}; self.native_urls={}
  self._cache_deadlines={}
  self._withdrawn={};self._listing_withdrawals={};self._blocked_until={};self._purge_sequence=0
  self._capture_records={}
  self._current_captures={}
  self._deletion_observers=[]
 def observe_deletions(self,observer):
  self._deletion_observers=[ref for ref in self._deletion_observers if ref() is not None]
  if len(self._deletion_observers)>=16: raise SourceWiringError('deletion observer capacity exceeded')
  self._deletion_observers.append(weakref.WeakMethod(observer))
 def deletion_snapshot(self,source,deadline=None):
  if source not in {'ebay','ebay_us'} or self.deletion_guard is None: return None
  try:
   view=self.deletion_guard.snapshot(deadline=deadline)
   self.sweep_ebay_deleted(view)
   # A raw refresh may be refused before CommerceLoop reaches publication.
   # Tell retained-copy owners about this fresh view without another read or
   # holding source/cache locks; unknown evidence remains untouched.
   for observer in tuple(self._deletion_observers):
    callback=observer()
    if callback is not None: callback(view)
   return view
  except Exception: raise EbayDeletionUnavailable('eBay deletion state unavailable') from None
 def _capture_key(self,item):
  values=[item.get(k) for k in ('source','native_id','url','observed_at','evidence_ref')]
  values[3]=self._observation(item).astimezone(timezone.utc).isoformat()
  return hashlib.sha256(json.dumps(values,
      ensure_ascii=False,separators=(',',':'),allow_nan=False).encode()).hexdigest()
 def _row_sha(self,item):
  return hashlib.sha256(json.dumps(item,ensure_ascii=False,sort_keys=True,separators=(',',':'),allow_nan=False).encode()).hexdigest()
 def _binding(self,item):
  if item.get('source')!='ebay_us' or self.deletion_guard is None: return None
  binding=self.api.deletion_binding(item) if self.api is not None and callable(getattr(self.api,'deletion_binding',None)) else None
  if binding is None or getattr(binding,'capture_sha256',None)!=self._row_sha(item):
   raise SourceWiringError('eBay account lineage unavailable')
  return binding
 def _remember_capture(self,raw,projected,binding):
  key=self._capture_key(projected);source,native=raw['source'],raw['native_id']
  epoch=self._listing_withdrawals.get(self._listing_digest(source,native),(0,0))[0]
  existing=self._capture_records.get(key)
  if existing is not None and existing['receipt'].epoch==epoch:
   existing['projection_sha']=self._row_sha(projected)
   existing['until']=self._last_cache_time+3600
   return
  if len(self._capture_records)>=self.max_entries*2: raise SourceWiringError('source capture capacity exceeded')
  self._capture_records[key]={'receipt':_CaptureReceipt(binding,key,epoch,id(self)),
      'projection_sha':self._row_sha(projected),'until':self._last_cache_time+3600,'source':source,'native':native,
      'url':raw['url'],'observed':self._observation(raw),'method':projected['source_provenance']['method']}
 def is_private_receipt(self,receipt):
  return isinstance(receipt,_CaptureReceipt) and receipt.issuer==id(self)
 @_cache_locked
 def capture_receipt(self,item):
  entry=self._capture_records.get(self._capture_key(item))
  if entry is None or entry['until']<=self._cache_time() or entry['projection_sha']!=self._row_sha(item):
   raise SourceWiringError('captured listing lineage unavailable')
  return entry['receipt']
 def _decision(self,view,receipt):
  if self.deletion_guard is None: return 'allowed'
  if not isinstance(receipt,_CaptureReceipt) or receipt.issuer!=id(self): return 'unknown'
  try:
   result=self.deletion_guard.check(view,receipt.binding)
   return result if result in {'allowed','deleted','unknown'} else 'unknown'
  except Exception: return 'unknown'
 def check_receipt(self,view,receipt): return self._decision(view,receipt)
 def sweep_ebay_deleted(self,view,*,include_client=False):
  removed=0;removed_listings=0;unknown=0
  with self._cache_lock:
   targets=[]
   for capture,entry in self._capture_records.items():
    if entry['source']!='ebay_us': continue
    decision=self._decision(view,entry['receipt'])
    if decision=='deleted': targets.append(capture)
    elif decision=='unknown': unknown+=1
   instant=self._cache_time()
   for capture in targets:
    entry=self._capture_records[capture]
    # Account matching belongs to a capture, not every seller ever observed
    # under this native listing. Preserve an unknown current/history capture.
    url=entry['url']
    digest=self._capture(entry['source'],entry['native'],url,entry['observed'])
    if digest in self._withdrawn or len(self._withdrawn)<self.max_entries*2:self._withdrawn[digest]=instant+3600
    else:self._blocked_until[entry['source']]=instant+3600
    if self._current_captures.get(url)==capture:
     self.listings.pop(url,None);self.observations.pop(url,None);self.snapshots.pop(url,None)
     self._cache_deadlines.pop(url,None);self._current_captures.pop(url,None)
     if self.native_urls.get((entry['source'],entry['native']))==url:self.native_urls.pop((entry['source'],entry['native']))
     removed_listings+=1
    del self._capture_records[capture];removed+=1
  if include_client and self.api is not None and callable(getattr(self.api,'sweep_deleted',None)): self.api.sweep_deleted(view)
  return {'listings_removed':removed_listings,'captures_removed':removed,'unknown':unknown}
 def _cache_time(self):
  instant=self._cache_clock()
  if (type(instant) not in (int,float) or not math.isfinite(instant)
      or self._last_cache_time is not None and instant<self._last_cache_time):
   raise SourceWiringError('invalid source cache clock')
  self._last_cache_time=instant
  return instant
 def _capture(self,source,native,url,observed):
  return hashlib.sha256(json.dumps([source,native,url,observed.isoformat()],separators=(',',':')).encode()).hexdigest()
 def _listing_digest(self,source,native):
  return hashlib.sha256(json.dumps([source,native],separators=(',',':')).encode()).hexdigest()
 def _expire_withdrawals(self,instant):
  for capture,entry in list(self._capture_records.items()):
   if entry['until']<=instant: del self._capture_records[capture]
  for digest,until in list(self._withdrawn.items()):
   if until<=instant: del self._withdrawn[digest]
  for source,until in list(self._blocked_until.items()):
   if until<=instant: del self._blocked_until[source]
  for digest,(_epoch,until) in list(self._listing_withdrawals.items()):
   if until<=instant: del self._listing_withdrawals[digest]
 @_cache_locked
 def _operation_epoch(self):
  self._expire_cache()
  return self._purge_sequence,self._last_cache_time
 def _withdraw_listing(self,source,native,instant):
  self._purge_sequence+=1
  digest=self._listing_digest(source,native)
  if digest in self._listing_withdrawals or len(self._listing_withdrawals)<self.max_entries*2:
   self._listing_withdrawals[digest]=(self._purge_sequence,instant+3600)
  else:
   self._blocked_until[source]=instant+3600
 def _drop_cached_url(self,url,instant):
  binding=self.listings[url]
  for capture,entry in list(self._capture_records.items()):
   if (entry['source'],entry['native'])==binding[:2]: del self._capture_records[capture]
  digest=self._capture(*binding[:2],url,self.observations[url])
  # A copied CommerceLoop selection can live for at most one hour. Keep only
  # its bounded capture digest, never the removed seller snapshot, for that
  # whole interval so re-ingesting the same old capture cannot resurrect it.
  if digest in self._withdrawn or len(self._withdrawn)<self.max_entries*2:
   self._withdrawn[digest]=instant+3600
  else:
   # Never evict a live withdrawal. Overflow safely withholds this source
   # until every potentially outstanding selection has expired; other sources
   # keep their authority and none of their records are deleted.
   self._blocked_until[binding[0]]=instant+3600
  binding=self.listings.pop(url)
  self._current_captures.pop(url,None)
  self.observations.pop(url,None);self.snapshots.pop(url,None);self._cache_deadlines.pop(url,None)
  key=binding[:2]
  if self.native_urls.get(key)==url: self.native_urls.pop(key)
 @_cache_locked
 def _expire_cache(self):
  instant=self._cache_time();self._expire_withdrawals(instant)
  expired=[url for url,until in self._cache_deadlines.items() if until<=instant]
  for url in expired: self._drop_cached_url(url,instant)
  return len(expired)
 def purge_expired(self):
  """Release expired process-local evidence, including after read admission ends.

  Cleanup is lazy or explicitly invoked; this is not a background scheduler or
  proof that another process has discarded its copies.
  """
  return self._expire_cache()
 @_cache_locked
 def purge_listing(self,source,native_id):
  """Remove only one exact source/native listing from all four local caches.

  The caller must establish account membership independently. A native ID or
  an untyped seller ID alone never authorizes cross-source deletion.
  """
  if (not isinstance(source,str) or source not in {'ebay_us','mercari','snkrdunk'} or not isinstance(native_id,str)
      or not 1<=len(native_id)<=2048 or native_id.strip()!=native_id
      or any(ord(c)<33 or ord(c)==127 for c in native_id)):
   raise SourceWiringError('invalid cache listing identity')
  key=(source,native_id);url=self.native_urls.get(key)
  matches=[u for u,binding in self.listings.items() if binding[:2]==key]
  if (url is None and matches or url is not None and (matches!=[url] or self.listings.get(url,())[:2]!=key)):
   raise SourceWiringError('cache listing identity conflict')
  instant=self._cache_time();self._expire_withdrawals(instant)
  # Even a first response not yet committed must observe this withdrawal.
  self._withdraw_listing(source,native_id,instant)
  if url is None: return 0
  self._drop_cached_url(url,instant)
  return 1
 @_cache_locked
 def _commit_cache(self,listings,observations,snapshots,native_urls,operation_epoch,*,captures=(),snapshot=None):
  self._expire_cache()
  epoch,started=operation_epoch
  if self._last_cache_time-started>=3600:
   # Withdrawal digests may expire after one hour. A descheduled older
   # operation cannot outlive them and subsequently commit an old response.
   raise SourceWiringError('source cache operation expired')
  for url,binding in listings.items():
   source,native,_method=binding
   withdrawn=self._listing_withdrawals.get(self._listing_digest(source,native))
   if (source in self._blocked_until or self._capture(source,native,url,observations[url]) in self._withdrawn
       or withdrawn is not None and withdrawn[0]>epoch):
    raise SourceWiringError('listing capture withdrawn')
   if (url in self.listings and self.listings[url]!=binding
       or (source,native) in self.native_urls and self.native_urls[(source,native)]!=url):
    raise SourceWiringError('cache listing identity conflict')
   # Another operation may commit while this operation reads fresh shared
   # authority outside the adapter lock. Recheck continuity at the real write.
   snapshots[url]=self._validate_observation(url,observations[url],snapshots[url])
  merged={**self.snapshots,**snapshots}
  size=sum(len(core.encode('utf-8'))+len(json.dumps(extras,sort_keys=True,separators=(',',':')).encode('utf-8'))
           for core,extras in merged.values())
  if len(set(self.listings)|set(listings))>self.max_entries or size>self.max_snapshot_bytes:
   # Refuse the whole batch. Capacity is not permission to evict an unrelated
   # seller or silently discard continuity checks for a still-live listing.
   raise SourceWiringError('source cache capacity exceeded')
  new_captures={self._capture_key(projected) for raw,projected,binding in captures}
  if len(set(self._capture_records)|new_captures)>self.max_entries*2: raise SourceWiringError('source capture capacity exceeded')
  for raw,projected,binding in captures:
   if raw['source']=='ebay_us' and self.deletion_guard is not None:
    decision=self._decision(snapshot,_CaptureReceipt(binding,self._capture_key(projected),0,id(self)))
    if decision=='deleted':
     self.sweep_ebay_deleted(snapshot);raise SourceWiringError('eBay account deleted')
    if decision!='allowed': raise SourceWiringError('eBay account scope unknown')
  until=self._cache_time()+self.retention_seconds
  self.listings.update(listings);self.observations.update(observations)
  self.snapshots.update(snapshots);self.native_urls.update(native_urls)
  self._cache_deadlines.update({url:until for url in listings})
  for raw,projected,binding in captures:
   self._remember_capture(raw,projected,binding)
   self._current_captures[raw['url']]=self._capture_key(projected)
 def _guard_adapters(self):
  if self.deletion_guard is not None and self.api is not None and getattr(self.api,'deletion_guard',None) is not self.deletion_guard:
   raise SourceWiringError('eBay deletion guard changed')
  if self.crawler is not None and (type(self.crawler) is not Crawler or type(self.crawler.fetch) is not PublicHTMLFetch or not self.crawler.fetch.enabled or self.crawler.renderer is not None or self.crawler.dispatch_budget is not self.budget or self.crawler.fetch.dispatch_budget is not self.budget or self.crawler.fetch.source_authorized is not self._crawl_authorizer):
   raise SourceWiringError('crawler guards changed')
  if self.api is not None and (type(self.api) is not BrowseClient or not self.api.enabled or self.api._transport is not _https_json or self.api.dispatch_budget is not self.budget or self.api.source_authorized is not self._api_authorizer):
   raise SourceWiringError('API guards changed')
 def _guard(self):
  self._guard_adapters()
  self.budget.check()
 def revoke(self, source):
  """Server-only revocation; independent of the in-flight adapter lock."""
  if source not in self.policies: raise SourceWiringError('source not configured')
  with self._revocation_lock: self._revoked.add(source)
 def _authorize_dispatch(self, source, method):
  with self._revocation_lock:
   if source in self._revoked: raise SourceWiringError('source revoked')
  if self._method(source)!=method: raise SourceWiringError('source mode changed')
  self.budget.check()
 def _authorize_crawl_dispatch(self, url):
  from urllib.parse import urlsplit
  source={'jp.mercari.com':'mercari','snkrdunk.com':'snkrdunk','www.snkrdunk.com':'snkrdunk','www.ebay.com':'ebay_us','ebay.com':'ebay_us'}.get(urlsplit(url).hostname)
  self._authorize_dispatch(source,'crawl')
 def authorize_handoff(self, source):
  self._guard(); self._method(source)
  if self.policies[source]['partner_handoff_allowed'] is not True:
   raise SourceWiringError('partner handoff not approved')
 def _project(self,item,source):
  result=deepcopy(item)
  if self.policies[source]['photo_display_approved'] is not True:
   result['listing_photos']=[]
  return result
 def project_retained(self,item,*,receipt=None,snapshot=None,local_only=False):
  """Recheck current publication rights without admitting another read.

  Exhausting a read allowance does not revoke captured evidence. Source
  revocation, access/mode changes and photo permission changes still apply.
  """
  with self._revocation_lock,self._cache_lock:
   self._guard_adapters()
   source=item.get('source');method=self._method(source)
   if (item.get('source_provenance') or {}).get('method')!=method:
    raise SourceWiringError('source mode changed; research again')
   self._expire_cache()
   url,native=item.get('url'),item.get('native_id')
   observed=self._observation(item)
   provenance=item.get('source_provenance') or {}
   entry=self._capture_records.get(self._capture_key(item))
   if (source in self._blocked_until or entry is None or (entry['source'],entry['native'],entry['url'],entry['method'])!=(source,native,url,method)
       or receipt is not None and receipt is not entry['receipt']
       or provenance.get('source')!=source or self._observation(provenance)!=observed
       or self._capture(source,native,url,observed) in self._withdrawn):
    raise SourceWiringError('listing capture withdrawn or expired; research again')
   if source=='ebay_us' and self.deletion_guard is not None and not local_only:
    decision=self._decision(snapshot,receipt)
    if decision=='deleted': self.sweep_ebay_deleted(snapshot)
    if decision!='allowed': raise SourceWiringError('eBay account deleted or scope unknown')
   return self._project(item,source)
 def _observation(self,item):
  try:
   value=datetime.fromisoformat(item['observed_at'].replace('Z','+00:00'))
   if value.tzinfo is None or value.utcoffset() is None: raise ValueError()
   return value
  except (ValueError,TypeError,KeyError,AttributeError):
   raise SourceWiringError('invalid observation time')
 def _snapshot(self,item,method):
  # Only these query-specific search annotations may be absent on detail.
  # All listing, seller, grade, price, stock and evidence fields match exactly.
  annotations={'query_match_basis':{'collector_context','public_search_query_identity_unverified'},
               'name_match_status':{'recognized_character_context','identity_unverified'}} if method=='crawl' and item.get('source')=='mercari' else {}
  try:
   extras={k:item[k] for k in annotations if k in item}
   if any(not isinstance(v,str) or v not in annotations[k] for k,v in extras.items()):
    raise ValueError('invalid query annotation')
   core=json.dumps({k:v for k,v in item.items() if k not in {'observed_at','source_provenance',*annotations}},sort_keys=True,separators=(',',':'),allow_nan=False)
   return core,extras
  except (TypeError,ValueError):
   raise SourceWiringError('invalid observation content') from None
 @_cache_locked
 def _validate_observation(self,url,observed,snapshot):
  if url in self.observations:
   previous=self.observations[url]
   if observed<previous: raise SourceWiringError('observation rollback')
   if observed==previous:
    old_core,old_extras=self.snapshots[url];core,extras=snapshot
    if core!=old_core or any(k in old_extras and old_extras[k]!=v for k,v in extras.items()):
     raise SourceWiringError('conflicting same-time observation')
    # Retain same-time annotation claims for future contradiction checks;
    # never copy them into a returned detail observation.
    return core,{**old_extras,**extras}
  return snapshot
 def _method(self,source):
  if source not in self.policies: raise SourceWiringError('source not configured')
  p=self.policies[source];mode=p['mode']
  with self._revocation_lock:
   if source in self._revoked: raise SourceWiringError('source revoked')
   with self._cache_lock:
    self._expire_withdrawals(self._cache_time())
    if source in self._blocked_until: raise SourceWiringError('source cache withdrawal capacity exceeded')
  if not p.get('access_approval'): raise SourceWiringError('source access required')
  if mode=='disabled': raise SourceWiringError('source disabled')
  # API capability is known before dispatch; errors never trigger fallback.
  if mode in {'api_only','api_preferred'} and source=='ebay_us':
   if not p['api_approved'] or self.api is None: raise SourceWiringError('API not approved or not configured')
   return 'api'
  if mode=='api_only': raise SourceWiringError('API unsupported')
  if not p['crawl_approved'] or self.crawler is None or source not in self.crawler.authorized_sources: raise SourceWiringError('crawl not approved')
  return 'crawl'
 @_serialized
 def search(self,source,query,limit=3,*,title_rule=None):
  operation_epoch=self._operation_epoch()
  self._guard(); method=self._method(source); adapter=self.api if method=='api' else self.crawler
  options={'limit':limit}
  if method=='crawl' and title_rule is not None: options['title_rule']=title_rule
  response=adapter.search(query,limit=limit) if method=='api' else adapter.search(source,query,**options)
  self._authorize_dispatch(source,method)
  if not isinstance(response,dict) or response.get('source')!=source or not isinstance(response.get('listings'),list) or len(response['listings'])>limit: raise SourceWiringError('invalid producer response')
  pending={};pending_times={};pending_snapshots={};pending_native={};ids=set();rows=[];captures=[]
  for item in response['listings']:
   if not isinstance(item,dict) or item.get('source')!=source or not all(isinstance(item.get(k),str) and item[k] for k in ('native_id','url','observed_at')): raise SourceWiringError('invalid listing')
   url,native=item['url'],item['native_id']
   # eBay Browse supports only v1|legacy|0 in its current adapter; do not map
   # variation IDs to parent URL and assert copy identity.
   if method=='api' and not __import__('re').fullmatch(r'v1\|[0-9]{8,20}\|0',native): raise SourceWiringError('ambiguous item variation')
   if native in ids or url in pending or url in self.listings and self.listings[url]!=(source,native,method): raise SourceWiringError('ambiguous listing identity')
   if method=='api':
    # Browse search is discovery only. Its summaries can omit stock, grader,
    # printing aspects and photo evidence. Never retain a summary as the
    # selection baseline, then mistake those detail fields for later drift.
    # The same guarded client accounts for each detail request, including
    # admission, deadline and source revocation immediately before dispatch.
    url_source,legacy,canonical=canonical_product_url(url)
    if url_source!=source or canonical!=url or native!=f'v1|{legacy}|0':
     raise SourceWiringError('discovery URL differs from native listing')
    self._authorize_dispatch(source,method)
    discovered_at=self._observation(item)
    detail=adapter.detail(url)
    self._authorize_dispatch(source,method)
    if (not isinstance(detail,dict) or detail.get('source')!=source
        or detail.get('native_id')!=native or detail.get('url')!=url
        or detail.get('scope')!='listing' or detail.get('variant_status')=='unresolved'
        or self._observation(detail)<discovered_at):
     raise SourceWiringError('discovery detail identity changed or unavailable')
    item=detail
   observed=self._observation(item); key=(source,native)
   if key in self.native_urls and self.native_urls[key]!=url: raise SourceWiringError('listing identity changed')
   snapshot=self._validate_observation(url,observed,self._snapshot(item,method))
   pending_times[url]=observed;pending_snapshots[url]=snapshot;pending_native[key]=url
   ids.add(native);pending[url]=(source,native,method);row=self._project(item,source);row['source_provenance']={'source':source,'method':method,'observed_at':item['observed_at']};rows.append(row)
   captures.append((item,row,self._binding(item)))
  return _Prepared(dict(response,listings=rows),(pending,pending_times,pending_snapshots,pending_native,operation_epoch),captures,source)
 @_serialized
 def onboard_url(self,url):
  """Resolve one canonical public URL through its approved source, not a card match.

  This is not a purchase or authenticity check. A fresh detail response must
  bind the same source and listing; unresolved eBay variations are rejected.
  """
  operation_epoch=self._operation_epoch();self._guard()
  if url not in self.public_listing_urls: raise SourceWiringError('URL not authorized by server')
  source,identifier,canonical=canonical_product_url(url)
  if canonical!=url: raise SourceWiringError('canonical listing URL required')
  method=self._method(source)
  if method=='api' and url!=f'https://www.ebay.com/itm/{identifier}':
   raise SourceWiringError('canonical eBay item URL required')
  item=(self.api if method=='api' else self.crawler).detail(url)
  self._authorize_dispatch(source,method)
  if not isinstance(item,dict) or item.get('source')!=source or item.get('url')!=url or not isinstance(item.get('native_id'),str):
   raise SourceWiringError('listing identity changed')
  if item.get('scope')!='listing' or item.get('variant_status')=='unresolved':
   raise SourceWiringError('individual listing or variant is unresolved')
  native=item['native_id']
  expected=f'v1|{identifier}|0' if method=='api' else identifier
  if native!=expected: raise SourceWiringError('ambiguous item variation or listing identity')
  binding=(source,native,method); key=(source,native)
  if url in self.listings and self.listings[url]!=binding or key in self.native_urls and self.native_urls[key]!=url:
   raise SourceWiringError('ambiguous listing identity')
  observed=self._observation(item)
  snapshot=self._validate_observation(url,observed,self._snapshot(item,method))
  result=self._project(item,source);result['source_provenance']={'source':source,'method':method,'observed_at':item['observed_at']}
  return _Prepared(result,({url:binding},{url:observed},{url:snapshot},{key:url},operation_epoch),[(item,result,self._binding(item))],source)
 @_serialized
 def detail(self,url):
  operation_epoch=self._operation_epoch();self._guard()
  if url not in self.listings: raise SourceWiringError('unobserved URL cannot be refreshed')
  source,native,method=self.listings[url]
  if self._method(source)!=method: raise SourceWiringError('source mode changed; research again')
  item=(self.api if method=='api' else self.crawler).detail(url);self._authorize_dispatch(source,method)
  if not isinstance(item,dict) or item.get('source')!=source or item.get('native_id')!=native or item.get('url')!=url or not isinstance(item.get('observed_at'),str): raise SourceWiringError('listing identity changed')
  observed=self._observation(item)
  snapshot=self._validate_observation(url,observed,self._snapshot(item,method))
  result=self._project(item,source);result['source_provenance']={'source':source,'method':method,'observed_at':item['observed_at']}
  return _Prepared(result,({url:(source,native,method)},{url:observed},{url:snapshot},{(source,native):url},operation_epoch),[(item,result,self._binding(item))],source)
