"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const harness=require("./helpers/shopifyBuyingUiHarness.cjs");
const {offer}=require("./commerceSamples.cjs");

function setup(t,extra={}){
  const timers=new Map(),requests=[];
  let seq=0;
  const base={offer:{...offer(),fresh_until:new Date(Date.now()+300000).toISOString()},cardId:"ja:SV2A:025/165:holo",
    destination:{country:"US",state:"CA"},conversationId:"chat",...extra};
  base.readPreview=(payload,signal)=>new Promise(resolve=>requests.push({payload,signal,resolve}));
  const ui=harness("DeliveredPricePreview.tsx",base,{},{window:{crypto:require("node:crypto"),setTimeout(fn){timers.set(++seq,fn);return seq;},clearTimeout(id){timers.delete(id);}}});
  t.after(()=>ui.dispose());
  function fire(){const [id,fn]=timers.entries().next().value;timers.delete(id);fn();}
  async function reply(req,extra={}){
    const p=req.payload;
    req.resolve({card_id:p.card_id,offer_id:p.offer_id,observed_at:p.expected_observed_at,currency:p.currency,
      price_minor:p.expected_price_minor,destination:p.destination,grand_total:{currency:"USD",subunit_amount:12525},
      expires_at:new Date(Date.now()+60000).toISOString(),...extra});
    await new Promise(resolve=>setImmediate(resolve));ui.update({});
  }
  return {ui,requests,fire,reply,base};
}
test("delivery preview is one display-only read for the offer and destination, then expires",async t=>{
  const h=setup(t);
  assert.match(h.ui.html,/Checking delivery to CA, US/);
  h.fire();
  const [req]=h.requests;
  assert.deepEqual(Object.keys(req.payload).sort(),["card_id","conversation_id","currency","destination","expected_observed_at","expected_price_minor","offer_id"]);
  assert.equal(req.payload.conversation_id,"chat");
  assert.equal(req.payload.expected_observed_at,h.base.offer.observed_at);
  await h.reply(req);
  assert.match(h.ui.html,/125\.25 USD<\/strong> delivered to CA, US/);
  h.fire();h.ui.update({});
  assert.equal(h.ui.html,"");
  assert.equal(h.requests.length,1);
});
test("a superseded response and a mismatched observation never display a delivered price",async t=>{
  const h=setup(t,{conversationId:null});
  h.fire();
  const first=h.requests[0];
  assert.ok(first.payload.comparison_action);
  assert.equal(first.payload.conversation_id,undefined);
  h.ui.update({destination:{country:"HK"}});
  assert.equal(first.signal.aborted,true);
  await h.reply(first);
  assert.doesNotMatch(h.ui.html,/125\.25/);
  h.fire();
  await h.reply(h.requests[1],{offer_id:"another-offer"});
  assert.equal(h.ui.html,"");
  assert.equal(h.requests.length,2);
});
