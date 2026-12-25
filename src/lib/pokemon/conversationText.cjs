'use strict';
const {catalogChatRequest,hardQualifier,copyScope,CATALOG_COMMAND}=require('./catalogChatRequest.cjs');
const {catalogNames}=require('./chineseNames.cjs');
const {refines,openSets,withoutGradeOrPrice}=require('./cardWords.cjs');

// This is a bounded chat interpretation, not a catalog alias or fuzzy matcher.
// Never rewrite identifiers/links, and retain the original text in the message.
function normalize(text,maximum) {
  if (/https?:\/\/|www\.|\b(?:ja|en):/i.test(text)) return {text,notice:''};
  let original='';
  const normalized=text.replace(/(?<![\p{L}\p{N}_])pikacu(?![\p{L}\p{N}_])/giu,value=>{original||=value;return 'Pikachu';});
  if(normalized.length>maximum)return {text,notice:''};
  return {text:normalized,notice:original?`I interpreted “${original}” as “Pikachu” for this catalog query. Your original message is kept above.`:''};
}

// Wording in a first question that states a printing, a price or an exclusion the catalog request grammar does not
// model. A bare card identity typed after such a question stays a reply rather than a restart. The list is narrow on
// purpose: ordinary words such as "first", "only", "under" or "mint" appear in names and chat and must not strand a
// collector on the first list. Prices need a number or a currency sign beside them.
const RESTART_GUARD=/\b(?:1st|first\s+edition|edition|unlimited|shadowless|sealed|promo|non[\s-]?holo|excluding|korean|chinese|german|french|italian|spanish|portuguese|indonesian|thai)\b|\b(?:under|below|over|above|less\s+than|more\s+than)\s*[$¥€£]?\s*\d|[$¥€£]|限定|未開封/iu;

