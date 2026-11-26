# Pot shopper cross-check · 26 November 2026

## Verified local fixes

All 35 previously failing shopper cases now pass on `codex/verify-20261126`. The release evidence below describes `2937ad35`. The fixes and tests are local.

| Shopper request | Verified result after the fix |
|---|---|
| `日版喷火龙ex349/190SV4A` or a Traditional Chinese price question about that printing | Both return the same two Japanese printings as the English control. The shopper’s original words remain in chat. All 1,696 shipped Chinese species spellings round-trip in the lookup test. |
| `不要皮卡丘`, `唔要皮卡丘`, `ピカチュウじゃないカード` or `Anything except Pikachu` | The shopping chat uses the catalog’s whole-species exclusion. When an exact-printing follow-up requires clarification, the new answer contains no excluded cards and the earlier turn retains its history. |
| `PSA 9` followed by `not PSA 9` | The next listing request drops the rejected grade. Ranges and grades inside URLs leave the exact filter unset. A price or collector number beside an explicit grade preserves the requested grade. |
| A purchase request, buying advice, a price-history question or a reminder about the printing on screen | Each reaches its intended response with the same printing selected. The printing reminder names the set, collector number and finish without a second lookup. |
| A short follow-up after Cantonese, Traditional Chinese or Japanese | Printing codes inherit the chat language. A quoted Japanese card title preserves the surrounding Chinese language. The spelling-correction notice is localized. |

**Final offline checks.** The full Node suite passed **1,266/1,266** with zero failures, skips or cancellations. The shopper-routing file also passed **53/53** in a separate run. TypeScript passed with zero diagnostics. ESLint had zero errors and 7 existing warnings. The standalone build listed 25 routes, generated all 6 static pages and produced its server with no traced `src/lib` directory. The configured Python acceptance suite passed **790/790** across eight groups, plus **10/10** embedded adapter tests. All six final commands left both network-guard logs empty.

One earlier test expected compact Chinese identities to be sent untranslated. Its updated assertions check the preserved shopper text, the exact outgoing English identity and the existing 200-character reply boundary. The independent question-frame findings remain open on the read-only future branch. Production behavior and live seller inventory are **unsure**.

## Handoff to Claude Code

The release candidate is `codex/verify-20261126`, based on `2937ad35`. Commit `b0bcb839` contains the reproductions and `c246ca1e` contains the verified fixes. Claude’s reply-language commit `a2ed915` is already in its ancestry. A release reviewer can run the shopper suite against both commits to reproduce the 35 failures and their fixes.

For the question-frame owner, a local merge preview against `claude/frame-mainpath-20261126` at `2fa7b96` found three conflicts in `src/components/creator/pokemon/shopper/useMobileAgent.ts`. They affect the hook’s state initialization, the start of `send` and the returned state object. When integrating, keep the frame-mode routing alongside the chat’s language and typed-grade state, and expose both the frame mode and the effective grade for the header. Re-run the flag-off differential and flag-on routing tests after resolving those conflicts. The frame measurements below refer to `be5cc05` and earlier snapshots.

## Original release cross-check

**Three failures matter most for outside testers.** A fully specified Chinese card request can return zero printings where the English equivalent returns two. Excluding Pikachu can return a list containing only Pikachu. A shopper who rejects PSA 10 can still get an outgoing seller query restricted to PSA 10. Each reproduced offline using the release code. The table below distinguishes a wrong catalog result from a wrong request observed at the UI boundary.

## Scope and results

Release under test was `2937ad35980b6dc9530299d7405fb8806264e1c4` on the new local branch `codex/verify-20261126`. The local remote-tracking ref matched the supplied SHA. I used the first-parent merge diffs and local commits for #58 (`c8f409c`), #59 (`182c80a`), #60 (`183fd44`), #61 (`b3a6c63`) and #62 (`2937ad3`). GitHub-only PR descriptions and discussions are **unsure**. Fetching or querying GitHub would have required network access.

