import {afterEach,describe,expect,it,vi} from 'vitest';
import {DatabaseSync} from 'node:sqlite';
import {readdirSync,readFileSync} from 'node:fs';
import {WorkshopEvidenceRepository,type WorkshopCuratedPlan,type WorkshopVerifiedMeasurement} from '../src/worker/repositories/workshop-evidence';
import type {Env} from '../src/worker/types';
import {AssignmentReadinessRepository} from '../src/worker/repositories/assignment-readiness';
import {assignmentStatus,evidenceFor,verifyMetrics} from '../src/worker/services/assignment-readiness';
const h=(v:string)=>v.repeat(64),curator={email:'curator@example.com',displayName:'Curator',subject:'access-user-1'};
const created='2026-12-16T00:00:00.000Z',registered='2026-12-16T12:00:00.000Z',finished='2026-12-17T01:00:00.000Z';
const job='ab'.repeat(16),lease='de'.repeat(16),resultKey='workshop/jobs/'+job+'/'+lease+'/results.json';
function plan():WorkshopCuratedPlan{return {
 schemaVersion:1,protocol:'paired-image-robustness-v1',condition:'half',metric:'macro-F1',manifestSha256:h('b'),
 title:'Synthetic held-out cameras',pitch:'Test a distribution shift',question:'Does augmenting train improve held-out resolution robustness?',
 hypothesis:'One held-out condition improves beyond five absolute points',methodology:'Matched paired cameras and same held-out examples',
 knowledgeShare:'Model comparison on independent groups',dataset:{identity:'Synthetic fixture',url:'https://example.com/data',reference:'https://example.com/ref',license:'CC0',licenseVerified:true,snapshotSha256:h('a')},
 priorWork:{citations:[{title:'Prior work',url:'https://example.com/prior',overlap:'A benchmark with another shift'}],difference:'Test a distinct, predeclared shift',review:'distinct',assessment:'Reviewed against the closest cited benchmark'},
 venue:{name:'IEEE Synthetic',track:'Test Workshop',cfp:'https://example.com/workshop',deadline:'2027-01-31',verifiedAt:created,fit:'Scope includes robustness'},
 exploration:{attempted:1,alternativesExhausted:false,scope:'One planned comparison, not an exhaustive search'},application:'Bounded sensitivity study',
 nextSteps:'Document replication protocol',tie:{basis:'public_ml',submittedAt:created},split:'Fixed site holdout',comparisonUnit:'camera',
 preregisteredGate:'95% interval lower endpoint must exceed 0.05',minImportantBenefit:.05,
};}
function setup(){
 vi.useFakeTimers();vi.setSystemTime(new Date(registered));
 const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');
 for(const name of readdirSync('migrations').filter(n=>n.endsWith('.sql')).sort())db.exec(readFileSync('migrations/'+name,'utf8'));
 db.exec(`INSERT INTO dataset_projects(id,name,subject_area,source_provider,source_repository,source_spec,fetch_limits,analysis_config,created_by,created_at,updated_at,stage,feasibility,dataset_key)
 VALUES('p','Camera held-out test','Biology','huggingface','owner/source','{}','{}','{}','a','${created}','${created}','completed','good','data.zip');
 INSERT INTO feasibility_runs(id,owner,name,config,created_at,updated_at,project_id,status,job_kind)
 VALUES('r','a','Analysis','{}','${created}','${created}','p','completed','analysis');
 UPDATE dataset_projects SET current_run_id='r' WHERE id='p';
 INSERT INTO workshop_publication_reviews(project_id,run_id,status,requested_by,updated_at,result_json)
 VALUES('p','r','needs_review','a','${created}','{"provenance":"verified"}');
 INSERT INTO workshop_experiment_jobs(id,project_id,source_run_id,snapshot_key,archive_sha256,manifest_sha256,recipe,status,created_at,updated_at)
 VALUES('${job}','p','r','data.zip','${h('a')}','${h('b')}','paired-image-robustness-v1','queued','${created}','${created}');`);
 const objects=new Map<string,Uint8Array<ArrayBuffer>>();
 const put=vi.fn(async(k:string,v:Uint8Array<ArrayBuffer>)=>{objects.set(k,v);});
 const env={DB:{prepare(sql:string){const s=db.prepare(sql);let args:string[]=[];return{
  bind(...a:string[]){args=a;return this;},
  async first(){return s.get(...args)??null;},async run(){return {meta:{changes:Number(s.run(...args).changes)}};},
 };}},ARTIFACTS:{put,async get(key:string){const v=objects.get(key);return v?{size:v.length,arrayBuffer:async()=>v.buffer}:null;}}} as unknown as Env;
 const repository=new WorkshopEvidenceRepository(env);
 const register=(p=plan())=>repository.register(job,p,curator,[curator.email]);
 async function complete(at=finished){
  db.prepare("UPDATE workshop_experiment_jobs SET result_sha256=?,result_key=?,status='completed',attempts=1,finished_at=? WHERE id=?").run(h('c'),resultKey,at,job);
  vi.setSystemTime(new Date(finished));
  return repository.planForResult(job);
 }
 function measure(planSha256:string):WorkshopVerifiedMeasurement{
  return {planSha256,resultSha256:h('c'),condition:'half',splitSha256:h('d'),predictionsSha256:h('e'),
   holdoutSize:80,independentUnits:12,baseline:.6,alternative:.7,benefitInterval:[.08,.13]};
 }
 const count=()=>db.prepare('SELECT COUNT(*) n FROM workshop_experiment_evidence').get()!.n;
 return {db,env,put,repository,register,complete,measure,count};
}
afterEach(()=>vi.useRealTimers());
describe('trusted workshop evidence persistence',()=>{
 it('registers only explicitly authorized signed-in curators with pinned forward-looking plans',async()=>{
  const f=setup();
  expect(await f.repository.register(job,plan(),curator,[])).toBe(false);
  expect(await f.repository.register(job,plan(),{...curator,kind:'service'},[curator.email])).toBe(false);
  expect(await f.repository.register(job,plan(),{...curator,subject:'dev:a'},[curator.email])).toBe(false);
  expect(await f.register({...plan(),manifestSha256:h('f')})).toBe(false);
  expect(await f.register({...plan(),venue:{...plan().venue,verifiedAt:'2026-12-16T22:00:00Z'}})).toBe(false);
  expect(await f.register()).toBe(true);
  expect(await f.register()).toBe(true);
  expect(await f.register({...plan(),minImportantBenefit:.02})).toBe(false);
  expect(await f.repository.planForResult(job)).toBeNull();
  expect(await f.complete()).not.toBeNull();
  expect(await f.register()).toBe(false);
  expect(f.count()).toBe(0);
 });
 it('rejects preregistration after any previous attempt and result dated before its plan',async()=>{
  const f=setup();
  f.db.prepare('UPDATE workshop_experiment_jobs SET attempts=1').run();
  expect(await f.register()).toBe(false);
  f.db.prepare('UPDATE workshop_experiment_jobs SET attempts=0').run();
  expect(await f.register()).toBe(true);
  expect(await f.complete('2026-12-16T11:00:00.000Z')).toBeNull();
 });
 it('persists matching verified measurements idempotently and produces a read-side verification receipt',async()=>{
  const f=setup();expect(await f.register()).toBe(true);
  const p=(await f.complete())!;
  const v=f.measure(p.planSha256);
  expect(await f.repository.persist(job,{...v,resultSha256:h('0')})).toBeNull();
  expect(await f.repository.persist(job,{...v,condition:'clean'})).toBeNull();
  expect(await f.repository.persist(job,{...v,planSha256:h('0')})).toBeNull();
  expect(await f.repository.persist(job,{...v,benefitInterval:[.2,.3]})).toBeNull();
  const first=await f.repository.persist(job,v);
  expect(first?.state).toBe('ready');
  expect(await f.repository.persist(job,v)).toEqual(first);
  expect(f.count()).toBe(1);
  const row=(await new AssignmentReadinessRepository(f.env).current('p'))!;
  const evidence=evidenceFor(row)!;
  expect(assignmentStatus(row,'2026-12-17').state).toBe('ready');
  expect(await verifyMetrics(f.env,evidence)).toBe(true);
  expect(await f.repository.persist(job,{...v,benefitInterval:[.05,.2]})).toBeNull();
  expect(f.count()).toBe(1);
  f.db.prepare("UPDATE workshop_experiment_jobs SET result_sha256=?").run(h('0'));
  expect(evidenceFor((await new AssignmentReadinessRepository(f.env).current('p'))!)).toBeNull();
 });
 it('does not promote a high point estimate with a weak interval or absent real submission',async()=>{
  const f=setup();const q=plan();q.tie.submittedAt=null;
  expect(await f.register(q)).toBe(true);
  const p=(await f.complete())!;
  const v=f.measure(p.planSha256);
  expect((await f.repository.persist(job,{...v,benefitInterval:[.01,.2]}))?.state).toBe('inconclusive');
  const other=setup();expect(await other.register(q)).toBe(true);
  const p2=(await other.complete())!;
  expect((await other.repository.persist(job,other.measure(p2.planSha256)))?.state).toBe('inconclusive');
 });
 it('fences payload tampering, lost provenance, changed run/snapshot, and concurrent assignment',async()=>{
  for(const mutation of [
    "UPDATE workshop_experiment_plans SET plan_json='{}'",
    "UPDATE workshop_publication_reviews SET result_json='{\"provenance\":\"rejected\"}'",
    "UPDATE dataset_projects SET dataset_key='new.zip'",
    "UPDATE dataset_projects SET current_run_id=NULL",
    "UPDATE dataset_projects SET source_repository='owner/unrelated'",
  ]){
   const f=setup();expect(await f.register()).toBe(true);
   const p=(await f.complete())!;
   f.db.exec(mutation);
   expect(await f.repository.persist(job,f.measure(p.planSha256))).toBeNull();
   expect(f.count()).toBe(0);
  }
  const f=setup();expect(await f.register()).toBe(true);
  const p=(await f.complete())!;
  f.put.mockImplementationOnce(async()=>{f.db.exec("UPDATE dataset_projects SET assigned_to='someone'");});
  expect(await f.repository.persist(job,f.measure(p.planSha256))).toBeNull();
  expect(f.count()).toBe(0);
 });
});
