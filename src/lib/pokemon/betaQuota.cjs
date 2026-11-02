"use strict";
const {createHash}=require("node:crypto");
const {createStateRequestAdmission}=require("./stateRequestAdmission.cjs");
const {createGoogleObjectBackend}=require("./googleObjectBackend.cjs");
const fail=(code,retryAfter,reason)=>{throw Object.assign(Error(code),{code,retryAfter,reason});};
const POLICIES=Object.freeze([{name:"account",minute:30,day:300},{name:"global",minute:60,day:600}]);
function createBetaQuota({config,backend,now=Date.now,onFailure=()=>{}}={}){
  if(config?.scope!=="beta"||!config.bucket||config.namespace!=="beta-v1")throw Error("invalid_beta_configuration");
  const report=value=>{try{onFailure(value);}catch{}};
  backend=backend||createGoogleObjectBackend({...config,ioMs:8000,mutationIntervalMs:1000,rateLimitRetryMs:1000,onFailure:value=>report({stage:"storage",...value})});
  // Queue the complete read/CAS reservation, not merely each object write.
  // Otherwise sibling reads all keep the same stale generation while their
  // paced writes repeatedly conflict. Cross-replica CAS checks still apply.
  const admission=createStateRequestAdmission({now});
  const owner=key=>createHash("sha256").update("beta-quota:"+key).digest("hex");
  async function reserve(key,policy,deadline){
    for(let attempt=0;attempt<6;attempt++){
      if(now()>=deadline)fail("beta_limit_unavailable",undefined,"deadline");
      const minute=Math.floor(now()/60000),day=Math.floor(now()/86400000),old=await backend.read(key,deadline);
      if(old&&(!old.value||Object.keys(old.value).sort().join(",")!=="day,dayCount,minute,minuteCount"||
        !Object.values(old.value).every(v=>Number.isSafeInteger(v)&&v>=0)||old.value.minute>minute||old.value.day>day))fail("beta_limit_unavailable",undefined,"invalid_record");
      const minuteCount=old?.value.minute===minute?old.value.minuteCount:0,dayCount=old?.value.day===day?old.value.dayCount:0;
      if(dayCount>=policy.day)fail("beta_usage_limit",Math.ceil(((day+1)*86400000-now())/1000));
      if(minuteCount>=policy.minute)fail("beta_usage_limit",Math.ceil(((minute+1)*60000-now())/1000));
      try{await backend.write(key,{minute,day,minuteCount:minuteCount+1,dayCount:dayCount+1},old?.generation||"0",deadline);return;}
      catch(error){if(error.code!=="state_version_conflict")throw error;}
    }
    fail("beta_limit_unavailable",undefined,"cas_conflicts");
  }
  return {async admit(principal,{signal}={}){
    if(typeof principal!=="string"||!/^[a-f0-9]{64}$/.test(principal))fail("beta_account_required");
    const started=now(),deadline=started+8000;let policy=POLICIES[0];
    try{
      // Deadlines include queue time. A partial/unknown outcome is never refunded.
      for(policy of POLICIES){
        const key=config.namespace+"/rate/"+(policy.name==="account"?"account-"+principal:policy.name)+".json";
        await admission.run(owner(key),()=>reserve(key,policy,deadline),signal,deadline);
      }
    }catch(error){
      const codes=["beta_usage_limit","beta_limit_unavailable","state_timeout","state_unavailable","state_auth_unavailable","state_version_conflict","state_storage_limit","logical_turn_in_progress","catalog_cancelled"];
      const reasons=["deadline","invalid_record","cas_conflicts"];
      report({stage:"reservation",policy:policy.name,code:codes.includes(error?.code)?error.code:"state_unavailable",...(reasons.includes(error?.reason)?{reason:error.reason}:{}),duration_ms:Math.max(0,now()-started)});
      throw error;
    }
  }};
}
module.exports={createBetaQuota,POLICIES};
