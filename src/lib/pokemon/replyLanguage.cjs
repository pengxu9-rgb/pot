'use strict';
// Pot's own reply text in the shopper's language. Live persona tests (2026-11-26) found every reply in English, even to
// Chinese and Japanese shoppers. A reply is written in Simplified Chinese, Traditional Chinese or Japanese when the
// shopper's message is; any other message, and any sentence not in this table (a catalog prompt not listed here, a
// card name, the shopper's own quoted words), stays as it is. Button names stay in English inside quotes, so the
// shopper can find them on the page, and so does the "New question:" command, which Pot reads only in English.

const URL = /https?:\/\/\S+|www\.\S+/giu;
const HIRAGANA = /\p{Script=Hiragana}/u;
const KATAKANA = /\p{Script=Katakana}/u;
const HAN = /\p{Script=Han}/gu;
// Common signs of Japanese in kanji-only shopping questions. Some terms are shared with Chinese.
const JAPANESE_SHOPPING = /[価値売発対戦円図気変済様黒拡駅楽辺検験読込鉄営単]|鑑定品|未開封|買取|美品|最安|相場|購入/u;
// Characters written one way in Simplified and another in Traditional Chinese, common in shopping messages. Japanese
// shares some of the Traditional forms (時, 買, 鑑), so these decide only between the two Chinese scripts.
const SIMPLIFIED = /[这个张买卖价钱们说么吗进东还没对样将书车门问间时实现发经过让给关开点从会来见边应该种类专业无优质颜级鉴评龙宝梦录闪画图铺结选择号码荐]/u;
// The Simplified forms Japanese never writes (it does write 来, 会, 点, 将): with a katakana name they mean Chinese.
const SIMPLIFIED_NOT_JA = /[这个张买卖价钱们说么吗进东还没对样书车门问间时实现发经过让给关开从见边应该种类专业无优质颜级鉴评龙宝梦录闪画图铺结选择号码荐]/u;
const TRADITIONAL = /[這個張買賣價錢們說麼嗎進東還沒對樣將書車門問間時實現發經過讓給關開點從會來見邊應該種類專業無優質顏級鑑評龍寶夢錄閃畫圖鋪結選擇號碼薦]|[冇嘅咗啲喺嗰唔係嘢]/u;
// Words only Chinese uses, which settle a message that also holds a katakana card name ("我想買リザードン").
const CHINESE_WORDS = /[我你吗嗎呢吧帮幫的这這么麼个個张張]|有没有|有沒有|有冇|推[荐薦]\s*[日英中韩韓](?:文)?版/u;
const CANTONESE = /[冇嘅咗啲喺嗰唔嘢]/u;
const QUOTED = /「[^」]*」|『[^』]*』|“[^”]*”|"[^"]*"/gu;
const CATALOG_TOKENS = /\b(?:psa|bgs|cgc|ars|pgc)(?:\s*\d+(?:\.\d+)?)?\b|\b(?:ex|gx|v|vmax|vstar|sar|ar|sr|ur)\b|\b[a-z]{1,5}\d{1,3}[a-z]?(?:\.\d)?\b/giu;

function chineseScript(text, previous) {
  if (SIMPLIFIED.test(text)) return 'zh-Hans';
  if (TRADITIONAL.test(text)) return 'zh-Hant';
  return previous === 'zh-Hant' ? previous : 'zh-Hans';
}

function detectLanguage(text, previous) {
  if (HIRAGANA.test(text)) return 'ja';
  const chinese = CHINESE_WORDS.test(text) || CANTONESE.test(text);
  if (KATAKANA.test(text) || JAPANESE_SHOPPING.test(text))
    return chinese || SIMPLIFIED_NOT_JA.test(text) ? chineseScript(text, previous) : 'ja';
  const han = (text.match(HAN) || []).length;
  const words = (text.replace(CATALOG_TOKENS, ' ').match(/[A-Za-z]{2,}/g) || []).length;
  if (han >= 2 && (han >= words || chinese)) return chineseScript(text, previous);
  return words ? 'en' : 'unknown';
}

function messageLanguage(value, previous = 'unknown') {
  const text = String(value ?? '').normalize('NFKC').replace(URL, ' ');
  // The sentence surrounding a quoted foreign title establishes the shopper's language.
  const surrounding = text.replace(QUOTED, ' ');
  if (surrounding !== text) {
    const language = detectLanguage(surrounding, previous);
    if (language !== 'unknown') return language;
  }
  const language = detectLanguage(text, previous);
  return language === 'unknown' ? previous : language;
}