| Check | Result |
|---|---|
| Release Node suite before adding cases | **1,214 passed / 1,214**, 0 failed, skipped or cancelled. Native guard had zero entries during the suite. |
| Release Node suite with retained cases | **1,255 run, 1,220 passed, 35 failed**, 0 skipped or cancelled. All 35 failures are in the 41 newly added cases. All 1,214 original tests remained green. |
| TypeScript | **Passed**, 0 diagnostics on both runs. |
| ESLint | **Passed**, 0 errors and 7 hook dependency/cleanup warnings on each run. |
| Next.js standalone build | **Passed twice**, 25 routes in the final build table and 6/6 static pages generated. Confirmed `.next/standalone/server.js` exists and `.next/standalone/src/lib` is absent. |
| Repository Python acceptance | **790/790 Python tests passed** in eight configured groups (18, 293, 128, 201, 28, 46, 37, 39), plus **10/10** embedded Node adapter tests. All eight groups recorded zero external attempts. |
| Catalog build sealing guards | **6/6 passed** on synthetic inputs (`cloud/pokemon/catalog/test_prepare_guard.py`). |
| All 233 inherited Python test modules | **1,510 entries, 1,347 passed, 163 errors**, zero external attempts. Of the errors, 120 were test-module load errors. The final exceptions comprised 123 missing/failed Python imports, 36 absent files and 4 child-process errors from an absent historical collector-client path. This checkout omits upstream test scripts and fixture files. Outcomes for tests hidden behind failed imports are **unsure**. |

I used local installed Node dependencies, fresh scratch HOME and npm cache directories, no proxy environment variables, and disabled Next telemetry. Both Node guards were active for the suites. Python ran under the supplied `sitecustomize.py`, including the Python replay launched by Node. The release used Node 24.10.0 and Python 3.11. The wider inventory used the repository’s guarded Python group runner, all 233 module names, the tests directory and the repository root on the import path, and the local frontend contract path. An initial pass without the added import paths gave 1,433 entries and 150 errors. The CI inventory, the wider inherited Python inventory and the independent catalog frame suites have different denominators.

**Guard accounting.** The initial shared log was still zero bytes at the end of the 1,214-test run. After that run, lowguard blocked one npm registry DNS lookup from `npm exec` during the first `npx tsc`. The original log is preserved. With the npm update notifier disabled, the expanded Node suite, TypeScript, lint and build each completed with a separate **0-byte** native guard log. The Python refusal log also stayed empty.

The shopper harness drives the real hook with navigation and API I/O substituted. Its seller adapter records the outgoing request and returns a synthetic failure. Findings at that boundary establish which card or grade the shopper would request. Live seller inventory is **unsure**. The service harness uses real conversation state, the collector client and an in-memory catalog over a local Python pipe. The replay explicitly loads `catalog-backend/pokemon_index`, the active catalog implementation. The wider Python tests exercise the sibling commerce package.

## Release findings

Source references below are relative to the release tree. `useMobileAgent.ts` means `src/components/creator/pokemon/shopper/useMobileAgent.ts`. The CJS source names are under `src/lib/pokemon/`. The test references name three files under `tests/` — **L** is `reply-language.test.cjs`, **G** is `chat-grade-kept.test.cjs`, and **H** is `shopper-research-routing.test.cjs`. A reference such as H284 identifies line 284 in the hook test file. P1 indicates a wrong shopper result. P2 indicates a minor presentation defect.

### Card identity and exclusions

