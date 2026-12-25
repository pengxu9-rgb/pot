'use strict';
const family = require('./sourceFamilyAdvisory.cjs');
const {askedFirst}=require('./rarityMark.cjs');
// Walkthrough 7 (2026-12-09): with 5, "Umbreon VMAX alt art Evolving Skies" showed "5 of 6" and the hidden sixth was
// the alt art itself. The catalog accepts 1 to 50; 8 covers a name's printings in one set, and the shopper's words
// order them (askedFirst).
const CARD_LIMIT=8;
const commerceHistory=require('./commerceHistory.cjs');
const {assertBudget}=require('./shopperOrderBudget.cjs');
const {chatSummary}=require('./conversationNavigation.cjs');
const {comparisonRecords}=require('./comparisonRecords.cjs');
const {conversationText,explicitQuestion,titleSpecies,emptyResult}=require('./conversationText.cjs');
const {keptGrade,withoutPsaGrade}=require('./chatGrade.cjs');
const {foldShopperRequest,afterPreferences,chatShopperRequest,validShopperRequest,savedPsaGrade}=require('./shopperRequest.cjs');
const localTurn=require('./localTurn.cjs');
const {catalogNames,namesNotice}=require('./chineseNames.cjs');
const {lettersSet,codeSets}=require('./cardSets.cjs');
const {singleTitleSpecies}=require('./shopperCatalogPrinting.cjs');
const {catalogChatRequest}=require('./catalogChatRequest.cjs');
// The chat's language is its latest typed message's (replyLanguage.cjs): a button press, or a message with no sign of
// a language ("好", "173/165"), keeps it.
const {messageLanguage,chatLanguage,localize}=require('./replyLanguage.cjs');
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const {CollectorCallError}=require('./vendor/collectorClient.cjs');
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===[...keys].sort().join(',');
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const fail=code=>{throw new CollectorCallError(code);};
const copy=v=>structuredClone(v);
// Keep the shopper's wording in history. Only the question used by the catalog
// drops a retained grade, translates a recognized species and names the card as the catalog does.
function catalogWording(typed, gradeKept) {
  const read = catalogNamesWording(typed, gradeKept);
  return {...read, text: catalogIdentity(read.text)};
}
// One complete card, in the catalog's own words: the letters printed on an English card are its set ("EVS" is SWSH7),
// and a Japanese card goes by its Japanese name ("Umbreon VMAX S6a 095/069" found nothing; one in three Japanese cards
// asked for in English did, 2026-12-24).
function catalogIdentity(text) {
  const request = catalogChatRequest(explicitQuestion(text) || text);
  const parts = request && !request.segmented && /^(?:(Japanese|English) )?(.+) (\S+) (\S+)$/u.exec(request.question);
  if (!parts) return text;
  const [, language, name, release] = parts, plain = text.normalize('NFKC');
  const swap = (value, from, to) => { const at = value.toLowerCase().lastIndexOf(from.toLowerCase()); return at < 0 ? null : value.slice(0, at) + to + value.slice(at + from.length); };
  const printed = language !== 'Japanese' && lettersSet(release);
  if (printed) return swap(plain, release, printed[0].split(':')[1]) || text;
  const sets = codeSets(release) || [], japanese = sets.filter(set => set.startsWith('ja:'));
  if (language === 'English' || !japanese.length || !language && japanese.length < sets.length) return text;
  const species = singleTitleSpecies(name), type = species && name.toLowerCase().startsWith(species[1].toLowerCase()) ? name.slice(species[1].length) : null;
  return type !== null && /^\s*(?:ex|gx|v|vmax|vstar)?$/iu.test(type) && swap(plain, name, species[2] + type.trim()) || text;
}
function catalogNamesWording(typed, gradeKept) {
  const base = gradeKept ? withoutPsaGrade(typed) : typed;
  const unchanged = {text: base, names: []};
  let named = catalogNames(typed);
  if (gradeKept && !named.names.length) named = catalogNames(base);
  if (!named.names.length) return unchanged;
  let text = gradeKept ? withoutPsaGrade(named.text) : named.text;

  // Compact CJK coordinates can lose their token boundaries when the species
  // becomes Latin text. Space the number from the original complete parse and
  // require the translated identity to parse too, preserving any surrounding command.
  const readIdentity = value => catalogChatRequest(explicitQuestion(value) || value);
  const original = readIdentity(base);
  if (original && !readIdentity(text)) {
    const number = original.question.split(' ').at(-1);
    const normalized = text.normalize('NFKC');
    const at = normalized.indexOf(number);
    if (at < 0) return unchanged;
    text = [normalized.slice(0, at).trimEnd(), number, normalized.slice(at + number.length).trimStart()].filter(Boolean).join(' ');
    if (!readIdentity(text)) return unchanged;
  }
  if (text.length > 2000 || (base.length <= 200 && text.length > 200)) return unchanged;
  return {text, names: named.names};
}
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
// shown: the shopper's own words when the catalog was asked without the grade, so a reply quotes what they typed.
function assistantReply(workspace,action,now,shown,request=null) {
  const r=workspace.result;let text;
  // The catalog's suffix filter can receive an already-empty identity scope.
  // Its zero-result message therefore does not establish which condition failed.
  // Keep the source result intact and avoid asserting an unproven cause in chat.
  const suffix=r?.discovery?.requested_source_name_suffix;
  const suffixPrompt=typeof suffix==='string'?'No current catalog title in this scope has the requested '+suffix+' suffix. Explicitly relax the title or coordinate constraint to broaden the search.':null;
  const unprovenSuffix=r?.discovery?.status==='no_match'&&Array.isArray(r.candidate_cards)&&r.candidate_cards.length===0
    &&Array.isArray(r.discovery.cards)&&r.discovery.cards.length===0&&suffixPrompt!==null
    &&r.next_step?.prompt===suffixPrompt&&r.discovery.next_question===suffixPrompt;
  // A price question that names no exact card. The catalog's own wording ("…when an authorized feed is available")
  // reads as Pot having no prices at all; say what Pot needs and where it shows asks and sold prices instead.
  // Only a price question: the catalog also blocks "where can I buy", "popular", "profit" and 買取 (buyback) this way,
  // and those keep its own prompt.
  const asked=String(r?.goal_question||r?.discovery?.question||'').normalize('NFKC');
  const marketQuestion=r?.discovery?.task==='market_evidence_needed'&&!(Array.isArray(r.candidate_cards)&&r.candidate_cards.length)
    &&/\b(?:prices?|cost|how much|cheapest|worth)\b|いくら|値段|価格|相場|多少钱|价格|价钱/iu.test(asked)&&!/買取|buyback|sell (?:my|it)/iu.test(asked);
  const prompt=unprovenSuffix?'No current catalog record matches all requested card details. Check the name, language, printed release code and collector number, then try again.'
    :marketQuestion?'To check a price, name one exact card by its name, set code and number, without a rarity mark such as AR or SAR, for example “ピカチュウ SV2a 173/165” or “Charizard ex SV2a 201/165”. I’ll find it, then Compare buying options shows seller asks and, where available, recent sold prices.'
    :r?.next_step?.prompt;
  const comparisonNeedsRefresh=action?.type==='preferences'&&!!r?.discovery?.comparison;
  // Nothing was found and the catalog asks for scope in its own words (conversationText.cjs emptyResult). Say so in
  // the shopper's words and how to search; the next message starts a new search.
  const searched=Array.from(String(shown??(action?.type==='ask'?action.question:action?.text)??'').trim()).slice(0,80).join('');
  const notFound=!unprovenSuffix&&!marketQuestion&&emptyResult(r)&&['ask','reply'].includes(action?.type)&&searched
    ?'I couldn’t find “'+searched+'” in Pot’s catalog. '+NOT_FOUND_HINT:null;
  if(!r)text=workspace.next_step?.prompt||'No catalog result was confirmed. Restate your card request to continue.';
  else if(notFound)text=notFound;
  else if(r.status==='catalog_target_selected')text='You’ve set '+r.selected_catalog_target.name+' as your current catalog target. Physical copy, price and availability remain unverified.';
  // The catalog could not use the reply and returns the earlier results unchanged. Say that, name the text, and say
  // how to look up a different card; the bare prompt beside the same cards read as the message being ignored.
  else if(r?.status==='followup_clarification_needed')text=action?.type==='reply'&&typeof action.text==='string'
    // The hint uses the explicit "New question:" form because it restarts from every state, including one where a
    // filter is in force and a bare card identity is deliberately kept as a reply.
    ?['I couldn’t use “'+Array.from(shown??action.text).slice(0,80).join('')+'” to narrow the current results, so they are unchanged.',prompt,
      NEW_CARD_HINT].filter(Boolean).join(' ')
    :prompt;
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
    workspaceVersion:workspace.version,catalogRevision:r?.catalog_revision||null,cards:askedFirst(copy(r?.candidate_cards||[]),shown??(action?.type==='ask'?action.question:action?.text),request),
    reasons:Object.fromEntries((r?.candidate_cards||[]).map(c=>[c.card_id,recommendationReasons(r,c.card_id)])),
    comparison:copy(r?.discovery?.comparison||null),comparisonNeedsRefresh,coverage:copy(r?.discovery?.coverage||null),
    blockers:copy(r?.card_selection_blockers||{}),selectionAllowed:r?.selection_allowed===true};
}
const NOT_FOUND_HINT='Search with the card’s name and the number printed at the bottom of the card, for example “Charizard ex 349/190” or “ピカチュウ 173/165”. Add the set if you know it. Your next message starts a new search.';
const NEW_CARD_HINT='To look up a different card, type “New question:” followed by its name, set code and number (for example “New question: Pikachu SV2a 025/165”), or start a new chat.';
// The shopper's latest catalog question: not a commerce event, and not a turn the page answered itself (localTurn.cjs).
function lastShopperQuestion(messages){return messages.findLast(message=>message.role==='user'&&!message.commerce&&!message.local);}
function previousCatalogAnswer(messages){
  return messages.findLast(message=>message.role==='assistant'&&message.status==='accepted'&&!message.commerce&&!message.local);
}
// Discovery can decline a whole-species refinement and return its earlier page.
// Keep that source result intact for the catalog journey. Narrow only the
// shopper's presentation to titles which identify a different species.
function applyDeclinedSpecies(current,excluded){
  const r=current?.result;
  if(!r||!excluded.length)return false;
  const allowed=card=>{
    const species=titleSpecies(card?.name);
    return species&&!excluded.includes(species);
  };
  const cards=r.candidate_cards.filter(allowed);
  const comparison=r.discovery?.comparison;
  const hideComparison=comparison&&['left','right'].some(side=>{
    const records=comparisonRecords(comparison,side);
    return !records.length||records.some(card=>!allowed(card));
  });
  const hideTarget=r.selected_catalog_target&&!allowed(r.selected_catalog_target);
  const discoveryCards=r.discovery?.cards?.filter(allowed);
  if(cards.length===r.candidate_cards.length&&!hideComparison&&!hideTarget&&
     discoveryCards?.length===r.discovery?.cards?.length)return false;
  const ids=new Set(cards.map(card=>card.card_id));
  r.candidate_cards=cards;
  r.card_selection_blockers=Object.fromEntries(Object.entries(r.card_selection_blockers||{}).filter(([id])=>ids.has(id)));
  r.selection_allowed=r.selection_allowed&&cards.some(card=>!r.card_selection_blockers[card.card_id]?.length);
  if(r.discovery){
    if(discoveryCards)r.discovery.cards=discoveryCards;
    r.discovery.coverage=null;
    if(hideComparison)r.discovery.comparison=null;
  }
  if(r.inventory)r.inventory.missing_catalog_records=cards;
  if(hideTarget){
    r.selected_catalog_target=null;r.target_intent=null;
    current.saved_decision=null;current.needs_reconfirmation=true;
  }
  if(!cards.length&&!r.selected_catalog_target&&!r.discovery?.comparison){
    r.status='followup_clarification_needed';
    r.next_step={field:'scope_or_new_question',prompt:NEW_CARD_HINT};
    current.next_step=r.next_step;
  }
  return true;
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

const TIDY_WAIT_MS=500;
function createConversationService({workspace,authenticate,store,now=Date.now,retentionMs=86400000,localFixtureGuard=false,admitPresentation}) {
  const locks=new Map();
  const putCatalogChat=(user,doc)=>typeof store.putCatalogChat==='function'?store.putCatalogChat(user,doc.id,doc):store.put(user,'chats',doc.id,doc);
  const putCommerceChat=(user,doc,sources=[])=>typeof store.putCommerceChat==='function'?store.putCommerceChat(user,doc.id,doc,{sources,trusted:true}):store.put(user,'chats',doc.id,doc);

  async function navigation(user){
    if(store.listChatNavigation)return store.listChatNavigation(user);
    return (await store.list(user,'chats')).map(doc=>chatSummary(doc,doc.id));
  }
  async function owner(context){let principal;try{principal=await authenticate(context);}catch{fail('collector_caller_denied');}if(!principal||typeof principal.id!=='string'||!principal.id.trim()||principal.id.length>200)fail('collector_caller_denied');return createHash('sha256').update(principal.id).digest('hex');}
  async function read(user,id,admit=true){if(!uuid(id))fail('chat_not_found');const doc=await store.get(user,'chats',id);if(!doc||doc.expiresAt<=now())fail('chat_not_found');if(admit)await family.admitStoredPresentation(doc,admitPresentation);return doc;}
  function lock(user,id,cancellable=false){if(locks.has(user))fail('logical_turn_in_progress');let finish;const settled=new Promise(r=>{finish=r;});const value={id,cancellable,controller:new AbortController(),finish,settled};locks.set(user,value);return value;}
  function release(user,value){if(locks.get(user)===value)locks.delete(user);value.finish();}
  function view(doc,current,busy=false){
    current=copy(current);
    if(current&&(busy||doc.pending)){current.result=null;current.saved_decision=null;current.needs_reconfirmation=true;}
    else if(current&&doc.requiresReconfirmation){current.saved_decision=null;current.needs_reconfirmation=true;}
    applyDeclinedSpecies(current,previousCatalogAnswer(doc.messages)?.declinedSpecies||[]);
    const researchResume=!busy?commerceHistory.resumeContext(doc):null;
    return {...(researchResume?{research_resume:researchResume}:{}),shopper_request:copy(chatShopperRequest(doc)),...(lookupsRead(doc).length?{lookups_read:lookupsRead(doc).slice(-20)}:{}),id:doc.id,version:doc.version,title:doc.title,createdAt:doc.createdAt,updatedAt:doc.updatedAt,expiresAt:doc.expiresAt,
      messages:commerceHistory.publicMessages(copy(doc.messages)).map(({lookups,...message})=>message),busy,workspace:current,requiresRestart:!busy&&!current?.result&&!!doc.workspaceId,
      target:!busy&&!doc.pending&&!doc.requiresReconfirmation?copy(current?.saved_decision||null):null};
  }
  async function storedChat(user,id){try{const doc=await store.get(user,'chats',id);return doc&&doc.id===id?doc:null;}catch{return null;}}
  function retirable(doc){
    if(!doc||doc.pending||doc.commercePending)return false;
    // Only a chosen offer has an end. A finished price check has none, and was taken for a choice still open: a list full
    // of them made no room, ever (review of pot#147).
    const until=doc.commerceAnchor?.expiresAt;return !(Number.isFinite(until)&&until>now());
  }
  // Removes a chat and its workspace, as delete does, so neither list fills with records nobody can open. An expired
  // workspace is left to the next one started (privateCollector start): refusing here kept every new chat from being made.
  async function dropChat(context,user,doc){
    if(doc.workspaceId){try{await workspace.delete(context,doc.workspaceId);}catch(error){if(!['workspace_not_found','workspace_expired'].includes(error?.code))throw error;}}
    await store.delete(user,'chats',doc.id);
  }
  // Room for one more chat of this shopper. Expired chats go a few at a time: each costs several storage steps, and a
  // seller check that makes its chat has about five seconds to be saved (review 2026-12-24).
  async function makeRoom(context,user,expiredAtOnce=3){
      const records=await navigation(user),expired=[],kept=[];let count=records.length;
      for(const r of records)if(!r.unavailable)(r.expiresAt<=now()?expired:kept).push(r);
      for(const [i,r] of expired.entries()){if(i>=expiredAtOnce&&count<50)break;await dropChat(context,user,await storedChat(user,r.id)||{id:r.id});count--;}
      // A full list makes room instead of refusing: an empty chat goes first, then the one used least recently. A chat
      // with a turn, a check or a live offer selection in progress is never dropped; orders are kept apart from chats.
      const order=kept.sort((a,b)=>(a.hasMessages?1:0)-(b.hasMessages?1:0)||a.updatedAt-b.updatedAt);
      for(const r of order){if(count<50)break;const doc=await storedChat(user,r.id);if(!retirable(doc))continue;await dropChat(context,user,doc);count--;}
      if(count>=50)fail('workspace_retention_limit');
  }
  const emptyChat=id=>{const time=now();return {id,version:0,title:'New chat',createdAt:time,updatedAt:time,expiresAt:time+retentionMs,messages:[],workspaceId:null,pending:null,requiresReconfirmation:true};};
  async function create(context){
    const user=await owner(context),held=lock(user,null);
    try{await makeRoom(context,user);const doc=emptyChat(randomUUID());await putCatalogChat(user,doc);return view(await read(user,doc.id),null);}
    finally{release(user,held);}
  }
  // The first question, note or seller check of a chat makes the chat itself, under the id the page chose and in the same
  // turn of the shopper's saved state. Made on its own first, it cost 2.6 to 5 seconds before any work began (live
  // 2026-12-24). The empty chat is still the first thing written: the eBay deletion guard signs a chat as free of eBay
  // data only from there (ebayStateProvenance newRecord), and refuses one that starts any other way.
  const newChat=payload=>Object.hasOwn(payload||{},'create');
  // lookups: earlier questions the page answered itself from the catalog search, each with an id. What they asked for
  // (grade, price limit, language, printing) is read into the chat's request by whatever save comes next, in the order
  // asked. Sent on their own, they kept the next step waiting (reviews of pot#147). The chat keeps the ids it has read, so
  // a question sent again after a lost reply or Stop is never read over what was said since. They are kept on the message
  // of the turn that read them: the guard knows no other field of a chat.
  const saidBefore=payload=>Object.hasOwn(payload||{},'lookups');
  const extras=payload=>[...(newChat(payload)?['create']:[]),...(saidBefore(payload)?['lookups']:[])];
  const validExtras=payload=>(!newChat(payload)||payload.create===true&&payload.version===0&&uuid(payload.id))&&
    (!saidBefore(payload)||Array.isArray(payload.lookups)&&payload.lookups.length>0&&payload.lookups.length<=10&&
      payload.lookups.every(said=>exact(said,['id','text'])&&uuid(said.id)&&typeof said.text==='string'&&!!said.text.trim()&&said.text.length<=2000));
  const lookupsRead=doc=>doc.messages.flatMap(m=>Array.isArray(m.lookups)?m.lookups:[]);
  function hearLookups(doc,payload,prefs){
    const read=lookupsRead(doc),fresh=saidBefore(payload)?payload.lookups.filter(said=>!read.includes(said.id)):[];
    if(!fresh.length)return {doc,mark:{}};
    let request=chatShopperRequest(doc);
    for(const said of fresh)request=localTurn.record('lookup',said.text.trim(),undefined,{request,savedGrade:savedPsaGrade(prefs)}).request;
    if(!validShopperRequest(request))fail('invalid_chat_request');
    return {doc:{...doc,shopperRequest:request},mark:{lookups:fresh.map(said=>said.id)}};
  }
  // The caller writes a new chat, empty, before anything else of it.
  // Reading every chat to make room took 0.5 to 0.8 s before any work began (live 2026-12-24). With fewer than 50 names
  // there is room already, and only expired chats are left to drop. The caller lets `tidy` do that beside its own work,
  // once it uses no workspace, and ends it (what it returns) when that work is done: nothing may be written once the
  // turn is over. A removal is waited for, a slow read only TIDY_WAIT_MS: a turn that runs out of time after its work is
  // saved is withdrawn, with the shopper's saved listings (review of pot#149). What is left goes with the next new chat.
  async function openChat(context,user,payload,admit=true,expiredAtOnce=3){
    if(!newChat(payload))return {doc:await read(user,payload.id,admit),tidy:()=>undefined};
    // Sent twice, or an id already in use: the chat there stays as it is.
    if(await store.get(user,'chats',payload.id))fail('chat_version_conflict');
    if(typeof store.count!=='function'||await store.count(user,'chats')>=50){await makeRoom(context,user,expiredAtOnce);return {doc:emptyChat(payload.id),tidy:()=>undefined};}
    const listed=navigation(user).catch(()=>[]);
    return {doc:emptyChat(payload.id),tidy:()=>{
      let over=false,removing;
      const clearing=(async()=>{
        for(const old of (await listed).filter(r=>!r.unavailable&&r.expiresAt<=now()).slice(0,expiredAtOnce)){
          const doc=over?null:await storedChat(user,old.id);if(over)return;
          await (removing=dropChat(context,user,doc||{id:old.id}));
        }
      })().catch(()=>{/* left for the next new chat */});
      return async()=>{
        let timer;await Promise.race([clearing,new Promise(resolve=>{timer=setTimeout(resolve,TIDY_WAIT_MS);})]);
        clearTimeout(timer);over=true;await removing?.catch(()=>{});
      };
    }};
  }
  // Kept in the chat with its answer, and read into the shopper request like any other message. A lookup (the page's own
  // catalog search, whose choices are not kept) is read in and adds no message.
  async function note(context,payload){
    const a=payload?.action,kind=a?.kind,answered=kind!=='lookup';
    if(!exact(payload,['id','version','action',...extras(payload)])||!validExtras(payload)||!Number.isInteger(payload.version)||!localTurn.KINDS.includes(kind)||
      !exact(a,['type','kind','text',...(answered?['answer']:[])]))fail('invalid_chat_request');
    if(typeof a.text!=='string'||!a.text.trim()||a.text.length>2000)fail('invalid_chat_request');
    if(answered&&(typeof a.answer!=='string'||!a.answer||a.answer.length>4000))fail('invalid_chat_request');
    const user=await owner(context),held=lock(user,payload.id);let tidying;
    try{
      let {doc,tidy}=await openChat(context,user,payload);tidying=tidy();if(doc.pending||doc.commercePending)fail('logical_turn_in_progress');if(doc.version!==payload.version)fail('chat_version_conflict');
      const current=doc.workspaceId?await workspace.get(context,doc.workspaceId):null,prefs=current?.result?.preferences;
      const text=a.text.trim(),time=now(),messageId=answered?randomUUID():null;
      const savedGrade=savedPsaGrade(prefs),empty=doc;
      const added=localTurn.turnMessages(kind,text,a.answer,{messages:doc.messages,ids:[messageId,randomUUID()],time});
      // Read only where a message can keep which were read; else the page sends them with the next save.
      const heard=added.length||doc.messages.length?hearLookups(doc,payload,prefs):{doc,mark:{}};doc=heard.doc;
      const recorded=localTurn.record(kind,text,a.answer,{messages:doc.messages,request:chatShopperRequest(doc),savedGrade,messageId});
      if(!recorded||!validShopperRequest(recorded.request))fail('invalid_chat_request');
      const messages=[...doc.messages,...added],at=added.length?doc.messages.length:messages.length-1;
      if(heard.mark.lookups)messages[at]={...messages[at],lookups:[...(messages[at].lookups||[]),...heard.mark.lookups]};
      doc={...doc,version:doc.version+1,updatedAt:time,title:doc.messages.length||!added.length?doc.title:text.slice(0,100),shopperRequest:recorded.request,messages};
      if(newChat(payload))await putCatalogChat(user,empty);
      await putCatalogChat(user,doc);return view(await read(user,doc.id),current);
    }finally{await tidying?.();release(user,held);}
  }
  async function operate(context,payload,{signal}={},textMode=false){
    const user=await owner(context);
    const gradeKept=textMode&&Object.hasOwn(payload||{},'grade_kept');
    if(!exact(payload,textMode?['id','version','text',...(gradeKept?['grade_kept']:[]),...extras(payload)]:['id','version','action',...(saidBefore(payload)?['lookups']:[])])||!validExtras(payload)||!Number.isInteger(payload.version))fail('invalid_chat_request');
    if(textMode&&(typeof payload.text!=='string'||!payload.text.trim()||payload.text.length>2000))fail('invalid_chat_request');
    // The phone chat keeps a typed PSA grade for its seller-listing check and asks the catalog without it (the catalog
    // stops at a grade it cannot verify). The chat records the shopper's own words; only the catalog request drops the
    // grade, and only where taking it out keeps the meaning (checked here again, not taken from the page).
    if(gradeKept&&(payload.grade_kept!==true||!keptGrade(payload.text)||!withoutPsaGrade(payload.text)))fail('invalid_chat_request');
    const named=textMode?catalogWording(payload.text.trim(),gradeKept):null;
    const catalogText=named?.text;
    const translatedNotice=named?.names.length?namesNotice(named.names):'';
    if(!textMode&&(!payload.action||!['ask','reply','select','compare','choose_comparison','preferences','refine','page','feedback','clear_target','inventory','resolve_owned'].includes(payload.action.type)))fail('invalid_chat_request');
    if(!textMode&&payload.action.type==='reply'&&(typeof payload.action.text!=='string'||!payload.action.text.trim()||payload.action.text.length>2000))fail('invalid_chat_request');
    if(!textMode&&payload.action.type==='ask'&&(typeof payload.action.question!=='string'||!payload.action.question.trim()||payload.action.question.length>2000))fail('invalid_chat_request');
    const held=lock(user,payload.id,true),abort=()=>held.controller.abort();signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
    let doc,current,notice='',empty=null,made=false,tidy,tidying;
    try {
      ({doc,tidy}=await openChat(context,user,payload));if(newChat(payload))empty=doc;if(doc.commercePending)fail('logical_turn_in_progress');if(doc.version!==payload.version)fail('chat_version_conflict');
      current=doc.workspaceId?await workspace.get(context,doc.workspaceId):null;
      const interpreted=textMode?conversationText(catalogText,current?.result,(previous=>previous?.catalogText??previous?.text)(lastShopperQuestion(doc.messages))):null;
      const action=interpreted?interpreted.action:copy(payload.action);notice=[translatedNotice,interpreted?.notice].filter(Boolean).join('\n\n');
      if(action.type==='reply'&&action.text.length>200)fail('chat_reply_too_long');
      const text=textMode?payload.text.trim():actionText(action);
      const excluded=action.type==='ask'?[]:[...(previousCatalogAnswer(doc.messages)?.declinedSpecies||[])];
      if(excluded.length&&action.type==='select'){
        const card=current?.result?.candidate_cards?.find(card=>card.card_id===action.card_id);
        const species=titleSpecies(card?.name);
        if(!species||excluded.includes(species))fail('catalog_rejected_action');
      }
      const time=now(),messageId=randomUUID(),prefs=current?.result?.preferences,heard=hearLookups(doc,payload,prefs);doc=heard.doc;
      // The shopper's grade and price limit, read once from their own words and kept with the chat (shopperRequest.cjs).
      const typedWords=textMode||action.type==='ask'||action.type==='reply';
      const shopperRequest=typedWords?foldShopperRequest(chatShopperRequest(doc),text,{messageId,savedGrade:savedPsaGrade(prefs),fresh:action.type==='ask'}):
        chatShopperRequest(doc);
      doc={...doc,version:doc.version+1,updatedAt:time,title:doc.messages.length?doc.title:text.slice(0,100),requiresReconfirmation:true,pending:true,pendingTextNotice:notice||null,commerceAnchor:null,researchResume:null,shopperRequest,
        // A message asked differently (grade kept, Chinese names) also records what the catalog was asked, for the next
        // turn's reading of this one.
        messages:[...doc.messages,{id:messageId,role:'user',status:'submitted',text,...heard.mark,...(textMode&&catalogText!==text?{catalogText}:{}),
          ...(textMode?{language:messageLanguage(text,chatLanguage(doc.messages))}:{}),createdAt:time}]};
      // The pending marker survives a process interruption and never confers target authority. A chat this turn makes is
      // written empty instead (openChat): a second write of it now would add a second to the wait. Interrupted then, it
      // holds no trace of the question, and the page asks the shopper to send it again.
      await putCatalogChat(user,empty||doc);made=true;
      if(held.controller.signal.aborted)fail('catalog_cancelled');
      if(!current){current=await workspace.start(context,{question:action.question,limit:CARD_LIMIT},{signal:held.controller.signal});doc.workspaceId=current.id;}
      else current=await workspace.advance(context,{id:current.id,version:current.version,action},{signal:held.controller.signal});
      if(action.type==='select')current=await workspace.save(context,{id:current.id,version:current.version},{signal:held.controller.signal});
      current=await workspace.get(context,current.id);tidying=tidy();
      if(held.controller.signal.aborted)fail('catalog_cancelled');
      if(interpreted?.speciesExclusion&&current.result?.status==='followup_clarification_needed'&&!excluded.includes(interpreted.speciesExclusion)){
        excluded.push(interpreted.speciesExclusion);
      }
      const displayed=excluded.length?copy(current):current;
      const narrowed=applyDeclinedSpecies(displayed,excluded);
      const reply=assistantReply(displayed,action,now(),textMode?text:undefined,shopperRequest);
      if(excluded.length)reply.declinedSpecies=excluded;
      if(narrowed&&!reply.cards.length&&!reply.comparison&&displayed.result.status==='followup_clarification_needed'){
        reply.text=action.type==='preferences'?'I’ve updated your preferences. Your saved cards stay in place. '+NEW_CARD_HINT:NEW_CARD_HINT;
      }
      if(notice)reply.text=notice+'\n\n'+reply.text;
      // Pot's own sentences in the shopper's language (replyLanguage.cjs); anything else stays as written.
      reply.text=localize(reply.text,chatLanguage(doc.messages));
      doc={...doc,version:doc.version+1,updatedAt:now(),pending:null,pendingTextNotice:null,requiresReconfirmation:action.type!=='select'||current.needs_reconfirmation,
        // Saved preferences, once applied, replace the grade and limit typed before them, as the open chat does.
        ...(action.type==='preferences'?{shopperRequest:afterPreferences(chatShopperRequest(doc))}:{}),
        messages:[...doc.messages,reply]};
      await putCatalogChat(user,doc);return view(await read(user,doc.id),current);
    } catch(error) {
      if(doc?.pending&&(!empty||made)){
        doc={...doc,version:doc.version+1,updatedAt:now(),pending:null,pendingTextNotice:null,requiresReconfirmation:true,
          messages:[...doc.messages,{id:randomUUID(),role:'assistant',status:'failed',text:localize((notice?notice+'\n\n':'')+(FAILURE_TEXT[error.code]||'This turn could not finish. Your saved cards remain available. Review the current conversation before setting a target.'),chatLanguage(doc.messages)),createdAt:now(),cards:[],reasons:{},comparison:null}]};
        await putCatalogChat(user,doc);
      }
      throw error;
    }finally{signal?.removeEventListener('abort',abort);await tidying?.();release(user,held);}
  }
  async function get(context,id){
    const user=await owner(context);
    if(locks.has(user)){const doc=await read(user,id),current=doc.workspaceId?await workspace.get(context,doc.workspaceId):null;return view(doc,current,true);}
    const held=lock(user,id);
    try{
      let doc=await read(user,id);const recovered=commerceHistory.expire(doc,now());if(recovered!==doc){await putCommerceChat(user,recovered);doc=recovered;}
      if(doc.pending){doc={...doc,version:doc.version+1,pending:null,pendingTextNotice:null,requiresReconfirmation:true,messages:[...doc.messages,{id:randomUUID(),role:'assistant',status:'failed',text:localize((doc.pendingTextNotice?doc.pendingTextNotice+'\n\n':'')+FAILURE_TEXT.catalog_cancelled,chatLanguage(doc.messages)),createdAt:now(),cards:[],reasons:{},comparison:null}]};await putCatalogChat(user,doc);doc=await read(user,id);}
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
      await (typeof store.putCatalog==='function'?store.putCatalog(user,'bookmarks',record.id,record):store.put(user,'bookmarks',record.id,record));return await readBookmark(context,record.id);
    }finally{release(user,held);}
  }
  async function readBookmark(context,id,admit=true){const user=await owner(context);if(!uuid(id))fail('bookmark_not_found');const record=await store.get(user,'bookmarks',id);if(!record||record.expiresAt<=now())fail('bookmark_not_found');if(admit)await family.admitStoredPresentation(record,admitPresentation);return record;}
  return {
    // onAccepted: called once the chat has accepted the check, before it is saved, so the provider work can start then.
    async beginCommerce(context,payload,{onAccepted}={}){
      if(!exact(payload,['id','version','request_id','operation','request',...extras(payload)])||!validExtras(payload)||extras(payload).length&&payload.operation!=='research')fail('invalid_commerce_request');
      const user=await owner(context),held=lock(user,payload.id);let tidying;
      try{
        // A check has about five seconds to be saved: one expired chat at a time makes room.
        const {doc:empty,tidy}=await openChat(context,user,payload,false,1);let heard={doc:empty,mark:{}};
        if(saidBefore(payload)){
          // The saved grade counts only where the chat has none of its own. Read without the catalog's check of the
          // workspace's cards: that can take longer than a check has to be saved.
          const saved=empty.workspaceId&&chatShopperRequest(empty).grade===null?await workspace.preferences(context,empty.workspaceId).catch(()=>null):null;
          heard=hearLookups(empty,payload,saved);
        }
        let next=commerceHistory.begin(heard.doc,payload,now());const event=next.commercePending.id;
        next={...next,messages:next.messages.map(m=>m.id===event?{...m,...heard.mark}:m)};
        const reservation={event_id:event,version:next.version,started_at:next.messages.find(m=>m.id===event).createdAt};
        onAccepted?.(reservation);tidying=tidy();
        if(newChat(payload))await putCatalogChat(user,empty);
        await putCommerceChat(user,next,commerceHistory.requestOriginSources(payload.operation,payload.request));return reservation;
      }finally{await tidying?.();release(user,held);}
    },
    async checkOrderBudget(context,{id,review}){
      const user=await owner(context),doc=await read(user,id,false);
      const current=doc.workspaceId?await workspace.get(context,doc.workspaceId):null;
      assertBudget(doc,current,review);
    },
    async finishCommerce(context,payload){
      if(!payload||!exact(payload,['id','event_id','operation','request',...(Object.hasOwn(payload,'error')?['error']:['response']),...(payload.budgetBinding?['budgetBinding']:[])]))fail('invalid_commerce_request');
      const user=await owner(context),held=lock(user,payload.id);
      try{
        const doc=await read(user,payload.id,false);
        let next,accepted=true,sources=[];
        try{
          next=commerceHistory.finish(doc,payload,now());
          if(!Object.hasOwn(payload,'error'))sources=commerceHistory.responseOriginSources(payload.operation,payload.request,payload.response);
        }catch(error){
          if(error.code!=='commerce_reservation_expired')throw error;
          next=commerceHistory.expire(doc,now());
          accepted=false;
        }
        if(accepted && payload.budgetBinding){
          const entry=next.messages.find(message=>message.id===payload.event_id && message.status==="accepted" && message.commerce?.status==="quote_ready_for_review");
          if(!entry || payload.operation!=="handoff")fail("invalid_commerce_response");
          entry.commerceInternal={...entry.commerceInternal,orderBudget:payload.budgetBinding};
        }
        await putCommerceChat(user,next,sources);
        return {event_id:payload.event_id,version:next.version,accepted};
      }finally{release(user,held);}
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
    // A turn the page answers from what it already shows (localTurn.cjs) comes as the action {type:'note'}: the sign-in
    // entry routes chat-action already, so no new path is needed there.
    async action(context,payload,options){return payload?.action?.type==='note'?note(context,payload):operate(context,payload,options,false);},
    async get(context,payload){if(!exact(payload,['id']))fail('invalid_chat_request');return get(context,payload.id);},
    async list(context,payload){if(!exact(payload,[]))fail('invalid_chat_request');const user=await owner(context);return (await navigation(user)).filter(d=>d.unavailable||(d.expiresAt>now()&&d.hasMessages)).sort((a,b)=>b.updatedAt-a.updatedAt).map(d=>({id:d.id,title:d.title,updatedAt:d.updatedAt,expiresAt:d.expiresAt,...(d.unavailable?{unavailable:true}:{})}));},
    async cancel(context,payload){
      if(!exact(payload,['id']))fail('invalid_chat_request');const user=await owner(context),active=locks.get(user);
      if(active){await read(user,payload.id,false);if(active.id===payload.id&&active.cancellable){active.controller.abort();return {cancellation_requested:true};}return {cancellation_requested:false};}
      const held=lock(user,payload.id);
      try{const doc=await read(user,payload.id,false);if(doc.commercePending){await putCommerceChat(user,commerceHistory.cancel(doc,now()));return {cancellation_requested:true};}return {cancellation_requested:false};}finally{release(user,held);}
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
module.exports={createConversationFileStore,createConversationService,lastShopperQuestion};
