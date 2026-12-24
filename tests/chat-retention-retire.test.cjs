'use strict';
// A full chat list makes room for a new chat instead of refusing it: empty chats go first, then the one used least
// recently. Chats with a turn, a check or a live offer selection in progress are never dropped.
const test=require('node:test'),assert=require('node:assert/strict');
const {createConversationService}=require('../src/lib/pokemon/conversations.cjs');

const NOW=Date.UTC(2026,11,8,12),DAY=86400000;
const id=i=>'00000000-0000-4000-8000-'+i.toString(16).padStart(12,'0');

function harness({expired=false,preferences=null}={}){
  const records=new Map(),deletedWorkspaces=[];
  const store={
    async get(o,k,key){return structuredClone(records.get(o+'/'+k+'/'+key)||null);},
    async put(o,k,key,v){records.set(o+'/'+k+'/'+key,structuredClone(v));},
    async list(o,k){return [...records.entries()].filter(([key])=>key.startsWith(o+'/'+k+'/')).map(([,v])=>structuredClone(v));},
    async delete(o,k,key){records.delete(o+'/'+k+'/'+key);},
  };
  const workspace={async delete(_context,wid){deletedWorkspaces.push(wid);if(expired)throw Object.assign(Error('workspace_expired'),{code:'workspace_expired'});if(wid.startsWith('gone'))throw Object.assign(Error('workspace_not_found'),{code:'workspace_not_found'});return {deleted:true};}};
  const chats=createConversationService({workspace,authenticate:async c=>({id:c.id}),store,now:()=>NOW,retentionMs:30*DAY});
  let read=0;workspace.preferences=async()=>{read++;return preferences;};let whole=0;workspace.get=async()=>{whole++;return {result:null};};
  return {records,deletedWorkspaces,chats,get read(){return read;},get whole(){return whole;},ctx:{id:'retire-test-shopper'},
    ids(){return [...records.values()].map(doc=>doc.id);}};
}
function chat(i,extra={}){
  return {id:id(i),version:1,title:'Chat '+i,createdAt:NOW-20*DAY,updatedAt:NOW-20*DAY+i*1000,expiresAt:NOW+10*DAY,
    messages:[{id:'m'+i,role:'user',status:'accepted',text:'charizard',createdAt:NOW-20*DAY}],workspaceId:'ws-'+i,pending:null,requiresReconfirmation:true,...extra};
}
async function seed(h,docs){
  const owner=require('node:crypto').createHash('sha256').update(h.ctx.id).digest('hex');
  for(const doc of docs)await h.records.set(owner+'/chats/'+doc.id,structuredClone(doc));
}

test('below the limit nothing is dropped',async()=>{
  const h=harness();await seed(h,Array.from({length:49},(_,i)=>chat(i)));
  const made=await h.chats.create(h.ctx,{});
  assert.equal(h.records.size,50);assert.ok(h.ids().includes(made.id));assert.deepEqual(h.deletedWorkspaces,[]);
});

test('at 50 chats the least recently used one and its workspace are dropped',async()=>{
  const h=harness();await seed(h,Array.from({length:50},(_,i)=>chat(i,{updatedAt:NOW-DAY*(i===7?15:1)+i})));
  const made=await h.chats.create(h.ctx,{});
  assert.equal(h.records.size,50);assert.ok(!h.ids().includes(id(7)));assert.ok(h.ids().includes(made.id));
  assert.deepEqual(h.deletedWorkspaces,['ws-7']);
});

test('an empty chat is dropped before an older chat with messages',async()=>{
  const h=harness();
  await seed(h,Array.from({length:50},(_,i)=>i===30?chat(i,{messages:[],workspaceId:null,updatedAt:NOW-1000}):chat(i)));
  await h.chats.create(h.ctx,{});
  assert.ok(!h.ids().includes(id(30)));assert.ok(h.ids().includes(id(0)));assert.deepEqual(h.deletedWorkspaces,[]);
});