// The language of a chat: its latest typed message with a known language. Text a button wrote for the shopper
// ("Set … as my current catalog target.", "Compare … and …") is not typed and does not change it.
const BUTTON_TEXT = /^(?:Set \S.* as my current catalog target\.|Compare \S.* and \S.*\.|View details for \S.*\.|I like this option: |Dismiss this option: |Clear my feedback for |Update my collection preferences\.|Use this release: |Show another page of options\.|Clear my current target\.|Apply the catalog records I say I own\.|Confirm the catalog identity of my supplied record\.|Update this collection conversation\.|Inspect catalog record )/u;
// Replay newly read shopper turns against the language on this device. A bare
// card code or a name shared by both Chinese scripts then inherits the local
// context, while an explicit language change from another tab takes effect.
function languageAfterRefresh(language, before, messages) {
  const known = new Set((before || []).map(message => message.id));
  for (const message of messages || []) {
    if (!known.has(message.id) && message.role === 'user' && !message.commerce
      && (message.language || !BUTTON_TEXT.test(message.text))) {
      language = messageLanguage(message.text, language);
    }
  }
  return language;
}
function chatLanguage(messages) {
  let language = 'en';
  for (const message of messages || []) {
    if (message?.role !== 'user' || message.commerce) continue;
    if (typeof message.language === 'string' && message.language !== 'unknown') language = message.language;
    else if (!BUTTON_TEXT.test(String(message.text || ''))) language = messageLanguage(message.text, language);
  }
  return language;
}

