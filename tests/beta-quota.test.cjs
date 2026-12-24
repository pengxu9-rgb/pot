'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createBetaQuota}=require('../src/lib/pokemon/betaQuota.cjs');
const principal='a'.repeat(64),config={scope:'beta',bucket:'synthetic-quota',namespace:'beta-v1'};
// Deterministic, real generation preconditions; simultaneous reads see one
// generation, as multiple HTTP requests sharing a replica do. No network/clock sleeps.
function store(){const rows=new Map();let reads=0,writes=0,conflicts=0;return {rows,get counts(){return {reads,writes,conflicts};},backend:{async read(key){reads++;return structuredClone(rows.get(key)||null);},async write(key,value,generation){writes++;const old=rows.get(key);if((old?.generation||'0')!==generation){conflicts++;throw Object.assign(Error('state_version_conflict'),{code:'state_version_conflict'});}const next=String(Number(generation)+1);rows.set(key,{generation:next,value:structuredClone(value)});return next;}}};}
const row=(s,name)=>s.rows.get('beta-v1/rate/'+name+'.json')?.value,mine=s=>row(s,'account-'+principal);
test('requests sent together share one counted block, so none waits for another write',async()=>{
 const s=store(),q=createBetaQuota({config,backend:s.backend,now:()=>600000});
 const results=await Promise.allSettled(Array.from({length:8},()=>q.admit(principal)));
 assert.equal(results.filter(v=>v.status==='fulfilled').length,8,JSON.stringify(results.map(v=>v.reason?.code||v.status)));
 assert.equal(s.counts.conflicts,0,'same-replica requests must not race their own reads');
 assert.equal(s.counts.writes,2,'one write for the account and one for everyone');
 assert.equal(mine(s).dayCount,8);assert.equal(row(s,'global').dayCount,8);
 await q.admit(principal);assert.equal(s.counts.writes,4);assert.equal(mine(s).dayCount,16,'the next block');assert.equal(mine(s).minuteCount,9,'the minute counts the calls really made');
});
test('a day block is counted before it is used: restarts and a second instance never pass the day limit',async()=>{
 const s=store();let made=0,minute=0;
 // A new instance after every third call, each with its own memory, one call a minute.
 for(let q,i=0;i<1000;i++){if(i%3===0)q=createBetaQuota({config,backend:s.backend,now:()=>600000+minute*60000});minute++;try{await q.admit(principal);made++;}catch(e){assert.equal(e.code,'beta_usage_limit');assert.ok(e.retryAfter>60);break;}}
 assert.ok(made<=300&&made>=100,String(made));assert.equal(mine(s).dayCount,300);
 const one=store();let at=600000,used=0;const q=createBetaQuota({config,backend:one.backend,now:()=>at});
 try{while(used<1000){await q.admit(principal);used++;at+=60000;}}catch(e){assert.equal(e.code,'beta_usage_limit');}
 assert.equal(used,300,'one instance loses none, also when the limit is no whole number of blocks');
});
test('what is left of a block is good for the same day only, and a new minute starts its own count',async()=>{
 const s=store();let time=600000;const q=createBetaQuota({config,backend:s.backend,now:()=>time});
 await q.admit(principal);time+=60000;for(let i=0;i<7;i++)await q.admit(principal);assert.equal(s.counts.writes,2);
 await q.admit(principal);assert.deepEqual([mine(s).minuteCount,mine(s).dayCount],[8,16],'seven from the block and one more, this minute');
 time=86400000;await q.admit(principal);assert.deepEqual([mine(s).day,mine(s).dayCount,mine(s).minuteCount],[1,8,1],'nothing is carried into the next day');
});
test('a full minute is refused from memory and from storage alike, and nothing of the day is lost by it',async()=>{
 const s=store();let time=600000;const q=createBetaQuota({config,backend:s.backend,now:()=>time});
 for(let i=0;i<30;i++)await q.admit(principal);const day=mine(s).dayCount;
 for(let i=0;i<3;i++)await assert.rejects(q.admit(principal),e=>e.code==='beta_usage_limit'&&e.retryAfter===60);assert.equal(mine(s).dayCount,day);
 const other=createBetaQuota({config,backend:s.backend,now:()=>time});let more=0;try{while(more<100){await other.admit(principal);more++;}}catch{}
 assert.ok(more<8,'a second instance may miss less than one block: '+more);
 time+=60000;await q.admit(principal);
});
test('serialized requests still enforce exact existing account and global limits',async()=>{
 const s=store(),q=createBetaQuota({config,backend:s.backend,now:()=>600000});
 for(let i=0;i<30;i++)await q.admit(principal);
 await assert.rejects(q.admit(principal),e=>e.code==='beta_usage_limit'&&e.retryAfter===60);
 for(let i=0;i<30;i++)await q.admit('b'.repeat(64));
 await assert.rejects(q.admit('c'.repeat(64)),e=>e.code==='beta_usage_limit');
 assert.ok(row(s,'global').dayCount<=64);
});

test('aborted queued quota work is removed without dispatch, and the following request still works',async()=>{
 const s=store();let release,entered;const held=new Promise(r=>release=r),started=new Promise(r=>entered=r);let first=true;
 const backend={...s.backend,async read(...args){if(first){first=false;entered();await held;}return s.backend.read(...args);}};
 const q=createBetaQuota({config,backend,now:()=>600000}),firstRequest=q.admit(principal);await started;
 const stop=new AbortController(),cancelled=q.admit(principal,{signal:stop.signal});stop.abort();await assert.rejects(cancelled,e=>e.code==='catalog_cancelled');assert.equal(s.counts.writes,0);
 release();await firstRequest;await q.admit(principal);assert.equal(s.counts.writes,2);assert.equal(s.counts.conflicts,0);
 for(let i=0;i<6;i++)await q.admit(principal);assert.equal(s.counts.writes,2,'the stopped request used nothing');
});

test('independent replicas retain generation conflicts, exact counters and fail-closed corrupt-state checks',async()=>{
 const s=store(),a=createBetaQuota({config,backend:s.backend,now:()=>600000}),b=createBetaQuota({config,backend:s.backend,now:()=>600000});
 await Promise.all([a.admit(principal),b.admit(principal)]);assert.ok(s.counts.conflicts>0);assert.equal(s.rows.get('beta-v1/rate/global.json').value.minuteCount,2);assert.equal(row(s,'global').dayCount,16);
 s.rows.set('beta-v1/rate/account-'+principal+'.json',{generation:'9',value:{minute:11,day:0,minuteCount:2,dayCount:2}});
 const c=createBetaQuota({config,backend:s.backend,now:()=>600000});
 await assert.rejects(c.admit(principal),e=>e.code==='beta_limit_unavailable'&&e.reason==='invalid_record');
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
