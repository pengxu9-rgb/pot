'use strict';
const DATABASE='projects/pivota-prod/databases/pot-ebay-deletion';
function createRuntimeDeletionLedger(env){
  if(env.EBAY_DELETION_AUTHORITY_DRIVER!=='firestore'||env.EBAY_DELETION_FIRESTORE_DATABASE!==DATABASE||
    typeof env.EBAY_DELETION_HASH_KEY!=='string'||Buffer.byteLength(env.EBAY_DELETION_HASH_KEY)<32||Buffer.byteLength(env.EBAY_DELETION_HASH_KEY)>4096)
    throw Object.assign(Error('deletion_configuration'),{code:'deletion_configuration'});
  const {createFirestoreRestBackend,createFirestoreDeletion}=require('./ebayFirestoreDeletion.cjs');
  return createFirestoreDeletion({backend:createFirestoreRestBackend(),hashKey:env.EBAY_DELETION_HASH_KEY});
}
module.exports={DATABASE,createRuntimeDeletionLedger};