| Severity · source · test | Exact input | Actual | Expected and proposed fix |
|---|---|---|---|
| P1 · `conversationText.cjs:67` · L110 | `日版喷火龙ex SV4A 349/190` | The grammar produces `Japanese Charizard ex SV4A 349/190`, but the first-turn branch sends `日版 Charizard ex SV4A 349/190` to the catalog. The shopper sees a no-match answer. | Return the two Japanese SV4A 349/190 printings, holo and normal, which the canonical English control returns. Use the fully parsed identity when the grammar normalizes a language prefix. |
| P1 · `conversations.cjs:171` · G89 | `日版喷火龙ex349/190SV4A` | The compact-identity safeguard discards the translated species. The outgoing question is `Japanese 喷火龙ex SV4A 349/190`. The catalog asks for language and finish, with zero cards. | Resolve the same two Japanese printings. Parse the compact coordinates first and translate the parsed name before composing the canonical question. Keep the original display text. |
| P1 · `catalogChatRequest.cjs:16` · L117 | `日版噴火龍ex SV4A 349/190 的價格是多少？` | Traditional Chinese gets zero cards. `日版喷火龙ex SV4A 349/190 的价格是多少？` gets both and the seller-listings instruction. | Accept the Traditional variants 價格, 價錢 and 多少錢 in the bounded price suffix. Use the same identity and price route for both scripts. |
| P1 · `chineseNames.cjs:8`, `:35` · L125 | `多边兽２型`, `多邊獸Ⅱ`, `多邊獸Ｚ`, `属性：空`, `屬性：空`, `謎擬Ｑ` | Of 1,696 distinct shipped spellings for 1,025 species, these six fail. The first three report Porygon with a leftover suffix. The last three pass through untranslated. | Resolve respectively to Porygon2, Porygon2, Porygon-Z, Type: Null, Type: Null and Mimikyu. Match literal and normalized spellings longest-first and retain original offsets for the notice. |
| P1 · `conversations.cjs:169`, `chineseNames.cjs:37` · G79 | `想找梦幻 PSA 9` with the client keeping grade 9 | Removing the grade first removes the card cue next to 梦幻. The catalog receives `想找梦幻`, shows zero candidates and asks which character to search for. | Use the adjacent grade when interpreting 梦幻 as Mew, then remove the retained grade from the outgoing catalog wording. This test checks the outgoing species. Availability of Mew in a live catalog is unsure. |
| P1 · `catalog-backend/pokemon_index/collector_discovery.py:747`, `:774` · L141 | Independently, `不要皮卡丘`, `唔要皮卡丘`, `ピカチュウじゃないカード`, `Anything except Pikachu` | All four return exactly `en:BASE1:058/102:normal` and `ja:SV4A:348/190:holo`, the fixture’s two Pikachu. | Exclude both or clarify the desired subject. Carry polarity with the species before the positive character-discovery branch runs. The English control shows an underlying catalog defect that Chinese name conversion now exposes. |

### Grade state and request validation

In the hook tests, “next check” means selecting the fixture printing after the quoted input and inspecting its outgoing seller query.

| Severity · source · test | Exact input | Actual | Expected and proposed fix |
|---|---|---|---|
| P1 · `useMobileAgent.ts:189`, `commerceChat.cjs:15`, `chatGrade.cjs:24` · H284 | Fresh chat, independently, `别买 PSA 10`, `PSA 10じゃないカード`, `唔要 PSA 10 嘅卡` | All three set the header and next query to 10. The first two omit `grade_kept` on chat-send, after the search path already set the filter. The Cantonese input also sets the flag. | Leave the grade unset. Evaluate exclusions before mutating the draft, header or filter, and share that decision between the client and server. Include Cantonese verb negation. |
| P1 · `chatGrade.cjs:7`, `useMobileAgent.ts:189`, `conversations.cjs:165` · H284, G59, G69 | UI: `卡号 173/165，PSA 9 或 10`, `PSA 9 or better under $100`. Service with `grade_kept: true`: `Pikachu PSA 9 or 10`, `Pikachu PSA 8 and up`. | Both UI cases select exactly 9. The server accepts both rewrites and asks the catalog for `Pikachu or 10` and `Pikachu and up`. The direct service cases verify validation independently of client routing. | Keep alternatives and minimums intact and leave the exact filter empty. Reject a requested grade-removal rewrite when a second implied grade, range or minimum changes the meaning. |
| P1 · `chatGrade.cjs:6`, `useMobileAgent.ts:209` · H284 | `What does https://cards.example.invalid/item/PSA10 mean?` | A token inside the synthetic URL sets the header, the grade-removal flag and the next seller filter to 10. | Keep URL spans opaque during both grade detection and removal. The message contains no separate grade request. |
| P1 · `useMobileAgent.ts:272`, `useMobileAgent.ts:223` · H303 | `PSA 9` then `not PSA 9`, then select a printing | Chat receives the exclusion intact, but the next seller query ends in PSA 9. | Clear or explicitly reconcile a retained grade when the shopper rejects that same value. Synchronize the header, draft and research filter. |
| P1 · `chatGrade.cjs:6` · H315 | `English card PSA 9.` | A sentence-final period suppresses the grade. The header stays empty and chat-send omits the flag. | Keep grade 9. Distinguish terminal punctuation from the start of a decimal fraction. |
| P1 · `mobileAgent.cjs:207`, `useMobileAgent.ts:186` · H323 | First message `PSA 9.0` | Shows “Name the catalog printing before checking a product URL.” No grade or chat pair appears. | Canonicalize the whole-decimal grade to 9, acknowledge it and ask which card to find, as for `PSA 9`. |

