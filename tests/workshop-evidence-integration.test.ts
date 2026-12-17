import {afterEach,expect,it,vi} from 'vitest';
import {DatabaseSync} from 'node:sqlite';
import {readdirSync,readFileSync} from 'node:fs';
import {WorkshopEvidenceRepository} from '../src/worker/repositories/workshop-evidence';
import {reconcileCompletedWorkshopJob} from '../src/worker/services/workshop-evidence-integration';
import {AssignmentReadinessRepository} from '../src/worker/repositories/assignment-readiness';
import {assignmentStatus,evidenceFor,verifyMetrics} from '../src/worker/services/assignment-readiness';
import type {Env} from '../src/worker/types';

const id='ab'.repeat(16);
const resultKey='workshop/jobs/'+id+'/abcdefab-1234-4123-8888-abcdefabcdef/results.json';
const dir=resultKey.slice(0,-'results.json'.length),a='a'.repeat(64);
const d0='2026-12-16T00:00:00.000Z', d1='2026-12-16T12:00:00.000Z', d2='2026-12-17T01:00:00.000Z';
const curator={email:'curator@example.com',displayName:'Curator',subject:'access-curator-fixture'};
const bytes=(input:string)=>new TextEncoder().encode(input);
const sha=async (b:Uint8Array<ArrayBuffer>)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)),n=>n.toString(16).padStart(2,'0')).join('');
async function setup(){
 vi.useFakeTimers();vi.setSystemTime(new Date(d1));
 const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');
 for(const name of readdirSync('migrations').filter(n=>n.endsWith('.sql')).sort())db.exec(readFileSync('migrations/'+name,'utf8'));
 const s=['member,label,group,split'],p=['condition,member,label,baseline,augmented'];
 for(let g=0;g<8;g++)for(const label of ['cat','fox'])for(let i=0;i<2;i++){
  const member=g+'-'+label+'-'+i+'.jpg';
  s.push([member,label,'camera'+g,g<2?'train':'test'].join(','));
  if(g>=2)for(const condition of ['clean','jpeg10','jpeg35','half','quarter']){
   p.push([condition,member,label,label==='cat'?'fox':'cat',label].join(','));
  }
 }
 const split=bytes(s.join('\n')+'\n'),predictions=bytes(p.join('\n')+'\n');
 const [m,predictionHash]=await Promise.all([sha(split),sha(predictions)]);
 const result=bytes(JSON.stringify({version:1,archive_sha256:a,manifest_sha256:m,grouped:true,splits_disjoint:true,
  train_n:8,test_n:24,train_groups:2,test_groups:6,artifacts:{'predictions.csv':predictionHash,'split.csv':m}}));
 const resultSha256=await sha(result);
 db.exec(`INSERT INTO dataset_projects(id,name,subject_area,source_provider,source_repository,source_spec,fetch_limits,analysis_config,created_by,created_at,updated_at,stage,feasibility,dataset_key)
 VALUES('p','Camera held-out test','Biology','huggingface','owner/source','{}','{}','{}','a','${d0}','${d0}','completed','good','data.zip');
 INSERT INTO feasibility_runs(id,owner,name,config,created_at,updated_at,project_id,status,job_kind)
 VALUES('r','a','Analysis','{}','${d0}','${d0}','p','completed','analysis');
 UPDATE dataset_projects SET current_run_id='r' WHERE id='p';
 INSERT INTO workshop_publication_reviews(project_id,run_id,status,requested_by,updated_at,result_json)
 VALUES('p','r','needs_review','a','${d0}','{"provenance":"verified"}');
 INSERT INTO workshop_experiment_jobs(id,project_id,source_run_id,snapshot_key,archive_sha256,manifest_sha256,recipe,status,created_at,updated_at)
 VALUES('${id}','p','r','data.zip','${a}','${m}','paired-image-robustness-v1','queued','${d0}','${d0}');`);
 const objects=new Map([[resultKey,result],[dir+'predictions.csv',predictions],[dir+'split.csv',split],['workshop/input/manifests/'+m+'.csv',split]]);
 const get=vi.fn(async (key:string)=>{
  const v=objects.get(key);
  return v?{size:v.length,arrayBuffer:async()=>v.buffer,body:new ReadableStream<Uint8Array>({start(c){c.enqueue(v);c.close();}})}:null;
 });
 const env={DB:{prepare(sql:string){const stmt=db.prepare(sql);let args:string[]=[];return{
  bind(...a:string[]){args=a;return this;},async first(){return stmt.get(...args)??null;},
  async run(){return {meta:{changes:Number(stmt.run(...args).changes)}};},
 };}},ARTIFACTS:{get,async put(k:string,v:Uint8Array<ArrayBuffer>){objects.set(k,v);}}} as unknown as Env;
 const repo=new WorkshopEvidenceRepository(env);
 const register=()=>repo.register(id,{
  schemaVersion:1,protocol:'paired-image-robustness-v1',condition:'half',metric:'macro-F1',manifestSha256:m,
  title:'Synthetic held-out cameras',pitch:'Test distribution shift',question:'Did reference augmentation improve holdout quality?',
  hypothesis:'Primary condition improves at least 5 points',methodology:'Paired camera holdout',
  knowledgeShare:'Group uncertainty',dataset:{identity:'Synthetic fixture',url:'https://example.com/data',reference:'https://example.com/ref',license:'CC0',licenseVerified:true,snapshotSha256:a},
  priorWork:{citations:[{title:'Synthetic comparator',url:'https://example.com/prior',overlap:'Alternative shift fixture'}],difference:'Newer fixture shift',review:'distinct',assessment:'Fixture only'},
  venue:{name:'IEEE Synthetic',track:'Test Workshop',cfp:'https://example.com/workshop',deadline:'2027-01-31',verifiedAt:d0,fit:'Test fixture'},
  exploration:{attempted:1,alternativesExhausted:false,scope:'Paired primary condition only'},application:'Fixture',nextSteps:'Fixture',
  tie:{basis:'public_ml',submittedAt:d0},split:'Explicit cameras held out',comparisonUnit:'camera',preregisteredGate:'Lower bound >= .05',minImportantBenefit:.05,
 },curator,[curator.email]);
 const complete=()=>{
  db.prepare("UPDATE workshop_experiment_jobs SET result_sha256=?,result_key=?,status='completed',attempts=1,finished_at=? WHERE id=?").run(resultSha256,resultKey,d2,id);
  vi.setSystemTime(new Date(d2));
 };
 return {db,env,register,complete,objects,get,receipt:{resultKey,resultSha256},count:()=>db.prepare('SELECT count(*) AS n FROM workshop_experiment_evidence').get()!.n};
}
afterEach(()=>vi.useRealTimers());
it('reconciles completed paired artifacts through the real plan, independent verifier and assignment read path',async()=>{
 const f=await setup();
 expect(await f.register()).toBe(true);
 f.complete();
 expect(await reconcileCompletedWorkshopJob(f.env,id,f.receipt)).toBe('recorded');
 expect(await reconcileCompletedWorkshopJob(f.env,id,f.receipt)).toBe('recorded');
 expect(f.count()).toBe(1);
 const row=(await new AssignmentReadinessRepository(f.env).current('p'))!;
 expect(assignmentStatus(row).state).toBe('ready');
 expect(await verifyMetrics(f.env,evidenceFor(row)!)).toBe(true);
});
it('leaves a finished measured report alone when plan is absent or evidence bytes are substituted',async()=>{
 const no=await setup();no.complete();
 expect(await reconcileCompletedWorkshopJob(no.env,id,no.receipt)).toBe('no_plan');
 expect(no.get).not.toHaveBeenCalled();
 expect(no.count()).toBe(0);
 const corrupt=await setup();expect(await corrupt.register()).toBe(true);corrupt.complete();
 corrupt.objects.set(dir+'predictions.csv',bytes('tampered'));
 expect(await reconcileCompletedWorkshopJob(corrupt.env,id,corrupt.receipt)).toBe('invalid');
 expect(corrupt.count()).toBe(0);
 expect(corrupt.db.prepare('SELECT status FROM workshop_experiment_jobs').get()!.status).toBe('completed');
});
