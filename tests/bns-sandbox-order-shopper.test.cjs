"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const component = require("./helpers/shopifyBuyingUiHarness.cjs");
const { principalSession, COOKIE } = require("../src/lib/pokemon/betaScope.cjs");
const { sandboxOrderAccess } = require("../src/lib/pokemon/sandboxOrderAccess.cjs");
const { validOrderRequest, validOrderResult } = require("../src/lib/pokemon/sandboxOrderContract.cjs");
const { apiPattern, quotaExempt } = require("../cloud/pokemon/runtime/api-path.cjs");
const entry = require("../entry/cloud/api-path.cjs");

const principal = "a".repeat(64);
const review = "review." + "a".repeat(43);
const scope = {bnsSandboxPreview:true, bnsSandboxOrders:true};
const quoteId = "aaaa0000-aaaa-4000-8000-000000000001";
const orderId = "aaaa0000-aaaa-4000-8000-000000000002";
const total = {currency:"HKD", subunit_amount:1250};
const proof="p".repeat(43);
const receipt = {receipt_proof:proof,quote_id:quoteId, order_id:orderId, status:"CREATED", grand_total:total};
const endpoint = "/api/creator-agent/pokemon-collector/commerce/";
const valid = {review, confirmed:true};
const response = (payload, status=200) => Response.json(payload,{status});

test("order access requires the enabled shopper and a matching single signed-in session", () => {
  const cookie = COOKIE + "=" + principalSession(principal);
  const headers = new Headers({"x-pot-beta-principal":principal,cookie});
  assert.equal(sandboxOrderAccess(scope, headers), true);
  for (const off of [null,{}, {bnsSandboxPreview:true}, {bnsSandboxOrders:true}])
    assert.equal(sandboxOrderAccess(off, headers), false);
  for (const value of ["", COOKIE+"=other", cookie + "; " +cookie]) {
    headers.set("cookie",value); assert.equal(sandboxOrderAccess(scope,headers),false);
  }
  for (const operation of ["sandbox-order","sandbox-order-status"]) {
    assert.ok(entry.apiPattern.test(endpoint+operation));
    assert.ok(apiPattern.test(endpoint+operation));
    assert.equal(quotaExempt("POST",endpoint+operation),false);
  }
  assert.equal(apiPattern.test(endpoint+"sandbox-order/other"),false);
});

test("the order boundary accepts only the review and the fields needed for that operation", () => {
  assert.ok(validOrderRequest("sandbox-order",valid));
  assert.ok(validOrderRequest("sandbox-order",{...valid,retry:true}));
  assert.ok(validOrderRequest("sandbox-order-status",{review,order_id:orderId,receipt_proof:proof}));
  for (const invalid of [{...valid,confirmed:false},{...valid,retry:false},{...valid,review:""},
                         {...valid,review:"a".repeat(17000)},{...valid,delivery_address:{}},{...valid,conversation:{}}])
    assert.equal(validOrderRequest("sandbox-order",invalid),false);
  assert.equal(validOrderRequest("sandbox-order-status",{review,order_id:orderId,confirmed:true}),false);
  assert.equal(validOrderRequest("sandbox-order-status",{review,order_id:orderId}),false);
  assert.equal(validOrderRequest("sandbox-order-status",{review,order_id:orderId,receipt_proof:"bad"}),false);
  for (const reference of ["ABCDEFG","AB2C3DX"]) {
    assert.ok(validOrderResult({...receipt,order_id:reference}));
    assert.ok(validOrderRequest("sandbox-order-status",{review,order_id:reference,receipt_proof:proof}));
    assert.ok(validOrderRequest("sandbox-order",{...valid,order_id:reference,payment_retry_proof:proof}));
  }
  assert.equal(validOrderResult({...receipt,order_id:"AB2c3DX"}),false);
  assert.equal(validOrderResult({...receipt,quote_id:"AB2C3DX"}),false);
  assert.ok(validOrderResult(receipt));
  assert.equal(validOrderResult({...receipt,receipt_proof:""}),false);
  assert.equal(validOrderResult({...receipt,delivery_address:{}}),false);
  assert.equal(validOrderResult({...receipt,grand_total:{...total,subunit_amount:-100}}),false);
});

