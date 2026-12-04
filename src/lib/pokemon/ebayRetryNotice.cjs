"use strict";

async function ebayRetryNotice(response) {
  let upstream = false;
  try { upstream = (await response.json())?.error === "ebay_upstream_usage_limit"; } catch { /* An empty 429 still has a wait time. */ }
  const reason = upstream ? "eBay is limiting requests." : "The eBay search limit was reached.";
  const header = response.headers.get("Retry-After");
  if (!header || !/^[1-9][0-9]{0,8}$/.test(header)) return reason + " Try again later.";
  const seconds = Number(header);
  const unit = seconds < 60 ? "second" : seconds < 3600 ? "minute" : "hour";
  const count = Math.ceil(seconds / (unit === "second" ? 1 : unit === "minute" ? 60 : 3600));
  return reason + " Try again in " + count + " " + unit + (count === 1 ? "." : "s.");
}

module.exports = { ebayRetryNotice };