test('chats with a turn, a check or a live selection are skipped; an expired selection is not protected',async()=>{
  const h=harness();
  await seed(h,Array.from({length:50},(_,i)=>chat(i,
    i===0?{pending:true}:i===1?{commercePending:{event_id:'e',expiresAt:NOW+60000}}:
    i===2?{commerceAnchor:{selection_hash:'h',expiresAt:NOW+60000}}:i===3?{commerceAnchor:{selection_hash:'h',expiresAt:NOW-1}}:{})));
  await h.chats.create(h.ctx,{});
  for(const kept of [0,1,2])assert.ok(h.ids().includes(id(kept)),'chat '+kept+' is protected');
  assert.ok(!h.ids().includes(id(3)));assert.deepEqual(h.deletedWorkspaces,['ws-3']);
});

test('when every chat is protected the limit still refuses and nothing is dropped',async()=>{
  const h=harness();await seed(h,Array.from({length:50},(_,i)=>chat(i,{pending:true})));
  await assert.rejects(h.chats.create(h.ctx,{}),{code:'workspace_retention_limit'});
  assert.equal(h.records.size,50);assert.deepEqual(h.deletedWorkspaces,[]);
});

test('expired chats take their workspace with them, and a workspace already gone is not an error',async()=>{
  const h=harness();
  await seed(h,[chat(1,{expiresAt:NOW-1}),chat(2,{expiresAt:NOW-1,workspaceId:'gone-2'}),chat(3)]);
  await h.chats.create(h.ctx,{});
  assert.ok(!h.ids().includes(id(1)));assert.ok(!h.ids().includes(id(2)));assert.ok(h.ids().includes(id(3)));
  assert.deepEqual(h.deletedWorkspaces.sort(),['gone-2','ws-1']);
});

test('dropping one chat at the limit leaves the stored list at 50, never above',async()=>{
  const h=harness();await seed(h,Array.from({length:50},(_,i)=>chat(i)));
  for(let n=0;n<3;n++){await h.chats.create(h.ctx,{});assert.equal(h.records.size,50);}
  // New chats are empty, so the next create drops one of them rather than another saved conversation.
  assert.ok(h.ids().includes(id(1)));assert.ok(h.ids().includes(id(2)));assert.ok(!h.ids().includes(id(0)));
});

test('a first question makes its own chat, with the same room made for it, and never over another chat',async()=>{
  const h=harness();await seed(h,Array.from({length:50},(_,i)=>chat(i,{updatedAt:NOW-DAY*(i===7?15:1)+i})));
  const note={type:'note',kind:'lookup',text:'Pikachu under $50'},fresh=id(900);
  const made=await h.chats.action(h.ctx,{id:fresh,version:0,create:true,action:note});
  assert.equal(made.id,fresh);assert.equal(made.version,1);assert.equal(h.records.size,50);assert.deepEqual(h.deletedWorkspaces,['ws-7']);
  await assert.rejects(h.chats.action(h.ctx,{id:fresh,version:0,create:true,action:note}),{code:'chat_version_conflict'});
  await assert.rejects(h.chats.action(h.ctx,{id:id(3),version:0,create:true,action:note}),{code:'chat_version_conflict'},'a chat already there stays as it is');
  assert.equal(h.records.size,50);
  for(const bad of [{version:1,create:true},{version:0,create:false},{version:0,create:'yes'},{id:'x',version:0,create:true}])
    for(const [call,payload] of [['action',{action:note}],['send',{text:'Pikachu'}]])await assert.rejects(h.chats[call](h.ctx,{id:id(901),...bad,...payload}),{code:'invalid_chat_request'},JSON.stringify(bad));
  await assert.rejects(h.chats.beginCommerce(h.ctx,{id:id(902),version:0,create:true,request_id:id(903),operation:'select',request:{}}),{code:'invalid_commerce_request'},'only a check makes a chat');
});

