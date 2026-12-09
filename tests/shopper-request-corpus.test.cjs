"use strict";
// Every message the six pot#117 reviews raised, with what a chat that already holds "under $1500" keeps after it: a new
// limit (code amount) or "keep". Only a limit word right beside an amount with its currency sets one; anything else typed
// leaves the chat's limit as it is (the saved budget still guards every order). A wrong limit is worse than none.
const test = require("node:test");
const assert = require("node:assert/strict");
const R = require("../src/lib/pokemon/shopperRequest.cjs");

const CORPUS = `
Umbreon VMAX alt art Evolving Skies PSA 9 under $1500 | USD 1500
Charizard up to 1,500 USD | USD 1500
Mew ex $40 or less | USD 40
budget $300 for Pikachu | USD 300
Gengar under $99.5 | USD 99.5
Pikachu under HK$500 | HKD 500
Pikachu under CA$40 | CAD 40
Pikachu under A$40 | AUD 40
Pikachu under 500 HKD | HKD 500
Japanese Charizard ex SAR from 151 PSA 10 under ¥50,000 | JPY 50000
ピカチュウ 50000円以下 | JPY 50000
皮卡丘 预算 800港币 | HKD 800
Pikachu under ¥300 人民币 | CNY 300
Umbreon under €200 | EUR 200
Mew no more than ₩300,000 | KRW 300000
100,000원 이하 | KRW 100000
PSA 10 won't sell under $500 | USD 500
Charizard's PSA 10 under $500 | USD 500
Umbreon VMAX 215/203 PSA 10 under US$3,000 | USD 3000
under $1,500.00 | USD 1500
＄１５００以下 | keep
under ＄１５００ | USD 1500
under 800 US dollars | USD 800
帮我找日版PSA10，300美元以下的卡 | USD 300
Pikachu 025/165，500美元以内 | USD 500
PSA 10s under $300 | USD 300
show me japanese psa 10s under $300 excluding shipping | USD 300
can I get a Charizard PSA 10 under $500 | USD 500
looking for 90s Charizard under $500 | USD 500
s4a Pikachu under $50 | USD 50
under $500 USD | USD 500
¥50000 JPY or less | JPY 50000
under €500 EUR | EUR 500
my budget is now $1000 | USD 1000
$1000 at most | USD 1000
not more than $1000 | USD 1000
price limit $1000 | USD 1000
PSA 10 $500 max | USD 500
Charizard 4/102 $500 or less | USD 500
ブラッキー VMAX HR PSA 10 5万円以下 | JPY 50000
予算5万円 | JPY 50000
3万円まで | JPY 30000
리자몽 PSA 10 50만원 이하 | KRW 500000
예산 50만원 이하 | KRW 500000
50만원까지 | KRW 500000
50만원이하 | KRW 500000
최대 50만원 | KRW 500000
예산 50만원 | KRW 500000
1万5000円以下 | JPY 15000
2万3000円まで | JPY 23000
3万5000円以内 | JPY 35000
15만5000원 이하 | KRW 155000
under ¥5万 | JPY 50000
under $1.5k | USD 1500
Umbreon VMAX 215 $1500 max | USD 1500
Mew 151 $100 max | USD 100
ピカチュウ 151 5000円以下 | JPY 5000
月亮伊布 PSA 10 300美元以下 | USD 300
喷火龙 PSA 10 500美元以下 | USD 500
PSA 9 300美元以内 | USD 300
PSA 10 500 dollars max | USD 500
Umbreon PSA 10 800 USD max | USD 800
PSA 10 500 euros max | EUR 500
PSA 10 800円以下 | JPY 800
リザードン PSA 10 150,000円以下 | JPY 150000
Charizard PSA 10 150,000 yen max | JPY 150000
리자몽 PSA 10 500,000원 이하 | KRW 500000
Charizard 4/102 PSA 9 500 dollars max | USD 500
预算是500美元 | USD 500
maximum of $500 | USD 500
under $800 Canadian | keep
under $800 (HK) | keep
under 800 dollars Canadian | keep
HK $800 or less | keep
S $300 or below | keep
港$800以下 | keep
under $800 HKD | keep
under $1 500 | keep
under $2 000 total | keep
under $1.500 | keep
under €1.500,00 | keep
under $1500.999 | keep
under $1,5000 | keep
under $3 grand | keep
under $1e3 | keep
不超过¥5万 | keep
预算¥500 | keep
港币800元以下 | keep
皮卡丘 PSA10，800元以下 | keep
想搵PSA10皮卡丘，$800以下 | keep
budget $200-300 | keep
under $2-3k | keep
under $15 hundred | keep
under $5000 MXN | keep
under $500 Macau | keep
月亮伊布 PSA 10,300美元以下 | keep
Umbreon PSA 9,500 USD or less | keep
PSA 10 under 1500 | keep
actually under $800 HKD | keep
change my budget to $800 HKD | keep
lower it to $800 HKD | keep
set the budget to $800 HKD | keep
raise it to $2000 CAD | keep
reduce it to $500 MXN | keep
under $800 k thanks | keep
budget $500 k | keep
no budget | keep
forget the budget | keep
no limit | keep
Charizard PSA 10, no limit | keep
remove the limit | keep
forget my limit | keep
不要预算 | keep
no less than $500 | keep
not under $500 | keep
Is it worth over $1000? | keep
Umbreon VMAX alt art Evolving Skies PSA 9, is it worth more than $1200? | keep
sold for over $1000 last week | keep
Prices are over $1000 now, any cheaper ones? | keep
Any listing lower than the $900 one? | keep
Why is this one $2000? Others are lower | keep
What's the max price paid for Umbreon PSA 10, around $3000? | keep
Will Moonbreon PSA 10 go over $3000? | keep
Kalos cap Pikachu PSA 10 $500 | keep
Show me PSA 10 Charizard over $500 | keep
would you pay more than $500 for this? | keep
did anyone pay more than $5000 for Charizard? | keep
I'm happy to pay more than $500 for a PSA 10 | keep
I'd pay over $500 for a good one | keep
willing to spend over $1000 | keep
Is there no limit on quantity? | keep
cancel my limit order | keep
PSA 8 or below | keep
grade 9 or under | keep
PSA 9以下 | keep
PSA10まで | keep
up to 3 copies | keep
max 2 please | keep
no more than 3 cards | keep
under 10 cards | keep
3枚まで | keep
最多3张 | keep
100HP以下 | keep
2016年まで | keep
Umbreon VMAX 215/203 | keep
Umbreon VMAX 215/203 PSA 10 | keep
Mew ex SAR [SV2a 205/165] | keep
Pikachu $20 | keep
booster box under 5 pounds | keep
PSA 10k | keep
10k gold Pikachu | keep
1.5k sold this week | keep
s12a 1k | keep
max 4k photos | keep
up to 4k images please | keep
under 5k views | keep
sellers with under 1k feedback | keep
PSA 10 pop under 1k | keep
5만원짜리 피카츄 | keep
만나서 반가워요 | keep
What about the Umbreon V 189/203? | keep
// Slice 2 (the chat model reads these): a limit said in other words leaves the chat's limit as it is for now.
lower it to $1000 | keep
change my budget to $1000 | keep
nothing over $1000 | keep
cap it at $1000 | keep
raise my budget to $2000 | keep
预算改成1000美元 | keep
I don't want to pay more than $500 | keep
I won't spend any more than $500 | keep
Nothing more than $800 please | keep
My budget is around $1200 | keep
budget ~$1200 | keep
my max is $500 | keep
$500 is my max | keep
$500 is my limit | keep
budget's $500 | keep
don't go over $500 | keep
can't go over $500 | keep
I don't want anything over $500 | keep
Don't show anything over $800 | keep
I wouldn't pay more than $500 | keep
I'm not willing to pay more than $500 | keep
change my budget from $1500 to $1000 | keep
不要超过500美元 | keep
예산은 50만원 | keep
1万5千円以下 | keep
// Sixth review: questions, set names, offers and floors set no limit.
Base Set Charizard at $400 or $550, which is better? | keep
Is a Base Set Charizard at $400 a good deal? | keep
Evolving Skies set ETB at $120 or $140? | keep
can you make an offer at $450 instead of $500? | keep
make an offer at $500 | keep
Can the seller drop to $400 from $450? | keep
will it drop to $500? | keep
I keep seeing Moonbreon at $3000, is that normal? | keep
Celebrations set at $120 is that fair? | keep
Do you have anything over $1000? | keep
Show me anything over $500 | keep
they don't go over $500 usually | keep
I'd pay over $500 for a good one | keep
actually under 1k | keep
under 2k | keep
预算1万 | keep
no limit for PSA 10s | keep
remove the limit of 2 per order | keep
under $500 + shipping | USD 500
under $500+shipping | USD 500
max $500 + tax | USD 500
$500+ PSA 10 Charizard | keep
5万円未満 | JPY 50000
50만원 이내 | KRW 500000
my budget is now $1000 | USD 1000
price limit $1000 | USD 1000
maximum of $500 | USD 500
预算是500美元 | USD 500
under 1 500 dollars | keep
under $800 in Hong Kong dollars | keep
// Seventh review: 万/만 only against the digits; "1万5" unread; floors and exclusions; "yuan" is renminbi.
포켓몬 151 만원 이하 | keep
PSA 10 만원 이하 | keep
ポケモン151 万円以下 | keep
预算1万5港币 | keep
1万5日元以下 | keep
2万3日元以内 | keep
1万5000円以下 | JPY 15000
不低于500美元 | keep
不低於500美元 | keep
不要500美元以下的 | keep
500美元以下的不要 | keep
5万円以下じゃないやつ | keep
50만원 이하 말고 | keep
50만원 이하는 빼고 | keep
under ¥500 yuan | CNY 500
budget ¥3000 yuan | CNY 3000
nothing under $100, those are fake | keep
avoid anything below $100 | keep
don't show anything under $500 | keep
I don't want under $500 ones | keep
no cards under $50 | keep
none under $500 | keep
`;

const expected = line => {
  const [text, want] = line.split(" | ");
  return {text, want};
};

test("every reviewed message keeps, sets or clears the chat's limit as a shopper means it (pot#117 reviews 1-6)", () => {
  const before = R.foldShopperRequest(R.EMPTY, "Umbreon PSA 9 under $1500");
  const wrong = [];
  for (const {text, want} of CORPUS.trim().split("\n").filter(line => !line.startsWith("//")).map(expected)) {
    const after = R.foldShopperRequest(before, text).budget;
    let got;
    if (after && after !== before.budget && !(after.minor === before.budget.minor && after.currency === before.budget.currency && R.typedBudget(text) === null))
      got = `${after.currency} ${after.minor / 10 ** (after.currency === "JPY" || after.currency === "KRW" ? 0 : 2)}`;
    else got = "keep";
    if (got !== want) wrong.push(`${text}  →  ${got} (want ${want})`);
  }
  assert.deepEqual(wrong, []);
});
