"use strict";
// Every message the five pot#117 reviews raised, with what a chat that already holds "under $1500" keeps after it:
// a limit (code amount), "keep" (the $1500 stays, nothing was asked), "none" (cleared by a withdrawal), or "unread"
// (cleared, and Pot says it could not read the limit). A wrong limit is worse than none; a price question changes nothing.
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
＄１５００以下 | unread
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
lower it to $1000 | USD 1000
change my budget to $1000 | USD 1000
my budget is now $1000 | USD 1000
$1000 at most | USD 1000
not more than $1000 | USD 1000
nothing over $1000 | USD 1000
cap it at $1000 | USD 1000
price limit $1000 | USD 1000
raise my budget to $2000 | USD 2000
预算改成1000美元 | USD 1000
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
I don't want to pay more than $500 | USD 500
I won't spend any more than $500 | USD 500
Nothing more than $800 please | USD 800
My budget is around $1200 | USD 1200
budget ~$1200 | USD 1200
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
my max is $500 | USD 500
$500 is my max | USD 500
$500 is my limit | USD 500
maximum of $500 | USD 500
budget's $500 | USD 500
don't go over $500 | USD 500
can't go over $500 | USD 500
I don't want anything over $500 | USD 500
Don't show anything over $800 | USD 800
under $800 Canadian | unread
under $800 (HK) | unread
under 800 dollars Canadian | unread
HK $800 or less | unread
S $300 or below | unread
港$800以下 | unread
under $800 HKD | unread
under $1 500 | unread
under $2 000 total | unread
under $1.500 | unread
under €1.500,00 | unread
under $1500.999 | unread
under $1,5000 | unread
under $3 grand | unread
under $1e3 | unread
不超过¥5万 | unread
预算¥500 | unread
港币800元以下 | unread
皮卡丘 PSA10，800元以下 | unread
想搵PSA10皮卡丘，$800以下 | unread
budget $200-300 | unread
under $2-3k | unread
under $15 hundred | unread
under $5000 MXN | unread
under $500 Macau | unread
月亮伊布 PSA 10,300美元以下 | unread
Umbreon PSA 9,500 USD or less | unread
PSA 10 under 1500 | unread
actually under $800 HKD | unread
change my budget to $800 HKD | unread
lower it to $800 HKD | unread
set the budget to $800 HKD | unread
raise it to $2000 CAD | unread
reduce it to $500 MXN | unread
under $800 k thanks | unread
budget $500 k | unread
no budget | none
forget the budget | none
no limit | none
Charizard PSA 10, no limit | none
remove the limit | none
forget my limit | none
不要预算 | none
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
`;

const expected = line => {
  const [text, want] = line.split(" | ");
  return {text, want};
};

test("every reviewed message keeps, sets or clears the chat's limit as a shopper means it (pot#117 reviews 1-5)", () => {
  const before = R.foldShopperRequest(R.EMPTY, "Umbreon PSA 9 under $1500");
  const wrong = [];
  for (const {text, want} of CORPUS.trim().split("\n").map(expected)) {
    const after = R.foldShopperRequest(before, text).budget;
    const unread = R.limitUnread(text);
    let got;
    if (after && after !== before.budget && !(after.minor === before.budget.minor && after.currency === before.budget.currency && R.typedBudget(text) === null))
      got = `${after.currency} ${after.minor / 10 ** (after.currency === "JPY" || after.currency === "KRW" ? 0 : 2)}`;
    else if (after) got = "keep";
    else got = unread ? "unread" : "none";
    if (got !== want) wrong.push(`${text}  →  ${got} (want ${want})`);
  }
  assert.deepEqual(wrong, []);
});
