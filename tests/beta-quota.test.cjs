'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createBetaQuota}=require('../src/lib/pokemon/betaQuota.cjs');
const principal='a'.repeat(64),config={scope:'beta',bucket:'synthetic-quota',namespace:'beta-v1'};
// Deterministic, real generation preconditions; simultaneous reads see one
// generation, as multiple HTTP requests sharing a replica do. No network/clock sleeps.
function store(){const rows=new Map();let reads=0,writes=0,conflicts=0;return {rows,get counts(){return {reads,writes,conflicts};},backend:{async read(key){reads++;return structuredClone(rows.get(key)||null);},async write(key,value,generation){writes++;const old=rows.get(key);if((old?.generation||'0')!==generation){conflicts++;throw Object.assign(Error('state_version_conflict'),{code:'state_version_conflict'});}const next=String(Number(generation)+1);rows.set(key,{generation:next,value:structuredClone(value)});return next;}}};}
test('parallel startup requests use fresh generations and each is counted once without quota fallback',async()=>{
 const s=store(),q=createBetaQuota({config,backend:s.backend,now:()=>600000});
 const results=await Promise.allSettled(Array.from({length:8},()=>q.admit(principal)));
 assert.equal(results.filter(v=>v.status==='fulfilled').length,8,JSON.stringify(results.map(v=>v.reason?.code||v.status)));
 assert.equal(s.counts.conflicts,0,'same-replica requests must not race their own reads');
 assert.equal(s.rows.get('beta-v1/rate/account-'+principal+'.json').value.minuteCount,8);
 assert.equal(s.rows.get('beta-v1/rate/global.json').value.minuteCount,8);
});
test('serialized requests still enforce exact existing account and global limits',async()=>{
 const s=store(),q=createBetaQuota({config,backend:s.backend,now:()=>600000});
 for(let i=0;i<30;i++)await q.admit(principal);
 await assert.rejects(q.admit(principal),e=>e.code==='beta_usage_limit'&&e.retryAfter===60);
 for(let i=0;i<30;i++)await q.admit('b'.repeat(64));
 await assert.rejects(q.admit('c'.repeat(64)),e=>e.code==='beta_usage_limit');
 assert.equal(s.rows.get('beta-v1/rate/global.json').value.minuteCount,60);
 assert.equal(s.rows.get('beta-v1/rate/account-'+principal+'.json').value.minuteCount,30);
});

test('aborted queued quota work is removed without dispatch, and the following request still works',async()=>{
 const s=store();let release,entered;const held=new Promise(r=>release=r),started=new Promise(r=>entered=r);let first=true;
 const backend={...s.backend,async read(...args){if(first){first=false;entered();await held;}return s.backend.read(...args);}};
 const q=createBetaQuota({config,backend,now:()=>600000}),firstRequest=q.admit(principal);await started;
 const stop=new AbortController(),cancelled=q.admit(principal,{signal:stop.signal});stop.abort();await assert.rejects(cancelled,e=>e.code==='catalog_cancelled');assert.equal(s.counts.writes,0);
 release();await firstRequest;await q.admit(principal);assert.equal(s.rows.get('beta-v1/rate/global.json').value.minuteCount,2);assert.equal(s.counts.conflicts,0);
});

test('independent replicas retain generation conflicts, exact counters and fail-closed corrupt-state checks',async()=>{
 const s=store(),a=createBetaQuota({config,backend:s.backend,now:()=>600000}),b=createBetaQuota({config,backend:s.backend,now:()=>600000});
 await Promise.all([a.admit(principal),b.admit(principal)]);assert.ok(s.counts.conflicts>0);assert.equal(s.rows.get('beta-v1/rate/global.json').value.minuteCount,2);
 s.rows.set('beta-v1/rate/account-'+principal+'.json',{generation:'9',value:{minute:11,day:0,minuteCount:2,dayCount:2}});
 await assert.rejects(a.admit(principal),e=>e.code==='beta_limit_unavailable'&&e.reason==='invalid_record');
});

test('unknown storage outcomes are never retried or refunded and failure diagnostics contain no identity or backend message',async()=>{
 const s=store(),events=[];let writes=0;const backend={...s.backend,async write(...args){writes++;await s.backend.write(...args);throw Object.assign(Error('private token '+principal),{code:'untrusted-'+principal});}};
 const q=createBetaQuota({config,backend,now:()=>600000,onFailure:event=>events.push(event)});
 await assert.rejects(q.admit(principal));assert.equal(writes,1);assert.equal(s.rows.get('beta-v1/rate/account-'+principal+'.json').value.minuteCount,1);assert.equal(s.rows.has('beta-v1/rate/global.json'),false);
 assert.equal(events.length,1);assert.equal(events[0].code,'state_unavailable');assert.ok(!JSON.stringify(events).includes(principal));assert.ok(!JSON.stringify(events).includes('private token'));
});

test('queue wait consumes the original deadline and cannot dispatch a late reservation',async()=>{
 const s=store();let time=600000,release,entered,first=true;
 const held=new Promise(r=>release=r),started=new Promise(r=>entered=r),events=[];
 const backend={...s.backend,async read(...args){if(first){first=false;entered();await held;}return s.backend.read(...args);}};
 const q=createBetaQuota({config,backend,now:()=>time,onFailure:event=>events.push(event)}),active=q.admit(principal);await started;
 const queued=q.admit(principal);time+=8000;release();
 const results=await Promise.allSettled([active,queued]);
 assert.ok(results.every(r=>r.status==='rejected'));
 assert.equal(s.counts.reads,1,'the expired queued request never reads storage');
 assert.equal(s.rows.has('beta-v1/rate/global.json'),false,'no expired provider admission');
 assert.ok(events.some(e=>e.code==='state_timeout'));
 assert.equal(events.filter(e=>e.stage==='reservation').length,2);
});
