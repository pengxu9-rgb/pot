'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {DATABASE}=require('../src/lib/pokemon/ebayDeletionRuntime.cjs');
const resources=JSON.parse(fs.readFileSync(path.join(__dirname,'../cloud/ebay-deletion/approval/resources.json'),'utf8'));
const QUEUE='pivota-prod-pot-ebay-deletion-388293626878';
const STATE='pivota-prod-pot-beta-state-388293626878';
const GATE=`projects/_/buckets/${QUEUE}/objects/ebay-deletion/v1/control/restore-gate.json`;
const principal=name=>`serviceAccount:${name}@pivota-prod.iam.gserviceaccount.com`;
const runtime=['sa-pot-ebay-receiver','sa-pot-ebay-worker','sa-pot-beta-app'].map(principal);
const role=name=>resources.custom_role_definitions.find(item=>item.name===`projects/pivota-prod/roles/${name}`);

test('resource draft separates existing foundations from unapproved production actions',()=>{
 assert.equal(resources.status,'DRAFT_NOT_APPROVED_NOT_DEPLOYED');
 assert.deepEqual(resources.accounts_to_create,[]);
 assert.equal(resources.existing_service_accounts.length,3);
 for(const account of resources.existing_service_accounts){assert.equal(account.exists,true);assert.equal(account.disabled,false);assert.equal(account.iam_changes_in_this_manifest_approved,false);}
 assert.equal(resources.queue_bucket.exists,true);
 assert.equal(resources.cloud_run_service.exists,false);assert.equal(resources.cloud_run_job.exists,false);
 assert.equal(resources.cloud_run_service.image_digest,null);assert.equal(resources.cloud_run_job.image_digest,null);
 assert.equal(resources.scheduler.create_only_after_approved_activation,true);
 assert.equal(resources.scheduler.initial_state,undefined);
 assert.equal(resources.artifact_registry.push_performed,false);
 assert.equal(resources.monitoring.email_confirmed,true);assert.equal(resources.monitoring.delivery_verified,false);assert.equal(resources.monitoring.notification_test_sent,false);
});

test('every runtime selects the exact dedicated Firestore database and pinned Secret version',()=>{
 assert.equal(DATABASE,'projects/pivota-prod/databases/pot-ebay-deletion');
 for(const env of Object.values(resources.env)){
  assert.equal(env.EBAY_DELETION_AUTHORITY_DRIVER,'firestore');assert.equal(env.EBAY_DELETION_FIRESTORE_DATABASE,DATABASE);
  assert.equal(env.EBAY_DELETION_QUEUE_BUCKET,QUEUE);
  for(const value of Object.values(env).filter(value=>value.startsWith('secret:')))assert.match(value,/^secret:pot-ebay-[a-z-]+:1$/);
 }
 assert.equal(resources.env.receiver.EBAY_DELETION_PUBLIC_KEY_NETWORK_ENABLED,'false');
 assert.equal(resources.secret_resources.length,4);
 for(const secret of resources.secret_resources){
  assert.equal(secret.exists,true);assert.deepEqual(secret.enabled_numeric_versions,['1']);assert.equal(secret.version_to_pin,'1');
  assert.equal(secret.version_metadata.state,'ENABLED');assert.equal(secret.version_metadata.name,secret.name.replace('projects/pivota-prod/','projects/388293626878/')+'/versions/1');
  assert.equal(secret.version_list_complete,true);assert.equal(secret.payload_read,false);assert.equal(Object.hasOwn(secret,'blocker'),false);
 }
});