// [English, Simplified, Traditional, Japanese]. Whole sentences, exactly as Pot or the catalog writes them.
const SENTENCES = [
  // Pot's conversation service (conversations.cjs).
  ['No catalog result was confirmed. Restate your card request to continue.',
    '没能在目录中确认结果。请重新说明你要找的卡。', '沒能在目錄中確認結果。請重新說明你要找的卡。', 'カタログで結果を確認できませんでした。探しているカードをもう一度教えてください。'],
  ['To look up a different card, type “New question:” followed by its name, set code and number (for example “New question: Pikachu SV2a 025/165”), or start a new chat.',
    '要查另一张卡，请输入“New question:”，后面接卡名、系列编号和卡号（例如“New question: Pikachu SV2a 025/165”），或开一个新对话。',
    '要查另一張卡，請輸入「New question:」，後面接卡名、系列編號和卡號（例如「New question: Pikachu SV2a 025/165」），或開一個新對話。',
    '別のカードを調べるには、「New question:」の後にカード名・セット記号・カード番号を入力してください（例：「New question: Pikachu SV2a 025/165」）。新しいチャットを始めることもできます。'],
  ['I’ve updated your preferences. Your saved cards stay in place.',
    '已更新你的偏好，已保存的卡不变。', '已更新你的偏好，已儲存的卡不變。', '好みを更新しました。保存したカードはそのままです。'],
  ['Refresh the comparison before inspecting a side and setting a target again.',
    '请先刷新比较，再查看其中一张卡并重新设定目标。', '請先重新整理比較，再查看其中一張卡並重新設定目標。', '片方を確認して目標を設定し直す前に、比較を更新してください。'],
  ['Here are the recorded differences between these two cards. Open Details to inspect an exact record before deciding.',
    '以下是这两张卡在记录中的差异。决定前可以点“Details”查看具体记录。', '以下是這兩張卡在紀錄中的差異。決定前可以點「Details」查看具體紀錄。',
    'この2枚のカードの記録上の違いです。決める前に「Details」で個別の記録を確認できます。'],
  ['Review these options before setting a target again.',
    '重新设定目标前，请先看看这些选项。', '重新設定目標前，請先看看這些選項。', '目標を設定し直す前に、これらの候補を確認してください。'],
  ['Tell me what you would like to explore next.',
    '接下来想看什么，告诉我吧。', '接下來想看什麼，告訴我吧。', '次に何を見たいか教えてください。'],
  ['To check a price, name one exact card by its name, set code and number, without a rarity mark such as AR or SAR, for example “ピカチュウ SV2a 173/165” or “Charizard ex SV2a 201/165”. I’ll find it, then Compare buying options shows seller asks and, where available, recent sold prices.',
    '要查价格，请写出一张具体的卡：卡名、系列编号和卡号，不要加 AR、SAR 这类稀有度标记，例如“ピカチュウ SV2a 173/165”或“Charizard ex SV2a 201/165”。我找到卡后，“Compare buying options”会显示卖家报价，有数据时也会显示近期成交价。',
    '要查價格，請寫出一張具體的卡：卡名、系列編號和卡號，不要加 AR、SAR 這類稀有度標記，例如「ピカチュウ SV2a 173/165」或「Charizard ex SV2a 201/165」。我找到卡後，「Compare buying options」會顯示賣家報價，有資料時也會顯示近期成交價。',
    '価格を調べるには、カード名・セット記号・カード番号で1枚を指定してください。AR や SAR などのレアリティ表記は付けずに、例えば「ピカチュウ SV2a 173/165」や「Charizard ex SV2a 201/165」のように書いてください。見つかったら「Compare buying options」で出品価格と、ある場合は最近の成約価格を表示します。'],
  ['Search with the card’s name and the number printed at the bottom of the card, for example “Charizard ex 349/190” or “ピカチュウ 173/165”. Add the set if you know it. Your next message starts a new search.',
    '请用卡名和卡牌底部印的卡号来搜，例如“Charizard ex 349/190”或“ピカチュウ 173/165”。知道系列的话也可以加上。你的下一条消息会开始新的搜索。',
    '請用卡名和卡牌底部印的卡號來搜，例如「Charizard ex 349/190」或「ピカチュウ 173/165」。知道系列的話也可以加上。你的下一則訊息會開始新的搜尋。',
    'カード名と、カード下部に印刷された番号で検索してください（例：「Charizard ex 349/190」「ピカチュウ 173/165」）。セットがわかれば付け加えてください。次のメッセージから新しい検索になります。'],
  ['No current catalog record matches all requested card details. Check the name, language, printed release code and collector number, then try again.',
    '目录里没有完全符合这些条件的卡。请检查卡名、语言、系列编号和卡号后再试。', '目錄裡沒有完全符合這些條件的卡。請檢查卡名、語言、系列編號和卡號後再試。',
    '条件をすべて満たすカードがカタログにありません。カード名・言語・セット記号・カード番号を確認して、もう一度お試しください。'],
  ['Your style notes are retained, but the sources do not establish those labels for ranking.',
    '你对风格的描述已记下，但资料来源没有这些标签，所以不能用来排序。', '你對風格的描述已記下，但資料來源沒有這些標籤，所以不能用來排序。',
    'スタイルの希望は記録しましたが、出典にその分類がないため、並べ替えには使えません。'],
  ['The turn was interrupted. Your conversation and saved cards are still here. Send your collection question again, then choose a target separately.',
    '这一轮被中断了。对话和已保存的卡都还在。请再发一次问题，然后再单独选择目标。', '這一輪被中斷了。對話和已儲存的卡都還在。請再發一次問題，然後再另行選擇目標。',
    'このやり取りは中断されました。会話と保存したカードは残っています。もう一度質問を送り、そのあと改めて目標を選んでください。'],
  ['This turn timed out. Your saved cards are unchanged. Retry your question and review the current evidence before setting a target.',
    '这一轮超时了。已保存的卡没有变化。请重试，并在设定目标前查看当前资料。', '這一輪逾時了。已儲存的卡沒有變化。請重試，並在設定目標前查看目前資料。',
    'このやり取りは時間切れになりました。保存したカードは変わっていません。もう一度質問し、目標を設定する前に現在の情報を確認してください。'],
  ['This chat reached the catalog turn limit. Start a new chat to continue; your saved cards remain available.',
    '这个对话已达到目录的轮数上限。请开新对话继续，已保存的卡仍可使用。', '這個對話已達到目錄的輪數上限。請開新對話繼續，已儲存的卡仍可使用。',
    'このチャットはカタログのやり取り回数の上限に達しました。新しいチャットで続けてください。保存したカードはそのまま使えます。'],
  ['That choice needs current scope or evidence. Check the latest prompt before setting a target.',
    '这个选择需要当前的范围或资料。设定目标前请先看最新的提示。', '這個選擇需要目前的範圍或資料。設定目標前請先看最新的提示。',
    'その選択には現在の範囲か情報が必要です。目標を設定する前に最新の案内を確認してください。'],
  ['The catalog snapshot changed. Start a new chat and review the card again before confirming a target.',
    '目录已更新。请开新对话，确认目标前再看一次这张卡。', '目錄已更新。請開新對話，確認目標前再看一次這張卡。',
    'カタログが更新されました。新しいチャットを始め、目標を確定する前にカードをもう一度確認してください。'],
  ['This turn could not finish. Your saved cards remain available. Review the current conversation before setting a target.',
    '这一轮没能完成。已保存的卡仍可使用。设定目标前请先看一下当前对话。', '這一輪沒能完成。已儲存的卡仍可使用。設定目標前請先看一下目前對話。',
    'このやり取りを完了できませんでした。保存したカードはそのまま使えます。目標を設定する前に現在の会話を確認してください。'],
  // The page's card search (mobileAgent.cjs NOT_IN_CATALOG, NOT_AMONG_SHOWN).
  ['I couldn’t find that card in Pot’s catalog. Check the name and the number printed at the bottom of the card.',
    '目录里找不到这张卡。请检查卡名和卡牌底部印的卡号。', '目錄裡找不到這張卡。請檢查卡名和卡牌底部印的卡號。',
    'このカードはカタログに見つかりませんでした。カード名と、カード下部に印刷された番号を確認してください。'],
  ['None of the cards shown match that. Choose one of them, or type the card’s name and number.',
    '显示的卡里没有符合的。请选其中一张，或输入卡名和卡号。', '顯示的卡裡沒有符合的。請選其中一張，或輸入卡名和卡號。',
    '表示中のカードに当てはまるものがありません。その中から選ぶか、カード名と番号を入力してください。'],
  ['Pot’s catalog has Japanese and English cards only.',
    'Pot 的目录只有日文版和英文版的卡。', 'Pot 的目錄只有日文版和英文版的卡。', 'Pot のカタログにあるのは日本語版と英語版のカードだけです。'],
  ['Pot’s search can’t leave cards out, so some of these may be ones you didn’t want.',
    'Pot 的搜索不能排除卡片，所以这里可能有你不想要的卡。', 'Pot 的搜尋不能排除卡片，所以這裡可能有你不想要的卡。', 'Pot の検索では特定のカードを除外できないため、不要なカードが含まれている場合があります。'],
  ['Got it. Compare buying options uses that price limit.',
    '好的。“Compare buying options”会按这个价格上限来比较。', '好的。「Compare buying options」會按這個價格上限來比較。', '承知しました。「Compare buying options」ではこの上限価格を使います。'],
  ['Got it: no price limit is set.', '好的，目前没有设置价格上限。', '好的，目前沒有設定價格上限。', '承知しました。上限価格は設定されていません。'],
  ['Got it: no PSA grade. Compare buying options shows listings of every grade.',
    '好的，不限 PSA 评级。“Compare buying options”会显示所有评级的卖家报价。', '好的，不限 PSA 評級。「Compare buying options」會顯示所有評級的賣家報價。', '承知しました。PSA のグレードは指定しません。「Compare buying options」にすべてのグレードの出品を表示します。'],
  // The catalog's prompts that shoppers meet most (collector_journey.py, collector_discovery.py, collector_recommendation.py).
  ['Which character, illustrator or release would you like to explore, or which shown card do you like?',
    '想看哪个角色、画师或系列？或者，上面哪张卡你喜欢？', '想看哪個角色、畫師或系列？或者，上面哪張卡你喜歡？', 'どのキャラクター・イラストレーター・シリーズを見たいですか？表示中のカードで気になるものはありますか？'],
  ['Clarify the language, printed release code, number or source-declared finish, or start a new collection question.',
    '请说明语言、系列编号、卡号或卡面工艺（例如闪卡、反闪），或者问一个新问题。', '請說明語言、系列編號、卡號或卡面工藝（例如閃卡、反閃），或者問一個新問題。',
    '言語・セット記号・カード番号・加工（ホロなど）のどれかを教えてください。新しい質問をすることもできます。'],
  ['This catalog cannot verify edition or a graded copy. Which base printing should we explore before reviewing copy evidence?',
    '目录无法确认版次或评级卡。先看哪个基础版本，再去看实物资料？', '目錄無法確認版次或評級卡。先看哪個基礎版本，再去看實物資料？',
    'カタログでは初版・再版の区別や鑑定品を確認できません。現物の情報を見る前に、まずどのバージョンのカードを見ますか？'],
  ['This catalog cannot verify PSA or other graded copies. These are base-printing records only; exact printing and grading-copy evidence are required before selection.',
    '目录无法确认 PSA 或其他评级卡。这里只是基础版本的记录；选择前需要具体版本和评级实物的资料。', '目錄無法確認 PSA 或其他評級卡。這裡只是基礎版本的紀錄；選擇前需要具體版本和評級實物的資料。',
    'カタログでは PSA などの鑑定品を確認できません。ここにあるのはカード自体（バージョン）の記録だけです。選ぶ前に、正確なバージョンと鑑定品の情報が必要です。'],
  ['Which character, illustrator or printed set/number should I search? Multiple characters or an unnamed checklist need a clear collection scope.',
    '要搜哪个角色、画师，或哪个系列和卡号？多个角色或没有名称的清单需要明确的范围。', '要搜哪個角色、畫師，或哪個系列和卡號？多個角色或沒有名稱的清單需要明確的範圍。',
    'どのキャラクター・イラストレーター、またはどのセットとカード番号で探しますか？複数のキャラクターや名前のないリストは、範囲をはっきりさせる必要があります。'],
  ['Which exact shown card do you mean? A yes reply cannot select multiple or evidence-blocked candidates.',
    '你指的是上面哪一张卡？只回“是”无法从多张卡或资料不足的卡中选定。', '你指的是上面哪一張卡？只回「是」無法從多張卡或資料不足的卡中選定。',
    '表示中のどのカードのことですか？「はい」だけでは、複数のカードや情報の足りないカードから選べません。'],
  ['Narrow the language, release or character scope; the pool exceeds 10,000 records.',
    '请缩小语言、系列或角色的范围；符合的记录超过 10,000 条。', '請縮小語言、系列或角色的範圍；符合的紀錄超過 10,000 筆。',
    '言語・シリーズ・キャラクターの範囲を絞ってください。該当する記録が 10,000 件を超えています。'],
  ['Like or dismiss a shown card, compare two shown cards, or explicitly choose a catalog record.',
    '可以点“More like this”或“Dismiss”表示喜欢或不感兴趣，也可以比较其中两张，或明确选择一条目录记录。', '可以點「More like this」或「Dismiss」表示喜歡或不感興趣，也可以比較其中兩張，或明確選擇一筆目錄紀錄。',
    '表示中のカードで「More like this」か「Dismiss」を押すか、2枚を比べるか、カタログの記録をはっきり選んでください。'],
  ['Which one language-specific release should we inspect first?',
    '先看哪一个语言版本的系列？', '先看哪一個語言版本的系列？', 'どの言語のシリーズから見ますか？'],
  ['This executor currently searches Japanese and English catalog records. Which of those should we inspect?',
    '目前只能搜日文和英文的目录记录。要看哪一种？', '目前只能搜日文和英文的目錄紀錄。要看哪一種？', '現在は日本語版と英語版のカタログ記録だけを検索できます。どちらを見ますか？'],
  ['Would you like a new character, illustrator or release collection? Your completed collection is context, not an instruction to search it again.',
    '要换一个角色、画师或系列来收集吗？你已完成的收藏只是参考，不会再搜一次。', '要換一個角色、畫師或系列來收集嗎？你已完成的收藏只是參考，不會再搜一次。',
    '別のキャラクター・イラストレーター・シリーズを集めますか？集め終わったコレクションは参考で、もう一度検索するわけではありません。'],
  // Pot's chat notes (conversationText.cjs).
  ['I looked up the card in your price question. Choose its printing, then Compare buying options to see seller asks and, where available, recent sold prices. Your original message is kept above. Seller grade and certificate claims remain unverified.',
    '我查了你问价的那张卡。请选择版本，再点“Compare buying options”查看卖家报价，有数据时也会显示近期成交价。你的原话保留在上面。卖家标注的评级和证书都未经核实。',
    '我查了你問價的那張卡。請選擇版本，再點「Compare buying options」查看賣家報價，有資料時也會顯示近期成交價。你的原話保留在上面。賣家標註的評級和證書都未經核實。',
    '価格を聞かれたカードを調べました。バージョンを選んで「Compare buying options」を押すと、出品価格と、ある場合は最近の成約価格が見られます。元のメッセージは上に残っています。出品者の鑑定や証明書の記載は未確認です。'],
  ['I separated the complete card identity from comparison and safety instructions.',
    '我把完整的卡片信息和比较、安全方面的说明分开处理了。', '我把完整的卡片資訊和比較、安全方面的說明分開處理了。', 'カードの情報と、比較や安全に関する指示を分けて扱いました。'],
  ['I treated the complete card identity as a new catalog question.',
    '我把你给出的完整卡片信息当作一个新问题来查。', '我把你提供的完整卡片資訊當作一個新問題來查。', 'このカードの情報を新しい質問として扱いました。'],
  ['Your original message is kept above. Choose the catalog printing separately; seller grade and certificate claims remain unverified.',
    '你的原话保留在上面。请单独选择版本；卖家标注的评级和证书都未经核实。', '你的原話保留在上面。請另行選擇版本；賣家標註的評級和證書都未經核實。',
    '元のメッセージは上に残っています。バージョンはこのあと個別に選んでください。出品者の鑑定や証明書の記載は未確認です。'],
  ['Your earlier question named a language; this search doesn’t keep it. Add the language to the card if you need it.',
    '你之前的问题注明了语言；这次搜索没有沿用。如果需要，请为这张卡加上语言（如日版）。', '你之前的問題註明了語言；這次搜尋沒有沿用。如有需要，請為這張卡加上語言（如日版）。',
    '前の質問で指定した言語は、今回の検索には引き継いでいません。必要ならカードに言語を付けてください。'],
  // The phone chat's own answers (mobileAgent.cjs).
  ['For this printing, compare listings in the same grade and check the seller’s photos and description before deciding.',
    '比较这个版本的卖家报价时，请选择评级相同的卡，并在决定前查看卖家的照片和说明。',
    '比較這個版本的賣家報價時，請選擇評級相同的卡，並在決定前查看賣家的照片和說明。',
    'このバージョンで同じグレードの出品を比較し、出品者の写真と説明を確認してから決めてください。'],
  ["Pot can't buy a card for you, take payment, track prices or send alerts.",
    'Pot 目前不能帮你买卡、收款、追踪价格或发送提醒。',
    'Pot 目前不能幫你買卡、收款、追蹤價格或發送提醒。',
    'Pot は購入代行、支払い、価格の追跡、通知に対応していません。'],
  ["Choose a PSA grade from 1 to 10 in whole or half steps, such as PSA 8.5.",
    '请输入 1 到 10 之间的 PSA 评级，可以是整数或半分，例如 PSA 8.5。',
    '請輸入 1 到 10 之間的 PSA 評級，可以是整數或半分，例如 PSA 8.5。',
    'PSA グレードは 1 から 10 まで、0.5 刻みで指定してください。例：PSA 8.5。'],
  ["Pot can't track prices or send alerts yet. To see where a card stands today, choose it and then Compare buying options: you'll see current seller asks and, where available, recent sold prices.",
    'Pot 目前还不能追踪价格或发送提醒。想看一张卡现在的行情，请先选择它，再点“Compare buying options”：可以看到当前卖家报价，有数据时也会显示近期成交价。',
    'Pot 目前還不能追蹤價格或發送提醒。想看一張卡現在的行情，請先選擇它，再點「Compare buying options」：可以看到目前賣家報價，有資料時也會顯示近期成交價。',
    'Pot はまだ価格の追跡や通知に対応していません。今の相場を見るには、カードを選んで「Compare buying options」を押してください。現在の出品価格と、ある場合は最近の成約価格が表示されます。'],
  ["Pot can't track prices or send alerts yet. To see where a card stands today, choose it and then Compare buying options: you'll see current seller asks.",
    'Pot 目前还不能追踪价格或发送提醒。想看一张卡现在的行情，请先选择它，再点“Compare buying options”：可以看到当前卖家报价。',
    'Pot 目前還不能追蹤價格或發送提醒。想看一張卡現在的行情，請先選擇它，再點「Compare buying options」：可以看到目前賣家報價。',
    'Pot はまだ価格の追跡や通知に対応していません。今の相場を見るには、カードを選んで「Compare buying options」を押してください。現在の出品価格が表示されます。'],
  ["Pot can't buy a card for you or take payment yet. To buy, open the listing on the seller's own page: in Compare buying options it's under Listing details & photos, Open original listing.",
    'Pot 目前还不能帮你买卡，也不能在这里付款。要买的话，请到卖家自己的页面：在“Compare buying options”里，展开“Listing details & photos”，点“Open original listing”。',
    'Pot 目前還不能幫你買卡，也不能在這裡付款。要買的話，請到賣家自己的頁面：在「Compare buying options」裡，展開「Listing details & photos」，點「Open original listing」。',
    'Pot はまだカードの購入代行や支払いに対応していません。購入するには出品者のページを開いてください。「Compare buying options」の「Listing details & photos」にある「Open original listing」から開けます。'],
  [' For a Shopify store, an offer marked Store checkout opens the store’s own checkout.',
    '如果是 Shopify 店铺，标有“Store checkout”的商品会打开店铺自己的结账页面。', '如果是 Shopify 商店，標有「Store checkout」的商品會開啟商店自己的結帳頁面。',
    'Shopify のストアなら、「Store checkout」と表示された商品からストアの購入手続きページを開けます。'],
  ["Pot can't track prices or send alerts yet, and seller listings are off in this preview.",
    'Pot 目前还不能追踪价格或发送提醒，这个预览版也没有开放卖家报价。', 'Pot 目前還不能追蹤價格或發送提醒，這個預覽版也沒有開放賣家報價。',
    'Pot はまだ価格の追跡や通知に対応していません。このプレビューでは出品情報も表示されません。'],
  ["Pot can't buy a card for you yet, and seller listings are off in this preview. No orders or payments happen here.",
    'Pot 目前还不能帮你买卡，这个预览版也没有开放卖家报价。这里不会下单或付款。', 'Pot 目前還不能幫你買卡，這個預覽版也沒有開放賣家報價。這裡不會下單或付款。',
    'Pot はまだカードの購入代行に対応していません。このプレビューでは出品情報も表示されません。ここで注文や支払いは発生しません。'],
  ["Pot doesn't keep its own price history yet.",
    'Pot 目前还没有自己的历史价格记录。', 'Pot 目前還沒有自己的歷史價格紀錄。', 'Pot にはまだ独自の価格推移データがありません。'],
  ['Open Recent sales in the seller listings. Choose the edition if prompted, then a grade to see its historical sale prices from PokeInvest where available.',
    '在卖家报价里打开“Recent sales”。如果有多个版别，先选版别，再选评级，就能查看 PokeInvest 收录的历史成交价。',
    '在賣家報價裡打開「Recent sales」。如有多個版別，先選版別，再選評級，即可查看 PokeInvest 收錄的歷史成交價。',
    '出品一覧の「Recent sales」を開いてください。版を選ぶ項目があれば版を選び、次にグレードを選ぶと、PokeInvest に記録された過去の成約価格を確認できます。'],
  ['Select an eligible SNKRDUNK or Mercari offer in seller listings to review a Buy&Ship test quote in Pot.',
    '在卖家报价中选择支持询价的 SNKRDUNK 或 Mercari 商品，即可在 Pot 内查看 Buy&Ship 测试报价。',
    '在賣家報價中選擇支援詢價的 SNKRDUNK 或 Mercari 商品，即可在 Pot 內查看 Buy&Ship 測試報價。',
    '出品一覧で対象の SNKRDUNK または Mercari の商品を選ぶと、Pot 内で Buy&Ship のテスト見積もりを確認できます。'],
  [' Price alerts are unavailable.', '目前无法设置价格提醒。', '目前無法設定價格提醒。', '価格通知はご利用いただけません。'],
  [' Compare buying options shows current seller asks.',
    '“Compare buying options”会显示当前卖家报价。', '「Compare buying options」會顯示目前賣家報價。', '「Compare buying options」で現在の出品価格が見られます。'],
  ['I asked the catalog for the card without the grade: it lists card printings, not graded copies.',
    '我在目录里查卡时去掉了评级：目录列的是卡的版本，不是评级卡。', '我在目錄裡查卡時去掉了評級：目錄列的是卡的版本，不是評級卡。',
    'カタログでは鑑定グレードを外してカードを探しました。カタログにあるのはカードのバージョンで、鑑定品ではありません。'],
  [' Seller listings are off in this preview.',
    '这个预览版没有开放卖家报价。', '這個預覽版沒有開放賣家報價。', 'このプレビューでは出品情報は表示されません。'],
  [' Which card or character are you looking for?',
    '你在找哪张卡或哪个角色？', '你在找哪張卡或哪個角色？', 'どのカードやキャラクターを探していますか？'],
  ['Not saved to this chat',
    '未保存到此对话', '未儲存到此對話', 'このチャットには保存されません'],
];
const COLUMN = {'zh-Hans': 1, 'zh-Hant': 2, ja: 3};
// Longest first, so a sentence is never cut by a shorter one inside it.
const ORDERED = [...SENTENCES].sort((a, b) => b[0].length - a[0].length);

