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

// Words in a first question or a typed message that state a printing, condition, price or exclusion the catalog request
// grammar does not model. A bare card identity typed after one of these stays a reply rather than a restart.
const RESTART_GUARD=/\b(?:1st|first|unlimited|shadowless|edition|only|under|below|over|above|cheap\w*|mint|raw|sealed|promo|non[\s-]?holo|excluding|korean|chinese|german|french|italian|spanish|portuguese|indonesian|thai)\b|[$¥€£]|限定|のみ|以下|未開封/iu;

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
  const separationNotice=(request?.segmented?'I separated the complete card identity from comparison and safety instructions.':'I treated the complete card identity as a new catalog question.')+' Your original message is kept above. Choose the catalog printing separately; seller grade and certificate claims remain unverified.';
  if (!result) return request&&(request.segmented||!standaloneCardGoal(value))
    ?{action:{type:'ask',question:request.question},notice:[interpreted.notice,separationNotice].filter(Boolean).join('\n\n')}
    :{action:{type:'ask',question:value},notice:interpreted.notice};
  // Keep the existing reply length boundary, including after correction. A new
  // question never provides an implicit way around the 200-character limit.
  const bounded=text.length<=200&&value.length<=200;
  const explicit=/^(?:new\s+(?:collection\s+)?question)\s*(?:[:：]\s*|\s+)(.+)$/i.exec(value);
  const question=explicit?.[1].trim();
  const freshRequest=/^(?:please\s+)?(?:recommend|find|show(?:\s+me)?|search(?:\s+for)?)\s+/i.test(value);
  const restart=bounded&&((question&&standaloneCardGoal(question))||(!explicit&&(freshRequest||missingSubject(result))&&standaloneCardGoal(value)));
  if(restart)return {action:{type:'ask',question:question||value},notice:interpreted.notice};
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
    // has, where a fully understood prior question has an unresolved chain, or where the first question or the last
    // message carried a negation, grade or market qualifier that a restart would drop, the turn stays a reply as before.
    const guarded=text=>hardQualifier(text)||typeof text==='string'&&RESTART_GUARD.test(text.normalize('NFKC'));
    const looseStart=!prior&&!guarded(result.goal_question)&&!guarded(previousUserText);
    if(!requested&&(refined||(prior?!unresolvedSafe:!looseStart)))return {action:{type:'reply',text:value},notice:interpreted.notice};
    // A language stated in a loose first question ("Japanese Pikachu") is not recorded as a scope filter by the
    // catalog, so carry it here. Two different languages in that question are ambiguous and carry nothing.
    const stated=[...new Set([...String(prior?'':result.goal_question||'').normalize('NFKC').matchAll(/\b(Japanese|English)\b|(日本語|日文|日版)|(英語|英文|英版)/giu)].map(m=>m[2]?'Japanese':m[3]?'English':m[1][0].toUpperCase()+m[1].slice(1).toLowerCase()))];
    const language=/^(Japanese|English)\s/u.exec(previous?.question||'')?.[1]||/^(Japanese|English)\s/u.exec(prior?.question||'')?.[1]||(stated.length===1?stated[0]:undefined);
    if(language&&!/^(?:Japanese|English)\s/u.test(question))question=language+' '+question;
    return {action:{type:'ask',question},notice:[interpreted.notice,separationNotice].filter(Boolean).join('\n\n')};
  }
  return {action:{type:'reply',text:value},notice:interpreted.notice};
}

module.exports={conversationText};
