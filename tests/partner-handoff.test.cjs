"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");
const {protocol,partnerOrigin,validRequest,sameRequest,inbound,prepare,validatedReceipt,validStored,publicResult}=
  require("../src/lib/pokemon/partnerHandoff.cjs");
const origin="https://collectors.example",peer={};
const request={request_id:"0cc87bb7-3065-41d3-b312-9ef2d21622db",card_id:"ja:SV4a:236/190:standard",
  search:"Japanese Pikachu SV4a 236/190",currency:"USD",limit_minor:18500,destination:"US-CA"};
const proposal={request,binding:null,receipt:null,closed:false};
const url="https://snkrdunk.com/en/trading-cards/used/53389859";
const basis={quoteId:"bdac0fa5-96ea-4e9e-818a-ba448e83d22e",amount:{currency:"USD",subunit_amount:18405},
  destination:{country:"US",state:"CA"},selection:{cardId:request.card_id,source:"snkrdunk",listingId:"53389859",listingUrl:url,quotedUrl:url}};
const first={lookup:false,recovery:false},retry={lookup:false,recovery:true};
const row=prepare(proposal,basis,first).row;
const receipt={quoteId:basis.quoteId,orderId:"UAT0001",amount:basis.amount,status:"IN_PROGRESS"};
test("origin requires a canonical HTTPS origin and a message from the same exact opener",()=>{
  assert.equal(partnerOrigin(origin),origin);
  for(const invalid of [undefined,"null","*",origin+"/callback","http://collectors.example","https://u@collectors.example"])
    assert.equal(partnerOrigin(invalid),null);
  const data={protocol,type:"request",request};
  assert.deepEqual(inbound({source:peer,origin,data},peer,origin),data);
  for(const [s,o,m] of [[{},origin,data],[peer,"https://other.example",data],[peer,origin,{...data,target:origin}],
      [peer,origin,{...data,protocol:"old"}],[null,origin,data]])
    assert.equal(inbound({source:s,origin:o,data:m},peer,origin),null);
});
test("partner can reference an exact printing, USD minor-unit limit and California destination",()=>{
  assert.ok(validRequest(request));
  for(const bad of [{card_id:"Pikachu"},{currency:"JPY"},{limit_minor:1.1},{limit_minor:-20},{destination:"JP"},
    {request_id:"order123"},{callback_url:origin},{search:"line\nfield"}])assert.ok(!validRequest({...request,...bad}));
  assert.ok(sameRequest(request,{...request}));assert.ok(!sameRequest(request,{...request,limit_minor:20000}));
});
test("seller selection and delivered quote must identify the same printing, destination, currency and approved amount",()=>{
  assert.ok(validStored(row));assert.equal(row.binding.listing_id,"53389859");
  for(const changes of [{destination:{country:"US",state:"NY"}},{selection:null},
    {selection:{...basis.selection,cardId:"en:other:x:y"}},{selection:{...basis.selection,quotedUrl:"https://mercari.example"}},
    {amount:{currency:"HKD",subunit_amount:100}},{amount:{currency:"USD",subunit_amount:18501}},{quoteId:"bad"}])
    assert.ok(prepare(proposal,{...basis,...changes},first).issue);
  assert.ok(prepare(proposal,{...basis,amount:{currency:"USD",subunit_amount:18500}},first).row);
});
test("an interrupted attempt permits only the same quote and cannot adopt an older unbound recovery",()=>{
  assert.ok(prepare(proposal,basis,retry).issue);
  assert.ok(prepare(row,{...basis,quoteId:request.request_id},retry).issue);
  assert.ok(prepare(row,{...basis,amount:{currency:"USD",subunit_amount:1}},retry).issue);
  assert.ok(prepare(row,{...basis,selection:{...basis.selection,listingId:"other"}},first).issue);
  assert.deepEqual(prepare(row,basis,retry).row,row);
  assert.deepEqual(prepare(row,{}, {recovery:true,lookup:true}).row,row);
});
test("only an explicitly bound current receipt contributes order fields, stable on repeated reads",()=>{
  assert.equal(publicResult(proposal).state,"accepted");assert.equal(publicResult(row).state,"awaiting_receipt");
  const r=validatedReceipt(row.binding,null,{...receipt,payment:{url:origin},receipt_proof:"secret"});
  const saved={...row,receipt:r};assert.ok(validStored(saved));
  assert.equal(publicResult(saved).state,"refresh_required");assert.equal(publicResult(saved).order,undefined);
  const expected={card_id:request.card_id,marketplace:"snkrdunk",listing_id:"53389859",currency:"USD",delivered_minor:18405,
    destination:"US-CA",order_id:"UAT0001",status:"IN_PROGRESS",environment:"buyship_uat"};
  assert.deepEqual(publicResult(saved,true).order,expected);
  for(const fields of [{orderId:"OTHER01"},{quoteId:request.request_id},{status:"CREATED"},{status:"paid"},
    {status:undefined},{amount:undefined},{amount:{currency:"USD",subunit_amount:18406}}])
    assert.equal(validatedReceipt(row.binding,r,{...receipt,...fields}),null);
  assert.equal(publicResult({...saved,closed:true},true),null);
});

test("this shopper build has no active partner origin",()=>{
  const config=require("../src/lib/pokemon/partnerHandoff.cjs");
  assert.equal(config.registeredPartnerOrigin({POT_SHOPPER_PARTNER_ORIGIN:"https://partner.example"}),null);
});