// Review of pot#147: a seller check that makes its chat has about five seconds to be saved, and each dropped chat costs
// several storage steps.
test('expired chats go a few at a time, and all the same when the list is full of them',async()=>{
  const old=i=>chat(i,{expiresAt:NOW-1000});
  const few=harness();await seed(few,Array.from({length:20},(_,i)=>old(i)));await few.chats.create(few.ctx,{});assert.equal(few.records.size,18);assert.equal(few.deletedWorkspaces.length,3);
  const full=harness();await seed(full,[...Array.from({length:10},(_,i)=>old(i)),...Array.from({length:40},(_,i)=>chat(100+i))]);
  await full.chats.create(full.ctx,{});assert.deepEqual(full.deletedWorkspaces,['ws-0','ws-1','ws-2'],'no chat still in use makes room while an expired one is there');
});
// A chat past its 30 days whose workspace is past them too: dropping it was refused, and with it every new chat.
test('an expired chat with an expired workspace does not keep new chats from being made',async()=>{
  const h=harness({expired:true});await seed(h,[chat(1,{expiresAt:NOW-1000})]);
  const made=await h.chats.create(h.ctx,{});assert.deepEqual(h.ids(),[made.id]);
});
test('a list full of finished price checks still makes room',async()=>{
  const h=harness();await seed(h,Array.from({length:50},(_,i)=>chat(i,{commerceAnchor:{card_id:'c',offer_hashes:[]}})));
  await h.chats.create(h.ctx,{});assert.deepEqual(h.deletedWorkspaces,['ws-0']);
});
test('earlier questions are read into the chat by the save that carries them, in order, once each, and only as words',async()=>{
  const h=harness(),words=(n,text)=>({id:id(700+n),text}),note=text=>({type:'note',kind:'lookup',text}),first=words(1,'Umbreon VMAX 215/203 PSA 9 under $1500'),second=words(2,'Umbreon V 189/203 under $900');
  await seed(h,[chat(1)]);const say=(version,text,lookups)=>h.chats.action(h.ctx,{id:id(1),version,action:note(text),lookups});
  const kept=await say(1,'Umbreon V 189/203',[first,second]);
  assert.equal(kept.shopper_request.grade,'9');assert.equal(kept.shopper_request.budget.minor,90000);assert.deepEqual(kept.lookups_read,[first.id,second.id]);
  // Sent again after a lost reply, with something newer said in between: what was read stays read.
  const newer=await say(2,'Umbreon V 189/203 under $700',[first]);assert.equal(newer.shopper_request.budget.minor,70000);
  const later=await say(3,'Umbreon',[first,second,words(3,'Umbreon V PSA 10')]);assert.equal(later.shopper_request.budget.minor,70000);assert.equal(later.shopper_request.grade,'10');assert.equal(later.lookups_read.length,3);
  // A chat with no message can't keep which were read, so they are left for the next save.
  const empty=await h.chats.action(h.ctx,{id:id(910),version:0,create:true,action:note('Umbreon under $700'),lookups:[first]});assert.equal(empty.lookups_read,undefined);assert.equal(empty.shopper_request.grade,null);assert.equal(empty.shopper_request.budget.minor,70000);
  for(const bad of [[],'PSA 9',[first.text],[{id:'x',text:'PSA 9'}],[{...first,more:1}],[words(4,'')],[words(4,'x'.repeat(2001))],Array(11).fill(first),null])
    await assert.rejects(h.chats.action(h.ctx,{id:id(911),version:0,create:true,action:note('Umbreon'),lookups:bad}),{code:'invalid_chat_request'},JSON.stringify(bad)?.slice(0,40));
  assert.equal(h.records.size,2);
});
test('a check reads the saved grade without waiting for the workspace\'s cards, and only where the chat has no grade',async()=>{
  const h=harness({preferences:{grade_company:'PSA',grade_value:10}});await seed(h,[chat(1),chat(2,{shopperRequest:{schema:'pot.shopper_request.v2',grade:'9',budget:null,language:null,qualifiers:{alt_art:false,rarity_mark:null},from_message:null}})]);
  const request={card_id:'ja:SV2A:173/165:holo',query:'Pikachu SV2A 173/165',platforms:['mercari']},ask=(n,text)=>h.chats.beginCommerce(h.ctx,{id:id(n),version:1,request_id:id(800+n),operation:'research',request,lookups:[{id:id(700+n),text}]});
  await ask(1,'Pikachu 173/165, not PSA 10');assert.equal(h.whole,0,'never the whole workspace: its cards are checked with the catalog');assert.equal((await h.chats.get(h.ctx,{id:id(1)})).shopper_request.grade,'','the saved grade is withdrawn');assert.equal(h.read,1);
  await ask(2,'Pikachu 173/165 under $50');assert.equal(h.read,1);
});
