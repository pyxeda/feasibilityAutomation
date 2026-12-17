import {afterEach,expect,it,vi} from 'vitest';
import {DatabaseSync} from 'node:sqlite';
import {readdirSync,readFileSync} from 'node:fs';
import {WorkshopJobs,workshopConcurrency} from '../src/worker/repositories/workshop-experiment-jobs';
import {WorkshopSourcing} from '../src/worker/repositories/workshop-sourcing';
import type {Env} from '../src/worker/types';

const date='2026-12-16T20:00:00.000Z', hash=(value:string)=>value.repeat(64);
const timestamp=(n:number)=>new Date(Date.parse(date)+n*1000).toISOString();
function setup(){
 vi.useFakeTimers();vi.setSystemTime(new Date(timestamp(100)));
 const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');
 for(const n of readdirSync('migrations').filter(n=>n.endsWith('.sql')).sort())db.exec(readFileSync('migrations/'+n,'utf8'));
 const env={DB:{prepare(sql:string){
  const stmt=db.prepare(sql);let args:string[]=[];
  return {bind(...values:string[]){args=values;return this;},
   async first(){return stmt.get(...args)??null;}, async all(){return {results:stmt.all(...args)};},
   async run(){return {meta:{changes:Number(stmt.run(...args).changes)}};},
  };
 }}} as unknown as Env;
 const jobs=new WorkshopJobs(env);
 function add(id:string,options:{project?:string;unplanned?:boolean;badManifest?:boolean;missingRequest?:boolean;archive?:string}={}){
  const project=options.project??id,run='run'+project,snapshot='runs/'+run+'/dataset.zip',time=timestamp(Number(id));
  if(!options.project)db.exec(`
   INSERT INTO dataset_projects(id,name,subject_area,source_provider,source_repository,source_spec,fetch_limits,analysis_config,created_by,created_at,updated_at,stage,feasibility,dataset_key)
   VALUES('${project}','Fixture','biology','huggingface','open/data','{}','{}','{}','editor','${time}','${time}','completed','good','${snapshot}');
   INSERT INTO feasibility_runs(id,owner,name,config,created_at,updated_at,project_id,status,job_kind)
   VALUES('${run}','editor','Analysis','{}','${time}','${time}','${project}','completed','analysis');
   UPDATE dataset_projects SET current_run_id='${run}' WHERE id='${project}';
   INSERT INTO workshop_publication_reviews(project_id,run_id,status,requested_by,updated_at,result_json)
   VALUES('${project}','${run}','needs_review','editor','${time}','{"provenance":"verified"}');`);
  if(!options.missingRequest)db.prepare('INSERT OR IGNORE INTO workshop_experiment_requests VALUES(?,?,?,?,?)').run(project,run,snapshot,'editor',time);
  const archive=options.archive??hash('b'),manifest=hash('c'),jobId=id.padStart(32,'0');
  db.prepare(`INSERT INTO workshop_experiment_jobs(id,project_id,source_run_id,snapshot_key,archive_sha256,manifest_sha256,recipe,status,created_at,updated_at)
  VALUES(?,?,?,?,?,?,'paired-image-robustness-v1','queued',?,?)`).run(jobId,project,run,snapshot,archive,manifest,time,time);
  if(!options.unplanned)db.prepare(`INSERT INTO workshop_experiment_plans(job_id,project_id,source_run_id,snapshot_key,source_provider,source_repository,archive_sha256,manifest_sha256,recipe,
   plan_json,plan_sha256,curator_email,curator_subject,registered_at)
   VALUES(?,?,?,?,'huggingface','open/data',?,?,'paired-image-robustness-v1','{}',?,'curator@example.com','user',?)`)
   .run(jobId,project,run,snapshot,archive,options.badManifest?hash('d'):manifest,hash('a'),time);
  return jobId;
 }
 return {jobs,db,add,env};
}
afterEach(()=>vi.useRealTimers());
it('has a conservative configuration and refuses invalid and above-cap values',async()=>{
 expect(workshopConcurrency(undefined)).toBe(1);
 expect(workshopConcurrency('2')).toBe(2);
 for(const value of ['3','0','99','2 ','1.5',2])expect(workshopConcurrency(value)).toBe(1);
 const {jobs,add}=setup();add('1');add('2');
 expect((await Promise.all([jobs.claim(),jobs.claim()])).filter(Boolean)).toHaveLength(1);
});
it('allows two distinct planned projects under overlapping claims but does not double claim',async()=>{
 const {jobs,add,db}=setup(),first=add('1'),second=add('2');add('3');add('4');
 const got=await Promise.all(Array.from({length:8},()=>jobs.claim(2)));
 expect(got.flatMap(x=>x?[x.id]:[])).toEqual([first,second]);
 expect(db.prepare("SELECT count(*) n FROM workshop_experiment_jobs WHERE status='running'").get()!.n).toBe(2);
 expect(got[0]?.lease_token).not.toBe(got[1]?.lease_token);
});
it('ignores unplanned, wrong manifest, missing request, stale and already assigned rows',async()=>{
 const {jobs,add,db}=setup();add('1',{unplanned:true});add('2',{badManifest:true});add('3',{missingRequest:true});
 add('4');db.prepare("UPDATE dataset_projects SET assigned_to='student@example.com' WHERE id='4'").run();
 const stale=add('5');db.prepare("UPDATE dataset_projects SET dataset_key='new.zip' WHERE id='5'").run();
 const valid=add('6');
 expect((await jobs.claim(2))?.id).toBe(valid);
 expect(await jobs.claim(2)).toBeNull();
 expect(db.prepare('SELECT status FROM workshop_experiment_jobs WHERE id=?').get(stale)?.status).toBe('superseded');
});
it('does not run two archive versions of the same project concurrently',async()=>{
 const {jobs,add}=setup(),first=add('1');add('2',{project:'1',archive:hash('e')});
 const other=add('3');
 expect((await jobs.claim(2))?.id).toBe(first);
 expect((await jobs.claim(2))?.id).toBe(other);
});
it('expired leases retain capacity until fenced teardown; retry tokens are monotonic and two attempts terminal',async()=>{
 const {jobs,add,db}=setup(),first=add('1');const next=add('2');
 const old=(await jobs.claim())!;
 vi.setSystemTime(new Date(timestamp(701)));
 expect(await jobs.expired()).toEqual([{id:first,lease_token:old.lease_token}]);
 expect(await jobs.current(first,old.lease_token)).toBe(false);
 expect(await jobs.claim()).toBeNull();
 expect((await jobs.finishExpired(first,crypto.randomUUID())).meta.changes).toBe(0);
 expect((await jobs.finishExpired(first,old.lease_token)).meta.changes).toBe(1);
 const retry=(await jobs.claim())!;
 expect(retry.id).toBe(first);expect(retry.attempts).toBe(2);expect(retry.lease_token).not.toBe(old.lease_token);
 expect((await jobs.finishExpired(first,old.lease_token)).meta.changes).toBe(0);
 expect((await jobs.finishExpired(first,retry.lease_token)).meta.changes).toBe(0);
 vi.setSystemTime(new Date(timestamp(1302)));
 expect((await jobs.finishExpired(first,retry.lease_token)).meta.changes).toBe(1);
 expect(db.prepare('SELECT status FROM workshop_experiment_jobs WHERE id=?').get(first)?.status).toBe('failed');
 expect((await jobs.claim())?.id).toBe(next);
});
it('expired old diagnostics are cleaned but not re-enabled',async()=>{
 const {jobs,add,db}=setup(),id=add('1',{unplanned:true}),lease=crypto.randomUUID();
 db.prepare("UPDATE workshop_experiment_jobs SET status='running',attempts=1,lease_token=?,lease_until=?").run(lease,timestamp(1));
 expect(await jobs.claim(2)).toBeNull();
 expect(await jobs.isExpired(id,lease)).toBe(true);
 await jobs.finishExpired(id,lease);
 expect(db.prepare('SELECT status FROM workshop_experiment_jobs').get()?.status).toBe('superseded');
});

