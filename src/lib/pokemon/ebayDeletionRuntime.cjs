'use strict';
const DATABASE='projects/pivota-prod/databases/pot-ebay-deletion';
function hasRuntimeDeletionConfiguration(env){
  const key=env.EBAY_DELETION_HASH_KEY;
  return env.EBAY_DELETION_AUTHORITY_DRIVER==='firestore'&&env.EBAY_DELETION_FIRESTORE_DATABASE===DATABASE&&
    typeof key==='string'&&Buffer.byteLength(key)>=32&&Buffer.byteLength(key)<=4096;
}
function createRuntimeDeletionLedger(env){
  if(!hasRuntimeDeletionConfiguration(env))
    throw Object.assign(Error('deletion_configuration'),{code:'deletion_configuration'});
  const {createFirestoreRestBackend,createFirestoreDeletion}=require('./ebayFirestoreDeletion.cjs');
  return createFirestoreDeletion({backend:createFirestoreRestBackend(),hashKey:env.EBAY_DELETION_HASH_KEY});
}
module.exports={DATABASE,createRuntimeDeletionLedger,hasRuntimeDeletionConfiguration};
