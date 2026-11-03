'use strict';
// Test-only deterministic attack fixture. No network, files, real identities or
// random/production secrets. Demonstrates why XOR alone is not membership.
const {createHash}=require('node:crypto');
const {leafHash,proof}=require('../../src/lib/pokemon/ebayDeletionAuthority.cjs');
const {identityHash,identityKeyId,IDENTITY_SCHEMA}=require('../../src/lib/pokemon/ebayDeletion.cjs');
const {KEY}=require('./ebay-memory.cjs');
function balancedReplacementFixture(){
 const original=[],modified=[],basis=new Map();let dependency;
 for(let n=0;n<257;n++){
  const id=createHash('sha256').update('chosen-replacement-'+n).digest('hex');
  const old={id,identitySchema:IDENTITY_SCHEMA,identityKeyId:identityKeyId(KEY),identities:[identityHash('synthetic-original-'+n,KEY,'userId')]};
  const alt={...old,identities:[identityHash('synthetic-replacement-'+n,KEY,'userId')]};original.push(old);modified.push(alt);
  const stone=v=>({identitySchema:v.identitySchema,identityKeyId:v.identityKeyId,identities:v.identities});
  let vector=BigInt('0x'+leafHash(id,stone(old),KEY))^BigInt('0x'+leafHash(id,stone(alt),KEY)),mask=1n<<BigInt(n);
  while(vector){
   const bit=vector.toString(2).length-1,prior=basis.get(bit);
   if(!prior){basis.set(bit,{vector,mask});break;}
   vector^=prior.vector;mask^=prior.mask;
  }
  if(!vector&&dependency===undefined)dependency=mask;
 }
 if(!dependency)throw Error('synthetic GF2 dependency unavailable');
 const changedIndices=[],forged=original.map((v,n)=>{if((dependency>>BigInt(n))&1n){changedIndices.push(n);return modified[n];}return v;});
 const expected=proof(original,KEY),actual=proof(forged,KEY);
 if(expected.count!==actual.count||expected.digest!==actual.digest)throw Error('synthetic collision construction failed');
 return {syntheticOnly:true,key:KEY,eventDate:'2026-11-03T00:00:00Z',receivedAt:1900000000000,original,forged,proof:expected,changedIndices};
}
module.exports={balancedReplacementFixture};