function standaloneCardGoal(text) {
  // Physical-copy claims, choices and partial coordinate/variant replies stay
  // in the catalog's existing evidence and clarification handling.
  if (/[:]|\b(?:psa|bgs|cgc|grade[ds]?|grading|certificates?|authentic\w*|verify|verified|prices?|offers?|sellers?|buy|purchase|sell|shipping|payment|checkout|budget|holo\w*|reverse|foil|normal|master\s*ball|pok[eé]\s*ball|yes|confirm|select|choose|compare|instead|and|or|not|no|never|avoid|stop|without|except|exclude\w*|[a-z]+n['‘’ʼ]t|dont|cannot|do not|same|more|another|other|these|those|this|that)\b/i.test(text)) return false;
  const query=text.trim().replace(/[.!?。！]+$/u,'').replace(/^(?:please\s+)?(?:recommend|find|show(?:\s+me)?|search(?:\s+for)?)\s+/i,'');
  // A complete catalog coordinate request is a new question, never a saved
  // physical-copy choice. The backend still resolves every name and coordinate.
  if (/^(?:(?:Japanese|English)\s+)?[\p{L}\p{M}][\p{L}\p{M} '’.-]{0,79}\s+[a-z0-9.\-]{1,32}\s+\d{1,3}\/[a-z0-9\-]{1,32}$/iu.test(query)) return true;
  if (/\d|\//.test(query)) return false;
  const match=/^(?:(?:Japanese|English)\s+)?([\p{L}\p{M}][\p{L}\p{M} '’.-]{0,79})\s+cards?$/iu.exec(query);
  if (!match) return false;
  const subject=match[1].trim();
  return !/^(?:(?:japanese|english|pokemon|pokémon|some|any|all|a|the|nice|good|new)\s*)+$/i.test(subject);
}

// A Pokémon name typed alone, or null: an optional "Japanese" or "English", one species name from the reviewed name
// lists Pot already ships (English and Japanese), and an optional card-type suffix. Anything else (a chat word,
// another language, a rarity, a marketplace, a negation in any script) is not in those lists and stays a reply.
const {ja: JA_NAMES, dex: DEX_NAMES} = require('./pokeinvestNames.cjs');
const nameKey = value => value.normalize('NFKC').toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ').trim();
// A catalog title can identify a single named species for presentation. Compound,
// unknown or qualified titles stay ambiguous when the catalog declined an exclusion.
const speciesByName=new Map(Object.values(DEX_NAMES).map(name=>[nameKey(name),name]));
for(const [alias,name] of Object.entries(JA_NAMES))speciesByName.set(nameKey(alias),name);
function titleSpecies(title){
  if(typeof title!=='string')return null;
  const key=nameKey(title);
  return speciesByName.get(key)||speciesByName.get(key.replace(/\s*(?:vmax|vstar|ex|gx|v)$/iu,'').trimEnd())||null;
}

function bareSubject(value){
  if(typeof value!=='string')return null;
  const text=value.normalize('NFKC').trim().replace(/^["“'‘「]+|["”'’」]+$/gu,'').replace(/[.,!?…。、！？]+$/u,'').trim();
  if(!text||text.length>60||/\d/u.test(text))return null;
  const match=/^(?:(Japanese|English)\s+)?(.+?)(?:\s*(?<![a-z])(ex|gx|v|vmax|vstar))?$/iu.exec(text);
  if(!match||!speciesByName.has(nameKey(match[2])))return null;
  return text;
}

// The catalog has a whole-species exclusion operation. Recognize only a complete
// exclusion here: a qualifier, a coordinate or another subject needs its own scope.
function excludedSpecies(value) {
  const text = value.trim().replace(/[.!?。！？]+$/u, '').trim();
  const before = /^(?:anything (?:except|but)|everything except|exclude|except|avoid|no)\s+(.+?)(?:\s+cards?)?$/iu.exec(text)
    || /^(?:我)?(?:不要|不想要|唔要|唔想要|排除)\s*(.+?)(?:\s*(?:的|嘅)?卡(?:牌)?)?$/u.exec(text);
  const after = /^(.+?)\s*(?:じゃない|ではない|以外の)カード$/u.exec(text);
  const name = (before?.[1] || after?.[1] || '').trim();
  if (!name) return null;
  if (speciesByName.has(nameKey(name))) return name;
  // An everyday Chinese word can be unambiguous as the entire species argument.
  const translated = catalogNames(name).text;
  return speciesByName.has(nameKey(translated)) ? translated : null;
}

function missingSubject(result) {
  return result?.discovery?.task==='need_character_or_coordinates'
    && Array.isArray(result.candidate_cards)&&result.candidate_cards.length===0
    && !result.inventory&&Array.isArray(result.selection_blockers)
    && result.selection_blockers.every(value=>value==='supported_catalog_scope_needed')
    && (!result.next_step?.required_evidence||(Array.isArray(result.next_step.required_evidence)
      && result.next_step.required_evidence.every(value=>value==='explicit_character_artist_or_release_scope')))
    && ['evidence_or_scope_needed','no_candidates','followup_clarification_needed'].includes(result.status)
    && ['collection_evidence','collection_scope','scope_or_new_question'].includes(result.next_step?.field);
}

// A refinement already in force (a filter, a comparison) is scope a restart would drop.
function refinedScope(result){
  return [result?.scope_filters,result?.requested_scope,result?.discovery?.scope_filters,result?.discovery?.requested_scope]
    .some(scope=>scope!=null&&(typeof scope!=='object'||Array.isArray(scope)||Object.keys(scope).length>0))||!!result?.comparison||!!result?.discovery?.comparison;
}

// Live walkthrough (2026-12-08): "PSA 10 Charizard ex SAR from Shiny Treasure ex" found no card, and the catalog had no
// question of its own to ask, so it answered with its generic fallback (CATALOG_SCOPE_FALLBACK, collector_journey.py).
// The next message, "Charizard ex Shiny Treasure ex", went to the catalog as a reply that narrows the earlier results;
// there were none, so the chat stayed stuck. Such an answer has nothing to narrow and asks nothing a reply could
// answer: the chat says it found nothing and how to search (conversations.cjs), and the next message is a new question.
// Where the catalog asks something specific (which character, which base printing, which grade copy), the shopper's
// next message is the answer and keeps its reply handling.
const CATALOG_SCOPE_FALLBACK='Clarify the requested exclusions, referenced checklist or unresolved collection scope before choosing a target.';
// A new search keeps nothing from the earlier question. Saying so matters only when that question named a language
// (or ruled one out): the new search is not limited by it. Otherwise the note read as jargon after every follow-up
// (live walkthrough 2026-12-09).
const DROPPED_LANGUAGE_NOTE='Your earlier question named a language; this search doesn’t keep it. Add the language to the card if you need it.';
const NAMES_LANGUAGE=/\b(?:japanese|english|jp|jpn|eng)\b|日本語|日本|日版|日文|英語|英语|英版|英文/iu;
function droppedLanguageNote(goal){
  return typeof goal==='string'&&NAMES_LANGUAGE.test(goal.normalize('NFKC'))?DROPPED_LANGUAGE_NOTE:'';
}
function emptyResult(result){
  return !!result&&Array.isArray(result.candidate_cards)&&result.candidate_cards.length===0&&!result.inventory
    &&!(Array.isArray(result.discovery?.cards)&&result.discovery.cards.length>0)
    &&Array.isArray(result.selection_blockers)&&result.selection_blockers.length>0
    &&result.selection_blockers.every(value=>value==='supported_catalog_scope_needed')
    &&['evidence_or_scope_needed','no_candidates'].includes(result.status)
    &&result.next_step?.prompt===CATALOG_SCOPE_FALLBACK
    &&!['need_character_or_coordinates','market_evidence_needed'].includes(result.discovery?.task)
    &&!refinedScope(result);
}

function explicitQuestion(value) {
  const match=/^[“"'‘]?(?:new\s+(?:collection\s+)?question)(?:\s*[:：]\s*[”"'’]?\s*|[”"'’]?\s+)(.+)$/i.exec(value);
  return match?.[1].trim();
}

// Walkthrough 7 (2026-12-09): after a list of Evolving Skies Umbreon cards, "None of these is the alt art. I want the
// Umbreon VMAX 215/203" was refused ("couldn't use … to narrow"), because a card identity needs its set code, and the
// shopper had named the number the set prints (x/203). When every card shown is from one set and language and the
// number has that set's total, the set is the shown cards' one: the message becomes "English Umbreon VMAX SWSH7
// 215/203" and is asked as a new question. Only the last sentence names the card, after an optional lead-in such as
// "I want the". Earlier sentences may say what was wrong with the list, never a grade, market, printing, edition or
// language, which a new question would drop. The catalog still resolves the card; nothing is assumed to exist.
const LEAD_IN=/^(?:i\s+(?:want|need|mean|meant|am\s+looking\s+for|was\s+looking\s+for)|i['’]m\s+(?:looking\s+for|after)|(?:what|how)\s+about|show\s+me|give\s+me|find(?:\s+me)?|it['’]s|it\s+is)\s+(?:the\s+)?/iu;
function borrowedSetRequest(value,result){
  const cards=Array.isArray(result?.candidate_cards)?result.candidate_cards:[];
  if(!cards.length)return null;
  const total=card=>/^\d{1,3}\/(\d{1,3})$/u.exec(String(card?.collector_number||''))?.[1];
  const language=card=>card?.language||String(card?.card_id||'').split(':')[0];
  const [first]=cards;
  if(typeof first.set_code!=='string'||!/^[A-Za-z0-9.\-]{2,32}$/u.test(first.set_code)||!total(first)||!['en','ja'].includes(language(first))
    ||!cards.every(card=>card?.set_code===first.set_code&&total(card)===total(first)&&language(card)===language(first)))return null;
  const sentences=value.normalize('NFKC').trim().split(/(?<=[.!?。！？])\s+/u);
  const last=sentences.pop().replace(/[.!?。！？]+$/u,'').trim().replace(LEAD_IN,'');
  const earlier=sentences.join(' ');
  if(copyScope(earlier)||RESTART_GUARD.test(earlier)||/\b(?:japanese|english)\b|日本語|英語|日文|日版|英文|英版/iu.test(earlier))return null;
  const match=/^([\p{L}\p{M}][\p{L}\p{M}\p{N} '’・.\-]{0,79}?)\s+(\d{1,3})\/(\d{1,3})$/u.exec(last);
  if(!match||match[3]!==total(first))return null;
  const request=catalogChatRequest([language(first)==='ja'?'Japanese':'English',match[1].trim(),first.set_code,match[2]+'/'+match[3]].join(' '));
  return request&&!request.price&&!request.segmented?{question:request.question,set:first.set_name||first.set_code}:null;
}

// Watch on a card the page found itself: the page sends its record, in a chat that has an answer already too. Read as a
// reply it was refused, so only the first card of a chat could be saved.
const RECORD=/^Inspect catalog record (?:en|ja):\S+$/u;
function conversationText(text,result,previousUserText) {
  if(result&&typeof text==='string'&&RECORD.test(text.trim()))return {action:{type:'ask',question:text.trim()},notice:''};
  const interpreted=normalize(text,result?200:2000),value=interpreted.text;
  // A recommendation reply refines the current goal. A discovery reply keeps
  // its original text and asks for clarification if that goal cannot be refined.
  const excluded = (!result || text.length <= 200) && excludedSpecies(value);
  if (excluded) {
    const clause = 'exclude ' + excluded;
    const action = result
      ? {type:'reply', text: result.recommendation ? clause : value}
      : {type:'ask', question:'Recommend cards, ' + clause};
    return {action, notice:interpreted.notice, speciesExclusion:speciesByName.get(nameKey(excluded))};
  }
  const request=catalogChatRequest(value);
  // A price question about one complete card: find the card, then say where its prices are. Pot states no price here.
  const PRICE_NOTICE='I looked up the card in your price question. Choose its printing, then Compare buying options to see seller asks and, where available, recent sold prices. Your original message is kept above. Seller grade and certificate claims remain unverified.';
  const separationNotice=request?.price?PRICE_NOTICE:(request?.segmented?'I separated the complete card identity from comparison and safety instructions.':'I treated the complete card identity as a new catalog question.')+' Your original message is kept above. Choose the catalog printing separately; seller grade and certificate claims remain unverified.';
  // A localized language prefix is part of the printing identity. Use the parsed
  // language even when the original also fits the loose standalone-title grammar.
  const localizedCommand = /^\p{Script=Han}/u.test(value) && CATALOG_COMMAND.test(value);
  const languageAlias = request && /^(Japanese|English) /.test(request.question)
    && !/\b(?:Japanese|English)\b/iu.test(value);
  const goalText = request && (localizedCommand || languageAlias) ? request.question : value;
  if (!result) return request&&(request.segmented||!standaloneCardGoal(value))
    ?{action:{type:'ask',question:request.question},notice:[interpreted.notice,separationNotice].filter(Boolean).join('\n\n')}
    :{action:{type:'ask',question:goalText},notice:interpreted.notice};
  // Keep the existing reply length boundary, including after correction. A new
  // question never provides an implicit way around the 200-character limit.
  const bounded=text.length<=200&&value.length<=200;
  // The quotes are accepted because the hint shows the phrase in quotes and people copy it.
  const question=explicitQuestion(value);
  // "New question:" followed by any complete card identity restarts from every state, in every form the bare
  // identity is understood in: set-first, number-first, compact Japanese, a digit in the name, trailing punctuation.
  const explicitRequest=question&&text.length<=200&&value.length<=200?catalogChatRequest(question):null;
  if(explicitRequest)return {action:{type:'ask',question:explicitRequest.question},notice:[interpreted.notice,explicitRequest.price?PRICE_NOTICE:''].filter(Boolean).join('\n\n')};
  // Pot tells the shopper to type "New question:" and a card; a name alone is one too.
  if(question&&bounded&&bareSubject(question))return {action:{type:'ask',question:bareSubject(question)+' cards'},notice:interpreted.notice};
  const borrowed=bounded&&!question&&!request?borrowedSetRequest(value,result):null;
  if(borrowed)return {action:{type:'ask',question:borrowed.question},notice:[interpreted.notice,`I searched for “${borrowed.question}”, using ${borrowed.set}, the set of the cards shown. Your original message is kept above.`].filter(Boolean).join('\n\n')};
  const freshRequest=/^(?:please\s+)?(?:recommend|find|show(?:\s+me)?|search(?:\s+for)?)\s+/i.test(value);
  const restart=bounded&&((question&&standaloneCardGoal(question))||(!question&&(freshRequest||missingSubject(result))&&standaloneCardGoal(value)));
  if(restart)return {action:{type:'ask',question:question||goalText},notice:interpreted.notice};
  // Pot just asked which character to search and the shopper typed only a name ("gengar", "Japanese Gengar",
  // "ゲンガー"). As a reply the catalog cannot use it, and the shopper is told to restate everything. It is the answer
  // to that question, so ask it as "<name> cards", keeping a language the first question named. Never when the first
  // question carried other scope (grade, printing, market, negation): that stays a reply, as before. Never for chat
  // words, languages, printings, rarities, markets or negations typed alone: those are not names.
  const subject=bareSubject(value);
  // Only after a first question that named no scope beyond an optional language ("Recommend Japanese cards", or a
  // preferences or recommendation action): anything else there may be dropped by a restart, so it stays a reply.
  const goal=typeof result?.goal_question==='string'?result.goal_question.normalize('NFKC').trim():'';
  const plainGoal=/^(?:(?:please\s+)?(?:recommend|find|show(?:\s+me)?|search(?:\s+for)?)\s+)?(?:(?:some|any)\s+)?(?:(Japanese|English)\s+)?(?:pok[eé]mon\s+)?cards?[.!?]?$|^update my collection preferences\.?$|^$/iu.exec(goal);
  const goalLanguage=plainGoal?.[1]?plainGoal[1][0].toUpperCase()+plainGoal[1].slice(1).toLowerCase():'';
  const subjectLanguage=subject?(/\b(Japanese|English)\b/iu.exec(subject)?.[1]||'').toLowerCase():'';
  if(bounded&&!question&&subject&&missingSubject(result)&&plainGoal&&!refinedScope(result)&&!(goalLanguage&&subjectLanguage&&goalLanguage.toLowerCase()!==subjectLanguage)){
    const subjectGoal=(goalLanguage&&!subjectLanguage?goalLanguage+' ':'')+subject+' cards';
    if(standaloneCardGoal(subjectGoal))
      return {action:{type:'ask',question:subjectGoal},notice:[interpreted.notice,`I searched for “${subjectGoal}”. Your original message is kept above.`].filter(Boolean).join('\n\n')};
  }
  // Nothing was found, so nothing can be narrowed: the message is a new question, read as a first one is.
  if(bounded&&!question&&emptyResult(result)){
    const separated=!!request&&(request.segmented||!standaloneCardGoal(value));
    const dropped=droppedLanguageNote(result?.goal_question);
    return {action:{type:'ask',question:separated?request.question:goalText},
      notice:[interpreted.notice,separated?separationNotice:'',dropped].filter(Boolean).join('\n\n')};
  }
  if(bounded&&request){
    let question=request.question;
    const requested=CATALOG_COMMAND.test(value);
    // A bare correction may replace the polluted prose of a fully understood
    // prior question, not silently discard hard language/grade/other scope.
    // Script/native spelling alone never establishes a printing's language.
    const prior=!requested?catalogChatRequest(result.goal_question):null;
    const scopes=[result.scope_filters,result.requested_scope,result.discovery?.scope_filters,result.discovery?.requested_scope];
    const refined=scopes.some(scope=>scope!=null&&(typeof scope!=='object'||Array.isArray(scope)||Object.keys(scope).length>0))||!!result.comparison||!!result.discovery?.comparison;
    const trace=Array.isArray(result.trace)?result.trace:[];let start=0;
    for(let i=trace.length-1;i>=0;i--)if(trace[i]?.action==='ask'){start=i;break;}
    const unresolved=trace.slice(start).filter(turn=>turn?.clarification_needed===true);
    const previous=!requested?catalogChatRequest(previousUserText):null;
    // A single legacy unparsed full-identity reply can be repaired using only
    // canonical server-owned history. Unknown qualifiers and longer unresolved
    // chains cannot be reconstructed from the goal or latest message alone.
    const unresolvedSafe=!unresolved.length&&result.status!=='followup_clarification_needed'
      ||unresolved.length===1&&unresolved[0]===trace.at(-1)&&trace.at(-1)?.action==='reply'&&!!previous;
    // The original goal is not the effective scope after a later refinement.
    // Keep those turns on normal clarification instead of reconstructing and
    // accidentally dropping language, finish, edition or comparison evidence.
    // A complete card identity typed after a loose first question ("Charizard", then "Charizard ex SV03.5 199/165")
    // is a new question. Sent as a reply, the catalog cannot apply it and repeats the first list, which reads as the
    // chat ignoring the message. Nothing is lost by restarting there: no refinement has been established. Where one
    // has, where a fully understood prior question has an unresolved chain, or where the first question carried a
    // negation, grade, market or printing qualifier that a restart would drop, the turn stays a reply as before.
    // Only the first question is weighed. A later typed message that the catalog could not use established nothing,
    // so it cannot hold a restart back; one that it did use shows up as a refinement above.
    // A grade or price limit is not such a qualifier: the chat keeps both itself (shopperRequest.cjs). Held back by them,
    // "Mew ex SV2a 205/165" was refused after "Japanese Mew ex 205/165 PSA 10 under $400" (live 2026-12-24).
    const goal=typeof result.goal_question==='string'?withoutGradeOrPrice(result.goal_question.normalize('NFKC')):'';
    const looseStart=!prior&&!hardQualifier(goal)&&!RESTART_GUARD.test(goal);
    // A complete card with another number is another card: whatever narrowed the earlier list was about that list, and
    // the shopper was refused the card they named (owner's rule 2026-12-24).
    const number=text=>text.toUpperCase().replace(/\d+/gu,n=>String(Number(n)));
    const another=!number(goal).split(/[^A-Z0-9/-]+/u).includes(number(question.split(' ').at(-1)));
    if(!requested&&!another&&(refined||(prior?!unresolvedSafe:!looseStart)))return {action:{type:'reply',text:value},notice:interpreted.notice};
    const language=/^(Japanese|English)\s/u.exec(previous?.question||'')?.[1]||/^(Japanese|English)\s/u.exec(prior?.question||'')?.[1];
    if(!another&&language&&!/^(?:Japanese|English)\s/u.test(question))question=language+' '+question;
    // Nothing from a loose first question is carried, including a language it may have named. Say so.
    const dropped=!prior?droppedLanguageNote(result.goal_question):'';
    return {action:{type:'ask',question},notice:[interpreted.notice,separationNotice,dropped].filter(Boolean).join('\n\n')};
  }
  if(bounded){
    // Another Pokémon cannot narrow the cards shown: it is a new question.
    const cards=Array.isArray(result.candidate_cards)?result.candidate_cards:[],species=subject&&titleSpecies(subject.replace(/^(?:Japanese|English)\s+/iu,''));
    const spellings=species?[...speciesByName].filter(([,name])=>name===species).map(([name])=>name):[];
    if(species&&cards.length&&cards.every(card=>typeof card?.name==='string'&&!spellings.some(name=>nameKey(card.name).includes(name))))
      return {action:{type:'ask',question:subject+' cards'},
        notice:[interpreted.notice,NAMES_LANGUAGE.test(subject)?'':result.scope_filters?.language?DROPPED_LANGUAGE_NOTE:droppedLanguageNote(result.goal_question)].filter(Boolean).join('\n\n')};
    // "the Japanese ones", "the Evolving Skies one": the catalog takes the language or the set alone.
    const words=refines(value);
    if(words&&!words.number&&!words.type&&!words.finish.length){
      const sets=openSets(words.sets),alone=!sets?{ja:'Japanese',en:'English'}[words.language]:!words.language&&new Set(sets.map(set=>set.slice(3))).size===1?sets[0].slice(3):null;
      if(alone)return {action:{type:'reply',text:alone},notice:interpreted.notice};
    }
  }
  return {action:{type:'reply',text:value},notice:interpreted.notice};
}

module.exports={conversationText,explicitQuestion,titleSpecies,emptyResult,CATALOG_SCOPE_FALLBACK,DROPPED_LANGUAGE_NOTE};
