'use strict';
const {catalogChatRequest,hardQualifier}=require('./catalogChatRequest.cjs');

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

// A name typed alone, or null. At most four words, letters only (a period, apostrophe or hyphen inside a name such as
// "Mr. Mime" or "Farfetch'd" stays); trailing punctuation and wrapping quotes are dropped.
const SUBJECT_STOP=/^(?:ok|okay|sure|yeah|yep|yes|no|nope|nah|thanks?|thank|you|idk|help|cancel|skip|none|whatever|other|others|any|anything|something|else|both|all|them|more|less|again|stop|start|new|question|japanese|english|jp|ja|en|kr|cn|mint|nm|near|graded|raw|ungraded|sar|ar|sr|ur|hr|rr|rrr|sir|ir|chr|csr|ssr|ace|sec|pr|tr|listing|listings|price|prices|ebay|mercari|snkrdunk|shopify|yahoo|vintage|cheap|rare|random|hi|hello|hey|back|nevermind|never|mind|just|please|pls|maybe|later|done|nothing|none|same)$/iu;
const SUBJECT_CJK_STOP=/以外|じゃない|ではない|不要|不是|日本語|英語|日版|英版|日文|英文|はい|いいえ|うん|ううん|大丈夫|ありがとう|謝謝|谢谢|好的|是的|随便|其他|全部|不用|没有|中文|韓国語|韓國語|한국어|아니요|네|예|감사/u;
function bareSubject(value){
  if(typeof value!=='string')return null;
  const text=value.normalize('NFKC').trim().replace(/^["“'‘「]+|["”'’」]+$/gu,'').replace(/[.,!?…。、！？]+$/u,'').trim();
  if(!text||/\d|\bcards?\b/iu.test(text)||SUBJECT_CJK_STOP.test(text)||hardQualifier(text)||RESTART_GUARD.test(text))return null;
  const words=text.split(/\s+/u);
  if(words.length>4||!words.every(w=>/^[\p{L}\p{M}][\p{L}\p{M}'’.\-]*$/u.test(w)))return null;
  const rest=words.filter(w=>!/^(?:Japanese|English)$/iu.test(w));
  if(!rest.length||rest.some(w=>SUBJECT_STOP.test(w.replace(/[.'’\-]+$/u,''))))return null;
  return text;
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

function conversationText(text,result,previousUserText) {
  const interpreted=normalize(text,result?200:2000),value=interpreted.text;
  const request=catalogChatRequest(value);
  // A price question about one complete card: find the card, then say where its prices are. Pot states no price here.
  const PRICE_NOTICE='I looked up the card in your price question. Choose its printing, then Find seller listings to see seller asks and, where available, recent sold prices. Your original message is kept above. Seller grade and certificate claims remain unverified.';
  const separationNotice=request?.price?PRICE_NOTICE:(request?.segmented?'I separated the complete card identity from comparison and safety instructions.':'I treated the complete card identity as a new catalog question.')+' Your original message is kept above. Choose the catalog printing separately; seller grade and certificate claims remain unverified.';
  if (!result) return request&&(request.segmented||!standaloneCardGoal(value))
    ?{action:{type:'ask',question:request.question},notice:[interpreted.notice,separationNotice].filter(Boolean).join('\n\n')}
    :{action:{type:'ask',question:value},notice:interpreted.notice};
  // Keep the existing reply length boundary, including after correction. A new
  // question never provides an implicit way around the 200-character limit.
  const bounded=text.length<=200&&value.length<=200;
  // The quotes are accepted because the hint shows the phrase in quotes and people copy it.
  const explicit=/^[“"'‘]?(?:new\s+(?:collection\s+)?question)(?:\s*[:：]\s*[”"'’]?\s*|[”"'’]?\s+)(.+)$/i.exec(value);
  const question=explicit?.[1].trim();
  // "New question:" followed by any complete card identity restarts from every state, in every form the bare
  // identity is understood in: set-first, number-first, compact Japanese, a digit in the name, trailing punctuation.
  const explicitRequest=explicit&&text.length<=200&&value.length<=200?catalogChatRequest(question):null;
  if(explicitRequest)return {action:{type:'ask',question:explicitRequest.question},notice:[interpreted.notice,explicitRequest.price?PRICE_NOTICE:''].filter(Boolean).join('\n\n')};
  const freshRequest=/^(?:please\s+)?(?:recommend|find|show(?:\s+me)?|search(?:\s+for)?)\s+/i.test(value);
  const restart=bounded&&((question&&standaloneCardGoal(question))||(!explicit&&(freshRequest||missingSubject(result))&&standaloneCardGoal(value)));
  if(restart)return {action:{type:'ask',question:question||value},notice:interpreted.notice};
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
  if(bounded&&!explicit&&subject&&missingSubject(result)&&plainGoal&&!(goalLanguage&&subjectLanguage&&goalLanguage.toLowerCase()!==subjectLanguage)){
    const subjectGoal=(goalLanguage&&!subjectLanguage?goalLanguage+' ':'')+subject+' cards';
    if(standaloneCardGoal(subjectGoal))
      return {action:{type:'ask',question:subjectGoal},notice:[interpreted.notice,`I searched for “${subjectGoal}”. Your original message is kept above.`].filter(Boolean).join('\n\n')};
  }
  if(bounded&&request){
    let question=request.question;
    const requested=/^(?:please\s+)?(?:recommend|find|show(?:\s+me)?|search(?:\s+for)?|compare)\s+|^(?:比较|对比|查找|推荐)/iu.test(value);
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
    const goal=typeof result.goal_question==='string'?result.goal_question.normalize('NFKC'):'';
    const looseStart=!prior&&!hardQualifier(goal)&&!RESTART_GUARD.test(goal);
    if(!requested&&(refined||(prior?!unresolvedSafe:!looseStart)))return {action:{type:'reply',text:value},notice:interpreted.notice};
    const language=/^(Japanese|English)\s/u.exec(previous?.question||'')?.[1]||/^(Japanese|English)\s/u.exec(prior?.question||'')?.[1];
    if(language&&!/^(?:Japanese|English)\s/u.test(question))question=language+' '+question;
    // Nothing from a loose first question is carried, including a language it may have named. Say so.
    const dropped=!prior?'Nothing from the earlier question in this chat was carried over; add a language to the card if you need one.':'';
    return {action:{type:'ask',question},notice:[interpreted.notice,separationNotice,dropped].filter(Boolean).join('\n\n')};
  }
  return {action:{type:'reply',text:value},notice:interpreted.notice};
}

module.exports={conversationText};
