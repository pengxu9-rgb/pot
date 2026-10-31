"use strict";
const {createGoogleObjectBackend}=require("./googleObjectBackend.cjs");
const fail=(code,retryAfter)=>{throw Object.assign(Error(code),{code,retryAfter});};
const POLICIES=Object.freeze([{name:"account",minute:30,day:300},{name:"global",minute:60,day:600}]);
function createBetaQuota({config,backend,now=Date.now}={}){
  if(config?.scope!=="beta"||!config.bucket||config.namespace!=="beta-v1")throw Error("invalid_beta_configuration");
  backend=backend||createGoogleObjectBackend({...config,ioMs:8000,mutationIntervalMs:1000,rateLimitRetryMs:1000});
  async function reserve(key,policy,deadline){
    for(let attempt=0;attempt<6;attempt++){
      if(now()>=deadline)fail("beta_limit_unavailable");
      const minute=Math.floor(now()/60000),day=Math.floor(now()/86400000),old=await backend.read(key,deadline);
      if(old&&(!old.value||Object.keys(old.value).sort().join(",")!=="day,dayCount,minute,minuteCount"||
        !Object.values(old.value).every(v=>Number.isSafeInteger(v)&&v>=0)||old.value.minute>minute||old.value.day>day))fail("beta_limit_unavailable");
      const minuteCount=old?.value.minute===minute?old.value.minuteCount:0,dayCount=old?.value.day===day?old.value.dayCount:0;
      if(dayCount>=policy.day)fail("beta_usage_limit",Math.ceil(((day+1)*86400000-now())/1000));
      if(minuteCount>=policy.minute)fail("beta_usage_limit",Math.ceil(((minute+1)*60000-now())/1000));
      try{await backend.write(key,{minute,day,minuteCount:minuteCount+1,dayCount:dayCount+1},old?.generation||"0",deadline);return;}
      catch(error){if(error.code!=="state_version_conflict")throw error;}
    }
    fail("beta_limit_unavailable");
  }
  return {async admit(principal){
    if(typeof principal!=="string"||!/^[a-f0-9]{64}$/.test(principal))fail("beta_account_required");
    const deadline=now()+8000;
    // Reserve before dispatch. Partial or unknown outcomes are never refunded.
    // Object generations enforce both limits across replicas and restarts.
    await reserve(config.namespace+"/rate/account-"+principal+".json",POLICIES[0],deadline);
    await reserve(config.namespace+"/rate/global.json",POLICIES[1],deadline);
  }};
}
module.exports={createBetaQuota,POLICIES};
