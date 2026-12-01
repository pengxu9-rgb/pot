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
  const store=new Map();
  const window=new EventTarget();
  window.setTimeout=(fn,ms)=>setTimeout(fn,ms).unref();
  window.clearTimeout=clearTimeout;
  window.sessionStorage={getItem:key=>store.get(key)??null,setItem:(key,value)=>{if(extra.failReceiptSave && JSON.parse(value).order_id)throw Error("storage full");store.set(key,value);},removeItem:key=>store.delete(key)};
  const props={review,partition,quoteId,amount:total,fresh:{expiresAt:now+60000,title:"Example card",destination:{country:"US",state:"CA"},
    recipient:{recipient_name:"Pot Sandbox Tester",address_line1:"100 Sample Street",city:"Test City",state:"CA",country:"US",postal_code:"00000",email:"pot-sandbox@example.invalid",phone_number:"+14155550123"},
    variant:"option-a",clock:extra.clock??now}};
  return component("BnsSandboxOrder.tsx",props,{}, {fetch:send,window,exportName:"OrderForm"});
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
  assert.throws(()=>shop.click("Place sandbox order"),/No enabled button/);
  assert.deepEqual(calls,[]);
  confirm(shop);
  shop.click("Place sandbox order");
  await settled(shop);
  assert.match(shop.html,/result is unknown/);
  shop.update({clock:Date.now()+100000});
  shop.click("Retry same sandbox order");
  await settled(shop);
  assert.match(shop.html,/Sandbox order receipt/);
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
  assert.throws(()=>expired.click("Place sandbox order"),/No enabled button/);
  const shop=shopper(async()=>response({...receipt,grand_total:{currency:"USD", subunit_amount:1250}}));
  confirm(shop);shop.click("Place sandbox order");await settled(shop);
  assert.doesNotMatch(shop.html,/Sandbox order receipt/);assert.match(shop.html,/result is unknown/);
});

function routeHarness({enabled=true,registered=true,sidecarReply=receipt}={}) {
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
    if (id==="@/lib/pokemon/demoRuntime") return {
      demoCookieName:()=>COOKIE, validDemoSession:async()=>registered,
      requestAllowed:headers=>requestAllowed(headers,{POKEMON_CREATOR_DEMO_ENABLED:"true",POKEMON_CREATOR_DEMO_ORIGIN:origin}),
      demoRuntime:()=>({directory:"unused-test-directory",chats:new Proxy({}, {get(){throw Error("Order was routed to durable history");}})}),
    };
    if (id.endsWith("betaScope.cjs")) return {betaScope:()=>({...scope,bnsSandboxOrders:enabled}),principalSession};
    if (id.endsWith("commerceContract.cjs")) return {commerceConfiguration:()=>({url:"http://127.0.0.1:8766",token:"fixture"})};
    if (id.startsWith("@/lib/")) return require("../src/lib/"+id.slice(6));
    return require(id);
  };
  compileFunction(js,["exports","require","fetch"])(freshExports,requireLocal,async(url,options)=>{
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
  let result=await h.post("sandbox-order",valid);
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
  let result=await h.post("sandbox-order",valid);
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
    const shop=shopper(async()=>response({...receipt,payment:{next_action:action}}));
    confirm(shop);shop.click("Place sandbox order");await settled(shop);
    const links=shop.find(n=>n.type==="a" && n.props.href===action.url);
    assert.equal(links.length,fresh?1:0);
    if (fresh) {assert.equal(links[0].props.rel,"noopener noreferrer");assert.equal(links[0].props.referrerPolicy,"no-referrer");}
  }
});

test("the shopper retries payment setup only for the same acknowledged order with a retry proof",async()=>{
  const calls=[];
  const ack={order_id:orderId,quote_id:quoteId,receipt_proof:proof,payment_issue:"payment_unavailable",payment_retry_proof:proof};
  const shop=shopper(async(url,options)=>{calls.push([url,JSON.parse(options.body)]);return response(calls.length===1?ack:receipt);});
  confirm(shop);shop.click("Place sandbox order");await settled(shop);
  shop.click("Retry payment link for this order");await settled(shop);
  assert.deepEqual(calls[1],[endpoint+"sandbox-order",{review,confirmed:true,order_id:orderId,payment_retry_proof:proof}]);
  assert.equal(validOrderResult({...ack,payment_issue:"payment_refused"}),false);
  const {payment_retry_proof:unused,...refused}=ack;
  assert.ok(validOrderResult({...refused,payment_issue:"payment_refused"}));
});

test("a verified order remains available in the tab when the receipt cannot be saved",async()=>{
  const operations=[];
  const shop=shopper(async url=>{operations.push(url);return response(receipt);},{failReceiptSave:true});
  confirm(shop);shop.click("Place sandbox order");await settled(shop);
  assert.match(shop.html,new RegExp(orderId));
  assert.match(shop.html,/receipt could not be saved/);
  shop.click("Refresh order status");await settled(shop);
  assert.deepEqual(operations,[endpoint+"sandbox-order",endpoint+"sandbox-order-status"]);
});

test("an explicit readback conflict withdraws the formerly valid payment link",async()=>{
  const action={type:"redirect_to_url",url:"https://test.adyen.link/PLtest123",expires_at:new Date(Date.now()+20000).toISOString()};
  let reads=0;
  const shop=shopper(async()=>++reads===1?response({...receipt,payment:{next_action:action}}):response({error:"order_conflict"},409));
  confirm(shop);shop.click("Place sandbox order");await settled(shop);
  shop.click("Refresh order status");await settled(shop);
  assert.equal(shop.find(n=>n.type==="a" && n.props.href===action.url).length,0);
  assert.match(shop.html,new RegExp(orderId));
});
