"use strict";
const {createHash}=require("node:crypto");
const {partnerOrigin,validClaim}=require("./partnerHandoff.cjs");
const {reviewToken}=require("./sandboxOrderContract.cjs");

function fail(message) { throw Error(message); }
function digest(values) {return createHash("sha256").update(JSON.stringify(values)).digest("hex");}

// The commerce sidecar authenticates this grant before contacting the provider.
// Here the grant fingerprint also prevents a changed grant reusing a claim.
function matchesReview(claim, review) {
  if(!reviewToken(review))return false;
  try {
    const [source,,quote]=JSON.parse(Buffer.from(review.split(".")[0],"base64url").toString("utf8"));
    return source===claim.marketplace && quote.quote_id===claim.quote_id && quote.destination?.country==="US" &&
      quote.destination.state==="CA" && quote.currency==="USD" && quote.grand_total?.currency==="USD" &&
      quote.grand_total.subunit_amount===claim.amount_minor;
  } catch {return false;}
}

async function admitPartnerOrder({backend,prefix,owner,origin,claim,review,deadline}) {
  if(!partnerOrigin(origin) || !validClaim(claim) || claim.origin!==origin ||
     !/^[a-f0-9]{64}$/.test(owner) || !matchesReview(claim,review))fail("partner_request_invalid");
  const id=digest([origin,claim.request_id.toLowerCase()]);
  const key=prefix+"owners/"+owner+"/partner_order_claims/"+id+".json";
  const fingerprint=digest([claim.card_id,claim.limit_minor,claim.marketplace,claim.listing_id,
    claim.quote_id,claim.amount_minor,review]);
  // Persist a one-way fingerprint only. The capability and buyer criteria never enter this object.
  const expected={schema:"pot.partner-order-claim.v1",fingerprint};
  let row;
  try {
    row=await backend.read(key,deadline);
    if(!row){
      try {await backend.write(key,expected,0,deadline);return;}
      catch {
        // Includes an ambiguous write outcome and a concurrent create in another instance.
        row=await backend.read(key,deadline);
      }
    }
  } catch {fail("partner_claim_unavailable");}
  if(!row || row.value?.schema!==expected.schema || !/^[0-9a-f]{64}$/.test(row.value.fingerprint))fail("partner_claim_unavailable");
  if(row.value.fingerprint!==fingerprint)fail("partner_request_claimed");
}
module.exports={admitPartnerOrder};
