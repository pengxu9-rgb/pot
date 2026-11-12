'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const config=require('../cloud/ebay-deletion/approval/alerts.json');
const {evaluate,promoted}=require('./helpers/log-filter.cjs');
const filter=config.log_alert.conditions[0].conditionMatchedLog.filter;
const receiver={type:'cloud_run_revision',labels:{service_name:'pot-ebay-deletion-receiver'}},worker={type:'cloud_run_job',labels:{job_name:'pot-ebay-deletion-worker'}};
test('actual configured filter uses top-level severity and matches ERROR, CRITICAL, ALERT and EMERGENCY',()=>{assert.ok(!filter.includes('jsonPayload.severity'));for(const resource of [receiver,worker])for(const severity of ['ERROR','CRITICAL','ALERT','EMERGENCY']){const log=promoted(JSON.stringify({severity,event:'ebay_deletion_process_failed'}),resource);assert.equal(log.jsonPayload.severity,undefined);assert.equal(evaluate(filter,log),true);}assert.equal(evaluate(filter,{severity:600,resource:worker,textPayload:'runtime startup failed'}),true);});
test('INFO worker heartbeat does not alarm; awaiting_review does alarm even with INFO severity',()=>{assert.equal(evaluate(filter,promoted('{"severity":"INFO","event":"ebay_deletion_worker_completed"}',worker)),false);for(const payload of [{event:'ebay_deletion_review_required'},{status:'awaiting_review'}])assert.equal(evaluate(filter,promoted(JSON.stringify({severity:'INFO',...payload}),worker)),true);});
test('platform startup text errors and request 5xx are detected without a jsonPayload event',()=>{assert.equal(evaluate(filter,{severity:'CRITICAL',resource:receiver,textPayload:'container startup failed'}),true);assert.equal(evaluate(filter,{severity:'ERROR',resource:worker,textPayload:'image startup failure'}),true);assert.equal(evaluate(filter,{resource:receiver,httpRequest:{status:503}}),true);assert.equal(evaluate(filter,{resource:receiver,httpRequest:{status:412}}),false);});
test('resource scope excludes unrelated Pot workloads even when severity is ERROR or worse',()=>{for(const resource of [{type:'cloud_run_revision',labels:{service_name:'pot-beta-app'}},{type:'cloud_run_job',labels:{job_name:'another-worker'}}])assert.equal(evaluate(filter,{resource,severity:'EMERGENCY',jsonPayload:{status:'awaiting_review'},httpRequest:{status:500}}),false);});
test('regression demonstrates legacy jsonPayload severity filter misses a promoted ERROR',()=>{const log=promoted('{"severity":"ERROR","event":"ebay_deletion_retry"}',worker);assert.equal(evaluate('jsonPayload.severity="ERROR"',log),false);assert.equal(evaluate(filter,log),true);});
test('never-started worker has an independently probed health URL and count-false alert instead of relying solely on seeded absence metric',()=>{const check=config.worker_uptime_check,condition=config.worker_uptime_alert.conditions[0].conditionThreshold;assert.equal(check.httpCheck.path,'/health/worker');assert.equal(check.httpCheck.requestMethod,'GET');assert.equal(check.httpCheck.useSsl,true);assert.equal(condition.comparison,'COMPARISON_GT');assert.equal(condition.thresholdValue,1);assert.equal(condition.aggregations[0].crossSeriesReducer,'REDUCE_COUNT_FALSE');assert.ok(condition.filter.includes('monitoring.googleapis.com/uptime_check/check_passed'));assert.ok(!condition.filter.includes('worker_completed'));assert.equal(config.worker_uptime_alert.enabled,false);});
test('worker uptime check authenticates to the private receiver and requires a healthy response',()=>{
 const check=config.worker_uptime_check.httpCheck;
 assert.deepEqual(check.serviceAgentAuthentication,{type:'OIDC_TOKEN'});
 assert.deepEqual(check.acceptedResponseStatusCodes,[{statusValue:200}]);
 assert.deepEqual(config.worker_uptime_invoker_binding,{
  resource:'projects/pivota-prod/locations/us-west1/services/pot-ebay-deletion-receiver',
  principal:'serviceAccount:service-388293626878@gcp-sa-monitoring-notification.iam.gserviceaccount.com',
  role:'roles/run.servicesInvoker',
 });
});
test('Pot sidecar deletion failures and review backlog alarm after severity promotion while unrelated Pot errors remain outside this policy',()=>{
 const app={type:'cloud_run_revision',labels:{service_name:'pot-beta-app'}};
 for(const event of ['ebay_deletion_memory_sweep_failed','ebay_deletion_memory_review_required','ebay_deletion_memory_sweep_start_failed','ebay_deletion_memory_sweep_stop_timeout'])
  for(const severity of ['ERROR','CRITICAL','ALERT','EMERGENCY'])assert.equal(evaluate(filter,promoted(JSON.stringify({event,severity}),app)),true);
 assert.equal(evaluate(filter,promoted(JSON.stringify({event:'ebay_deletion_memory_review_required',severity:'INFO',status:'awaiting_review'}),app)),true);
 for(const event of ['unrelated_application_error','ebay_deletion_memory_sweep_completed'])assert.equal(evaluate(filter,promoted(JSON.stringify({event,severity:event.endsWith('completed')?'INFO':'ERROR'}),app)),false);
 assert.equal(evaluate(filter,promoted(JSON.stringify({event:'ebay_deletion_memory_sweep_failed',severity:'ERROR'}),{type:'cloud_run_revision',labels:{service_name:'another-app'}})),false);
});
test('actual Python sweeper failure stderr matches configured Pot sidecar filter without exposing arbitrary exceptions',()=>{
 const {spawnSync}=require('node:child_process'),path=require('node:path');
 const program="from pokemon_index.commerce_service import _DeletionSweeper\nclass Guard:\n def snapshot(self,**kw): raise ValueError('private-synthetic-error-must-not-leak')\nclass Loop:\n def sweep_ebay_deleted(self,view): return {}\nassert _DeletionSweeper(Loop(),Guard()).once() is False\n";
 const run=spawnSync('python3',['-B','-c',program],{cwd:path.join(__dirname,'../commerce-backend'),encoding:'utf8',env:{PATH:process.env.PATH,PYTHONDONTWRITEBYTECODE:'1'}});
 assert.equal(run.status,0,run.stderr);const payload=JSON.parse(run.stderr.trim());assert.equal(payload.event,'ebay_deletion_memory_sweep_failed');assert.equal(payload.severity,'ERROR');assert.ok(!run.stderr.includes('private-synthetic-error'));
 assert.equal(evaluate(filter,promoted(run.stderr,{type:'cloud_run_revision',labels:{service_name:'pot-beta-app'}})),true);
});