### Follow-ups, buying and alerts

“Card on screen” means the shopper opened the fixture printing 173/165 before sending the example.

| Severity · source · test | Exact input and setup | Actual | Expected and proposed fix |
|---|---|---|---|
| P1 · `mobileAgent.cjs:221`, `:235` · H331 | Card on screen, independently, `可以幫我買這張嗎？` and `would you buy it for me?` | Both clear the card and send the request to the catalog. The English version also searches for `it ?`. | Show the existing local buying answer and keep the printing. Distinguish a directed request from advice before applying the broad question filters. |
| P1 · `mobileAgent.cjs:218` · H346 | Card on screen, `提醒我一下，這張是哪一版？` | “Remind me which version this is” gets the Traditional price-alert refusal. | Use the current card for the identity question. Require a future event or price cue when interpreting 提醒我 as a request for an alert. |
| P1 · `chatGrade.cjs:24`, `mobileAgent.cjs:234` · H346 | Card on screen, `唔好幫我買呢張` | A Cantonese instruction to refrain from buying returns purchase directions, including “Open original listing”. | Recognize the negated verb before classifying buying intent. |
| P1 · `useMobileAgent.ts:279`, `useMobileAgent.ts:282`, `conversations.cjs:182` · H443 | `Sample card XA1 173/165 price`, choose the sole printing, close the sheet, then `should I buy this?` | With no catalog workspace, the follow-up searches `should I this?` and sends the bare question. The displayed card is cleared. Neither request identifies it. The fixture seller check failed, but the card was still selected when the shopper asked. | Retain the printing for deictic advice. Answer from available evidence, request clarification in place, or attach the selected identity alongside the shopper’s words. |
| P1 · `useMobileAgent.ts:274` · H369 | Seller listings disabled in catalog-browsing mode, `English card PSA 9` | Opens the offers sheet with no catalog call, saved message or grade. | Allow the card question through the catalog route. Apply the disabled-listings gate to actual seller operations. The gate predates #58. Deployment of this configuration is **unsure**. |
| P1 · `commerceChat.cjs:59`, `useMobileAgent.ts:259` · H379 | Card on screen, independently, `這張卡的價格走勢如何？` and `このカードの価格は上がった？` | Both clear the printing and go to ordinary catalog chat. | Recognize the same-card history question in these languages and use the existing localized history answer in place. |

### Reply language and translation

| Severity · source · test | Exact input and setup | Actual | Expected and proposed fix |
|---|---|---|---|
| P1 · `replyLanguage.cjs:13`, `:31` · L150 | `有冇未開封嘅卡？`, `我想收藏「ひかるコイキング」`, `相場` | Cantonese with a shared collector term and Chinese with a quoted Japanese card title both get Japanese. The kanji-only Japanese price question gets Simplified Chinese. These language choices are persisted. | Give explicit surrounding speech more weight than the script of a quoted title. Interpret shared words in context and recognize the short Japanese price expression. |
| P1 · `replyLanguage.cjs:34`, `conversations.cjs:190` · L162 | `我想睇噴火龍嘅卡`, then independently `SV4A 349/190` or `耿鬼` | A Traditional chat switches to English for the printing code and to Simplified for a species spelled identically in both scripts. | Treat identifier-only input as neutral and inherit the previous Chinese script for a script-neutral species. |
| P2 · `useMobileAgent.ts:62` · H358 | Fresh chat, `幫我買這張` then `PSA 9` | The first local reply is Traditional. The next begins “Got it: PSA 9” in English, within the same open chat. | Retain the latest local language for neutral turns and clear it when the chat changes. |
| P2 · `conversationText.cjs:11`, `replyLanguage.cjs:194` · L179 | `我想找 pikacu 的卡` | Pot adds the English spelling-correction sentence above a Chinese reply containing two matching cards. | Add the correction notice to the localized templates and protect the original and corrected spellings. |