function shopper(send, extra={}) {
  const now = Date.now();
  const partition="b".repeat(64);
  const store=extra.store??new Map();
  const window=new EventTarget();
  window.setTimeout=(fn,ms)=>setTimeout(fn,ms).unref();
  window.clearTimeout=clearTimeout;
  window.document={createElement:()=>({click(){extra.onNavigate?.(this);}})};
  window.sessionStorage={getItem:key=>store.get(key)??null,setItem:(key,value)=>{if(extra.failReceiptSave && JSON.parse(value).order_id)throw Error("storage full");store.set(key,value);},removeItem:key=>store.delete(key)};
  const props={review,partition,quoteId,amount:total,fresh:{expiresAt:now+60000,title:"Example card",destination:{country:"US",state:"CA"},
    recipient:{recipient_name:"Pot Sandbox Tester",address_line1:"100 Sample Street",city:"Test City",state:"CA",country:"US",postal_code:"00000",email:"pot-sandbox@example.invalid",phone_number:"+14155550123"},
    variant:"option-a",clock:extra.clock??now}};
  if (extra.listing)props.fresh.listing=extra.listing;
  if (extra.buyerBudget)props.fresh.buyerBudget=extra.buyerBudget;
  if (extra.savedBudget)props.fresh.savedBudget=extra.savedBudget;
  if (extra.conversationId)props.fresh.conversationId=extra.conversationId;
  if (extra.resume)delete props.fresh;
  const bridge=extra.bridge ?? {beforeOrder:()=>null,recordStatus:()=>{}};
  return component("BnsSandboxOrder.tsx",props,{"./PartnerHandoff":{usePartnerHandoff:()=>bridge}}, {fetch:send,window,exportName:"OrderForm"});
}
function confirm(shop) {
  shop.find(node=>node.type==="input")[0].props.onChange({target:{checked:true}});
  shop.update({});
}
async function settled(shop) { await new Promise(resolve=>setImmediate(resolve)); shop.update({}); }

test("shopper confirms the delivered price, recovers a lost outcome using the same review, and reads it back", async () => {
  const calls = [];
  const shop = shopper(async (url,options)=>{
    calls.push({url,payload:JSON.parse(options.body)});
    if (calls.length===1) throw Error("simulated lost response");
    return response(receipt);
  });
  assert.match(shop.html,/Pot Sandbox Tester/);
  assert.match(shop.html,/Test City, CA 00000/);
  assert.match(shop.html,/12\.50 HKD/);
  assert.throws(()=>shop.click("Place order"),/No enabled button/);
  assert.deepEqual(calls,[]);
  confirm(shop);
  shop.click("Place order");
  await settled(shop);
  assert.match(shop.html,/result is unknown/);
  shop.update({clock:Date.now()+100000});
  shop.click("Retry this order");
  await settled(shop);
  assert.match(shop.html,/Order receipt/);
  assert.match(shop.html,new RegExp(orderId));
  shop.click("Refresh order status");
  await settled(shop);
  assert.deepEqual(calls,[
    {url:endpoint+"sandbox-order", payload:valid},
    {url:endpoint+"sandbox-order", payload:{...valid,retry:true}},
    {url:endpoint+"sandbox-order-status", payload:{review,order_id:orderId,receipt_proof:proof}},
  ]);
});
test("expired new confirmations stay disabled, and a mismatched receipt is never announced",async()=>{
  const expired=shopper(()=>assert.fail("unexpected network request"),{clock:Date.now()+150000});
  assert.throws(()=>expired.click("Place order"),/No enabled button/);
  const shop=shopper(async()=>response({...receipt,grand_total:{currency:"USD", subunit_amount:1250}}));
  confirm(shop);shop.click("Place order");await settled(shop);
  assert.doesNotMatch(shop.html,/Order receipt/);assert.match(shop.html,/result is unknown/);
});

