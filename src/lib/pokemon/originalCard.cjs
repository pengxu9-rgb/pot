"use strict";
// What a seller says about a card that is not an original one: "Proxy", "Replica", "Fan made", オリカ. Live 2026-12-25: the
// top offer for Umbreon VMAX 215/203 was "Graded PSA Style … Slab … Proxy" from a proxy shop, $229 with a Store checkout
// button, for a card that sells for about $1,700. Only the seller's own words count, and Pot quotes them: it can't judge
// a card itself, and a listing that says nothing stays a listing to check. Calling an honest seller's card a copy is as
// wrong, so what is not said of the card itself is taken out first: a denial, a warning about fakes, a custom case, a
// card's own name (review of pot#151: 356 titles).
const START = "(?<![\\p{L}\\p{N}])", END = "(?![\\p{L}\\p{N}])", G = "giu";
const word = source => `${START}(?:${source})${END}`;
// Also inside a word: "ProxyCard", "TCGproxy". "PR XY-P" is a promo and "approx." a guess.
const PROXY = `pr[o0]xy|pr[o0]xies?(?!d)|${word("pr[o0]x|p[\\s._*-]r[\\s._*-][o0][\\s._*-]x[\\s._*-]y|pr[*_]xy|prxy")}`;
// "Fake", not "fakes": those are other people's ("beware of fakes").
const COPY = "replicas?|replicated|repro|reproductions?|reproduktion|counterfeits?|fake|bootlegs?|knock[\\s-]?offs?|orica|aceo|imitations?|facsimiles?(?!\\s+signature)|faux|look[\\s-]?alike|dupe\\s+card|fan[\\s-]?(?:made|art)|unofficial|inauthentic|(?:home|self)[\\s-]printed|(?:high[\\s-]quality|collector['’]?s|museum)\\s+copy|carte\\s+fausse|fausse\\s+carte|carta\\s+falsa|r[ée]plique|f[äa]lschung";
const MADE = "(?:custom|hand|home)[\\s-]?(?:made|crafted)|custom(?:i[sz]ed)?|novelty|(?:tribute|placeholder|fantasy)\\s+(?:card|art)";
// "PSA Style Slab", "PSA 10 Style", "graded style". Not "PSA style grading" nor a holder.
const STYLE = "(?:(?:psa|bgs|cgc|beckett)(?:[\\s-]*(?:10|[1-9](?:\\.5)?))?|graded)[\\s-]*(?:(?:style|inspired)(?!\\s+(?:grad\\w+|holders?|cases?|labels?))|like(?=\\s+slab))";
const UNREAL = "(?:not|isn['’]?t|non|(?:this|it)\\s+is\\s+not)[\\s-]*(?:an?\\s+|the\\s+)?(?:real|authentic|genuine|official|original)(?!\\s+(?:mint|error|owner|pack\\w*|wrapper|sleeves?|cases?|box(?:es)?|grades?|graded|sizes?|photos?|pictures?|images?|gold|slab|art\\s+rare)" + END + ")";
const EAST = "オリカ(?!ルコス|ビト)|プロキシ(?!マ)|レプリカ|自作|ハンドメイド|個人製作|非公式(?!大会|戦|イベント)|偽物|にせもの|ニセモノ|贋作|模造品?|複製(?!原画)品?|イミテーション|海賊版|コピー(?:品|カード)|カスタムカード|(?<!センター|公式)オリジナル\\s*(?:ホロ)?カード(?!ファイル|ケース)|ファン(?:アート|メイド)|パロディ|非正規品|(?:正規品|本物|公式品?|純正品?)(?:では|じゃ)(?:ありません|ございません|御座いません|ない)|高仿|精仿|仿品|仿卡|仿制|仿製|仿真|假卡|[盗盜]版|同人(?!イベント|誌|会)|自制|自製|山寨|代打|非(?:原版|官方|正版|正品)|diy\\s*卡";

