import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { demoRuntime, demoCookieName, validDemoSession, requestAllowed, recordDemoEvent } from "@/lib/pokemon/demoRuntime";
const { commerceConfiguration, validateCommerceRequest, validateCommerceResponse, validateCommerceMode,publicReadOperationAllowed } = require("@/lib/pokemon/commerceContract.cjs");
const history=require("@/lib/pokemon/commerceHistory.cjs");
const {runCommerce}=require("@/lib/pokemon/commerceRun.cjs");
const {withOwnerTurn}=require("@/lib/pokemon/stateRequestAdmission.cjs");
const {manualResearchEnabled,syntheticEnabled}=require("@/lib/pokemon/syntheticDemo.cjs");
const {betaScope,principalSession}=require("@/lib/pokemon/betaScope.cjs");
const {orderOperation, reviewToken, validRecipient, validOrderRequest, validOrderResult}=require("@/lib/pokemon/sandboxOrderContract.cjs");
const {sandboxOrderAccess}=require("@/lib/pokemon/sandboxOrderAccess.cjs");
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const json = (status: number, value: unknown) => NextResponse.json(value, { status,
  headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
export async function POST(req: NextRequest, { params }: { params: Promise<{ operation: string }> }) {
  try {
    if (!requestAllowed(req.headers) || req.nextUrl.search) return json(403, { error: "collector_caller_denied" });
    const operation = (await params).operation;
    const isOrder = orderOperation(operation);
    const displayPreview = operation === "quote-preview";
    if (!isOrder && !["quote-preview", "research", "select", "handoff", "recheck-handoff", "psa", "read-certificate", "reference"].includes(operation)) return json(404, { error: "route_not_found" });
    if(operation==="recheck-handoff"&&!syntheticEnabled())return json(403,{error:"read_only_scope"});
    const service = demoRuntime(), session = req.cookies.get(demoCookieName())?.value || "";
    if (!(await validDemoSession(service.directory, session))) return json(403, { error: "collector_caller_denied" });
    const beta=betaScope();
    if (displayPreview && (!beta?.invitedSandboxOrders || !sandboxOrderAccess(beta,req.headers))) return json(403,{error:"read_only_scope"});
    if (isOrder) {
      if (!sandboxOrderAccess(beta, req.headers)) return json(403, {error:"order_scope_unavailable"});
    } else if (!publicReadOperationAllowed(operation)) return json(403,{error:"read_only_scope"});
    const transientEbay=beta?.readOnlyEbay===true;
    if(transientEbay){
      if(operation!=="research")return json(403,{error:"read_only_scope"});
      const principal=req.headers.get("x-pot-beta-principal");
      if(!principal||!/^[a-f0-9]{64}$/.test(principal)||principalSession(principal)!==session)
        return json(403,{error:"collector_caller_denied"});
      if(!beta.ebayReadAvailable)return json(409,{error:"source_window_closed"});
    }
    const reader = req.body?.getReader();
    if (!reader) return json(400, { error: "invalid_commerce_request" });
    const chunks: Uint8Array[] = []; let size = 0;
    try { for (;;) { const r = await reader.read(); if (r.done) break; size += r.value.length;
      if (size > 32768) { await reader.cancel(); return json(413, { error: "request_too_large" }); } chunks.push(r.value); }
    } finally { reader.releaseLock(); }
    let payload; try { payload = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return json(400, { error: "invalid_commerce_request" }); }
    const comparison = Object.hasOwn(payload ?? {}, "comparison_action");
    const comparisonAction = comparison ? payload.comparison_action : undefined;
    if (comparison) {
      const principal = req.headers.get("x-pot-beta-principal");
      const previewRead = operation === "research" && beta?.marketReadPreview === true;
      if ((!beta?.bnsSandboxPreview && !previewRead) || transientEbay || !principal || !/^[a-f0-9]{64}$/.test(principal) ||
          principalSession(principal) !== session) return json(403, {error:"collector_caller_denied"});
      if (!["research", "select", "handoff","quote-preview"].includes(operation)) return json(403, {error:"read_only_scope"});
      if (typeof comparisonAction !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(comparisonAction) ||
          Object.hasOwn(payload,"conversation") || Object.hasOwn(payload,"partner_claim")) return json(400,{error:"invalid_commerce_request"});
      payload={...payload};delete payload.comparison_action;
      if (operation==="research" && (!Array.isArray(payload.platforms) || !payload.platforms.length ||
          !payload.platforms.every((source:unknown)=>source==="snkrdunk"||source==="mercari") ||
          Object.hasOwn(payload,"product_urls"))) return json(400,{error:"invalid_commerce_request"});
      if (operation==="handoff" && payload.forwarder!=="buyship") return json(400,{error:"invalid_commerce_request"});
    }
    if(transientEbay&&(!Array.isArray(payload?.platforms)||payload.platforms.length!==1||
      !["ebay","ebay_us"].includes(payload.platforms[0])))return json(403,{error:"read_only_scope"});
    if(operation==="reference"){
      // Sold-price reference for one catalog printing. Like the Shopify read, it is never passed to
      // beginCommerce/finishCommerce or the durable chat store: PokeInvest's terms forbid redistribution.
      const pokeinvest=require("@/lib/pokemon/pokeinvestServer.cjs");
      if(!pokeinvest.enabled())return json(403,{error:"pokeinvest_disabled"});
      if(!payload||typeof payload!=="object"||Array.isArray(payload)||Object.keys(payload).some(k=>!["card_id","edition","history_grade"].includes(k))||typeof payload.card_id!=="string"||
        ("edition" in payload && !["first","unlimited"].includes(payload.edition))||
        ("history_grade" in payload && !require("@/lib/pokemon/pokeinvestHistory.cjs").historyGradeValid(payload.history_grade)))return json(400,{error:"invalid_commerce_request"});
      const catalog=require("@/lib/pokemon/liveCatalog.cjs").liveCatalog();
      const readCard=(id:string)=>catalog.card(id,req.signal);
      const detail=await readCard(payload.card_id);
      return json(200,await pokeinvest.reference(detail.card,{setName:detail.set?.name??null,detail,readCard,edition:payload.edition,historyGrade:payload.history_grade,signal:req.signal}));
    }
    if(operation==="research"&&Array.isArray(payload?.platforms)&&payload.platforms.includes("shopify")){
      // Catalog terms require query-time results. This read is intentionally
      // never passed to beginCommerce/finishCommerce or the durable chat store.
      const shopify=require("@/lib/pokemon/shopifyCatalogServer.cjs");
      if(!shopify.enabled())return json(403,{error:"shopify_disabled"});
      if(Object.hasOwn(payload,"shopify_graded_search"))
        return json(200,await require("@/lib/pokemon/shopifyGraded.cjs").queryGraded(payload,{signal:req.signal}));
      validateCommerceRequest(operation,payload);
      const {card}=await require("@/lib/pokemon/liveCatalog.cjs").liveCatalog().card(payload.card_id,req.signal);
      return json(200,await shopify.query(payload,{card,signal:req.signal}));
    }
    const hasPartnerClaim=Object.hasOwn(payload ?? {}, "partner_claim");
    const partnerClaim=hasPartnerClaim ? payload.partner_claim : null;
    const partnerOrigin=hasPartnerClaim ? require("@/lib/pokemon/partnerHandoff.cjs").registeredPartnerOrigin() : null;
    if(hasPartnerClaim){
      if(operation!=="sandbox-order" || !require("@/lib/pokemon/partnerHandoff.cjs").validClaim(partnerClaim))
        return json(400,{error:"invalid_commerce_request"});
      if(!partnerOrigin)return json(403,{error:"partner_connection_disabled"});
      payload={...payload};
      delete payload.partner_claim;
    }
    // Independent reviews are issued and redeemed in a distinct, session-bound
    // sidecar namespace. A saved-chat review still requires its original budget.
    const independentOrder = isOrder && Object.hasOwn(payload ?? {}, "comparison_checkout");
    if (independentOrder) {
      if (!beta?.invitedSandboxOrders || payload.comparison_checkout !== true ||
          Object.hasOwn(payload,"conversation_id") || hasPartnerClaim)
        return json(403,{error:"order_scope_unavailable"});
      payload={...payload};delete payload.comparison_checkout;
    }
    const buyerConversation=payload?.conversation_id;
    if(isOrder && Object.hasOwn(payload ?? {}, "conversation_id")){
      if(!require("@/lib/pokemon/shopperOrderBudget.cjs").chatId(buyerConversation))
        return json(400,{error:"invalid_commerce_request"});
      payload={...payload};delete payload.conversation_id;
    }
    const conversation=payload?.conversation;
    const localReadOnly=manualResearchEnabled()&&!conversation&&/^127\.0\.0\.1:[0-9]+$/.test(req.headers.get("host")||"");
    if(localReadOnly&&!["research","psa"].includes(operation))return json(403,{error:"collector_caller_denied"});
    if (isOrder) {
      if (!validOrderRequest(operation, payload)) return json(400, {error:"invalid_commerce_request"});
    } else if(displayPreview && !comparison) {
      // The owner of the retained offer is authenticated by the sidecar. This read never
      // acquires a chat lease or writes a commerce event to the saved conversation.
      if (!require("@/lib/pokemon/shopperOrderBudget.cjs").chatId(payload?.conversation_id))
        return json(400,{error:"invalid_commerce_request"});
      payload={...payload};delete payload.conversation_id;
    } else if(!transientEbay && !comparison){
      if(!localReadOnly)history.context(conversation);
      payload={...payload};delete payload.conversation;
    }
    if (!isOrder) validateCommerceRequest(operation, payload);
    if (comparison && operation==="research") {
      if (!history.catalogAnchor(payload.card_id)) return json(400,{error:"invalid_commerce_request"});
      const {card}=await require("@/lib/pokemon/liveCatalog.cjs").liveCatalog().card(payload.card_id,req.signal);
      if (card?.card_id!==payload.card_id) throw Error("invalid_commerce_response");
      const {cardResearchQuery,researchGradeFilter}=require("@/lib/pokemon/commerceChat.cjs");
      const grade=researchGradeFilter(payload.query);
      payload={...payload,query:cardResearchQuery(card,grade?`PSA ${grade}`:"")};
    }
    if(transientEbay&&!history.catalogAnchor(payload.card_id))return json(400,{error:"invalid_commerce_request"});
    let checkoutBlocked = "";
    const invoke=async(reservation?:{event_id:string;started_at?:number},unsaved?:AbortSignal)=>{
    const config = commerceConfiguration();
    let outgoing = payload;
    if(isOrder && !independentOrder){
      try {
        if(!buyerConversation)throw Error("order_brief_unavailable");
        await service.chats.checkOrderBudget({demoSession:session},{id:buyerConversation,review:payload.review},
          {signal:req.signal,deadline:Date.now()+8000});
      } catch(error) {
        const issue=error instanceof Error && ["order_budget_exceeded","order_budget_currency"].includes(error.message)
          ? error.message : "order_brief_unavailable";
        // A missing acknowledgement can be recovered only after Buy&Ship confirms this exact quote is already ordered.
        checkoutBlocked = issue;
        if (operation === "sandbox-order") {
          if (payload.retry !== true) throw Object.assign(Error(issue),{orderStatus:409});
          outgoing = {...payload,recover_only:true};
        }
      }
    }
    if(partnerOrigin) {
      const state=globalThis.pokemonCreatorGoogleState;
      if(!state?.claimPartnerOrder)
        throw Error("partner_claim_unavailable");
      await state.claimPartnerOrder(session,partnerOrigin,partnerClaim,payload.review);
    }
    const response = await fetch(config.url + "/commerce/" + operation, { method: "POST", redirect: "error", cache: "no-store",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + config.token,
        "X-Commerce-Owner": createHash("sha256").update((comparison || independentOrder ? "pokemon-shopper-comparison:" : "pokemon-commerce:") + session).digest("hex"),
        ...(reservation?{"X-Commerce-Action":reservation.event_id,"X-Commerce-Action-Started":String(reservation.started_at)}:{}) },
      body: JSON.stringify(outgoing), signal: AbortSignal.any([req.signal, ...(unsaved?[unsaved]:[]), AbortSignal.timeout(operation === "research" ? 60000 : isOrder ? 41000 : 25000)]) });
    const bodyReader = response.body?.getReader(); if (!bodyReader) throw Error("commerce_unavailable");
    const parts: Uint8Array[] = []; let length = 0;
    try { for (;;) { const r = await bodyReader.read(); if (r.done) break; length += r.value.length;
      if (length > 1048576) { await bodyReader.cancel(); throw Error("invalid_commerce_response"); } parts.push(r.value); }
    } finally { bodyReader.releaseLock(); }
    const value = JSON.parse(Buffer.concat(parts).toString("utf8"));
    if (!response.ok) {
      if (isOrder) {
        const codes=["order_outcome_unknown","order_scope_unavailable","order_rejected","order_rate_limited",
          "quote_expired","order_conflict","order_review_invalid","order_read_unavailable"];
        const error=codes.includes(value?.error)?value.error:"commerce_unavailable";
        throw Object.assign(Error(error), {orderStatus:[400,403,404,409,410,422,429,503].includes(response.status)?response.status:503});
      }
      const safe = ["source_shared_allowance_exhausted", "source_shared_budget_unavailable", "source_window_closed", "read_only_scope", "grade_review_required", "offer_changed", "offer_unavailable", "refresh_unavailable", "stock_not_confirmed", "selection_expired", "selection_not_found", "invalid_request", "unsupported_url", "unsupported_forwarder", "quote_unavailable"];
      const error=safe.includes(value.error)?value.error:"commerce_unavailable";throw Object.assign(Error(error),{status:response.status===409?409:503});
    }
    if(displayPreview) {
      const total=value?.grand_total;
      if(!value || value.card_id!==payload.card_id || value.offer_id!==payload.offer_id ||
          value.observed_at!==payload.expected_observed_at || value.price_minor!==payload.expected_price_minor ||
          value.currency!==payload.currency || value.destination?.country!==payload.destination.country ||
          value.destination?.state!==payload.destination.state || !(Date.parse(value.expires_at)>Date.now()) ||
          !total || typeof total.currency!=="string" || !/^[A-Z]{3}$/.test(total.currency) ||
          !Number.isSafeInteger(total.subunit_amount) || total.subunit_amount<0)
        throw Error("invalid_commerce_response");
      return {card_id:payload.card_id,offer_id:payload.offer_id,observed_at:value.observed_at,price_minor:value.price_minor,
        currency:value.currency,destination:payload.destination,expires_at:value.expires_at,
        grand_total:{currency:total.currency,subunit_amount:total.subunit_amount}};
    }
    if (isOrder) {
      if (!validOrderResult(value) || payload.order_id && value.order_id!==payload.order_id)
        throw Error("invalid_commerce_response");
      if (checkoutBlocked) {
        delete value.payment;
        if (value.payment_issue === "payment_unavailable") {
          delete value.payment_retry_proof;
          if (value.status) delete value.payment_issue;
          else value.payment_issue = "order_lookup_pending";
        }
      }
      return value;
    }
    if (operation==="handoff" && (Object.hasOwn(value,"sandbox_order_review") || Object.hasOwn(value,"sandbox_order_recipient"))) {
      if (comparison && !beta?.invitedSandboxOrders || !sandboxOrderAccess(beta, req.headers)) {
        delete value.sandbox_order_review;
        delete value.sandbox_order_recipient;
      }
      else if (!reviewToken(value.sandbox_order_review) || !validRecipient(value.sandbox_order_recipient,value.quote?.buyship?.destination) || value.mode!=="on_demand_research" ||
        value.status!=="quote_ready_for_review" || value.forwarder?.id!=="buyship")
        throw Error("invalid_commerce_response");
    }
    validateCommerceResponse(operation, value);
    if (comparison) {
      const allowed = operation==="research" ? payload.platforms : ["snkrdunk","mercari"];
      const offers = operation==="research" ? value.offers : [value.offer];
      if (value.mode!=="on_demand_research" || offers.some((offer:{source:string})=>!allowed.includes(offer?.source)) ||
          operation==="research" && value.platforms.some((platform:{source:string})=>!allowed.includes(platform.source)))
        throw Error("invalid_commerce_response");
    }
    if (operation === "research" && value.card_id !== payload.card_id) throw Error("invalid_commerce_response");
    if (operation === "psa" && value.verification.certificate_number !== payload.certificate_number) throw Error("invalid_commerce_response");
    if (operation === "read-certificate" && (value.offer.offer_id!==payload.offer_id||value.offer.observed_at!==payload.expected_observed_at||value.offer.price_minor!==payload.expected_price_minor||value.offer.currency!==payload.currency)) throw Error("invalid_commerce_response");
    validateCommerceMode(value.mode);
    if(req.signal.aborted)throw Error("commerce_unavailable");
    if(transientEbay&&!betaScope()?.ebayReadAvailable)throw Error("source_window_closed");
    return value;
    };
    // eBay research belongs to the authenticated session and guarded sidecar,
    // without a durable pending marker or an offer in conversation history.
    // The sidecar admits this action to its shared ledger and owns the short-lived
    // offer/selection. No conversation, reusable order authorization or new chat slot is needed.
    // Begin and finish wait their turn behind this owner's other state requests; the provider work between them holds
    // nothing up.
    const ownerTurn=(work:(deadline:number)=>Promise<unknown>,signal?:AbortSignal)=>
      withOwnerTurn(createHash("sha256").update("owner-local-demo:"+session).digest("hex"),work,{signal});
    const value=displayPreview?await invoke():comparison?await invoke({event_id:comparisonAction,started_at:Date.now()}):
      isOrder||localReadOnly||transientEbay?await invoke():await runCommerce({signal:req.signal,
      // Reading listings changes nothing, so it need not wait for the save. A choice or a handoff does.
      early:operation==="research",
      onTiming:(times:object)=>{void recordDemoEvent({kind:"seller_check",operation,...times});},
      begin:(onAccepted?:(reservation:{event_id:string;started_at?:number})=>void)=>ownerTurn(deadline=>service.chats.beginCommerce({demoSession:session},{id:conversation.id,version:conversation.version,request_id:conversation.request_id,operation,request:payload,...(conversation.create?{create:true}:{}),...(conversation.lookups?{lookups:conversation.lookups}:{})},{signal:req.signal,deadline,...(onAccepted?{onAccepted}:{})}),req.signal),
      finish:(reservation:{event_id:string},result:{response?:Record<string,unknown>;error?:string})=>{
        let budgetBinding:unknown;
        if (result.response && Object.hasOwn(result.response,"sandbox_order_review")) {
          budgetBinding=require("@/lib/pokemon/shopperOrderBudget.cjs").reviewBinding(result.response);
          result={...result,response:{...result.response}};
          delete result.response!.sandbox_order_review;
          delete result.response!.sandbox_order_recipient;
        }
        return ownerTurn(deadline=>service.chats.finishCommerce({demoSession:session},{id:conversation.id,event_id:reservation.event_id,operation,request:payload,...result,...(budgetBinding?{budgetBinding}:{})},{signal:AbortSignal.timeout(Math.max(1,deadline-Date.now())),deadline}));},invoke});
    const result = json(200,value);
    if (checkoutBlocked) result.headers.set("X-Pot-Checkout-Blocked",checkoutBlocked);
    return result;
  } catch (e) {
    const code = e instanceof Error ? e.message : "";
    if(code==="partner_request_claimed")return json(409,{error:code});
    if(code==="partner_request_invalid")return json(400,{error:"invalid_commerce_request"});
    if(code==="partner_claim_unavailable")return json(503,{error:code});
    if (e instanceof Error && "orderStatus" in e && typeof e.orderStatus==="number") return json(e.orderStatus,{error:code});
    if(["shopify_rate_limited","shopify_unavailable","shopify_listing_changed","shopify_listing_unavailable","shopify_product_changed","shopify_result_limit"].includes(code))return json(code==="shopify_rate_limited"?429:code.startsWith("shopify_listing_")||code==="shopify_product_changed"?409:503,{error:code});
    if(["pokeinvest_rate_limited","pokeinvest_daily_limit"].includes(code))return json(429,{error:code});
    if(code==="pokeinvest_unavailable")return json(503,{error:code});
    if(["source_shared_allowance_exhausted","source_shared_budget_unavailable","source_window_closed"].includes(code))return json(409,{error:code});
    if(code==="read_only_scope")return json(403,{error:code});
    if(["grade_review_required","chat_version_conflict","logical_turn_in_progress","commerce_check_already_recorded","commerce_reselection_required","commerce_history_limit","commerce_reservation_expired","workspace_retention_limit","offer_changed","offer_unavailable","selection_expired","selection_not_found"].includes(code))return json(409,{error:code});
    return json(code === "invalid_commerce_request" ? 400 : 503, { error:
      ["invalid_commerce_request", "invalid_commerce_response", "commerce_not_configured"].includes(code) ? code : "commerce_unavailable" });
  }
}
