'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {runCommerce}=require('../src/lib/pokemon/commerceRun.cjs');
test('only a persisted user-action reservation reaches invocation, with its original identity and time',async()=>{
  const held={event_id:randomUUID(),started_at:1793500000000,version:3},events=[];
  const value=await runCommerce({begin:async()=>{events.push('persist');return held;},invoke:async r=>{assert.equal(r,held);events.push('invoke');return 'result';},finish:async(r,v)=>{assert.equal(r,held);assert.equal(v.response,'result');events.push('finish');}});
  assert.equal(value,'result');assert.deepEqual(events,['persist','invoke','finish']);
  await assert.rejects(runCommerce({begin:async()=>{throw Error('state unavailable');},invoke:async()=>assert.fail('unreserved read'),finish:async()=>assert.fail('not reserved')}));
});
test('a lost acknowledgement never replays source work or mints another reservation',async()=>{
  let starts=0,reads=0,finishes=0;
  await assert.rejects(runCommerce({begin:async()=>{starts++;return {event_id:randomUUID(),started_at:1793500000000};},invoke:async()=>{reads++;return {};},finish:async()=>{finishes++;throw Error('lost acknowledgement');}}),/lost acknowledgement/);
  assert.deepEqual([starts,reads,finishes],[1,1,1]);
});
