"use strict";
const {createHash}=require("node:crypto");
const {reviewToken,validOrderBasis}=require("./sandboxOrderContract.cjs");
const {effectiveBudget}=require("./shopperRequest.cjs");

const chatId=value=>typeof value==="string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
const digest=value=>createHash("sha256").update(value).digest("hex");
function reviewBinding(response) {
  const quote=response?.quote?.buyship;
  if(!reviewToken(response?.sandbox_order_review)||!validOrderBasis(quote?.quote_id,quote?.grand_total))
    throw Error("invalid_commerce_response");
  return {digest:digest(response.sandbox_order_review),amount:quote.grand_total.subunit_amount,currency:quote.grand_total.currency};
}
function assertBudget(doc,workspace,review) {
  const fingerprint=digest(review);
  const binding=doc.messages.find(m=>m.status==="accepted"&&m.commerce?.status==="quote_ready_for_review"&&
    m.commerceInternal?.orderBudget?.digest===fingerprint)?.commerceInternal.orderBudget;
  if(!binding || doc.pending || doc.commercePending || doc.workspaceId && !workspace?.result?.preferences)
    throw Error("order_brief_unavailable");
  const prefs=workspace?.result?.preferences;
  // The limit the shopper typed in this chat guards the order, as the card hub shows it; else the saved one (structural
  // review 2026-12-09: "$1,500 · this chat" showed in the hub but the order read only saved preferences).
  if(prefs?.budget_minor!=null&&(!Number.isSafeInteger(prefs.budget_minor)||prefs.budget_minor<=0))throw Error("order_brief_unavailable");
  const budget=effectiveBudget(doc.shopperRequest,prefs);
  if(!budget)return;
  if(!Number.isSafeInteger(binding.amount)||binding.amount<0)throw Error("order_brief_unavailable");
  if(budget.currency!==binding.currency)throw Error("order_budget_currency");
  if(binding.amount>budget.minor)throw Error("order_budget_exceeded");
}
module.exports={chatId,reviewBinding,assertBudget};