function routeHarness({enabled=true,registered=true,sidecarReply=receipt,partnerPolicy,partnerState,checkOrderBudget=async()=>{}}={}) {
  const {readFileSync}=require("node:fs");
  const {compileFunction}=require("node:vm");
  const path=require("node:path");
  const ts=require("typescript");
  const {NextRequest}=require("next/server");
  const {createHash}=require("node:crypto");
  const {requestAllowed}=require("../src/lib/pokemon/demoGuard.cjs");
  const origin="http://127.0.0.1:4317";
  const calls=[];
  const file=path.join(__dirname,"../src/app/api/creator-agent/pokemon-collector/commerce/[operation]/route.ts");
  const js=ts.transpileModule(readFileSync(file,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const freshExports={};
  const requireLocal=id=>{
    if(partnerPolicy && id.endsWith("/partnerHandoff.cjs")) return {...require("../src/lib/pokemon/partnerHandoff.cjs"),registeredPartnerOrigin:partnerPolicy};
    if (id==="@/lib/pokemon/demoRuntime") return {
      demoCookieName:()=>COOKIE, validDemoSession:async()=>registered,
      requestAllowed:headers=>requestAllowed(headers,{POKEMON_CREATOR_DEMO_ENABLED:"true",POKEMON_CREATOR_DEMO_ORIGIN:origin}),
      demoRuntime:()=>({directory:"unused-test-directory",chats:{checkOrderBudget}}),
    };
    if (id.endsWith("betaScope.cjs")) return {betaScope:()=>({...scope,bnsSandboxOrders:enabled}),principalSession};
    if (id.endsWith("commerceContract.cjs")) return {commerceConfiguration:()=>({url:"http://127.0.0.1:8766",token:"fixture"})};
    if (id.startsWith("@/lib/")) return require("../src/lib/"+id.slice(6));
    return require(id);
  };
  compileFunction(js,["exports","require","globalThis","fetch"])(freshExports,requireLocal,{pokemonCreatorGoogleState:partnerState},async(url,options)=>{
    calls.push({url,owner:options.headers["X-Commerce-Owner"],payload:JSON.parse(options.body)});
    return response(sidecarReply);
  });
  const session=principalSession(principal), owner=createHash("sha256").update("pokemon-commerce:"+session).digest("hex");
  return {calls,owner,async post(operation,payload,change={}) {
    const headers={"content-type":"application/json",host:"127.0.0.1:4317",origin,"x-pot-beta-principal":principal,
      "x-collector-intent":"decision",cookie:COOKIE+"="+session,...change};
    const request=new NextRequest(origin+endpoint+operation,{method:"POST",headers,body:JSON.stringify(payload)});
    return freshExports.POST(request,{params:Promise.resolve({operation})});
  }};
}

test("real Next handlers forward a signed-in buyer's confirmation and status directly with the same owner",async()=>{
  const h=routeHarness();
  let result=await h.post("sandbox-order",{...valid,conversation_id:quoteId});
  assert.equal(result.status,200);
  assert.deepEqual(await result.json(),receipt);
  result=await h.post("sandbox-order-status",{review,order_id:orderId,receipt_proof:proof});
  assert.equal(result.status,200);
  assert.deepEqual(h.calls,[
    {url:"http://127.0.0.1:8766/commerce/sandbox-order",owner:h.owner,payload:valid},
    {url:"http://127.0.0.1:8766/commerce/sandbox-order-status",owner:h.owner,payload:{review,order_id:orderId,receipt_proof:proof}},
  ]);
});
test("the Next boundary keeps disabled, unsigned, foreign-session, and unconfirmed requests out of the sidecar",async()=>{
  for(const args of [{enabled:false},{registered:false}]) {
    const h=routeHarness(args);
    assert.equal((await h.post("sandbox-order",valid)).status,403);assert.equal(h.calls.length,0);
  }
  const h=routeHarness();
  for(const headers of [{"x-pot-beta-principal":""},{cookie:COOKIE+"=foreign"},{"origin":"https://unrelated.invalid"}])
    assert.equal((await h.post("sandbox-order",valid,headers)).status,403);
  assert.equal((await h.post("sandbox-order",{...valid,confirmed:false})).status,400);
  assert.equal((await h.post("sandbox-order-status",{review,order_id:orderId})).status,400);
  assert.equal(h.calls.length,0);
});
test("the Next boundary excludes unexpected order fields and rejects a mismatched readback",async()=>{
  let h=routeHarness({sidecarReply:{...receipt,delivery_address:{}}});
  let result=await h.post("sandbox-order",{...valid,conversation_id:quoteId});
  assert.equal(result.status,503);assert.deepEqual(await result.json(),{error:"invalid_commerce_response"});
  h=routeHarness();
  result=await h.post("sandbox-order-status",{review,order_id:quoteId,receipt_proof:proof});
  assert.equal(result.status,503);
});

test("tab recovery is partitioned by authenticated account and UAT revision and stores a single reviewed order",()=>{
  const {sandboxOrderPartition}=require("../src/lib/pokemon/sandboxOrderAccess.cjs");
  const {saveOrder,loadOrder,clearOrder}=require("../src/lib/pokemon/sandboxOrderRecovery.cjs");
  const identities=[principal,"c".repeat(64)];
  const headers=identities.map(p=>new Headers({"x-pot-beta-principal":p,cookie:COOKIE+"="+principalSession(p)}));
  const key=sandboxOrderPartition(scope,headers[0],"test-rev");
  assert.equal(sandboxOrderPartition(scope,headers[0],"test-rev"),key);
  const other=sandboxOrderPartition(scope,headers[1],"test-rev");
  assert.notEqual(key,other);
  assert.notEqual(key,sandboxOrderPartition(scope,headers[0],"next-rev"));
  assert.equal(sandboxOrderPartition(scope,headers[0],""),null);
  const rows=new Map();
  const db={getItem:k=>rows.get(k)??null,setItem:(k,v)=>rows.set(k,v),removeItem:k=>rows.delete(k)};
  const first={review,quote_id:quoteId,grand_total:total};
  assert.throws(()=>saveOrder(db,key,{...first,delivery_address:{}}));
  saveOrder(db,key,first);
  assert.deepEqual(loadOrder(db,key),first);
  assert.equal(loadOrder(db,other),null);
  assert.throws(()=>saveOrder(db,key,{...first,review:"different."+"r".repeat(43)}));
  clearOrder(db,key,"other");
  assert.deepEqual(loadOrder(db,key),first);
  const verified={...first,order_id:orderId,receipt_proof:proof};
  saveOrder(db,key,verified);
  assert.deepEqual(loadOrder(db,key),verified);
  assert.throws(()=>saveOrder(db,key,first));
  clearOrder(db,key,review);
  assert.equal(loadOrder(db,key),null);
});

test("only the Adyen test checkout is actionable on a verified awaiting-payment receipt", () => {
  const action = {type:"redirect_to_url",url:"https://test.adyen.link/PLtest123",expires_at:"2030-06-10T04:15:00Z"};
  const withLink = (changes={})=>({...receipt,payment:{next_action:{...action,...changes}}});
  assert.ok(validOrderResult(withLink()));
  for (const url of ["https://eu.adyen.link/PLtest123","https://test.adyen.link.other.invalid/PLtest123",
    "https://test.adyen.link@other.invalid/x","https://test.adyen.link:8443/x","javascript:alert(1)","https://test.adyen.link/x#fragment"]) {
    assert.equal(validOrderResult(withLink({url})),false);
  }
  assert.equal(validOrderResult({...withLink(),status:"IN_PROGRESS"}),false);
  assert.equal(validOrderResult(withLink({expires_at:"invalid"})),false);
});

test("the shopper opens the returned test link only upon a buyer click and withholds an expired link",async()=>{
  for (const fresh of [true,false]) {
    const action={type:"redirect_to_url",url:"https://test.adyen.link/PLtest123",expires_at:new Date(Date.now()+(fresh?5500:-10000)).toISOString()};
    const navigated=[],operations=[];
    const shop=shopper(async url=>{operations.push(url);return response({...receipt,payment:{next_action:action}});},{onNavigate:link=>navigated.push(link)});
    confirm(shop);shop.click("Place order");await settled(shop);
    assert.equal(navigated.length,0);
    if (fresh) {
      shop.click("Continue to payment");await settled(shop);
      assert.deepEqual(operations,[endpoint+"sandbox-order",endpoint+"sandbox-order-status"]);
      assert.equal(navigated[0].href,action.url);assert.equal(navigated[0].referrerPolicy,"no-referrer");
    } else assert.throws(()=>shop.click("Continue to payment"),/No enabled button/);
  }
});

test("the shopper retries payment setup only for the same acknowledged order with a retry proof",async()=>{
  const calls=[];
  const ack={order_id:orderId,quote_id:quoteId,receipt_proof:proof,payment_issue:"payment_unavailable",payment_retry_proof:proof};
  const shop=shopper(async(url,options)=>{calls.push([url,JSON.parse(options.body)]);return response(calls.length===1?ack:receipt);});
  confirm(shop);shop.click("Place order");await settled(shop);
  shop.click("Retry payment link for this order");await settled(shop);
  assert.deepEqual(calls[1],[endpoint+"sandbox-order",{review,confirmed:true,order_id:orderId,payment_retry_proof:proof}]);
  assert.equal(validOrderResult({...ack,payment_issue:"payment_refused"}),false);
  const {payment_retry_proof:unused,...refused}=ack;
  assert.ok(validOrderResult({...refused,payment_issue:"payment_refused"}));
});

test("a verified order remains available in the tab when the receipt cannot be saved",async()=>{
  const operations=[];
  const shop=shopper(async url=>{operations.push(url);return response(receipt);},{failReceiptSave:true});
  confirm(shop);shop.click("Place order");await settled(shop);
  assert.match(shop.html,new RegExp(orderId));
  assert.match(shop.html,/receipt could not be saved/);
  shop.click("Refresh order status");await settled(shop);
  assert.deepEqual(operations,[endpoint+"sandbox-order",endpoint+"sandbox-order-status"]);
});

test("an explicit readback conflict withdraws the formerly valid payment link",async()=>{
  const action={type:"redirect_to_url",url:"https://test.adyen.link/PLtest123",expires_at:new Date(Date.now()+20000).toISOString()};
  let reads=0;
  const shop=shopper(async()=>++reads===1?response({...receipt,payment:{next_action:action}}):response({error:"order_conflict"},409));
  confirm(shop);shop.click("Place order");await settled(shop);
  shop.click("Refresh order status");await settled(shop);
  assert.throws(()=>shop.click("Continue to payment"),/No enabled button/);
  assert.match(shop.html,new RegExp(orderId));
});

test("Orders keeps scoped receipt summaries after finish without checkout links, signed proofs or recipient data",()=>{
  const {listingSummary,recordReceipt,receiptHistory,saveOrder,clearOrder,loadOrder}=require("../src/lib/pokemon/sandboxOrderRecovery.cjs");
  const storage=new Map();
  const db={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
  const key="a".repeat(64), otherKey="c".repeat(64);
  const listing=listingSummary({title:"Shiny Pikachu",native_id:"53389859",source:"snkrdunk",url:"unused",seller:{email:"unused"}});
  const recovery={review,quote_id:quoteId,grand_total:total,order_id:orderId,receipt_proof:proof,listing};
  const withCheckout={...receipt,payment:{next_action:{type:"redirect_to_url",url:"https://test.adyen.link/test",expires_at:"2030-06-10T04:15:00Z"}}};
  saveOrder(db,key,recovery);
  recordReceipt(db,key,withCheckout,recovery);
  const initial=receiptHistory(db,key)[0];
  assert.deepEqual(initial.listing,{title:"Shiny Pikachu",native_id:"53389859",source:"snkrdunk"});
  assert.deepEqual(Object.keys(initial).sort(),["order_id","quote_id","grand_total","status","checked_at","listing"].sort());
  assert.equal(initial.order_id,orderId);assert.deepEqual(initial.grand_total,total);
  assert.equal(initial.status,"CREATED");assert.ok(initial.checked_at<=Date.now());
  const partner={origin:"https://shop.example",requestId:quoteId};
  recordReceipt(db,key,{...receipt,status:"IN_PROGRESS"},recovery,partner);
  recordReceipt(db,key,{...receipt,status:"IN_PROGRESS"},recovery);
  assert.deepEqual(receiptHistory(db,key)[0].partner,partner);
  assert.equal(receiptHistory(db,key).length,1);assert.equal(receiptHistory(db,key)[0].status,"IN_PROGRESS");
  assert.throws(()=>recordReceipt(db,key,{...receipt,grand_total:{currency:"USD",subunit_amount:10}},recovery));
  assert.throws(()=>saveOrder(db,key,{...recovery,grand_total:{currency:"USD",subunit_amount:10}}));
  assert.deepEqual(receiptHistory(db,otherKey),[]);
  clearOrder(db,key,review);
  assert.equal(loadOrder(db,key),null);
  assert.deepEqual(receiptHistory(db,key)[0].listing,listing);
  const historyJSON=[...storage.values()].join("");
  for(const sensitive of [review,proof,"adyen.link","email","payment_retry_proof"])assert.ok(!historyJSON.includes(sensitive));
});


test("a partner budget rejection leaves the quote unsubmitted; only a verified matching receipt reaches the bridge",async()=>{
  let error="Quote exceeds the partner budget",responses=0;
  const verified=[],checks=[];
  const bridge={beforeOrder:(basis,action)=>{checks.push({basis,action});return error;},recordStatus:result=>{verified.push(result);}};
  const shop=shopper(async()=>response(++responses===1?{...receipt,grand_total:{...total,subunit_amount:90000}}:receipt),{bridge});
  confirm(shop);shop.click("Place order");await settled(shop);
  assert.match(shop.html,/exceeds the partner budget/);assert.equal(responses,0);
  error=null;
  shop.click("Place order");await settled(shop);
  assert.match(shop.html,/result is unknown/);assert.equal(verified.length,0);assert.equal(checks[1].action.recovery,false);
  shop.click("Retry this order");await settled(shop);
  assert.equal(checks[2].action.recovery,true);assert.equal(verified.length,1);
  assert.deepEqual(JSON.parse(JSON.stringify(verified[0])),{orderId,quoteId,amount:total,status:"CREATED"});
});

test("reopened order uses status readback for the selected listing and archives the final provider state",async()=>{
  const store=new Map(),calls=[];
  const listing={source:"snkrdunk",native_id:"53389859",title:"Shiny Pikachu"};
  const association={origin:"https://collector.example",requestId:quoteId};
  const bridge={beforeOrder:()=>null,recordStatus:()=>association};
  const send=async(url,options)=>{
    calls.push({url,payload:JSON.parse(options.body)});
    return response({...receipt,status:calls.length===1?"CREATED":"IN_PROGRESS"});
  };
  const first=shopper(send,{store,listing,bridge});
  confirm(first);first.click("Place order");await settled(first);first.dispose();
  const reopened=shopper(send,{store,resume:true,bridge});
  assert.match(reopened.html,/53389859/);assert.match(reopened.html,/Shiny Pikachu/);
  assert.equal(calls.length,1);
  reopened.click("Refresh order status");await settled(reopened);
  assert.equal(calls.length,2);
  assert.deepEqual(calls[1],{url:endpoint+"sandbox-order-status",payload:{review,order_id:orderId,receipt_proof:proof}});
  assert.match(reopened.html,/IN_PROGRESS/);
  reopened.click("Finish order review");
  const db={getItem:key=>store.get(key)??null};
  const {loadOrder,receiptHistory}=require("../src/lib/pokemon/sandboxOrderRecovery.cjs");
  const key="b".repeat(64);
  assert.equal(loadOrder(db,key),null);
  const [summary]=receiptHistory(db,key);
  assert.deepEqual(summary.partner,association);assert.deepEqual(summary.listing,listing);
  assert.equal(summary.order_id,orderId);assert.equal(summary.status,"IN_PROGRESS");
});

test("Orders keeps recovery available for an acknowledgement awaiting provider verification",async()=>{
  const ack={order_id:orderId,quote_id:quoteId,receipt_proof:proof,payment_issue:"order_lookup_pending"};
  const shop=shopper(async()=>response(ack));
  confirm(shop);shop.click("Place order");await settled(shop);
  assert.throws(()=>shop.click("Finish order review"),/No enabled button/);
  assert.match(shop.html,/Refresh order status/);
});

test("partner order admission is closed by release policy; enabled test wiring claims before forwarding",async()=>{
  const origin="https://partner.example";
  const claim={origin,request_id:orderId,card_id:"ja:SV4a:236/190:standard",limit_minor:18500,
    marketplace:"snkrdunk",listing_id:"53389859",quote_id:quoteId,amount_minor:18405};
  const posted={...valid,conversation_id:quoteId,partner_claim:claim};
  const reserve=[];
  const state={async claimPartnerOrder(...values){reserve.push(values);if(reserve.length>1)throw Error("partner_request_claimed");}};
  let budgetReads=0;
  const closed=routeHarness({partnerState:state,checkOrderBudget:async()=>{budgetReads++;}});
  const denied=await closed.post("sandbox-order",posted);
  assert.equal(denied.status,403);
  assert.deepEqual(await denied.json(),{error:"partner_connection_disabled"});
  assert.equal(budgetReads,0);
  assert.equal(reserve.length,0);
  assert.equal(closed.calls.length,0);
  const activated=routeHarness({partnerState:state,partnerPolicy:()=>origin});
  assert.equal((await activated.post("sandbox-order",posted)).status,200);
  assert.deepEqual(reserve[0],[principalSession(principal),origin,claim,review]);
  assert.deepEqual(activated.calls[0].payload,valid);
  assert.equal((await activated.post("sandbox-order",posted)).status,409);
  assert.equal(activated.calls.length,1);
  const unavailable=routeHarness({partnerPolicy:()=>origin});
  assert.equal((await unavailable.post("sandbox-order",posted)).status,503);
  assert.equal(unavailable.calls.length,0);
});

test("orders use the reviewed conversation’s latest budget and keep readback available",async()=>{
  const h=routeHarness({checkOrderBudget:async(_owner,{id})=>{
    assert.equal(id,quoteId);throw Error("order_budget_exceeded");
  }});
  const fresh=await h.post("sandbox-order",{...valid,conversation_id:quoteId});
  assert.equal(fresh.status,409);assert.deepEqual(await fresh.json(),{error:"order_budget_exceeded"});
  assert.equal(h.calls.length,0);
  assert.equal((await h.post("sandbox-order",valid)).status,409);
  assert.equal((await h.post("sandbox-order",{...valid,retry:true})).status,200);
  assert.equal(h.calls[0].payload.recover_only,true);
  assert.equal((await h.post("sandbox-order-status",{review,order_id:orderId,receipt_proof:proof})).status,200);
});

test("read-only recovery and status preserve receipts and withhold payment actions until the original brief can authorize them",async()=>{
  const withLink={...receipt,payment:{next_action:{type:"redirect_to_url",url:"https://test.adyen.link/test",expires_at:"2030-06-10T04:15:00Z"}}};
  const input={review,order_id:orderId,receipt_proof:proof};
  const blocked=routeHarness({sidecarReply:withLink,checkOrderBudget:async()=>{throw Error("order_budget_exceeded");}});
  const status=await blocked.post("sandbox-order-status",{...input,conversation_id:quoteId});
  assert.equal(status.status,200);
  assert.equal(status.headers.get("X-Pot-Checkout-Blocked"),"order_budget_exceeded");
  assert.deepEqual(await status.json(),receipt);
  const legacy=await blocked.post("sandbox-order",{...valid,retry:true});
  assert.equal(legacy.status,200);assert.deepEqual(await legacy.json(),receipt);
  assert.equal(blocked.calls[1].payload.recover_only,true);
  const checked=routeHarness({sidecarReply:withLink});
  const inBudget=await checked.post("sandbox-order-status",{...input,conversation_id:quoteId});
  assert.equal(inBudget.status,200);assert.deepEqual(await inBudget.json(),withLink);
});

test("visible over-budget checkout cannot be submitted; a later reduction also prevents leaving Pot from an open receipt",async()=>{
  let calls=0,navigations=0;
  const blocked=shopper(async()=>{calls++;return response(receipt);},{buyerBudget:{currency:"HKD",subunit_amount:1200}});
  assert.match(blocked.html,/exceeds this conversation/);confirm(blocked);
  assert.throws(()=>blocked.click("Place order"),/No enabled button/);
  assert.equal(calls,0);
  const action={type:"redirect_to_url",url:"https://test.adyen.link/fresh",expires_at:new Date(Date.now()+60000).toISOString()};
  const active=shopper(async(_url,opt)=>{
    const payload=JSON.parse(opt.body);
    assert.equal(payload.conversation_id,quoteId);
    if(++calls===1)return response({...receipt,payment:{next_action:action}});
    return Response.json(receipt,{headers:{"X-Pot-Checkout-Blocked":"order_budget_exceeded"}});
  },{conversationId:quoteId,onNavigate:()=>{navigations++;}});
  confirm(active);active.click("Place order");await settled(active);
  active.click("Continue to payment");await settled(active);
  assert.equal(navigations,0);assert.match(active.html,/exceeds this conversation/);
  assert.throws(()=>active.click("Continue to payment"),/No enabled button/);
});

test("a limit typed in the chat only tightens: the saved budget still blocks an order over it (pot#117)",()=>{
  let calls=0;
  const loose=shopper(async()=>{calls++;return response(receipt);},{buyerBudget:{currency:"HKD",subunit_amount:99999999},savedBudget:{currency:"HKD",subunit_amount:1200}});
  assert.match(loose.html,/exceeds this conversation/);confirm(loose);
  assert.throws(()=>loose.click("Place order"),/No enabled button/);
  const other=shopper(async()=>{calls++;return response(receipt);},{buyerBudget:{currency:"HKD",subunit_amount:99999999},savedBudget:{currency:"USD",subunit_amount:99999999}});
  confirm(other);assert.throws(()=>other.click("Place order"),/No enabled button/,"a saved budget in another currency cannot be checked: no order");
  assert.equal(calls,0);
});

test("invited checkout is limited to the regular surface and keeps its recovery partition across deployments",()=>{
  const invited={...scope,invitedSandboxOrders:true};
  const {sandboxOrderPartition}=require("../src/lib/pokemon/sandboxOrderAccess.cjs");
  const headers=new Headers({"x-pot-beta-principal":principal,cookie:COOKIE+"="+principalSession(principal)});
  assert.equal(sandboxOrderAccess(invited,headers),false);
  headers.set("x-pot-invited-order-surface","regular");
  assert.ok(sandboxOrderAccess(invited,headers));
  assert.equal(sandboxOrderPartition(invited,headers,"first"),sandboxOrderPartition(invited,headers,"second"));
});
