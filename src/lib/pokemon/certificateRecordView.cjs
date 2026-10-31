"use strict";
const {validatePsaVerification}=require("./commerceContract.cjs");
const IDENTITY_FIELDS=["subject","card_number","year","brand","variety"];
const gradeValue=value=>typeof value==="string"?({"gem mt 10":"10","gem-mt 10":"10","gem mint 10":"10","mint 9":"9"}[value.normalize("NFKC").trim().toLowerCase()]||value.normalize("NFKC").trim().replace(/^(10|[1-9])\.0$/,"$1")):null;

// This is a view of a bounded server record lookup, not a grade, authenticity
// decision or a new permission to select/pay for an offer.
function certificateRecordView(offer,result,clock=Date.now()) {
  const claim=offer?.certificate?.number_claim||offer?.certificate_number_claim||null;
  const base={label:claim?"Number claimed · unchecked":"Number not reported",matched:false,
    gradeMatched:false,identityMatched:false,blocked:false,recordFound:false};
  if(!result)return base;
  try{validatePsaVerification(result);}catch{return {...base,label:"Record evidence invalid",blocked:true};}
  if(result.status==="mismatch"||result.comparison.status==="mismatch")return {...base,label:"Record mismatch",blocked:true};
  if(result.status==="not_found")return {...base,label:"No record found",blocked:true};
  if(result.status==="invalid")return {...base,label:"Number invalid",blocked:true};
  if(result.status!=="found")return {...base,label:"Lookup unavailable"};
  if(offer?.grade?.company!=="PSA")return {...base,label:"PSA record does not verify this grader",blocked:true};
  if(claim&&claim!==result.certificate_number)return {...base,label:"Certificate number differs from listing",blocked:true};
  const checked=Date.parse(result.checked_at),expires=Date.parse(result.expires_at);
  if(!Number.isFinite(clock)||!Number.isFinite(checked)||!Number.isFinite(expires)||checked>clock||expires<=clock||expires<=checked)
    return {...base,label:"Record check expired or undated"};
  if(!claim)return {...base,label:"PSA record found · listing link unconfirmed",recordFound:true};
  const fields=new Set(result.comparison.matched_fields);
  // Currently the server compares only grade. A one-field match is never a
  // full identity match, even if the provider's lookup itself succeeded.
  const comparable=result.comparison.status==="matched"&&!result.comparison.missing_fields.length;
  const gradeMatched=comparable&&fields.has("grade")&&gradeValue(result.record.grade)===gradeValue(offer.grade.value)&&gradeValue(offer.grade.value)!==null;
  if(comparable&&fields.has("grade")&&!gradeMatched)return {...base,label:"Record grade differs from listing",blocked:true,recordFound:true};
  const identityMatched=comparable&&IDENTITY_FIELDS.every(f=>fields.has(f)&&typeof result.record[f]==="string"&&result.record[f].trim());
  return {...base,recordFound:true,gradeMatched,identityMatched,matched:gradeMatched&&identityMatched,
    label:gradeMatched&&identityMatched?"PSA record fields matched · physical copy unchecked":
      gradeMatched?"PSA grade field matched · card identity unchecked":"PSA record found · comparison incomplete"};
}
module.exports={certificateRecordView};