// Sentences with a part that changes: a card name, a count, a grade, the shopper's words.
const q = {'zh-Hans': ['“', '”'], 'zh-Hant': ['「', '」'], ja: ['「', '」']};
const TEMPLATES = [
  [/You’ve set (.+?) as your current catalog target\. Physical copy, price and availability remain unverified\./gu, (lang, m, k) => ({
    'zh-Hans': `已将 ${k(m[1])} 设为当前目标。实物、价格和库存都未经核实。`,
    'zh-Hant': `已將 ${k(m[1])} 設為目前目標。實物、價格和庫存都未經核實。`,
    ja: `${k(m[1])} を現在の目標にしました。現物・価格・在庫は未確認です。`})[lang]],
  [/I couldn’t use “(.+?)” to narrow the current results, so they are unchanged\./gu, (lang, m, k) => ({
    'zh-Hans': `我没法用“${k(m[1])}”来缩小当前结果，所以结果没有变。`,
    'zh-Hant': `我沒辦法用「${k(m[1])}」來縮小目前結果，所以結果沒有變。`,
    ja: `「${k(m[1])}」では今の結果を絞り込めなかったので、結果は変わっていません。`})[lang]],
  [/I couldn’t find “(.+?)” in Pot’s catalog\./gu, (lang, m, k) => ({
    'zh-Hans': `我在 Pot 的目录里没找到“${k(m[1])}”。`,
    'zh-Hant': `我在 Pot 的目錄裡沒找到「${k(m[1])}」。`,
    ja: `Pot のカタログで「${k(m[1])}」が見つかりませんでした。`})[lang]],
  [/Your (\S+(?: [A-Z]{3})?) price limit still holds in this chat\. A new one, such as “under \$500”, replaces it\./gu, (lang, m) => ({
    'zh-Hans': `这个聊天里的价格上限 ${m[1]} 仍然有效。说一个新的上限（例如“under $500”）就会替换它。`,
    'zh-Hant': `這個聊天裡的價格上限 ${m[1]} 仍然有效。說一個新的上限（例如「under $500」）就會取代它。`,
    ja: `このチャットの上限価格 ${m[1]} はまだ有効です。新しい上限（例：「under $500」）を伝えると置き換わります。`})[lang]],
  [/Your saved price limit of (\S+(?: [A-Z]{3})?) still holds\. You can change it in Shopping preferences\./gu, (lang, m) => ({
    'zh-Hans': `你保存的价格上限 ${m[1]} 仍然有效。可以在“Shopping preferences”里修改。`,
    'zh-Hant': `你儲存的價格上限 ${m[1]} 仍然有效。可以在「Shopping preferences」裡修改。`,
    ja: `保存された上限価格 ${m[1]} はまだ有効です。「Shopping preferences」で変更できます。`})[lang]],
  [/None of these cards is marked “(.+?)” in Pot’s card data\./gu, (lang, m, k) => ({
    'zh-Hans': `Pot 的卡片资料里，这些卡都没有标注“${k(m[1])}”。`,
    'zh-Hant': `Pot 的卡片資料裡，這些卡都沒有標註「${k(m[1])}」。`,
    ja: `Pot のカードデータでは、この中に「${k(m[1])}」と記載されたカードはありません。`})[lang]],
  [/Pot’s card data doesn’t say whether these are alternate arts too: (.+)\./gu, (lang, m, k) => ({
    'zh-Hans': `Pot 的卡片资料没有写明这些卡是不是异图：${k(m[1])}。`,
    'zh-Hant': `Pot 的卡片資料沒有寫明這些卡是不是異圖：${k(m[1])}。`,
    ja: `次のカードもオルタネートアートかどうかは、Pot のカードデータに記載がありません：${k(m[1])}。`})[lang]],
  [/Here (?:is one source-backed option|are (\d+) source-backed options) for your collection\. Save any you want to revisit, or tell me what to change\./gu, (lang, m) => {
    const n = m[1] || '1';
    return ({'zh-Hans': `这里有 ${n} 个有来源依据的选项。想之后再看的可以保存，或者告诉我要改什么。`,
      'zh-Hant': `這裡有 ${n} 個有來源依據的選項。想之後再看的可以儲存，或者告訴我要改什麼。`,
      ja: `出典に基づく候補が ${n} 件あります。あとで見たいものは保存するか、変えたい点を教えてください。`})[lang];
  }],
  [/I interpreted “([^”]+)” as “Pikachu” for this catalog query\. Your original message is kept above\./gu, (lang, m, k) => ({
    'zh-Hans': `这次查目录时，我把“${k(m[1])}”理解为“Pikachu”。你的原话保留在上面。`,
    'zh-Hant': `這次查目錄時，我把「${k(m[1])}」理解為「Pikachu」。你的原話保留在上面。`,
    ja: `今回のカタログ検索では「${k(m[1])}」を「Pikachu」と読み替えました。元のメッセージは上に残っています。`})[lang]],
  [/I searched for “(.+?)”\. Your original message is kept above\./gu, (lang, m, k) => ({
    'zh-Hans': `我搜索了“${k(m[1])}”。你的原话保留在上面。`, 'zh-Hant': `我搜尋了「${k(m[1])}」。你的原話保留在上面。`,
    ja: `「${k(m[1])}」で検索しました。元のメッセージは上に残っています。`})[lang]],
  [/I read (“[^”]+” as .+?) for the catalog\./gu, (lang, m, k) => {
    const pairs = [...m[1].matchAll(/“([^”]+)” as (.+?)(?=, “|$)/gu)].map(p => [k(p[1]), k(p[2])]);
    const [open, close] = q[lang];
    const listed = pairs.map(([zh, en]) => lang === 'ja' ? `${open}${zh}${close}を ${en}` : `${open}${zh}${close}${lang === 'zh-Hant' ? '當作' : '当作'} ${en}`)
      .join(lang === 'ja' ? '、' : '，');
    return ({'zh-Hans': `我在目录里把${listed} 来查。`, 'zh-Hant': `我在目錄裡把${listed} 來查。`, ja: `カタログでは${listed} として探しました。`})[lang];
  }],
  [/ When you choose a card, Compare buying options looks for PSA (\d{1,2}(?:\.5)?) copies\./gu, (lang, m) => ({
    'zh-Hans': `选好卡后，“Compare buying options”会找 PSA ${m[1]} 的卡。`, 'zh-Hant': `選好卡後，「Compare buying options」會找 PSA ${m[1]} 的卡。`,
    ja: `カードを選ぶと、「Compare buying options」で PSA ${m[1]} を探します。`})[lang]],
  [/Got it: PSA (\d{1,2}(?:\.5)?)\./gu, (lang, m) => ({
    'zh-Hans': `好的：PSA ${m[1]}。`, 'zh-Hant': `好的：PSA ${m[1]}。`, ja: `PSA ${m[1]} ですね。承知しました。`})[lang]],
  [/The seller listings for this card are now filtered to PSA (\d{1,2}(?:\.5)?) claims\./gu, (lang, m) => ({
    'zh-Hans': `这张卡的卖家报价现在只显示标注 PSA ${m[1]} 的。`, 'zh-Hant': `這張卡的賣家報價現在只顯示標註 PSA ${m[1]} 的。`,
    ja: `このカードの出品は、PSA ${m[1]} と記載されたものだけに絞りました。`})[lang]],
];

