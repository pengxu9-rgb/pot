'use strict';
// Structural review 2026-12-09, step 2: the grade a chat shops at is chosen in one place (shopperRequest.cjs chatGrade):
// the grade typed in this chat, else the saved preference's PSA grade, else any grade.
const test = require('node:test'), assert = require('node:assert/strict'), {randomUUID} = require('node:crypto');
const R = require('../src/lib/pokemon/shopperRequest.cjs'), shared = require('../src/lib/pokemon/mobileAgent.cjs');
const pref = (value, company = 'PSA') => ({grade_company: company, grade_value: value});
const typed = grade => ({...R.EMPTY, grade});

test('the chat grade is the typed one, else the saved PSA grade, else any grade', () => {
  for (const [request, preferences, expected] of [
    [typed('9'), pref('10'), '9'],           // typed in this chat outranks the saved preference
    [typed(''), pref('10'), ''],             // "not PSA 10" in this chat: any grade, though one is saved
    [typed(null), pref('10'), '10'],         // nothing typed: the saved preference
    [R.EMPTY, pref('8.5'), '8.5'],
    [undefined, pref('9'), '9'],             // a chat with no record yet
    [{grade: '9', budget: null, from_message: null, schema: 'pot.shopper_request.v1'}, pref('10'), '9'], // a v1 record
    [{grade: '9', junk: true}, pref('10'), '10'], // an unreadable record counts as none
    [typed(null), pref('10', 'BGS'), ''],    // another grader's preference is not a PSA grade
    [typed(null), pref(9), '9'],             // a number from an older save
    [typed(null), {}, ''], [typed(null), undefined, ''], [null, null, ''],
  ]) assert.equal(R.chatGrade(request, preferences), expected, JSON.stringify([request?.grade, preferences]));
  assert.equal(shared.nativePsaGrade(pref(9)), '9', 'the page and the server read the saved grade the same way');
});

test('a seller check of another card runs at the chat grade; the card being checked keeps its check grade', () => {
  const card = 'ja:SV2A:173/165:holo', other = 'ja:SV2A:172/165:holo';
  const open = {currentCardId: card, researchCardId: card, currentGrade: '7', preferences: pref('10'), request: typed('9')};
  assert.equal(shared.gradeForResearch({...open, cardId: other}), '9');
  assert.equal(shared.gradeForResearch({...open, cardId: card}), '7');
  assert.equal(shared.gradeForResearch({...open, cardId: other, request: typed('')}), '');
  assert.equal(shared.gradeForResearch({...open, cardId: other, request: null}), '10');
  assert.equal(shared.gradeForResearch({...open, cardId: other, draft: {cards: [{card_id: other}], grade: '6'}}), '6', 'a printing choice keeps the grade asked with it');
});

test('a seller check recorded before its grade was kept resumes at the chat grade', () => {
  const A = 'ja:SV4A:349/190:holo';
  const message = {id: randomUUID(), role: 'assistant', status: 'accepted', text: 'History only', commerce: {schema: 'pokemon.chat-commerce-summary.v1', actor: 'user_action',
    operation: 'research', status: 'researched', requires_refresh: true, card_id: A, started_at: '2026-11-02T00:00:00Z', recorded_at: '2026-11-02T00:00:01Z'}};
  const chat = request => ({id: 'A', version: 2, title: 'Offline restore', messages: [message], busy: false, requiresRestart: false, target: null,
    workspace: {result: {preferences: pref('9')}}, shopper_request: request});
  assert.deepEqual(shared.researchResumeContext(chat(typed('8'))), {cardId: A, grade: '8'});
  assert.deepEqual(shared.researchResumeContext(chat(typed(''))), {cardId: A, grade: ''});
  assert.deepEqual(shared.researchResumeContext(chat(undefined)), {cardId: A, grade: '9'});
  const recorded = {...chat(typed('8')), research_resume: {event_id: message.id, card_id: A, grade_filter: '10'}};
  assert.deepEqual(shared.researchResumeContext(recorded), {cardId: A, grade: '10'}, 'a check that recorded its grade resumes at that grade');
  // A chat whose only record of the card is its saved catalog target resumes that card at the chat grade too.
  const targeted = request => ({id: 'B', version: 2, title: 'Saved target', messages: [], busy: false, requiresRestart: false, shopper_request: request,
    target: {card_id: A, transaction_ready: false},
    workspace: {busy: false, needs_reconfirmation: false, saved_decision: {card_id: A}, result: {selected_catalog_target: {card_id: A}, preferences: pref('9')}}});
  assert.deepEqual(shared.researchResumeContext(targeted(typed('8'))), {cardId: A, grade: '8'});
  assert.deepEqual(shared.researchResumeContext(targeted(undefined)), {cardId: A, grade: '9'});
});