it('distinguishes phase notes from exact curated queue states and never counts old or unplanned runs',async()=>{
 const {jobs,db,add,env}=setup();
 const good=add('1'),unplanned=add('2',{unplanned:true}),wrong=add('3',{badManifest:true});
 add('4');
 db.prepare(`INSERT INTO workspace_settings(id,kind,name,config,created_at,updated_at)
 VALUES('category','interest','Category','{}',?,?)`).run(timestamp(0),timestamp(0));
 for(const [key,phase,project] of [['claimed','dataset_preflight','1'],['unplanned','running','2'],['wrong','ready_to_queue','3'],['other','measured','4'],['manual','ready_to_queue',null]]){
  db.prepare("INSERT INTO workshop_sourcing_candidates VALUES(?,'category',?,'https://example.com/source','https://example.com/paper','CC0','sites','Question','Tabular',?,'Note',?,?)")
   .run(key,key,phase,project,timestamp(0));
 }
 db.prepare("UPDATE workshop_experiment_jobs SET status='running',lease_token=?,lease_until=? WHERE id IN (?,?)")
  .run(crypto.randomUUID(),timestamp(700),unplanned,wrong);
 const sourcing=new WorkshopSourcing(env);
 const find=async(key:string)=>(await sourcing.candidates('category')).find(x=>x.key===key)?.queueState;
 expect(await find('claimed')).toBe('admitted');
 expect(await find('unplanned')).toBe('not_admitted');
 expect(await find('wrong')).toBe('not_admitted');
 expect(await find('manual')).toBe('not_admitted');
 expect((await sourcing.categories()).find(x=>x.id==='category')).toMatchObject({admitted:2,running:0,inputsVerified:2,measured:1,hostedMeasured:0});
 // A stale, unplanned running row can still hold a slot defensively even though it
 // isn't "admitted" in the user-facing counts.
 db.prepare("UPDATE workshop_experiment_jobs SET status='failed' WHERE id IN (?,?)").run(unplanned,wrong);
 const leased=(await jobs.claim(2))!;
 expect(leased.id).toBe(good);expect(await find('claimed')).toBe('running');
 vi.setSystemTime(new Date(timestamp(701)));
 expect(await find('claimed')).toBe('recovery_pending');
 expect((await sourcing.categories()).find(x=>x.id==='category')).toMatchObject({recoveryPending:1});
 await jobs.finish(leased,'completed',null,hash('a'),'workshop/jobs/'+leased.id+'/'+leased.lease_token+'/results.json');
 expect(await find('claimed')).toBe('hosted_measured');
 expect((await sourcing.categories()).find(x=>x.id==='category')).toMatchObject({measured:2,hostedMeasured:1});
 db.prepare("UPDATE dataset_projects SET dataset_key='new.zip' WHERE id='1'").run();
 expect(await find('claimed')).toBe('not_admitted');
 expect((await sourcing.categories()).find(x=>x.id==='category')).toMatchObject({measured:1,hostedMeasured:0});
});