The translation review covered 45 fixed sentences in each of three languages. All 135 rendered their configured text. The distinction between seller asks and realized sales survived translation, as did the qualification on seller grading claims. 卡面工艺 / 卡面工藝 and the Japanese ホロ example convey the printing-finish prompt. Japanese 目標 for a selected card reads literally, but the review found no change of transaction meaning in those fixed rows. “Details”, “More like this”, “Dismiss”, “Find seller listings”, “Recent sales”, “Listing details & photos”, “Open original listing”, “Buying options” and `New question:` stay in English where referenced. The omitted correction notice illustrates why validating only registered rows misses emitted copy.

## Controls that held

- `如果平咗就通知我` returns the Traditional alert answer and keeps the displayed card. In the advice scenario above, `please buy it for me` also keeps the selected printing, gives the buying limitation and makes zero additional API requests.
- From a fresh chat, `not PSA 10` and `不要 PSA 10` preserve the exact text and leave the grade unset. The existing service tests also reject an invalid flag type, an explicitly negated English grade, competing named scales and a flag without a usable subject.
- `Moonbreon PSA 9 under $80` preserves the nickname and budget in the message. The hook’s grade rewrite removes only PSA 9. This checks wording and routing.
- After a Cantonese first turn, `New question: 日版皮卡丘 SV4A 348/190` returns the fixture’s single matching Japanese printing. The command remains exactly as typed.
- #61’s CJS name-list packaging passed the standalone trace check. All 1,025 species had entries in both script columns. Lookup round-tripping caught the six spelling exceptions above.

## Question-frame branch · read-only cross-check

The A/D/F files were initially uncommitted on `378eabaa`. The branch owner subsequently committed them as `be5cc0554d664a0e2e71e3ed59a40d1924fcb22b`. All six implementation, schema and test files matched the copied snapshot byte-for-byte. The commit also added a report appendix. Tests ran against disposable copies.

**What the persona measurement establishes.** Reconstructing the historical run at `c789776` from the local read model, corpus and recorded reader responses found **0/51** matching exact request keys for the 17 persona turns in five chats, three samples per turn. The 16 nearest recorded first turns matched **48/48** keys and were replayed through the actual pipeline. These counts measure recording coverage. Exact persona reader accuracy and multi-turn model performance are **unsure**. A separate run supplied the intended readings for all five histories. It reproduced all 34 published shown/held count pairs across 17 turns before and after the fixes.

| Check | Verified result |
|---|---|
| A · grade qualifier | `推荐一张1500美元以内的PSA 9日版耿鬼` showed 63 Japanese Gengar printings, zero held. Alt art alone still held three relevant printings. The separate grade-to-listings limitation at persona report line 189 also reproduced: after `Pikachu PSA 9`, the hook assembled `Pikachu SV1 025/198` without the grade. Its regression test is retained as a documented limitation. |
| D · 151 disambiguation | `リザードン ex SAR 151 PSA10 いくら` followed by `ポケモンカード151のリザードンex` resolved to three Japanese SV2A printings. A same-turn OR continued to offer both sets. |
| F · gift recipient | The original birthday persona showed 656 Pikachu. Comparing cue sets across all 8,483 corpus entries reproduced exactly three changed entries. The birthday counterexample below concerns a further ownership error. |
| Flag off vs release | The differential and client hook suite ran **9/9 passed**, zero skips, with the real release Git object available. Six tests exercised differential/default behavior and three exercised the hook, including two flag-on controls. Compared paths included chat, catalog and commerce responses, legacy personal records, and client routing. The Python parity test also compared seven journeys with direct legacy replay. This supports parity on exercised release data. Deployment and arbitrary states, including rollback of frame-created chats, are **unsure**. |
| Frame suite before new regressions | All **10/10** A/D/F persona cases passed. `frame_journey`: **95 run, 94 passed, 1 skipped** for lack of priceable units in the local model. `question_frame`: **35/35 passed**. Both guard logs were empty. |

