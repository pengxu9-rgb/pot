"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createDurableState}=require("../src/lib/pokemon/googleState.cjs");
const {validClaim,orderClaim}=require("../src/lib/pokemon/partnerHandoff.cjs");

const origin="https://partner.example";
const requestId="ab000000-0000-4000-9000-000000000000";
const quoteId="cd000000-0000-4000-9000-000000000001";
const otherQuote="cd000000-0000-4000-9000-000000000002";
const testOwner="owner-session-1";
const request={request_id:requestId,card_id:"ja:SV4a:236/190:standard",search:"Pikachu",currency:"USD",limit_minor:18500,destination:"US-CA"};
function claim(id=quoteId) {
  return orderClaim(origin,{request,binding:{marketplace:"snkrdunk",listing_id:"53389859",quote_id:id,amount_minor:18405},closed:false});
}
function grant(id=quoteId,amount=18405) {
  return Buffer.from(JSON.stringify(["snkrdunk","2026-01-01T00:00:00Z",{quote_id:id,grand_total:{currency:"USD",subunit_amount:amount},currency:"USD",destination:{country:"US",state:"CA"}},"fixture"])).toString("base64url")+"."+"a".repeat(43);
}
function fixture(opts={}) {
  const values=new Map();
  const backend={
    async read(k){await new Promise(r=>setImmediate(r));return values.get(k)??null;},
    async write(k,v,generation){
      assert.equal(generation,0);
      if(values.has(k))throw Error("state_version_conflict");
      if(opts.readOnly)throw Error("state_unavailable");
      values.set(k,{generation:"1",value:v});
      if(opts.lost)throw Error("outcome_unknown");
    }
  };
  function instance(){
    return createDurableState({config:{scope:"beta",namespace:"beta-v1",expiresAt:Infinity},backend});
  }
  return {values,instance};
}

test("distinct shopper instances racing to bind different quotes share one winning partner request",async()=>{
  const h=fixture();
  const tabs=[h.instance(),h.instance()];
  const outcomes=await Promise.allSettled(tabs.map((s,i)=>{
    const id=i?otherQuote:quoteId;
    return s.claimPartnerOrder(testOwner,origin,claim(id),grant(id));
  }));
  assert.equal(outcomes.filter(v=>v.status==="fulfilled").length,1);
  assert.match(outcomes.find(v=>v.status==="rejected").reason.message,/partner_request_claimed/);
  const winner=outcomes[0].status==="fulfilled"?quoteId:otherQuote;
  assert.equal(h.values.size,1);
  const stored=JSON.stringify([...h.values]);
  assert.ok(!stored.includes("Pikachu")&&!stored.includes("53389859")&&!stored.includes(requestId)&&!stored.includes(grant(winner)));
  await h.instance().claimPartnerOrder(testOwner,origin,{...claim(winner),request_id:requestId.toUpperCase()},grant(winner));
  await assert.rejects(h.instance().claimPartnerOrder(testOwner,origin,{...claim(winner),limit_minor:20000},grant(winner)),/partner_request_claimed/);
  await h.instance().claimPartnerOrder("another-buyer",origin,claim(),grant());
  assert.equal(h.values.size,2);
});

test("only the registered claimant and matching delivered quote can attempt admission",async()=>{
  const h=fixture(), state=h.instance();
  for(const [change,expected] of [
    [{origin:"https://other.example"},"invalid"],[{amount_minor:18406},"invalid"],[{amount_minor:20000},"invalid"],
    [{quote_id:otherQuote},"invalid"],[{marketplace:"mercari"},"invalid"],
  ])await assert.rejects(state.claimPartnerOrder(testOwner,origin,{...claim(),...change},grant()),new RegExp("partner_request_"+expected));
  assert.equal(h.values.size,0);
  assert.ok(validClaim(claim()));
  assert.ok(!validClaim({...claim(),review:grant()}));
});
test("storage failure blocks checkout, committed writes with a lost acknowledgement recover safely",async()=>{
  await assert.rejects(fixture({readOnly:true}).instance().claimPartnerOrder(testOwner,origin,claim(),grant()),/partner_claim_unavailable/);
  const h=fixture({lost:true});
  await h.instance().claimPartnerOrder(testOwner,origin,claim(),grant());
  assert.equal(h.values.size,1);
  await assert.rejects(h.instance().claimPartnerOrder(testOwner,origin,claim(otherQuote),grant(otherQuote)),/partner_request_claimed/);
});