// The text in the shopper's language, sentence by sentence; unknown sentences and 'en' unchanged. What a template
// carries over (the shopper's own quoted words, a card name) is set aside first, so no sentence inside it is
// translated and its spacing is kept. Spaces are dropped only between two translated sentences.
const KEEP = '\u0003', OPEN = '\u0001', CLOSE = '\u0002';
function localize(value, lang) {
  let text = String(value ?? '');
  const column = COLUMN[lang];
  if (!column || !text) return text;
  const kept = [];
  const keep = part => KEEP + (kept.push(part) - 1) + KEEP;
  for (const [pattern, render] of TEMPLATES) text = text.replace(pattern, (...m) => OPEN + render(lang, m, keep) + CLOSE);
  for (const row of ORDERED) if (text.includes(row[0])) text = text.split(row[0]).join(OPEN + row[column] + CLOSE);
  text = text.replace(new RegExp(CLOSE + '[ \\t]+' + OPEN, 'gu'), CLOSE + OPEN).replace(new RegExp('[' + OPEN + CLOSE + ']', 'gu'), '');
  return text.replace(new RegExp(KEEP + '(\\d+)' + KEEP, 'gu'), (_, i) => kept[Number(i)]);
}

module.exports = { languageAfterRefresh, messageLanguage, chatLanguage, localize, SENTENCES};
