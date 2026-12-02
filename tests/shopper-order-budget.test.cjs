"use strict";
const assert=require("node:assert/strict");
const test=require("node:test");
const {reviewBinding,assertBudget}=require("../src/lib/pokemon/shopperOrderBudget.cjs");
const review="hello."+"q".repeat(43);
const amount={currency:"USD",subunit_amount:18405};
const binding=reviewBinding({sandbox_order_review:review,quote:{buyship:{quote_id:"0baedd69-3ec3-4720-badc-ab55c26424cc",grand_total:amount}}});
const doc={workspaceId:"active",messages:[{status:"accepted",commerce:{status:"quote_ready_for_review"},commerceInternal:{orderBudget:binding}}]};
const workspace=(budget_minor,currency="USD")=>({result:{preferences:{budget_minor,currency}}});

test("delivered quote admission re-reads actual preferences, requires matching currency and tolerates equality",()=>{
  assert.doesNotThrow(()=>assertBudget(doc,workspace(20000),review));
  assert.throws(()=>assertBudget(doc,workspace(15000),review),/order_budget_exceeded/);
  assert.doesNotThrow(()=>assertBudget(doc,workspace(18405),review));
  assert.throws(()=>assertBudget(doc,workspace(20000,"JPY"),review),/order_budget_currency/);
  assert.throws(()=>assertBudget(doc,{result:null},review),/order_brief_unavailable/);
});
test("a review cannot borrow a different conversation, or become a new approval while the brief is changing",()=>{
  assert.throws(()=>assertBudget({...doc,messages:[]},workspace(99999),review),/order_brief_unavailable/);
  assert.throws(()=>assertBudget({...doc,pending:{}},workspace(99999),review),/order_brief_unavailable/);
  assert.throws(()=>assertBudget(doc,workspace(99999),"elsewhere."+"z".repeat(43)),/order_brief_unavailable/);
  assert.doesNotThrow(()=>assertBudget({...doc,workspaceId:null},null,review));
  assert.ok(!JSON.stringify(binding).includes(review));
});

test("independent requests from the same buyer see the latest saved brief, and other chats and buyers cannot authorize this review",async()=>{
  const {createConversationService}=require("../src/lib/pokemon/conversations.cjs");
  const {createHash,randomUUID}=require("node:crypto");
  const owner=createHash("sha256").update("buyer").digest("hex");
  const bound=randomUUID(),other=randomUUID();
  let current=workspace(20000);
  const docs=new Map([[bound,{...doc,expiresAt:100}],[other,{...doc,messages:[],expiresAt:100}]]);
  const svc=createConversationService({authenticate:async({demoSession})=>({id:demoSession}),now:()=>1,
    store:{get:async(user,type,id)=>user===owner && type==="chats"?docs.get(id):null},
    workspace:{get:async(context,id)=>{assert.equal(id,"active");assert.equal(context.demoSession,"buyer");return current;}}});
  const check=(id,subject="buyer")=>svc.checkOrderBudget({demoSession:subject},{id,review});
  await check(bound);
  current=workspace(15000);
  await assert.rejects(check(bound),/order_budget_exceeded/);
  await assert.rejects(check(other),/order_brief_unavailable/);
  await assert.rejects(check(bound,"second-buyer"),error=>error.code==="chat_not_found");
});
