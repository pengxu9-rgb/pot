'use strict';
const family = require('./sourceFamilyAdvisory.cjs');
const commerceHistory=require('./commerceHistory.cjs');
const {comparisonRecords}=require('./comparisonRecords.cjs');
const {conversationText}=require('./conversationText.cjs');
const {
  catalogModelCandidate,MODEL_CALL_LIMIT,MODEL_TIMEOUT_MS,MODEL_MIN_WINDOW_MS,CATALOG_RESERVE_MS,
}=require('./modelRuntime.cjs');
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const {CollectorCallError}=require('./vendor/collectorClient.cjs');
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===[...keys].sort().join(',');
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const fail=code=>{throw new CollectorCallError(code);};
const copy=v=>structuredClone(v);
function cardForMessage(message,id){
  const card=message?.cards?.find(c=>c.card_id===id);if(card)return card;
  for(const side of ['left','right'])for(const record of comparisonRecords(message?.comparison,side))if(record.card_id===id)return record;
  return null;
}
function createConversationFileStore({directory}) {
  const root=path.resolve(directory);
  const file=(owner,kind,id)=>{
    if(!/^[a-f0-9]{64}$/.test(owner)||!['chats','bookmarks'].includes(kind)||!uuid(id))fail('invalid_chat_request');
    return path.join(root,owner,kind,id+'.json');
  };
  return {
    async get(owner,kind,id){try{return JSON.parse(await fs.readFile(file(owner,kind,id),'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}},
    async put(owner,kind,id,value){
      const target=file(owner,kind,id),data=JSON.stringify(value);
      if(Buffer.byteLength(data)>2*1024*1024)fail('conversation_storage_limit');
      await fs.mkdir(path.dirname(target),{recursive:true,mode:0o700});
      const temporary=target+'.'+randomUUID()+'.tmp';
      try{await fs.writeFile(temporary,data,{flag:'wx',mode:0o600});await fs.rename(temporary,target);}finally{await fs.rm(temporary,{force:true});}
    },
    async list(owner,kind){
      if(!/^[a-f0-9]{64}$/.test(owner)||!['chats','bookmarks'].includes(kind))fail('invalid_chat_request');
      let names;try{names=await fs.readdir(path.join(root,owner,kind));}catch(e){if(e.code==='ENOENT')return [];throw e;}
      const records=[];for(const name of names)if(uuid(name.slice(0,-5))&&name.endsWith('.json')){const record=await this.get(owner,kind,name.slice(0,-5));if(record)records.push(record);}return records;
    },
    async delete(owner,kind,id){await fs.rm(file(owner,kind,id),{force:true});},
  };
}
function recommendationReasons(result,cardId) {
  return (result.recommendation?.items.find(i=>i.card_id===cardId)?.reasons||[]).map(r=>
    r.field==='illustrator'?'Recorded illustrator: '+r.value+'.':
    r.field==='dex_id'?'Matches your character preference.':
    r.field==='language_set_coordinate'?'Matches your release preference.':
    r.field==='character_name_affiliation'?'Matches a source-bound character-name affiliation; the source does not assert a Pokédex ID.':'Source-backed catalog preference match.');
}
function assistantReply(workspace,action,now) {
  const r=workspace.result;let text;
  // The catalog's suffix filter can receive an already-empty identity scope.
  // Its zero-result message therefore does not establish which condition failed.
  // Keep the source result intact and avoid asserting an unproven cause in chat.
  const suffix=r?.discovery?.requested_source_name_suffix;
  const suffixPrompt=typeof suffix==='string'?'No current catalog title in this scope has the requested '+suffix+' suffix. Explicitly relax the title or coordinate constraint to broaden the search.':null;
  const unprovenSuffix=r?.discovery?.status==='no_match'&&Array.isArray(r.candidate_cards)&&r.candidate_cards.length===0
    &&Array.isArray(r.discovery.cards)&&r.discovery.cards.length===0&&suffixPrompt!==null
    &&r.next_step?.prompt===suffixPrompt&&r.discovery.next_question===suffixPrompt;
  const prompt=unprovenSuffix?'No current catalog record matches all requested card details. Check the name, language, printed release code and collector number, then try again.':r?.next_step?.prompt;
  const comparisonNeedsRefresh=action?.type==='preferences'&&!!r?.discovery?.comparison;
  if(!r)text=workspace.next_step?.prompt||'No catalog result was confirmed. Restate your card request to continue.';
  else if(r.status==='catalog_target_selected')text='You’ve set '+r.selected_catalog_target.name+' as your current catalog target. Physical copy, price and availability remain unverified.';
  else if(r?.status==='followup_clarification_needed')text=prompt;
  else if(comparisonNeedsRefresh)text='I’ve updated your preferences. Your saved cards stay in place. '+(prompt||'Refresh the comparison before inspecting a side and setting a target again.');
  else if(r?.discovery?.comparison)text='Here are the recorded differences between these two cards. Open Details to inspect an exact record before deciding.';
  else if(r?.selection_blockers?.length)text=prompt;
  else if(action?.type==='preferences')text='I’ve updated your preferences. Your saved cards stay in place. Review these options before setting a target again.';
  else if(r?.candidate_cards?.length)text='Here '+(r.candidate_cards.length===1?'is one source-backed option':'are '+r.candidate_cards.length+' source-backed options')+' for your collection. Save any you want to revisit, or tell me what to change.';
  else text=prompt||'Tell me what you would like to explore next.';
  const messages=[text];
  if(r?.constraint_acknowledgement?.explanation&&['ask','preferences'].includes(action?.type)&&Object.keys(r.preferences||{}).some(k=>k!=='collecting'))messages.push(r.constraint_acknowledgement.explanation);
  for(const p of r?.discovery?.preference_match_summary||[])if(!p.matched_qualified_records)messages.push(p.explanation);
  if(r?.recommendation?.unapplied_preferences?.length)messages.push('Your style notes are retained, but the sources do not establish those labels for ranking.');
  return {id:randomUUID(),role:'assistant',status:'accepted',text:messages.join('\n\n'),createdAt:now,
    workspaceVersion:workspace.version,catalogRevision:r?.catalog_revision||null,cards:copy(r?.candidate_cards||[]),
    reasons:Object.fromEntries((r?.candidate_cards||[]).map(c=>[c.card_id,recommendationReasons(r,c.card_id)])),
    comparison:copy(r?.discovery?.comparison||null),comparisonNeedsRefresh,coverage:copy(r?.discovery?.coverage||null),
    blockers:copy(r?.card_selection_blockers||{}),selectionAllowed:r?.selection_allowed===true};
}
function actionText(action) {
  if(action.type==='reply')return action.text;
  if(action.type==='ask')return action.question;
  if(action.type==='select')return 'Set '+action.card_id+' as my current catalog target.';
  if(action.type==='compare')return 'Compare '+action.left_card_id+' and '+action.right_card_id+'.';
  if(action.type==='choose_comparison')return 'View details for '+action.card_id+'.';
  if(action.type==='feedback')return (action.reaction==='like'?'I like this option: ':action.reaction==='dismiss'?'Dismiss this option: ':'Clear my feedback for ')+action.card_id+'.';
  if(action.type==='preferences')return 'Update my collection preferences.';
  if(action.type==='refine')return 'Use this release: '+action.scope?.set_code+'.';
  if(action.type==='page')return 'Show another page of options.';
  if(action.type==='clear_target')return 'Clear my current target.';
  if(action.type==='inventory')return 'Apply the catalog records I say I own.';
  if(action.type==='resolve_owned')return 'Confirm the catalog identity of my supplied record.';
  return 'Update this collection conversation.';
}
const FAILURE_TEXT={catalog_cancelled:'The turn was interrupted. Your conversation and saved cards are still here. Send your collection question again, then choose a target separately.',
  catalog_timeout:'This turn timed out. Your saved cards are unchanged. Retry your question and review the current evidence before setting a target.',
  journey_turn_limit:'This chat reached the catalog turn limit. Start a new chat to continue; your saved cards remain available.',
  catalog_rejected_action:'That choice needs current scope or evidence. Check the latest prompt before setting a target.',
  catalog_snapshot_changed:'The catalog snapshot changed. Start a new chat and review the card again before confirming a target.'};

function createConversationService({workspace,authenticate,store,now=Date.now,retentionMs=86400000,localFixtureGuard=false,admitPresentation,interpretCatalogQuestion,onModelEvent}) {
  const locks=new Map();
  function modelEvent(outcome,code){
    try{onModelEvent?.({outcome,code});}catch{/* Telemetry cannot affect chat. */}
  }
  async function owner(context){let principal;try{principal=await authenticate(context);}catch{fail('collector_caller_denied');}if(!principal||typeof principal.id!=='string'||!principal.id.trim()||principal.id.length>200)fail('collector_caller_denied');return createHash('sha256').update(principal.id).digest('hex');}
  async function read(user,id,admit=true){if(!uuid(id))fail('chat_not_found');const doc=await store.get(user,'chats',id);if(!doc||doc.expiresAt<=now())fail('chat_not_found');if(admit)await family.admitStoredPresentation(doc,admitPresentation);return doc;}
  function lock(user,id,cancellable=false){if(locks.has(user))fail('logical_turn_in_progress');let finish;const settled=new Promise(r=>{finish=r;});const value={id,cancellable,controller:new AbortController(),finish,settled};locks.set(user,value);return value;}
  function release(user,value){if(locks.get(user)===value)locks.delete(user);value.finish();}
  function view(doc,current,busy=false){
    current=copy(current);
    if(current&&(busy||doc.pending)){current.result=null;current.saved_decision=null;current.needs_reconfirmation=true;}
    else if(current&&doc.requiresReconfirmation){current.saved_decision=null;current.needs_reconfirmation=true;}
    const researchResume=!busy?commerceHistory.resumeContext(doc):null;
    return {...(researchResume?{research_resume:researchResume}:{}),id:doc.id,version:doc.version,title:doc.title,createdAt:doc.createdAt,updatedAt:doc.updatedAt,expiresAt:doc.expiresAt,
      messages:commerceHistory.publicMessages(copy(doc.messages)),busy,workspace:current,requiresRestart:!busy&&!current?.result&&!!doc.workspaceId,
      target:!busy&&!doc.pending&&!doc.requiresReconfirmation?copy(current?.saved_decision||null):null};
  }
  async function create(context){
    const user=await owner(context),held=lock(user,null);
    try{
      const records=await store.list(user,'chats');let count=0;
      for(const r of records){if(r.expiresAt<=now())await store.delete(user,'chats',r.id);else count++;}
      if(count>=50)fail('workspace_retention_limit');
      const time=now(),doc={id:randomUUID(),version:0,title:'New chat',createdAt:time,updatedAt:time,expiresAt:time+retentionMs,messages:[],workspaceId:null,pending:null,requiresReconfirmation:true};
      await store.put(user,'chats',doc.id,doc);return view(await read(user,doc.id),null);
    }finally{release(user,held);}
  }
  async function operate(context,payload,{signal,deadline=Infinity}={},textMode=false){
    const user=await owner(context);
    if(!exact(payload,textMode?['id','version','text']:['id','version','action'])||!Number.isInteger(payload.version))fail('invalid_chat_request');
    if(textMode&&(typeof payload.text!=='string'||!payload.text.trim()||payload.text.length>2000))fail('invalid_chat_request');
    if(!textMode&&(!payload.action||!['ask','reply','select','compare','choose_comparison','preferences','refine','page','feedback','clear_target','inventory','resolve_owned'].includes(payload.action.type)))fail('invalid_chat_request');
    if(!textMode&&payload.action.type==='reply'&&(typeof payload.action.text!=='string'||!payload.action.text.trim()||payload.action.text.length>2000))fail('invalid_chat_request');
    if(!textMode&&payload.action.type==='ask'&&(typeof payload.action.question!=='string'||!payload.action.question.trim()||payload.action.question.length>2000))fail('invalid_chat_request');
    const held=lock(user,payload.id,true),abort=()=>held.controller.abort();signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
    let doc,current,notice='';
    try {
      doc=await read(user,payload.id);if(doc.commercePending)fail('logical_turn_in_progress');if(doc.version!==payload.version)fail('chat_version_conflict');
      current=doc.workspaceId?await workspace.get(context,doc.workspaceId):null;
      const interpreted=textMode?conversationText(payload.text.trim(),current?.result,[...doc.messages].reverse().find(message=>message.role==='user'&&!message.commerce)?.text):null;
      let action=interpreted?interpreted.action:copy(payload.action);notice=interpreted?.notice||'';
      if(action.type==='reply'&&action.text.length>200)fail('chat_reply_too_long');
      const text=textMode?payload.text.trim():actionText(action);
      const candidate=textMode&&interpretCatalogQuestion&&!notice?catalogModelCandidate(text,action):null;
      const calls=doc.modelCalls===undefined?0:doc.modelCalls;
      const reserved=!!candidate&&!held.controller.signal.aborted&&Number.isSafeInteger(calls)&&calls>=0&&calls<MODEL_CALL_LIMIT&&
        deadline-Date.now()>=CATALOG_RESERVE_MS+MODEL_MIN_WINDOW_MS;
      const time=now();doc={...doc,version:doc.version+1,updatedAt:time,title:doc.messages.length?doc.title:text.slice(0,100),requiresReconfirmation:true,pending:true,pendingTextNotice:notice||null,commerceAnchor:null,researchResume:null,
        ...(reserved?{modelCalls:calls+1}:{}),
        messages:[...doc.messages,{id:randomUUID(),role:'user',status:'submitted',text,createdAt:time}]};
      // The pending marker survives a process interruption and never confers target authority.
      await store.put(user,'chats',doc.id,doc);
      if(held.controller.signal.aborted)fail('catalog_cancelled');
      if(reserved){
        const modelDeadline=Math.min(Date.now()+MODEL_TIMEOUT_MS,deadline-CATALOG_RESERVE_MS);
        if(modelDeadline-Date.now()>=MODEL_MIN_WINDOW_MS){
          modelEvent('attempted','vertex');
          try{
            const phrase=await interpretCatalogQuestion(text,candidate.phrase,{signal:held.controller.signal,deadline:modelDeadline});
            if(held.controller.signal.aborted)fail('catalog_cancelled');
            if(Date.now()>=modelDeadline)modelEvent('fallback','gemini_timeout');
            else if(phrase===candidate.phrase){
              action={type:'ask',question:candidate.question};
              modelEvent('accepted','catalog_search');
            }else modelEvent('fallback','proposal_not_admitted');
          }catch(error){
            if(held.controller.signal.aborted){modelEvent('fallback','cancelled');fail('catalog_cancelled');}
            const code=['gemini_timeout','gemini_access_denied','gemini_rate_limited','gemini_auth_unavailable'].includes(error?.code)?error.code:'model_unavailable';
            modelEvent('fallback',code);
          }
        }else modelEvent('fallback','catalog_time_reserved');
      }
      if(held.controller.signal.aborted)fail('catalog_cancelled');
      if(!current){current=await workspace.start(context,{question:action.question,limit:5},{signal:held.controller.signal});doc.workspaceId=current.id;}
      else current=await workspace.advance(context,{id:current.id,version:current.version,action},{signal:held.controller.signal});
      if(action.type==='select')current=await workspace.save(context,{id:current.id,version:current.version},{signal:held.controller.signal});
      current=await workspace.get(context,current.id);
      if(held.controller.signal.aborted)fail('catalog_cancelled');
      const reply=assistantReply(current,action,now());if(notice)reply.text=notice+'\n\n'+reply.text;
      doc={...doc,version:doc.version+1,updatedAt:now(),pending:null,pendingTextNotice:null,requiresReconfirmation:action.type!=='select'||current.needs_reconfirmation,
        messages:[...doc.messages,reply]};
      await store.put(user,'chats',doc.id,doc);return view(await read(user,doc.id),current);
    } catch(error) {
      if(doc?.pending){
        doc={...doc,version:doc.version+1,updatedAt:now(),pending:null,pendingTextNotice:null,requiresReconfirmation:true,
          messages:[...doc.messages,{id:randomUUID(),role:'assistant',status:'failed',text:(notice?notice+'\n\n':'')+(FAILURE_TEXT[error.code]||'This turn could not finish. Your saved cards remain available. Review the current conversation before setting a target.'),createdAt:now(),cards:[],reasons:{},comparison:null}]};
        await store.put(user,'chats',doc.id,doc);
      }
      throw error;
    }finally{signal?.removeEventListener('abort',abort);release(user,held);}
  }
  async function get(context,id){
    const user=await owner(context);
    if(locks.has(user)){const doc=await read(user,id),current=doc.workspaceId?await workspace.get(context,doc.workspaceId):null;return view(doc,current,true);}
    const held=lock(user,id);
    try{
      let doc=await read(user,id);const recovered=commerceHistory.expire(doc,now());if(recovered!==doc){await store.put(user,'chats',id,recovered);doc=recovered;}
      if(doc.pending){doc={...doc,version:doc.version+1,pending:null,pendingTextNotice:null,requiresReconfirmation:true,messages:[...doc.messages,{id:randomUUID(),role:'assistant',status:'failed',text:(doc.pendingTextNotice?doc.pendingTextNotice+'\n\n':'')+FAILURE_TEXT.catalog_cancelled,createdAt:now(),cards:[],reasons:{},comparison:null}]};await store.put(user,'chats',id,doc);doc=await read(user,id);}
      const current=doc.workspaceId?await workspace.get(context,doc.workspaceId):null;return view(doc,current,!!doc.commercePending);
    }finally{release(user,held);}
  }
  async function bookmarks(context){const user=await owner(context);const rows=(await store.list(user,'bookmarks')).filter(b=>b.expiresAt>now()).sort((a,b)=>b.savedAt-a.savedAt);for(const row of rows)await family.admitStoredPresentation(row,admitPresentation);return rows;}
  async function bookmark(context,payload){
    const user=await owner(context);if(!exact(payload,['conversation_id','message_id','card_id'])||!uuid(payload.message_id)||typeof payload.card_id!=='string')fail('invalid_chat_request');
    const held=lock(user,payload.conversation_id);
    try{
      const doc=await read(user,payload.conversation_id),message=doc.messages.find(m=>m.id===payload.message_id&&m.role==='assistant'&&m.status==='accepted');
      const card=cardForMessage(message,payload.card_id);if(!card)fail('invalid_chat_request');
      const records=await bookmarks(context),existing=records.find(b=>b.card.card_id===card.card_id);if(existing)return existing;
      if(records.length>=100)fail('bookmark_limit');
      const savedAt=now(),record={id:randomUUID(),kind:'catalog_bookmark',card:copy(card),catalogRevision:message.catalogRevision,conversationId:doc.id,messageId:message.id,savedAt,expiresAt:savedAt+retentionMs,ownershipVerified:false,transactionReady:false};
      await store.put(user,'bookmarks',record.id,record);return await readBookmark(context,record.id);
    }finally{release(user,held);}
  }
  async function readBookmark(context,id,admit=true){const user=await owner(context);if(!uuid(id))fail('bookmark_not_found');const record=await store.get(user,'bookmarks',id);if(!record||record.expiresAt<=now())fail('bookmark_not_found');if(admit)await family.admitStoredPresentation(record,admitPresentation);return record;}
  return {
    async beginCommerce(context,payload){
      if(!exact(payload,['id','version','request_id','operation','request']))fail('invalid_commerce_request');
      const user=await owner(context),held=lock(user,payload.id);
      try{const doc=await read(user,payload.id,false),next=commerceHistory.begin(doc,payload,now());await store.put(user,'chats',doc.id,next);return {event_id:next.commercePending.id,version:next.version,started_at:next.messages.find(m=>m.id===next.commercePending.id).createdAt};}finally{release(user,held);}
    },
    async finishCommerce(context,payload){
      if(!payload||!exact(payload,['id','event_id','operation','request',...(Object.hasOwn(payload,'error')?['error']:['response'])]))fail('invalid_commerce_request');
      const user=await owner(context),held=lock(user,payload.id);
      try{const doc=await read(user,payload.id,false);let next,accepted=true;try{next=commerceHistory.finish(doc,payload,now());}catch(error){if(error.code!=='commerce_reservation_expired')throw error;next=commerceHistory.expire(doc,now());accepted=false;}await store.put(user,'chats',doc.id,next);return {event_id:payload.event_id,version:next.version,accepted};}finally{release(user,held);}
    },
    async withLocalFixture(context,payload,callback){
      if(!localFixtureGuard||!exact(payload,['id'])||typeof callback!=='function')fail('invalid_chat_request');
      const user=await owner(context),held=lock(user,payload.id);
      try{
        const doc=await read(user,payload.id);if(doc.pending)fail('logical_turn_in_progress');
        const current=doc.workspaceId?await workspace.get(context,doc.workspaceId):null;
        return await callback(view(doc,current),held.controller.signal);
      }finally{release(user,held);}
    },
    async create(context,payload){if(!exact(payload,[]))fail('invalid_chat_request');return create(context);},
    async send(context,payload,options){return operate(context,payload,options,true);},
    async action(context,payload,options){return operate(context,payload,options,false);},
    async get(context,payload){if(!exact(payload,['id']))fail('invalid_chat_request');return get(context,payload.id);},
    async list(context,payload){if(!exact(payload,[]))fail('invalid_chat_request');const user=await owner(context);return (await store.list(user,'chats')).filter(d=>d.expiresAt>now()&&d.messages.length).sort((a,b)=>b.updatedAt-a.updatedAt).map(d=>({id:d.id,title:d.title,updatedAt:d.updatedAt,expiresAt:d.expiresAt}));},
    async cancel(context,payload){
      if(!exact(payload,['id']))fail('invalid_chat_request');const user=await owner(context),active=locks.get(user);
      if(active){await read(user,payload.id,false);if(active.id===payload.id&&active.cancellable){active.controller.abort();return {cancellation_requested:true};}return {cancellation_requested:false};}
      const held=lock(user,payload.id);
      try{const doc=await read(user,payload.id,false);if(doc.commercePending){await store.put(user,'chats',doc.id,commerceHistory.cancel(doc,now()));return {cancellation_requested:true};}return {cancellation_requested:false};}finally{release(user,held);}
    },
    async delete(context,payload){if(!exact(payload,['id']))fail('invalid_chat_request');const user=await owner(context);const active=locks.get(user);if(active?.id===payload.id){active.controller.abort();await active.settled;}const held=lock(user,payload.id);try{const doc=await read(user,payload.id,false);if(doc.workspaceId)await workspace.delete(context,doc.workspaceId);await store.delete(user,'chats',doc.id);return {deleted:true};}finally{release(user,held);}},
    async bookmarkList(context,payload){if(!exact(payload,[]))fail('invalid_chat_request');return bookmarks(context);},
    async bookmarkAdd(context,payload){return bookmark(context,payload);},
    async bookmarkRemove(context,payload){if(!exact(payload,['id']))fail('invalid_chat_request');const user=await owner(context),held=lock(user,null);try{await readBookmark(context,payload.id,false);await store.delete(user,'bookmarks',payload.id);return {removed:true};}finally{release(user,held);}},
    async reviewBookmark(context,payload,options){if(!exact(payload,['id']))fail('invalid_chat_request');const b=await readBookmark(context,payload.id),doc=await create(context);return operate(context,{id:doc.id,version:doc.version,text:'Inspect catalog record '+b.card.card_id},options,true);},
    async reviewCard(context,payload,options){if(!exact(payload,['conversation_id','message_id','card_id']))fail('invalid_chat_request');const user=await owner(context),source=await read(user,payload.conversation_id),message=source.messages.find(m=>m.id===payload.message_id&&m.status==='accepted');const card=cardForMessage(message,payload.card_id);if(!card)fail('invalid_chat_request');const doc=await create(context);return operate(context,{id:doc.id,version:doc.version,text:'Inspect catalog record '+card.card_id},options,true);},
    async compareBookmarks(context,payload,options){if(!exact(payload,['left_id','right_id'])||payload.left_id===payload.right_id)fail('invalid_chat_request');const left=await readBookmark(context,payload.left_id),right=await readBookmark(context,payload.right_id),doc=await create(context);return operate(context,{id:doc.id,version:doc.version,text:'Compare '+left.card.card_id+' and '+right.card.card_id},options,true);},
  };
}
module.exports={createConversationFileStore,createConversationService};