// Not said of the card. Each is taken out before the words are read. Every repeat is bounded: a title is a stranger's text.
const THING = "cases?|slab\\s+(?:frames?|labels?|sleeves?|stands?|cases?|displays?)|labels?|frames?|framed|holders?|stands?|displays?|sleeves?|box(?:es)?|toploaders?|acrylics?|magnetics?|binders?|albums?|protectors?|play\\s?mats?|light\\s?box|keychains?|charms?|pouch(?:es)?|listings?|orders?|offers?|bids?|bundles?|requests?|quotes?|duty|house|thank\\s+you|notes?|letters?";
const JOIN = "with|w|in|for|and|plus|of";
const DENY = "not|no|non|never|zero|without|isn['’]?t|ain['’]?t|aint|don['’]?t|doesn['’]?t|cannot|can['’]?t|avoid|beware|against|anti|versus|vs\\.?";
const ALSO = `(?:${PROXY})|${COPY}|${MADE}|cop(?:y|ies)|reprints?|repacks?|altered|fakes?`;
const ITEM = `(?:(?:no|not|an?|any)\\s+){0,2}(?:${ALSO})(?:\\s+(?:\\p{L}+\\s+)?cards?)?`;
// The next word of one denial: "fake/replica", "a copy, replica or proxy". After a comma alone the seller says something
// else: "Not a reprint, Proxy".
const NEXT = `\\s*(?:[/&+]|(?:or|and|nor)${END}|,(?=\\s*(?:no|not)\\s|\\s*${ITEM}\\s*(?:,\\s*${ITEM}\\s*){0,3},?\\s*(?:or|and|nor)${END}))\\s*`;
const EASTERN = `(?:${EAST}|コピー)`;
const ASIDE = [
  // Cards and official products named so.
  new RegExp(word("custom\\s+catcher|fake\\s+(?:tears|out)|fan\\s+art\\s+(?:contest|winner)|fake\\s+error|unofficial\\s+(?:name\\s+)?error|replica\\s+decks?|championships?\\s+deck\\s+replicas?"), G),
  /['’"]fake['’"]|ditto\s*\(fake\s+\p{L}+\)|(?<!\p{L})metal\s+replica[^,;|]{0,40}(?:celebrations|upc)(?!\p{L})/giu,
  // "Not a proxy", "no fakes or customs", "we don't sell replicas", "non-proxy". Only words that lead there may stand between:
  // "No Grade Proxy", "No Returns, Replica" and "Proxy Free Shipping" are copies.
  new RegExp(`${START}(?:${DENY})(?:\\s+|(?<=non|anti)-|-(?=proxy))(?:(?:an?|any|the|some|these|this|one|of|cheap|sell|selling|sold|buy|buying|accept|have|do|ever)\\s+){0,4}${ITEM}(?:${NEXT}${ITEM}){0,6}${END}`, G),
  new RegExp(`${START}not\\s+(?:an?\\s+)?(?:psa|bgs|cgc)\\s+style${END}`, G),
  // "Reproduction? No", "real or fake?", "fake-proof", "with free proxy".
  new RegExp(`${START}(?:${ALSO})\\s*\\?\\s*(?:no|nope|not)${END}|${START}real\\s+or\\s+(?:${ALSO})${END}|${START}(?:${ALSO})[\\s-]+proof${END}|(?:\\+|${START}(?:w/|with|plus))\\s*(?:an?\\s+)?free\\s+(?:${ALSO})${END}`, G),
  // A custom case, a handmade stand, a fan art sleeve, custom offers. A proxy with a case is still a proxy.
  new RegExp(`${START}(?:${MADE})\\s+slabs?${END}|${START}(?:${MADE}|fan[\\s-]?(?:made|art))(?:\\s+(?!(?:${JOIN}|${PROXY}|${COPY})${END})[\\p{L}\\p{N}'’-]+){0,4}?\\s+(?:${THING})${END}`, G),
  /(?:オリカ|自作|ハンドメイド|ファンアート)の?[^\s、。,|]{0,8}?(?:ケース|スリーブ|スタンド|ローダー|フレーム|風呂敷|梱包|プレイマット|台座)/gu,
  // "オリカ・レプリカではございません", "偽物は扱っておりません", "偽物なら返金", "不是高仿", "假卡包退". "オリカ 返品不可" is one.
  new RegExp(`${EASTERN}(?:\\s*(?:[・、/／,&や]\\s*)?${EASTERN}){0,5}(?:等|など|品){0,2}\\s*(?:では|じゃ|で)(?:ありません|ございません|御座いません|ない|なく)`, G),
  new RegExp(`${EASTERN}(?:\\s*[・、/／,&や]\\s*${EASTERN}){0,5}(?:等|など|品){0,2}\\s*(?:(?:は?一切)?(?:なし|無し)|(?:でした|だった)ら(?:返|全額)|以外(?!と)|は(?:扱|一切|出品し)|の場合|なら(?:返|ば|全額)|対策|返品可|は?お断り|ご遠慮|勿[扰擾]|包[退赔賠]|必?[赔賠])`, G),
  new RegExp(`(?:不是|[并並絕绝]?非|[絕绝]?[无無]|杜[绝絕]|拒[绝絕]|不[卖賣]|防|反)\\s*(?:高仿|仿品|仿卡|仿制|仿製|假卡|[盗盜]版|山寨|代打)`, G),
];
const SAYS = new RegExp(`(?:${PROXY})|${word(COPY)}|${word(UNREAL)}|${word(STYLE)}|${EAST}|${word(MADE)}`, G);
// Said outright, rather than of how it was made.
const PLAIN = new RegExp(`^(?:${PROXY}|${COPY}|${UNREAL}|${EAST})$`, "iu");
const SHOP = new RegExp(`pr[o0]x(?:y|ies)|${word("orica|fan[\\s-]?made")}|オリカ(?!ルコス)|プロキシ(?!マ)`, "iu");
const text = value => typeof value === "string" ? value.normalize("NFKC").slice(0, 1000) : "";
const aboutCard = value => ASIDE.reduce((rest, pattern) => rest.replace(pattern, match => " ".repeat(match.length)), text(value));

// listed_as (shopifyCatalog.cjs): the product's name says it. Shopify groups shops under one product, so that is not
// quoted as this seller's own word.
// {word, where: "title" | "product" | "shop", plain} when the seller says so, else null.
function soldAsCopy(offer) {
  const title = text(offer?.title), rest = aboutCard(title), said = [...rest.matchAll(SAYS)].map(match => match[0].trim());
  const plain = said.find(own => PLAIN.test(own));
  if (said.length) return {word: plain || said[0], where: offer?.shopify_catalog?.listed_as ? "product" : "title", plain: !!plain};
  const shop = text(offer?.seller?.display_name);
  return SHOP.test(aboutCard(shop)) ? {word: shop.trim(), where: "shop", plain: false} : null;
}
const copyLine = said => said.where === "shop" ? `Sold by “${said.word}”: probably not an original card` :
  `${said.where === "product" ? "This product is listed as" : "The seller’s title says"} “${said.word}”: ${said.plain ? "" : "probably "}not an original card`;

// A word that is sometimes said of real cards too ("reprint" of the official 25th set, "metal card", "altered"), or a copy
// the title denies: the listing stays where it is, and says to look.
// likelyMatch.cjs reads offerEvidence.cjs, which reads this file: required when used.
// So does a listing with a full title of its own under a product called "Proxy": a shop of copies, or a real card grouped
// with them.
const wordingDoubt = offer => soldAsCopy(offer) ? "" : offer?.shopify_catalog?.listed_as
  ? `The product is listed as “${soldAsCopy({title: offer.shopify_catalog.listed_as})?.word || "a copy"}” · check it’s an original card`
  : require("./likelyMatch.cjs").wordingCautions(offer?.title).includes("not an original card")
    ? "The title has a word sellers use for copies · check it’s an original card" : "";

module.exports = {soldAsCopy, copyLine, wordingDoubt};
