"use strict";
const {createHash}=require("node:crypto");
const {createStateRequestAdmission}=require("./stateRequestAdmission.cjs");
const {createGoogleObjectBackend}=require("./googleObjectBackend.cjs");
const fail=(code,retryAfter,reason)=>{throw Object.assign(Error(code),{code,retryAfter,reason});};
const POLICIES=Object.freeze([{name:"account",minute:30,day:300},{name:"global",minute:60,day:600}]);
// Calls counted in one storage write. Writes of one counter are a second apart, so calls sent together waited one second
// each (live 2026-12-24: four calls of one price check took 0.7 to 2.8 s each before any work).
const BLOCK=8,MAX_HELD=1024;
const {LISTINGS_PER_SEARCH,callsPerPage}=require("./ebaySearchConfig.cjs");
function createBetaQuota({config,backend,now=Date.now,onFailure=()=>{},ebayPolicy}={}){
  if(config?.scope!=="beta"||!config.bucket||config.namespace!=="beta-v1")throw Error("invalid_beta_configuration");
  let ebayPolicies, reservation;
  if(ebayPolicy!==undefined){
    const {minute,day,pageSize=LISTINGS_PER_SEARCH}=ebayPolicy??{};
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > LISTINGS_PER_SEARCH) throw Error("invalid_ebay_quota_policy");
    reservation=callsPerPage(pageSize);
    if(![minute,day].every(limit=>Number.isSafeInteger(limit)&&limit>=reservation))
      throw Error("invalid_ebay_quota_policy");
    const account=POLICIES[0];
    ebayPolicies=[
      {name:"ebay-account",minute:Math.min(minute,account.minute*reservation),
        day:Math.min(day,account.day*reservation)},
      {name:"ebay-browse",minute,day},
    ];
  }
  const report=value=>{try{onFailure(value);}catch{}};
  function reportReservationFailure(policy,error,started){
    const codes=["beta_usage_limit","beta_limit_unavailable","state_timeout","state_unavailable","state_auth_unavailable","state_version_conflict","state_storage_limit","logical_turn_in_progress","catalog_cancelled"];
    const reasons=["deadline","invalid_record","cas_conflicts"];
    report({stage:"reservation",policy:policy.name,code:codes.includes(error?.code)?error.code:"state_unavailable",...(reasons.includes(error?.reason)?{reason:error.reason}:{}),duration_ms:Math.max(0,now()-started)});
  }
  backend=backend||createGoogleObjectBackend({...config,ioMs:8000,mutationIntervalMs:1000,rateLimitRetryMs:1000,onFailure:value=>report({stage:"storage",...value})});
  // Queue the complete read/CAS reservation, not merely each object write.
  // Otherwise sibling reads all keep the same stale generation while their
  // paced writes repeatedly conflict. Cross-replica CAS checks still apply.
  const admission=createStateRequestAdmission({now});
  const owner=key=>createHash("sha256").update("beta-quota:"+key).digest("hex");
  const validRecord=(value,minute,day)=>!!value&&Object.keys(value).sort().join(",")==="day,dayCount,minute,minuteCount"&&
    Object.values(value).every(v=>Number.isSafeInteger(v)&&v>=0)&&value.minute<=minute&&value.day<=day;
  async function reserve(key,policy,deadline,quantity=1,assertActive){
    for(let attempt=0;attempt<6;attempt++){
      assertActive?.();
      if(now()>=deadline)fail("beta_limit_unavailable",undefined,"deadline");
      const readStartedAt=now();
      let old;
      try{old=await backend.read(key,deadline);}
      catch(error){
        // A peer can replace the generation between GCS metadata and media reads.
        if(!assertActive||error.code!=="state_version_conflict")throw error;
        continue;
      }
      assertActive?.();
      const reservedAt=assertActive?now():readStartedAt;
      const minute=Math.floor(reservedAt/60000),day=Math.floor(reservedAt/86400000);
      if(old&&!validRecord(old.value,minute,day))fail("beta_limit_unavailable",undefined,"invalid_record");
      const minuteCount=old?.value.minute===minute?old.value.minuteCount:0,dayCount=old?.value.day===day?old.value.dayCount:0;
      if(dayCount>policy.day-quantity)fail("beta_usage_limit",Math.ceil(((day+1)*86400000-now())/1000));
      if(minuteCount>policy.minute-quantity)fail("beta_usage_limit",Math.ceil(((minute+1)*60000-now())/1000));
      try{await backend.write(key,{minute,day,minuteCount:minuteCount+quantity,dayCount:dayCount+quantity},old?.generation||"0",deadline);}
      catch(error){if(error.code!=="state_version_conflict")throw error;continue;}
      assertActive?.();
      return;
    }
    fail("beta_limit_unavailable",undefined,"cas_conflicts");
  }
  // Shopper calls. A block counts against the day at once, before any of it is used, so the day's limit holds across
  // instances and restarts; what a stopped instance had left is lost, never given back. The minute counts calls really
  // made: those since the last write are added to the count it stored. A second instance (a rollout) may not know of
  // up to one block of them.
  // Runs in the counter's own line (admission), so nothing else changes its `held` entry meanwhile.
  const held=new Map();
  async function take(key,policy,deadline){
    for(let attempt=0;attempt<6;attempt++){
      const at=now();if(at>=deadline)fail("beta_limit_unavailable",undefined,"deadline");
      const minute=Math.floor(at/60000),day=Math.floor(at/86400000);
      let mine=held.get(key);
      if(mine&&mine.minute!==minute)mine={...mine,minute,stored:0,since:0};
      if(mine&&mine.day===day&&mine.left>0&&mine.stored+mine.since<policy.minute){
        held.delete(key);held.set(key,{...mine,left:mine.left-1,since:mine.since+1});return;
      }
      const old=await backend.read(key,deadline);
      if(old&&!validRecord(old.value,minute,day))fail("beta_limit_unavailable",undefined,"invalid_record");
      const since=mine?.since||0,left=mine?.day===day?mine.left:0;
      const minuteCount=(old?.value.minute===minute?old.value.minuteCount:0)+since,dayCount=old?.value.day===day?old.value.dayCount:0;
      const block=Math.min(BLOCK,policy.day-dayCount);
      if(!left&&block<1)fail("beta_usage_limit",Math.ceil(((day+1)*86400000-now())/1000));
      if(minuteCount>=policy.minute)fail("beta_usage_limit",Math.ceil(((minute+1)*60000-now())/1000));
      const adds=left?0:block;
      try{await backend.write(key,{minute,day,minuteCount:minuteCount+1,dayCount:dayCount+adds},old?.generation||"0",deadline);}
      catch(error){if(error.code!=="state_version_conflict")throw error;continue;}
      held.delete(key);held.set(key,{minute,day,stored:minuteCount+1,since:0,left:left+adds-1});
      if(held.size>MAX_HELD)held.delete(held.keys().next().value);
      return;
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
        await admission.run(owner(key),()=>take(key,policy,deadline),signal,deadline);
      }
    }catch(error){
      reportReservationFailure(policy,error,started);
      throw error;
    }
  },async admitEbay({principal,signal}={}){
    if(typeof principal!=="string"||!/^[a-f0-9]{64}$/.test(principal))fail("beta_account_required");
    if(!ebayPolicies)fail("beta_limit_unavailable",undefined,"ebay_policy_missing");
    const started=now(),deadline=started+8000;let policy=ebayPolicies[0];
    const assertActive=()=>{
      if(signal?.aborted)fail("catalog_cancelled");
      if(now()>=deadline)fail("beta_limit_unavailable",undefined,"deadline");
    };
    try{
      // The account and global reservations are separate from ordinary Pot
      // activity. A partial, cancelled or unknown write is never refunded.
      for(policy of ebayPolicies){
        const key=config.namespace+"/rate/"+(policy.name==="ebay-account"?policy.name+"-"+principal:policy.name)+".json";
        await admission.run(owner(key),()=>reserve(key,policy,deadline,reservation,assertActive),signal,deadline);
      }
    }catch(error){
      reportReservationFailure(policy,error,started);
      throw error;
    }
  }};
}
module.exports={createBetaQuota,POLICIES};