**P1 · A birthday pronoun creates a false ownership conflict with the frame enabled.** At `catalog-backend/pokemon_index/question_frame/cues.py:103` and `:111`, `Pikachu for my son for his birthday` showed zero cards and asked “Pikachu (#25) or Not Pikachu (#25)?” With the same wanted-Pikachu reading, `Pikachu for my son, for his birthday` showed 656. The pronoun refers to the birthday. Restrict ownership cues to a relation with the card or collection. Keep the recipient interpretation in both versions. Related test inputs `gift for my best friend Pikachu` and `Pikachu for my younger sister` also returned zero under the short modifier list at line 95. C and E remain deferred under D7.

**P2 · The persona report overstates the agreement on which species was excluded.** At `docs/design/pot_catalog_question_frame_persona_offline_2026_11_26.md:71`, for `ポケモンカード151 - リザードンex`, samples 1 and 3 excluded Charizard ex. Sample 2 excluded all Charizard. All three reached `need_identity`. Correct the row to record the broader second exclusion. At line 233, report **94 passed and 1 skipped** for the 95 executed frame-journey cases.

The adjacent [frame regression patch](frame-crosscheck-2026_11_26.patch) contains only tests for the future branch. It applies cleanly to `be5cc055`. In a disposable copy with the local frame test artifacts available and the same offline guards enabled, apply the patch and run its hook and recipient suites:

```sh
node --require ./tests/helpers/offline-network-guard.cjs --test tests/frame-client-hook.test.cjs
(cd catalog-backend && python3 -m unittest -v pokemon_index.frame_journey.tests.test_crosscheck_recipients)
```

The patched hook file ran four tests, with the three existing tests passing and the grade continuity test failing. The two new Python tests exercised four subcases. Three failed and the comma control passed.

## Reproducing the release checks

From the audit worktree, use local dependencies, Python 3.11 with Pillow, and an empty scratch directory. The full release Node suite takes roughly seven minutes here because it exercises real timeout and recovery intervals. Run one Node suite at a time.

```sh
unset HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy
scratch=$(mktemp -d)
export NODE_OPTIONS="--require /Users/pengchydan/dev/controller-tools/guard-review/lowguard.cjs"
export PYTHONPATH=/Users/pengchydan/dev/controller-tools/pyguard
export PYTHONDONTWRITEBYTECODE=1 NEXT_TELEMETRY_DISABLED=1
export npm_config_offline=true npm_config_update_notifier=false NO_UPDATE_NOTIFIER=1
export LOWGUARD_LOG="$scratch/node-lowguard.jsonl" NETGUARD_LOG="$scratch/python-refusals.log"
touch "$LOWGUARD_LOG" "$NETGUARD_LOG"
node --require ./tests/helpers/offline-network-guard.cjs --test tests/*.test.cjs
npx tsc --noEmit -p .
npm run lint
npm run build
test -f .next/standalone/server.js && test ! -e .next/standalone/src/lib
python3 scripts/check-commerce.py
```

Of the 23 new hook cases, 18 failed and 5 controls passed. All 4 new service/grade cases failed. Of the 14 new language/identity cases, 13 failed and the restart control passed. The added release cases are in `tests/shopper-research-routing.test.cjs:284`, `tests/chat-grade-kept.test.cjs:59` and `tests/reply-language.test.cjs:98`. They assert the intended behavior and remain enabled. For a shorter rerun, pass those three files to the same guarded Node test command.

## Live checks for an authorized tester

1. On a signed-in phone, send the spaced Chinese printing example and its Traditional price equivalent. Check the displayed language, set, number, finish choices and preserved original text. Live inventory and rendering are **unsure**.
2. With one printing visible, type a grade, withdraw it, and inspect the next listings panel. Compare its selected grade, the header, and the card after returning from the panel. Repeat with the Cantonese buying request and the Japanese price-history question. Deployed feature flags and resulting panel state are **unsure**.
3. Follow a Traditional local answer with a grade-only reply, a card code, then `New question:`. Check the language of each chat line, the button labels and the restored conversation after navigating back. Actual phone layout and authenticated navigation are **unsure**.

All verification used local code, fixtures and cached artifacts. The release worktree contains the report and tests on the local review branch.