test('runtime GCS authority grants are exact gate reads with no legacy queue writes or listing',()=>{
 const bindings=resources.bucket_iam_bindings_to_add.filter(binding=>binding.resource===`projects/_/buckets/${QUEUE}`);
 assert.equal(bindings.length,3);assert.deepEqual(bindings.map(binding=>binding.principal).sort(),runtime.toSorted());
 assert.deepEqual(role('potEbayObjectRead').includedPermissions,['storage.objects.get']);
 for(const binding of bindings){
  assert.equal(binding.role,'projects/pivota-prod/roles/potEbayObjectRead');assert.equal(binding.condition.expression,`resource.name == '${GATE}'`);
  assert.ok(!binding.condition.expression.includes('/tasks/'));assert.ok(!binding.condition.expression.includes('/tombstones/'));
 }
 assert.equal(role('potEbayObjectAppend'),undefined);
 const stateBindings=resources.bucket_iam_bindings_to_add.filter(binding=>binding.resource===`projects/_/buckets/${STATE}`);
 assert.equal(stateBindings.length,2);assert.ok(stateBindings.every(binding=>binding.principal===principal('sa-pot-ebay-worker')));
 assert.equal(stateBindings.find(binding=>binding.role.endsWith('potEbayObjectMutate')).condition.expression,`resource.name.startsWith('projects/_/buckets/${STATE}/objects/beta-v1/owners/')`);
 assert.equal(resources.bucket_iam_bindings_to_add.length,5);
});

test('Firestore runtime roles permit transactions within one database without delete or administration',()=>{
 const read=['datastore.databases.get','datastore.entities.get'];
 const expected={potEbayFirestoreRead:read,potEbayFirestoreReceive:[...read,'datastore.entities.create','datastore.entities.update'],potEbayFirestoreWork:[...read,'datastore.entities.list','datastore.entities.create','datastore.entities.update']};
 for(const [name,permissions] of Object.entries(expected))assert.deepEqual(role(name).includedPermissions,permissions);
 assert.equal(resources.project_iam_bindings_to_add.length,3);
 for(const binding of resources.project_iam_bindings_to_add){
  assert.equal(binding.resource,'projects/pivota-prod');assert.equal(binding.status,'DRAFT_NOT_APPROVED_NOT_APPLIED');
  assert.equal(binding.condition.expression,`resource.name == '${DATABASE}'`);
  assert.ok(runtime.includes(binding.principal));
 }
 assert.equal(resources.project_iam_bindings_to_add.find(binding=>binding.principal===principal('sa-pot-beta-app')).role,role('potEbayFirestoreRead').name);
 assert.equal(resources.project_iam_bindings_to_add.find(binding=>binding.principal===principal('sa-pot-ebay-receiver')).role,role('potEbayFirestoreReceive').name);
 assert.equal(resources.project_iam_bindings_to_add.find(binding=>binding.principal===principal('sa-pot-ebay-worker')).role,role('potEbayFirestoreWork').name);
 for(const item of resources.custom_role_definitions.filter(item=>item.name.includes('Firestore')))for(const permission of item.includedPermissions)assert.ok(Object.values(expected).flat().includes(permission));
});

test('empty database creation and both closed controls require a separate approved admin workflow',()=>{
 const database=resources.firestore_database;
 assert.equal(database.name,DATABASE);assert.equal(database.body.name,DATABASE);assert.equal(database.body.locationId,resources.region);
 assert.equal(database.exists,false);assert.equal(database.create_status,'NOT_APPROVED_NOT_EXECUTED');
 assert.equal(database.create_permission,'datastore.databases.create');assert.equal(database.body.deleteProtectionState,'DELETE_PROTECTION_ENABLED');
 assert.equal(database.body.type,'FIRESTORE_NATIVE');assert.equal(database.control.initial_mode,'closed');assert.equal(database.control.no_startup_auto_initialization,true);
 assert.equal(resources.queue_bucket.initial_restore_gate.value.mode,'closed');
 const admin=resources.explicit_admin_workflow;
 assert.equal(admin.status,'BLOCKED_NOT_APPROVED_NOT_DEPLOYED');assert.equal(admin.identity,null);assert.deepEqual(admin.iam_bindings,[]);
 assert.deepEqual(admin.entrypoint,['node','cloud/ebay-deletion/admin.cjs']);assert.equal(admin.request_schema,'pot.ebay-deletion-admin-request.v1');
 assert.equal(admin.implemented_locally,true);assert.equal(admin.production_executed,false);
 assert.equal(admin.runtime_accounts_must_not_initialize_or_change_restore_gate,true);
 for(const binding of resources.project_iam_bindings_to_add)assert.ok(!role(binding.role.split('/').at(-1)).includedPermissions.includes(database.create_permission));
});
