import {mentorRounds} from '../src/client/workspace/MentorRounds';
import {mentorDeferred,mentorImageRevision} from '../src/shared/mentor-ideas';
import {requeueRecoverableRuns} from '../src/worker/services/run-retry';
import {dispatchMentorTabular} from '../src/worker/services/mentor-tabular-persistence';
import {automatorProjectCode,projectIdFromAutomatorCode} from '../src/shared/automator-project-code';
import {WorkshopPublicationRepository} from '../src/worker/repositories/workshop-publication';
import {describe,it,expect,vi} from 'vitest';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import {Hono} from 'hono';
import {unzipSync,strFromU8} from 'fflate';
import {backfillProjectIdeas,saveProjectIdeas} from '../src/worker/repositories/project-ideas';
import {WorkspaceService,localClock,nextRun} from '../src/worker/services/workspace';
import {workspace} from '../src/worker/routes/workspace';
import {projects} from '../src/worker/routes/projects';
import {feasibility} from '../src/worker/routes/feasibility';
import {updateRun,claimRun} from '../src/worker/repositories/runs';
import {authenticate} from '../src/worker/adapters/cloudflareAccess';
import {ruleConfig} from '../src/shared/workspace';
import {localKit} from '../src/worker/services/local-kit';
import type {AppBindings,Env} from '../src/worker/types';
function fixture(kind?:'service',email='alice@example.com'){
 const sqlite=new DatabaseSync(':memory:');sqlite.exec('PRAGMA foreign_keys=ON');for(const p of readdirSync('migrations').filter(x=>x.endsWith('.sql')).sort()){sqlite.exec('BEGIN');sqlite.exec(readFileSync('migrations/'+p,'utf8'));sqlite.exec('COMMIT');}
 const DB={prepare(query:string){const stmt=sqlite.prepare(query);let params:unknown[]=[];return {bind(...p:unknown[]){params=p;return this;},async run(){const r=stmt.run(...params as never[]);return {success:true,results:[],meta:{changes:Number(r.changes)}};},async first(){return stmt.get(...params as never[])??null;},async all(){const rows=stmt.all(...params as never[]);return {success:true,results:rows,meta:{changes:Number(sqlite.prepare('SELECT changes() AS n').get()!.n)}};}};},async batch(statements:{all:()=>Promise<unknown>}[]){sqlite.exec('BEGIN');try{const results=[];for(const statement of statements)results.push(await statement.all());sqlite.exec('COMMIT');return results;}catch(error){sqlite.exec('ROLLBACK');throw error;}}};
 const objects=new Map<string,string>();const ARTIFACTS={head:vi.fn(async(key:string)=>objects.has(key)?{size:objects.get(key)!.length,uploaded:new Date('2026-11-01T10:00:00Z')}:null),get:vi.fn(async(key:string)=>objects.has(key)?{size:objects.get(key)!.length,body:new Response(objects.get(key)).body,text:async()=>objects.get(key)}:null)};
 const start=vi.fn(async()=>new Response(null,{status:409})),JOBS={send:vi.fn(async()=>{})};
 const env={DB,ARTIFACTS,JOBS,TRAINER:{idFromName:()=> 'singleton',get:()=>({fetch:start})},TRAINING_ENABLED:'true',APP_RELEASE_VERSION:'test'} as unknown as Env;
 const service=new WorkspaceService(env);const app=new Hono<AppBindings>();app.use('*',async(c,next)=>{c.set('identity',{email,displayName:'Alice',subject:'test',kind});await next();});app.onError((e,c)=>c.json({error:e.message},('status' in e?(e as any).status:400)));app.route('/api',workspace);app.route('/api/projects',projects);app.route('/api/feasibility',feasibility);
 const request=(path:string,method='GET',body?:unknown,key?:string)=>app.request('/api'+path,{method,headers:{'Content-Type':'application/json',...(key?{'Idempotency-Key':key}:{})},body:body===undefined?undefined:JSON.stringify(body)},env);
 const project=async(id='dataset1')=>{const p=await service.repo.insertProject(id,'alice@example.com','Flowers','Plants',{provider:'huggingface',repository:'owner/'+id},{});objects.set('snapshot-'+id,'PKxx');await service.repo.run("UPDATE dataset_projects SET stage='fetched',dataset_key=?,fetched_at=? WHERE id=?",'snapshot-'+id,'2026-11-01T10:00:00Z',id);return (await service.repo.dataset(p.id))!;};
 const interest=()=>service.save('interest','plants',{name:'Plants',terms:['flowers'],sourceIds:['huggingface']},'alice@example.com');
 const markTechnicalGood=async(id:string)=>{await service.queue(id,'analysis','alice@example.com',id+'-run');await service.repo.run("UPDATE feasibility_runs SET status='completed' WHERE id=?",id+'-run');await service.repo.run("UPDATE dataset_projects SET stage='completed',feasibility='good' WHERE id=?",id);};
 const setPublishable=async(id:string)=>service.repo.run("INSERT INTO workshop_publication_reviews(project_id,run_id,status,requested_by,updated_at) VALUES (?,?,'promising','test','2026-12-15')",id,id+'-run');
 return {sqlite,env,service,request,project,interest,objects,JOBS,start,markTechnicalGood,setPublishable};
}
describe('shared dataset workflow',()=>{
 it('partitions dashboard records and matches every cell, row, column and grand total drill-down',async()=>{
  const f=fixture();await f.interest();
  const states=[['completed','good',null,null,'unassigned_good'],['analyzing','good','Student',null,'in_progress'],['fetched','unknown',null,null,'unprocessed'],['failed','good',null,null,'failed'],['completed','poor',null,null,'poor'],['completed','good','Student',null,'assigned_good'],['analyzing','good','Student','2026-11-01','archived'],['discovered','unknown',null,null,'unprocessed']];
  for(let i=0;i<states.length;i++){await f.project('matrix'+i);const [stage,quality,assigned,archived]=states[i];await f.service.repo.run('UPDATE dataset_projects SET stage=?,feasibility=?,assigned_to=?,archived_at=?,subject_area=?,dataset_key=NULL WHERE id=?',stage,quality,assigned,archived,i%2?'Legacy':'Plants','matrix'+i);}
  const matrix=await (await f.request('/dashboard')).json() as any;
  expect(matrix.totals).toEqual({unassigned_good:1,suggested_good:0,needs_publication_review:0,in_progress:1,unprocessed:2,failed:1,weak:0,poor:1,assigned_good:1,archived:1,total:8});
  expect(matrix.goodBySource).toEqual({staff:0,automator:0,dotReviewed:0,unverified:2});
  expect(matrix.rows.some((r:any)=>r.total===0)).toBe(true);
  for(const row of [...matrix.rows,{subject:undefined,...matrix.totals}]){
   for(const state of ['unassigned_good','suggested_good','needs_publication_review','in_progress','unprocessed','failed','weak','poor','assigned_good','archived',undefined]){
    const q=new URLSearchParams();if(row.subject)q.set('subject',row.subject);if(state)q.set('state',state);
    const list=await (await f.request('/dashboard/datasets?'+q)).json() as any;
    expect(list.total).toBe(row[state??'total']);expect(list.datasets).toHaveLength(list.total);
    for(const dataset of list.datasets){if(state)expect(dataset.dashboard_state).toBe(state);if(row.subject)expect(dataset.subject_area).toBe(row.subject);}
   }
  }
 });
 it('unifies staff and automatic inventory, preserving source and deduplicating linked native studies',async()=>{
  const f=fixture();await f.interest();const p=await f.project('native');await f.service.queue(p.id,'analysis','alice@example.com','linked-run');
  const add=(id:string,code:string,domain:string,outcome:string,student:string|null)=>f.service.repo.run(
   'INSERT INTO completed_feasibilities(id,project_code,title,modality,domain,report_url,dataset_url,summary,owner,created_at,updated_at,outcome,student_name,assigned_by,assigned_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
   id,code,id,'Image',domain,'https://example.com/r','https://example.com/d','Summary','alice@example.com','2026-12-15','2026-12-15',outcome,student,student?'alice@example.com':null,student?'2026-12-15':null);
  await add('staff-ready','WORKSHOP-1','  plants  ','successful',null);
  await add('staff-assigned','WORKSHOP-2','Plants','successful','Jane');
  await add('staff-poor','WORKSHOP-3','PLANTS','unsuccessful',null);
  await add('staff-unknown','WORKSHOP-4','Plants','not_assessed',null);
  await add('staff-linked','WORKSHOP-5','Plants','successful',null);
  f.sqlite.exec("UPDATE feasibility_project_ids SET run_id='linked-run' WHERE code='WORKSHOP-5'");
  const matrix=await (await f.request('/dashboard')).json() as any;
  expect(matrix.rows.find((row:any)=>row.subject==='Plants')).toMatchObject({total:5,unassigned_good:2,assigned_good:1,poor:1,unprocessed:0,in_progress:1});
  const ready=await (await f.request('/dashboard/datasets?subject=Plants&state=unassigned_good')).json() as any;
  expect(ready.datasets).toEqual([expect.objectContaining({id:'staff-ready',project_code:'WORKSHOP-1',subject_area:'Plants',source:'staff',accuracy:null}),expect.objectContaining({id:'staff-unknown',staff_quality:'good',feasibility:'not_assessed'})]);
  const all=await (await f.request('/dashboard/datasets?subject=Plants')).json() as any;
  expect(all.total).toBe(5);
  expect(all.datasets).toContainEqual(expect.objectContaining({id:p.id,project_code:'WORKSHOP-5',library_study_id:'staff-linked',source:'automator'}));
 });
 it('stores explicit pitch status for staff and automatic projects without assignment or notification',async()=>{
  const f=fixture(),p=await f.project('pitch-auto');
  await f.service.repo.run("UPDATE dataset_projects SET stage='completed',feasibility='good' WHERE id=?",p.id);
  await f.service.repo.run("INSERT INTO completed_feasibilities(id,project_code,title,modality,domain,report_url,dataset_url,summary,owner,created_at,updated_at,outcome) VALUES('pitch-staff','STAFF-1','Staff candidate','Image','Plants','https://example.com/r','https://example.com/d','summary','alice','2026-12-15','2026-12-15','successful')");
  expect((await f.service.repo.dataset(p.id))?.pitch_status).toBeNull();
  expect((await f.request('/pitch-status/staff/pitch-staff','PATCH',{status:'never_pitched'})).status).toBe(200);
  expect((await f.request('/pitch-status/automator/'+p.id,'PATCH',{status:'awaiting_decision'})).status).toBe(200);
  expect((await f.request('/pitch-status/automator/'+p.id,'PATCH',{status:'not_selected'})).status).toBe(200);
  const res=await (await f.request('/dashboard/datasets?subject=Plants')).json() as any;
  expect(res.datasets).toEqual(expect.arrayContaining([
   expect.objectContaining({id:p.id,pitch_status:'not_selected',assigned_to:null,feasibility:'good'}),
   expect.objectContaining({id:'pitch-staff',pitch_status:'never_pitched',assigned_to:null,feasibility:'successful'})
  ]));
  expect((await f.request('/pitch-status/automator/'+p.id,'PATCH',{status:'assigned'})).status).toBe(400);
  expect((await f.request('/pitch-status/staff/missing','PATCH',{status:'never_pitched'})).status).toBe(404);
  expect((await f.request('/pitch-status/staff/pitch-staff','PATCH',{status:null})).status).toBe(200);
  expect((await f.service.repo.first("SELECT pitch_status FROM completed_feasibilities WHERE id='pitch-staff'"))?.pitch_status).toBeNull();
  await f.service.repo.run("UPDATE dataset_projects SET assigned_to='Student' WHERE id=?",p.id);
  expect((await f.request('/pitch-status/automator/'+p.id,'PATCH',{status:'never_pitched'})).status).toBe(409);
  expect((await f.service.repo.dataset(p.id))?.pitch_status).toBe('not_selected');
  expect(f.JOBS.send).not.toHaveBeenCalled();
  expect((await f.service.repo.first('SELECT count(*) AS n FROM feasibility_email_outbox'))?.n).toBe(0);
 });
 it('shows real projects in legacy categories while excluding only release fixtures from counts and pages',async()=>{
  const f=fixture();
  for(const [id,name] of [['legacy-agriculture','Agriculture'],['legacy-animals',' Animals '],['release','RELEASE VERIFICATION']])await f.service.save('interest',id,{name,terms:['images'],sourceIds:['huggingface']},'alice');
  const excluded=[['Smoke','Agriculture'],['Ordinary','Animals'],['Other','Release verification'],['Release smoke · colors','Uncategorized'],['RELEASE SMOKE: test','Astronomy & space science'],['Ordinary',' agriculture ']];
  for(let i=0;i<excluded.length;i++){await f.project('excluded'+i);await f.service.repo.run('UPDATE dataset_projects SET name=?,subject_area=?,archived_at=? WHERE id=?',...excluded[i],i%2?'2026-11-01':null,'excluded'+i);}
  for(let i=0;i<28;i++){await f.project('visible'+i);await f.service.repo.run("UPDATE dataset_projects SET name='Wildfire smoke images',subject_area='Agriculture & food security' WHERE id=?",'visible'+i);}
  const matrix=await (await f.request('/dashboard')).json() as any;expect(matrix.totals.total).toBe(31);expect(matrix.totals.unprocessed).toBe(29);expect(matrix.totals.archived).toBe(2);
  expect(matrix.rows.some((r:any)=>['agriculture','animals','release verification'].includes(r.subject.trim().toLowerCase()))).toBe(false);expect(matrix.rows.find((r:any)=>r.subject==='Agriculture & food security').total).toBe(30);expect(matrix.rows.find((r:any)=>r.subject==='Climate, environment & biodiversity').total).toBe(1);
  for(const [suffix,total] of [['',31],['&state=unprocessed',29],['&subject=Agriculture%20%26%20food%20security',30],['&subject=agriculture',30]] as const){const first=await (await f.request('/dashboard/datasets?page=1'+suffix)).json() as any,second=await (await f.request('/dashboard/datasets?page=2'+suffix)).json() as any;expect(first.total).toBe(total);expect(second.datasets).toHaveLength(total-25);expect(new Set([...first.datasets,...second.datasets].map((r:any)=>r.id)).size).toBe(total);}
  for(const subject of ['Release verification','Uncategorized'])expect((await (await f.request('/dashboard/datasets?subject='+encodeURIComponent(subject))).json() as any).total).toBe(0);
  expect((await (await f.request('/datasets?archived=all')).json() as any).total).toBe(34);expect((await f.service.repo.settings('interest')).some(i=>i.id==='legacy-agriculture')).toBe(true);expect((await f.request('/datasets/excluded0')).status).toBe(200);
 });
 it('paginates the complete dashboard including unstored imports and validates drill-down filters',async()=>{
  const f=fixture();for(let i=0;i<28;i++)await f.project('dash'+String(i).padStart(2,'0'));
  await f.service.repo.run("UPDATE dataset_projects SET subject_area='',dataset_key=NULL");
  const first=await (await f.request('/dashboard/datasets?subject=Uncategorized&state=unprocessed')).json() as any;
  const second=await (await f.request('/dashboard/datasets?subject=Uncategorized&state=unprocessed&page=2')).json() as any;
  expect(first.total).toBe(28);expect(second.total).toBe(28);expect(first.datasets).toHaveLength(25);expect(second.datasets).toHaveLength(3);
  expect(new Set([...first.datasets,...second.datasets].map(d=>d.id)).size).toBe(28);
  for(const q of ['state=unknown','page=0','pageSize=101','subject=','extra=x'])expect((await f.request('/dashboard/datasets?'+q)).status).toBe(400);
  expect((await (await f.request('/dashboard/datasets?subject='+encodeURIComponent("Plants' OR 1=1 --"))).json() as any).total).toBe(0);
 });
 it('persists single-pass policy at admission once, preserves active jobs and rejects expansion in new requests',async()=>{
  const f=fixture(),p=await f.project();await f.service.queue(p.id,'analysis','alice@example.com','policy');
  await f.service.repo.run("UPDATE feasibility_runs SET config=json_set(config,'$.expandSample',json('true')) WHERE id='policy'");
  expect(await Promise.all([claimRun(f.env,'policy','one'),claimRun(f.env,'policy','two')])).toEqual([true,false]);
  const claimed=await f.service.repo.first("SELECT config,trainer_slot FROM feasibility_runs WHERE id='policy'");expect(JSON.parse(claimed!.config)).toMatchObject({expandSample:false,timeExtensionPolicy:'promising-v1'});expect(claimed!.trainer_slot).toBe('one');
  await f.service.repo.run("UPDATE feasibility_runs SET config=json_set(config,'$.expandSample',json('true')),status='running' WHERE id='policy'");
  expect(await claimRun(f.env,'policy','three')).toBe(false);expect(JSON.parse((await f.service.repo.first("SELECT config FROM feasibility_runs WHERE id='policy'"))!.config).expandSample).toBe(true);
  expect((await f.request('/datasets/'+p.id+'/analyze','POST',{analysisConfig:{expandSample:true}})).status).toBe(400);
  const other=await f.project('new-policy');await f.service.queue(other.id,'analysis','alice@example.com','new-policy-run');expect(JSON.parse((await f.service.repo.first("SELECT config FROM feasibility_runs WHERE id='new-policy-run'"))!.config).expandSample).toBe(false);
 });
 it('keeps legacy-created and edited source identities out of new discovery, including archives',async()=>{
  const f=fixture();await f.interest();
  const created=await f.request('/projects','POST',{name:'Legacy flowers',subjectArea:'Plants',source:{provider:'huggingface',repository:'owner/flowers'}});
  expect(created.status).toBe(201);const {project}=await created.json() as any;
  expect((await f.request('/projects/'+project.id,'PATCH',{source:{provider:'huggingface',repository:'owner/updated'}})).status).toBe(200);
  await f.service.repo.archive(project.id,'alice@example.com',true);
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify([{id:'owner/flowers'},{id:'owner/updated'}]),{headers:{'Content-Type':'application/json'}})));
  try{
   await f.service.createBatch({interestIds:['plants'],maxDatasets:1,maxAttempts:3},'alice@example.com','legacy-skip');
   for(let n=0;n<3;n++)await f.service.reconcile();
   expect(await f.service.repo.batchItems('legacy-skip')).toHaveLength(0);
   expect((await f.service.repo.batch('legacy-skip'))!.reason).toBe('Selected sources exhausted');
  }finally{vi.unstubAllGlobals();}
 });
 it('seeds twelve editable image areas with references and no automatic work',async()=>{const f=fixture();const interests=await f.service.repo.settings('interest');expect(interests).toHaveLength(12);expect(interests.filter(i=>i.id.startsWith('aiclub-'))).toHaveLength(10);expect(interests.every(i=>i.terms.length>=3&&i.references.length&&i.sourceIds.includes('kaggle')&&i.sourceIds.includes('huggingface'))).toBe(true);expect(await f.service.repo.settings('rule')).toEqual([]);expect(await f.service.repo.batches()).toEqual([]);});
 it('preserves edited interests and audits each STS seed once when reapplied',async()=>{
  const f=fixture();await f.service.save('interest','sts-image-forensics',{name:'Custom forensics',terms:['image forgery'],sourceIds:['huggingface']},'alice@example.com');
  f.sqlite.exec(readFileSync('migrations/0018_sts_interests.sql','utf8'));
  expect((await f.service.repo.setting('sts-image-forensics','interest'))!.name).toBe('Custom forensics');
  expect(f.sqlite.prepare("SELECT COUNT(*) n FROM workspace_activity WHERE event_key LIKE 'seed-sts-%'").get()!.n).toBe(2);
  const earth=await f.service.repo.setting('sts-earth-observation','interest');expect(earth!.terms).toContain('EuroSAT');
  expect(earth!.references).toContain('https://www.societyforscience.org/regeneron-sts/2026-scholars/');
  expect((await f.request('/interests/inventory')).status).toBe(200);
 });
 it('retains a validated snapshot and hands completed fetches to exactly one analysis, including archived work',async()=>{const f=fixture(),p=await f.project();await f.service.queue(p.id,'fetch','alice@example.com','fetch1');await f.service.repo.archive(p.id,'alice@example.com',true);f.objects.set('runs/fetch1/dataset.zip','DATA');await updateRun(f.env,'fetch1','completed',null,{kind:'fetch',zipBytes:4,sha256:'a'.repeat(64)});await f.service.followups();await f.service.followups();expect(f.sqlite.prepare("SELECT COUNT(*) n FROM feasibility_runs WHERE parent_run_id='fetch1'").get()!.n).toBe(1);expect((await f.service.repo.dataset(p.id))!.stage).toBe('analysis_queued');expect((await f.service.repo.detail(p.id))!.snapshots).toHaveLength(1);await updateRun(f.env,'analysis-fetch1','completed',null,{holdoutMetrics:{accuracy:.91}});expect((await f.service.repo.dataset(p.id))!.feasibility).toBe('good');expect((await f.request('/datasets')).status).toBe(200);expect((await (await f.request('/datasets')).json() as any).total).toBe(0);expect((await (await f.request('/datasets?archived=yes')).json() as any).total).toBe(1);});
 it('keeps pending jobs after queue outages and busy trainer responses',async()=>{const f=fixture(),p=await f.project();f.JOBS.send.mockRejectedValue(new Error('outage'));await f.service.queue(p.id,'analysis','alice@example.com','run1');for(let n=0;n<5;n++)await f.service.dispatch();expect(f.sqlite.prepare('SELECT status,dispatch_attempts FROM feasibility_runs WHERE id=\'run1\'').get()).toMatchObject({status:'queued',dispatch_attempts:0});});
 it('replaces failed downloads, reaches the success target, and skips imported or archived sources',async()=>{const f=fixture();await f.interest();vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify([{id:'owner/a',description:'flowers'},{id:'owner/b',description:'flowers'},{id:'owner/c',description:'flowers'}]),{headers:{'Content-Type':'application/json'}})));try{await f.service.createBatch({interestIds:['plants'],maxDatasets:1,maxAttempts:3},'alice@example.com','batch');await f.service.reconcile();let items=await f.service.repo.batchItems('batch');expect(items).toHaveLength(1);await updateRun(f.env,items[0].run_id,'failed','Invalid labels');await f.service.reconcile();items=await f.service.repo.batchItems('batch');expect(items).toHaveLength(2);const fetched=items.find(i=>i.status!=='failed')!;f.objects.set(`runs/${fetched.run_id}/dataset.zip`,'PKxx');await updateRun(f.env,fetched.run_id,'completed',null,{kind:'fetch'});await f.service.reconcile();expect((await f.service.repo.batch('batch'))!.reason).toBe('Successful-download target reached');expect((await f.service.repo.batchItems('batch')).filter(i=>i.status==='completed')).toHaveLength(1);await f.service.repo.archive(fetched.project_id,'alice@example.com',true);await f.service.createBatch({interestIds:['plants'],maxDatasets:1,maxAttempts:1},'alice@example.com','batch2');await f.service.reconcile();expect((await f.service.repo.batchItems('batch2'))[0].project_id).not.toBe(fetched.project_id);}finally{vi.unstubAllGlobals();}});
 it('retries temporary discovery failures without permanently exhausting the source',async()=>{const f=fixture();await f.interest();const fetch=vi.fn().mockRejectedValueOnce(new Error('Temporary outage')).mockResolvedValue(new Response(JSON.stringify([{id:'owner/recovered',description:'flowers'}]),{headers:{'Content-Type':'application/json'}}));vi.stubGlobal('fetch',fetch);try{await f.service.createBatch({interestIds:['plants'],maxDatasets:1,maxAttempts:1},'alice@example.com','recovery');await f.service.reconcile();expect((await f.service.repo.batch('recovery'))!.status).toBe('running');await f.service.reconcile();expect(await f.service.repo.batchItems('recovery')).toHaveLength(1);}finally{vi.unstubAllGlobals();}});
 it('reports exhausted sources and attempt limits without claiming the success target',async()=>{const f=fixture();await f.interest();vi.stubGlobal('fetch',vi.fn(async()=>new Response('[]',{headers:{'Content-Type':'application/json'}})));try{await f.service.createBatch({interestIds:['plants'],maxDatasets:2,maxAttempts:2},'alice@example.com','empty');await f.service.reconcile();expect((await f.service.repo.batch('empty'))!.reason).toBe('Selected sources exhausted');}finally{vi.unstubAllGlobals();}});
 it('makes concurrent request keys safe and rejects conflicting reuse',async()=>{const f=fixture(),p=await f.project();const response=await f.request('/datasets/'+p.id+'/analyze','POST',{},'same');expect(response.status).toBe(202);expect((await f.request('/datasets/'+p.id+'/analyze','POST',{},'same')).status).toBe(202);expect((await f.request('/datasets/'+p.id+'/analyze','POST',{qualityThreshold:.7},'same')).status).toBe(409);expect(f.sqlite.prepare('SELECT COUNT(*) n FROM feasibility_runs').get()!.n).toBe(1);});
 it('paginates all stored datasets and handles partial bulk conflicts',async()=>{const f=fixture();for(let i=0;i<28;i++)await f.project('p'+String(i).padStart(2,'0'));const result=await (await f.request('/datasets?page=2&pageSize=25&sort=name')).json() as any;expect(result.total).toBe(28);expect(result.datasets).toHaveLength(3);await f.service.repo.archive('p00','alice@example.com',true);const bulk=await (await f.request('/dataset-actions','POST',{ids:['p00','p01'],action:'analyze'})).json() as any;expect(bulk.results.map((r:any)=>r.ok)).toEqual([false,true]);expect((await f.request('/datasets?page=-1')).status).toBe(400);});
 it('shares an existing uploaded run, preserving stored timestamp and artifacts',async()=>{const f=fixture();await f.service.repo.run("INSERT INTO feasibility_runs(id,owner,name,status,config,result,created_at,updated_at) VALUES('legacy','old@example.com','Legacy','completed',?,?,'2026-10-01','2026-10-02')",JSON.stringify({epochs:1,learningRates:[.001],seed:42,maxRunSeconds:60}),JSON.stringify({holdoutMetrics:{accuracy:.9}}));f.objects.set('runs/legacy/dataset.zip','PKxx');await f.service.migrateUploads();const p=(await f.service.repo.dataset('upload-legacy'))!;expect(p).toMatchObject({stage:'completed',feasibility:'good',fetched_at:'2026-11-01T10:00:00.000Z',created_by:'old@example.com'});expect((await f.request('/datasets/upload-legacy/download')).status).toBe(200);expect((await f.service.repo.detail(p.id))!.runs[0].id).toBe('legacy');});
 it('packages executable local code and selected settings without service credentials',async()=>{const f=fixture(),p=await f.project();const files=unzipSync(localKit(p,{id:'snapshot',checksum:'abc',bytes:4},'test'));expect(JSON.parse(strFromU8(files['config.json'])).seed).toBe(42);expect(JSON.parse(strFromU8(files['dataset.json'])).sha256).toBe('abc');expect(strFromU8(files['run.py'])).toContain('run_experiment');expect(strFromU8(files['README.txt'])).toContain('results are not uploaded');});
 it('keeps schema and foreign keys valid when migrating populated legacy rows',()=>{const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');const files=readdirSync('migrations').filter(f=>f.endsWith('.sql')).sort();for(const file of files.filter(f=>f<'0012'))db.exec(readFileSync('migrations/'+file,'utf8'));db.exec("INSERT INTO dataset_projects(id,name,subject_area,source_provider,source_repository,source_spec,fetch_limits,analysis_config,created_by,created_at,updated_at) VALUES('p','Plants','Plants','huggingface','owner/plants','{}','{}','{}','a','now','now'); INSERT INTO project_audit VALUES('a','p','a','created','{}','now'); INSERT INTO feasibility_runs(id,owner,name,config,created_at,updated_at,project_id) VALUES('r','a','r','{}','now','now','p');");db.exec('BEGIN');db.exec(readFileSync('migrations/0012_workspace.sql','utf8'));db.exec('COMMIT');expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);expect(db.prepare('SELECT project_id FROM feasibility_runs').get()!.project_id).toBe('p');});
});
describe('daily replenishment',()=>{
 it('reserves interrupted daily decisions across overlapping rules without double counting a resumed batch',async()=>{
  const f=fixture();await f.interest();await f.project('old');
  const rule=ruleConfig.parse({name:'Daily',interestId:'plants',sourceIds:['huggingface'],target:3,maxDatasets:3,maxAnalyses:3});
  const plan=await f.service.preview(rule);expect(plan).toMatchObject({outstanding:1,downloads:2,analysisIds:['old']});
  await f.service.repo.saveExecution('interrupted','first-rule','2026-11-12','alice@example.com',{...plan,rule});
  expect(await f.service.preview(rule)).toMatchObject({outstanding:3,downloads:0,analysisIds:[]});
  await f.service.dispatchExecution((await f.service.repo.execution('interrupted'))!);
  expect(await f.service.preview(rule)).toMatchObject({outstanding:3,downloads:0,analysisIds:[]});
  expect((await f.service.repo.batches())).toHaveLength(1);
  expect(f.sqlite.prepare("SELECT COUNT(*) AS n FROM feasibility_runs WHERE project_id='old'").get()!.n).toBe(1);
 });
 it('reserves new analysis slots and does not repeat a daily execution or failed analysis',async()=>{const f=fixture();await f.interest();await f.project('old');await f.project('failed');await f.service.queue('failed','analysis','alice@example.com','failed-run');await updateRun(f.env,'failed-run','failed','Timeout');const rule=ruleConfig.parse({name:'Plants daily',interestId:'plants',sourceIds:['huggingface'],target:3,maxDatasets:3,maxAnalyses:3});await f.service.save('rule','daily',rule,'alice@example.com');const preview=await f.service.preview(rule);expect(preview).toMatchObject({outstanding:1,downloads:2,analyses:1});await f.service.executeRule('daily','alice@example.com',new Date('2026-11-12T18:00:00Z'));await f.service.executeRule('daily','alice@example.com',new Date('2026-11-12T19:00:00Z'));expect((await f.service.repo.executions())).toHaveLength(1);expect((await f.service.repo.batches())).toHaveLength(1);expect((await f.service.repo.dataset('failed'))!.stage).toBe('failed');expect((await f.service.preview(rule)).downloads).toBe(0);});
 it('provides a pollable execution and isolates dispatch failures from other pending work',async()=>{const f=fixture();await f.interest();await f.service.save('rule','daily',{name:'Daily',interestId:'plants',sourceIds:['huggingface']},'alice@example.com');const response=await f.request('/automation/rules/daily/run','POST',{}),body=await response.json() as any;expect(response.status).toBe(202);expect(body.statusUrl).toBe('/api/automation/executions/'+body.id);expect((await f.request(body.statusUrl.slice(4))).status).toBe(200);await f.service.repo.saveExecution('invalid','stale','2026-11-12','system',{downloads:1,analysisIds:[],rule:{interestId:'missing',sourceIds:['huggingface'],maxAttempts:15}});await expect(f.service.reconcile()).resolves.toBeUndefined();expect((await f.service.repo.activityPage(0)).some(e=>e.action==='automation_dispatch_delayed')).toBe(true);});
 it('handles Pacific DST and creates future local daily times',()=>{expect(localClock(new Date('2026-11-01T08:30:00Z'),'America/Los_Angeles').time).toBe('01:30');expect(localClock(new Date('2026-11-01T09:30:00Z'),'America/Los_Angeles').time).toBe('01:30');const rule=ruleConfig.parse({name:'Daily',interestId:'plants',sourceIds:['huggingface']});expect(nextRun(rule,new Date('2026-11-01T12:00:00Z'))).toBe('2026-11-01T16:00:00.000Z');});
 it('requires a verified allowlisted machine identity and denies UI access',async()=>{const env={CF_ACCESS_TEAM_DOMAIN:'schovia.cloudflareaccess.com',CF_ACCESS_AUD:'aud',CF_ACCESS_SERVICE_IDS:'known.access'} as Env;const verify=async()=>({common_name:'known.access'});const result=await authenticate(new Request('https://feasibility.schovia.work/api/datasets',{headers:{'Cf-Access-Jwt-Assertion':'jwt'}}),env,verify);expect(result.kind).toBe('service');await expect(authenticate(new Request('https://feasibility.schovia.work/',{headers:{'Cf-Access-Jwt-Assertion':'jwt'}}),env,verify)).rejects.toThrow();await expect(authenticate(new Request('https://feasibility.schovia.work/api/datasets',{headers:{'Cf-Access-Jwt-Assertion':'jwt'}}),env,async()=>({common_name:'unknown.access'}))).rejects.toThrow();});
});

describe('trainer pool and operation summaries',()=>{
 it('admits at most six jobs across concurrent dispatches and refills an idle slot',async()=>{
  const f=fixture();for(let i=0;i<7;i++){await f.project('pool'+i);await f.service.queue('pool'+i,'analysis','alice@example.com','job'+i);}
  const active=new Map<string,string>(),starts=new Map<string,number>();let peak=0;
  f.env.TRAINER={idFromName:(name:string)=>name,get:(slot:string)=>({fetch:async(url:string,init?:RequestInit)=>{
   if(url.endsWith('/status'))return Response.json({busy:active.has(slot)});
   if(active.has(slot))return new Response(null,{status:409});const {runId}=JSON.parse(init!.body as string);
   const claimed=await f.service.repo.run("UPDATE feasibility_runs SET trainer_slot=?,trainer_claimed_at=? WHERE id=? AND trainer_slot IS NULL AND status='queued'",slot,new Date().toISOString(),runId);
   if(!claimed.meta.changes)return new Response(null,{status:409});active.set(slot,runId);peak=Math.max(peak,active.size);starts.set(runId,(starts.get(runId)??0)+1);await updateRun(f.env,runId,'running');return new Response(null,{status:200});
  }})} as any;
  await Promise.all([f.service.dispatch(),f.service.dispatch()]);expect(active.size).toBe(6);expect(peak).toBe(6);expect([...starts.values()]).toEqual([1,1,1,1,1,1]);
  const slot='pool-2',finished=active.get(slot)!;await updateRun(f.env,finished,'completed');active.delete(slot);await f.service.dispatch();
  expect(active.size).toBe(6);expect(starts.size).toBe(7);expect([...starts.values()].every(n=>n===1)).toBe(true);
 });
 it('preserves legacy singleton occupancy and recovers abandoned startup claims',async()=>{
  const f=fixture();await f.project('stale');await f.service.queue('stale','analysis','alice@example.com','stale-job');
  await f.service.repo.run("UPDATE feasibility_runs SET trainer_slot='lost-slot',trainer_claimed_at='2000-01-01T00:00:00Z' WHERE id='stale-job'");
  await f.service.dispatch();expect((await f.service.repo.dataset('stale'))!.stage).toBe('failed');
  expect(f.sqlite.prepare("SELECT error FROM feasibility_runs WHERE id='stale-job'").get()!.error).toContain('startup was interrupted');
 });
 it('counts finished runs by day and month, including failed fetches, retries and archives',async()=>{
  const f=fixture();const entries=[['a','fetch','completed','2026-01-31T23:59:00Z'],['b','analysis','failed','2026-02-01T00:01:00Z'],['c','analysis','completed','2026-02-02T12:00:00Z']] as const;
  for(const [id,kind,status,date] of entries){await f.project(id);await f.service.queue(id,kind,'alice@example.com',id+'-run');await updateRun(f.env,id+'-run',status);await f.service.repo.run('UPDATE feasibility_runs SET finished_at=? WHERE id=?',date,id+'-run');}
  await f.service.repo.archive('b','alice@example.com',true);
  const daily=await (await f.request('/activity/summary')).json() as any;expect(daily.items).toHaveLength(3);expect(daily.items[1]).toMatchObject({period:'2026-02-01',failed:1,analysis_failed:1});
  const monthly=await (await f.request('/activity/summary?period=month')).json() as any;expect(monthly.items[0]).toMatchObject({period:'2026-02',completed:1,failed:1});expect(monthly.items[1]).toMatchObject({period:'2026-01',fetch_completed:1});
  expect((await (await f.request('/activity/summary?from=2026-02-01&to=2026-02-01')).json() as any).items).toHaveLength(1);
  expect((await f.request('/activity/summary?period=year')).status).toBe(400);expect((await f.request('/activity/summary?from=2026-02-30')).status).toBe(400);
  expect((await f.request('/activity/summary?from=2026-02-02&to=2026-02-01')).status).toBe(400);
 });
});

describe('dedicated URL imports',()=>{
 it('imports a public ZIP once and carries dedicated execution through automatic analysis',async()=>{
  const f=fixture(),body={url:'https://public.example/images.zip',name:'My images',subjectArea:'Plants'};
  const response=await f.request('/dataset-imports','POST',body,'url-one');expect(response.status).toBe(202);const result=await response.json() as any;
  expect((await f.request('/dataset-imports','POST',body,'url-one')).status).toBe(202);
  let run=f.sqlite.prepare('SELECT * FROM feasibility_runs WHERE id=?').get(result.runId)!;expect(run.execution_mode).toBe('dedicated');expect(await f.service.repo.pending()).toBeNull();
  await f.service.repo.archive(result.datasetId,'alice@example.com',true);
  f.objects.set(`runs/${result.runId}/dataset.zip`,'PKxx');await updateRun(f.env,result.runId,'completed',null,{kind:'fetch'});await f.service.followups();await f.service.followups();
  const child=f.sqlite.prepare('SELECT * FROM feasibility_runs WHERE parent_run_id=?').all(result.runId);expect(child).toHaveLength(1);expect(child[0].execution_mode).toBe('dedicated');
 });
 it('recognizes provider repository URLs and rejects unsafe URL syntax before dispatch',async()=>{
  const f=fixture();for(const url of ['http://public.example/data.zip','https://u:password@public.example/data.zip','https://public.example:444/data.zip','https://public.example/data.zip#fragment','https://kaggle.com/not-a-dataset'])expect((await f.request('/dataset-imports','POST',{url})).status).toBe(400);
  const result=await (await f.request('/dataset-imports','POST',{url:'https://huggingface.co/datasets/owner/images'})).json() as any;
  expect((await f.service.repo.dataset(result.datasetId))!.source_provider).toBe('huggingface');
  expect((await f.request('/dataset-imports','POST',{url:'https://huggingface.co/datasets/owner/images'})).status).toBe(409);
 });
 it('routes dedicated jobs outside an occupied six-slot pool',async()=>{
  const f=fixture(),result=await (await f.request('/dataset-imports','POST',{url:'https://public.example/images.zip'})).json() as any;const called:string[]=[];
  f.env.TRAINER={idFromName:(name:string)=>name,get:(name:string)=>({fetch:async(url:string)=>{if(url.endsWith('/status'))return Response.json({busy:true});called.push(name);return new Response(null,{status:200});}})} as any;
  await f.service.dispatch();expect(called).toEqual(['ondemand-'+result.runId]);
 });
});

it('atomically grants a real database claim to one slot and retains it after service recreation',async()=>{
 const f=fixture();await f.project('claim');await f.service.queue('claim','analysis','alice@example.com','claim-run');
 const claims=await Promise.all([claimRun(f.env,'claim-run','slot-a'),claimRun(f.env,'claim-run','slot-b')]);
 expect(claims.filter(Boolean)).toHaveLength(1);expect(await new WorkspaceService(f.env).repo.pending()).toBeNull();
 await updateRun(f.env,'claim-run','completed');expect(await claimRun(f.env,'claim-run','slot-c')).toBe(false);
});
it('prevents simultaneous URL submissions from creating duplicate source records or jobs',async()=>{
 const f=fixture(),body={url:'https://public.example/concurrent.zip'};
 const responses=await Promise.all([f.request('/dataset-imports','POST',body,'one'),f.request('/dataset-imports','POST',body,'two')]);
 expect(responses.map(r=>r.status).sort()).toEqual([202,409]);
 expect(f.sqlite.prepare("SELECT COUNT(*) n FROM feasibility_runs WHERE execution_mode='dedicated'").get()!.n).toBe(1);
 expect(f.sqlite.prepare('SELECT COUNT(*) n FROM source_registry').get()!.n).toBe(1);
});
it('retains the original completion date when a terminal event is delivered again',async()=>{
 const f=fixture();await f.project('date');await f.service.queue('date','analysis','alice@example.com','date-run');await updateRun(f.env,'date-run','completed');
 const first=f.sqlite.prepare("SELECT finished_at FROM feasibility_runs WHERE id='date-run'").get()!.finished_at;
 await updateRun(f.env,'date-run','completed');expect(f.sqlite.prepare("SELECT finished_at FROM feasibility_runs WHERE id='date-run'").get()!.finished_at).toBe(first);
 const rows=await f.service.repo.activitySummary('day','','','');expect(rows.reduce((n,r)=>n+r.completed,0)).toBe(1);
});

it('replenishes usable inventory below five independently of backlog and excludes poor, assigned and archived datasets',async()=>{
 const f=fixture();await f.interest();
 for(let i=0;i<8;i++){await f.project('usable'+i);await f.markTechnicalGood('usable'+i);await f.setPublishable('usable'+i);}
 await f.service.repo.run("UPDATE dataset_projects SET feasibility='poor' WHERE id='usable5'");await f.service.repo.run("UPDATE dataset_projects SET archived_at='2026-11-12' WHERE id='usable6'");await f.service.repo.run("UPDATE dataset_projects SET assigned_to='staff@example.com' WHERE id='usable7'");
 const rule=ruleConfig.parse({name:'Daily usable',interestId:'plants',sourceIds:['huggingface'],inventory:'usable',target:5,maxDatasets:1,maxAttempts:3,maxAnalyses:1});
 expect(await f.service.preview(rule)).toMatchObject({usable:5,downloads:0,analyses:0});
 await f.service.repo.run("UPDATE dataset_projects SET feasibility='unknown' WHERE id='usable4'");for(let i=0;i<6;i++)await f.project('backlog'+i);
 expect(await f.service.preview(rule)).toMatchObject({usable:4,downloads:1,analyses:0,automaticAnalysesReserved:1});
 await f.service.save('rule','usable-daily',rule,'alice@example.com');await f.service.executeRule('usable-daily','alice@example.com',new Date('2026-11-12T16:00:00Z'));await f.service.executeRule('usable-daily','alice@example.com',new Date('2026-11-12T17:00:00Z'));
 expect(await f.service.repo.batches()).toHaveLength(1);expect(await f.service.repo.executions()).toHaveLength(1);
 expect(JSON.parse((await f.service.repo.batches())[0].config)).toMatchObject({maxDatasets:1,maxAttempts:3});
});

it('waits for a daily rule first date and previews its next local execution',async()=>{
 const f=fixture();await f.interest();const rule=ruleConfig.parse({name:'Usable first date',interestId:'plants',sourceIds:['huggingface'],inventory:'usable',target:5,maxDatasets:1,maxAttempts:3,maxAnalyses:1,enabled:true,startsOn:'2026-11-13'});
 await f.service.save('rule','starts-later',rule,'alice@example.com');
 expect(nextRun(rule,new Date('2026-11-13T05:00:00Z'))).toBe('2026-11-13T16:00:00.000Z');
 await f.service.scheduled(new Date('2026-11-13T05:00:00Z'));expect(await f.service.repo.executions()).toHaveLength(0);
 await f.service.scheduled(new Date('2026-11-13T16:00:00Z'));expect(await f.service.repo.executions()).toHaveLength(1);
});

it('supports free-text student assignment, bulk partial results, validation and usable-inventory updates',async()=>{
 const f=fixture();await f.interest();await f.project('student');await f.markTechnicalGood('student');await f.setPublishable('student');
 expect(await f.service.repo.usable('plants','Plants')).toBe(1);
 expect((await f.request('/datasets/student/assignment','POST',{studentName:"  Éva O'Connor  "})).status).toBe(200);
 expect((await f.service.repo.dataset('student'))!.assigned_to).toBe("Éva O'Connor");expect(await f.service.repo.usable('plants','Plants')).toBe(0);
 expect((await f.service.repo.dataset('student'))!.feasibility).toBe('good');
 for(const body of [{studentName:''},{studentName:'   '},{studentName:'x'.repeat(151)},{studentName:'Ada',email:'a@example.com'},{}])expect((await f.request('/datasets/student/assignment','POST',body)).status).toBe(400);
 const bulk=await (await f.request('/dataset-actions','POST',{ids:['student','missing'],action:'assign',studentName:'New Student'})).json() as any;
 expect(bulk.results.map((r:any)=>r.ok)).toEqual([true,false]);expect((await f.service.repo.dataset('student'))!.assigned_to).toBe('New Student');
 expect((await f.request('/datasets/student/assignment','POST',{studentName:null})).status).toBe(200);expect(await f.service.repo.usable('plants','Plants')).toBe(1);
 expect(f.sqlite.prepare('SELECT COUNT(*) n FROM app_users').get()!.n).toBe(0);
});


describe('Good dataset project ideas',()=>{
 it('persists three distinct study plans on completion and deduplicates repeated events',async()=>{
  const f=fixture();await f.project();await f.service.queue('dataset1','analysis','alice@example.com','ideas-run');
  const result={holdoutMetrics:{accuracy:.95}};
  await updateRun(f.env,'ideas-run','completed',null,result);await updateRun(f.env,'ideas-run','completed',null,result);await backfillProjectIdeas(f.env);
  const detail=await (await f.request('/datasets/dataset1')).json() as any;
  expect(detail.projectIdeas.run_id).toBe('ideas-run');expect(detail.projectIdeas.ideas).toHaveLength(3);
  expect(detail.projectIdeas.ideas.map((i:any)=>i.type)).toEqual(['Science fair','Publication','Applied prototype']);
  expect(detail.projectIdeas.ideas.every((i:any)=>i.title.includes('Flowers')&&i.question&&i.method&&i.deliverable)).toBe(true);
  expect(f.sqlite.prepare('SELECT COUNT(*) n FROM dataset_project_ideas').get()!.n).toBe(1);
  expect(f.sqlite.prepare("SELECT COUNT(*) n FROM workspace_activity WHERE action='project_ideas_created'").get()!.n).toBe(1);
 });
 it('backfills existing Good datasets including archives and repairs a missed handoff',async()=>{
  const f=fixture();for(const id of ['old','archived']){await f.project(id);await f.service.queue(id,'analysis','alice@example.com',id+'-analysis');await updateRun(f.env,id+'-analysis','completed',null,{holdoutMetrics:{accuracy:.9}});}
  await f.service.repo.archive('archived','alice@example.com',true);
  f.sqlite.exec('DELETE FROM dataset_project_ideas');await backfillProjectIdeas(f.env);await backfillProjectIdeas(f.env);
  expect(f.sqlite.prepare('SELECT COUNT(*) n FROM dataset_project_ideas').get()!.n).toBe(2);
 });
 it('does not suggest ideas for failed, Poor, Unknown or fetch runs and preserves old ideas during retries',async()=>{
  const f=fixture();await f.project();await f.service.queue('dataset1','analysis','alice@example.com','good');await updateRun(f.env,'good','completed',null,{holdoutMetrics:{accuracy:.9}});
  await f.service.queue('dataset1','analysis','alice@example.com','retry');await updateRun(f.env,'retry','failed','Timeout');await saveProjectIdeas(f.env,'good');await backfillProjectIdeas(f.env);
  expect((await f.service.repo.detail('dataset1'))!.projectIdeas).toBeNull();expect(f.sqlite.prepare('SELECT COUNT(*) n FROM dataset_project_ideas').get()!.n).toBe(1);
  for(const [id,kind,status,result] of [['poor','analysis','completed',{holdoutMetrics:{accuracy:.2}}],['unknown','analysis','completed',{}],['fetch-only','fetch','completed',{}]] as const){await f.project(id);await f.service.queue(id,kind,'alice@example.com',id);await updateRun(f.env,id,status,null,result);await saveProjectIdeas(f.env,id);}
  await backfillProjectIdeas(f.env);expect(f.sqlite.prepare('SELECT COUNT(*) n FROM dataset_project_ideas').get()!.n).toBe(1);
 });
});


describe('dedicated failed import recovery',()=>{
 const overrides={fetchLimits:{maxDownloadBytes:30*1024**3,maxImages:20000,maxSeconds:2400,maxFiles:200000,maxExtractedBytes:2*1024**3,maxSnapshotBytes:2*1024**3}};
 async function failed(f:ReturnType<typeof fixture>,id='failed-budget',error='Archive has too many files'){await f.project(id);await f.service.queue(id,'fetch','alice@example.com',id+'-attempt');await updateRun(f.env,id+'-attempt','failed',error);return id+'-attempt';}
 it('lists paginated file/byte failures with original limits and dedicated retries that survive queue outages',async()=>{
  const f=fixture(),runId=await failed(f);await failed(f,'other','No supported images');f.JOBS.send.mockRejectedValue(new Error('Queue unavailable'));
  const list=await (await f.request('/failed-imports')).json() as any;expect(list.total).toBe(1);expect(list.items[0]).toMatchObject({id:runId,reason:'files',retryAvailable:true});
  const response=await f.request('/failed-imports/'+runId+'/retry','POST',overrides,'retry-once');expect(response.status).toBe(202);const result=await response.json() as any;
  const retry=f.sqlite.prepare('SELECT * FROM feasibility_runs WHERE id=?').get(result.runId)!;expect(retry.execution_mode).toBe('dedicated');expect(JSON.parse(retry.input_spec as string).limits).toMatchObject(overrides.fetchLimits);
  expect((await f.request('/failed-imports/'+runId+'/retry','POST',overrides,'retry-once')).status).toBe(202);
  expect((await f.request('/failed-imports/'+runId+'/retry','POST',overrides,'another')).status).toBe(409);
  expect(f.sqlite.prepare('SELECT COUNT(*) n FROM feasibility_runs WHERE project_id=?').get('failed-budget')!.n).toBe(2);
  expect((await (await f.request('/failed-imports')).json() as any).items[0].retryAvailable).toBe(false);
  f.objects.set('runs/'+result.runId+'/dataset.zip','PKxx');await updateRun(f.env,result.runId,'completed',null,{kind:'fetch'});await f.service.followups();await f.service.followups();
  const child=f.sqlite.prepare('SELECT * FROM feasibility_runs WHERE parent_run_id=?').get(result.runId)!;expect(child.execution_mode).toBe('dedicated');expect(JSON.parse(child.input_spec as string).limits).toMatchObject(overrides.fetchLimits);
  const kit=unzipSync(localKit((await f.service.repo.dataset('failed-budget'))!,{provenance:JSON.stringify({provenance:{limits:overrides.fetchLimits}})},'test',JSON.stringify({epochs:1,learningRates:[.001],seed:42,maxRunSeconds:300})));
  expect(JSON.parse(strFromU8(kit['dataset.json'])).dataLimits.maxExtractedBytes).toBe(2*1024**3);expect(JSON.parse(strFromU8(kit['config.json']))).toMatchObject({epochs:1,maxRunSeconds:300});
 });
 it('rejects unrelated failures, missing attempts, archives, invalid limits and stale simultaneous retries',async()=>{
  const f=fixture(),run=await failed(f);await failed(f,'format','Unsupported source');
  expect((await f.request('/failed-imports/format-attempt/retry','POST',overrides)).status).toBe(400);
  expect((await f.request('/failed-imports/missing/retry','POST',overrides)).status).toBe(400);
  expect((await f.request('/failed-imports/'+run+'/retry','POST',{fetchLimits:{maxFiles:500001}})).status).toBe(400);
  await f.service.repo.archive('failed-budget','alice@example.com',true);expect((await f.request('/failed-imports/'+run+'/retry','POST',overrides)).status).toBe(409);await f.service.repo.archive('failed-budget','alice@example.com',false);
  const responses=await Promise.all([f.request('/failed-imports/'+run+'/retry','POST',overrides,'first'),f.request('/failed-imports/'+run+'/retry','POST',overrides,'second')]);expect(responses.map(r=>r.status).sort()).toEqual([202,409]);
 });
 it('returns full-database totals, includes archived failures and validates pages',async()=>{
  const f=fixture();for(let i=0;i<27;i++)await failed(f,'budget'+i,'Download byte budget exceeded');await f.service.repo.archive('budget0','alice@example.com',true);
  expect(await (await f.request('/failed-imports')).json()).toMatchObject({total:27,pageSize:25});expect((await (await f.request('/failed-imports?page=2')).json() as any).items).toHaveLength(2);expect((await f.request('/failed-imports?page=0')).status).toBe(400);
 });
});

describe('throughput review regressions',()=>{
 it('keeps two downloads moving alongside six analyses under concurrent dispatch and service restart',async()=>{
  const f=fixture();for(const kind of ['analysis','fetch'] as const)for(let i=0;i<(kind==='analysis'?7:4);i++){await f.project(kind+i);await f.service.queue(kind+i,kind,'alice@example.com',kind+'-job'+i);}
  const active=new Map<string,string>(),starts=new Map<string,number>();
  f.env.TRAINER={idFromName:(name:string)=>name,get:(slot:string)=>({fetch:async(url:string,init?:RequestInit)=>{
   if(url.endsWith('/status'))return Response.json({busy:active.has(slot)});
   if(active.has(slot))return new Response(null,{status:409});const {runId}=JSON.parse(init!.body as string);
   if(!await claimRun(f.env,runId,slot))return new Response(null,{status:409});
   active.set(slot,runId);starts.set(runId,(starts.get(runId)??0)+1);await updateRun(f.env,runId,'running');return new Response(null,{status:200});
  }})} as any;
  for(const [i,slot] of ['singleton','pool-2','pool-3'].entries()){
   const id='analysis-job'+i;await claimRun(f.env,id,slot);await updateRun(f.env,id,'running');active.set(slot,id);starts.set(id,1);
  }
  await Promise.all([f.service.dispatch(),new WorkspaceService(f.env).dispatch()]);
  expect([...active.keys()].sort()).toEqual(['download-1','download-2','pool-2','pool-3','pool-4','pool-5','pool-6','singleton']);
  for(const [slot,id] of active)expect(id.startsWith(slot.startsWith('download')?'fetch-':'analysis-')).toBe(true);
  expect([...starts.values()]).toEqual([1,1,1,1,1,1,1,1]);
  const finished=active.get('download-1')!;await updateRun(f.env,finished,'failed','Invalid labels');active.delete('download-1');
  await new WorkspaceService(f.env).dispatch();expect(active.size).toBe(8);expect(active.get('download-1')).not.toBe(finished);
  expect(f.sqlite.prepare("SELECT SUM(dispatch_attempts) n FROM feasibility_runs WHERE status='queued'").get()!.n).toBe(0);
 });
 it('leaves a pre-rollout fetch on the legacy singleton while new download capacity starts',async()=>{
  const f=fixture();await f.project('legacy-fetch');await f.service.queue('legacy-fetch','fetch','alice@example.com','old-fetch');await claimRun(f.env,'old-fetch','singleton');await updateRun(f.env,'old-fetch','running');
  await f.project('new-fetch');await f.service.queue('new-fetch','fetch','alice@example.com','new-fetch-run');const starts:string[]=[];
  f.env.TRAINER={idFromName:(name:string)=>name,get:(slot:string)=>({fetch:async(url:string,init?:RequestInit)=>{
   if(url.endsWith('/status'))return Response.json({busy:slot==='singleton'});
   const {runId}=JSON.parse(init!.body as string);if(!await claimRun(f.env,runId,slot))return new Response(null,{status:409});starts.push(slot);return new Response(null,{status:200});
  }})} as any;
  await f.service.dispatch();expect(starts).toHaveLength(1);expect(starts[0]).toMatch(/^download-/);
  expect(f.sqlite.prepare("SELECT status,trainer_slot FROM feasibility_runs WHERE id='old-fetch'").get()).toMatchObject({status:'running',trainer_slot:'singleton'});
 });
 it('rotates waiting batches and isolates a broken batch from later discovery',async()=>{
  const f=fixture();await f.interest();
  vi.stubGlobal('fetch',vi.fn(async()=>Response.json([{id:'owner/a',description:'flowers'},{id:'owner/b',description:'flowers'},{id:'owner/c',description:'flowers'}])));
  try{
   for(const id of ['first','second','third'])await f.service.createBatch({interestIds:['plants'],maxDatasets:1,maxAttempts:2},'alice@example.com',id);
   await f.service.reconcile();expect((await f.service.repo.batchItems('first')).length+(await f.service.repo.batchItems('second')).length).toBe(2);
   // First two batches are waiting for their downloads; a later batch must still discover.
   await f.service.repo.run("UPDATE fetch_batches SET updated_at='2000-01-01' WHERE id='third'");
   await f.service.reconcile();expect(await f.service.repo.batchItems('third')).toHaveLength(1);
   await f.service.createBatch({interestIds:['plants']},'alice@example.com','broken');await f.service.createBatch({interestIds:['plants']},'alice@example.com','later');
   await f.service.repo.run("UPDATE fetch_batches SET config='{}',updated_at='1999-01-01' WHERE id='broken'");await f.service.repo.run("UPDATE fetch_batches SET updated_at='2000-01-01' WHERE id='later'");
   await f.service.reconcile();expect((await f.service.repo.activityPage(0)).some(r=>r.entity_id==='broken'&&r.action==='batch_step_delayed')).toBe(true);
   expect((await f.service.repo.batch('later'))!.reason).toBe('Selected sources exhausted');
  }finally{vi.unstubAllGlobals();}
 });
 it('uses provider sizes to avoid doomed downloads without spending attempts, dropping unknown sizes or reserving skipped sources',async()=>{
  const f=fixture();await f.service.save('interest','sized',{name:'Sized',terms:['images'],sourceIds:['kaggle'],defaults:{fetchLimits:{maxDownloadBytes:2048}}},'alice@example.com');
  vi.stubGlobal('fetch',vi.fn(async()=>Response.json([{ref:'owner/large',title:'Large',subtitle:'Sized',totalBytes:9999},{ref:'owner/small',title:'Small',subtitle:'Sized',totalBytes:1024},{ref:'owner/unknown',title:'Unknown',subtitle:'Sized'}])));
  try{
   await f.service.createBatch({interestIds:['sized'],maxDatasets:2,maxAttempts:2},'alice@example.com','sized-batch');
   await f.service.reconcile();let items=await f.service.repo.batchItems('sized-batch');expect(items[0].name).toBe('Small');
   await f.service.reconcile();items=await f.service.repo.batchItems('sized-batch');expect(items.map(r=>r.name)).toEqual(['Small','Unknown']);
   const skipped=(await f.service.repo.activityPage(0)).find(r=>r.action==='candidate_skipped');expect(JSON.parse(skipped!.details)).toMatchObject({reportedBytes:9999,maxDownloadBytes:2048});
   expect(await f.service.repo.registry(JSON.stringify(['kaggle','owner/large','main','']))).toBeNull();
   const explicit=await f.request('/dataset-imports','POST',{url:'https://www.kaggle.com/datasets/owner/large',controls:{fetchLimits:{maxDownloadBytes:20000}}});expect(explicit.status).toBe(202);
  }finally{vi.unstubAllGlobals();}
 });
 it('finishes discovery when only over-budget entries remain and applies per-batch overrides before filtering',async()=>{
  const f=fixture();await f.service.save('source','sized-source',{name:'Sized source',kind:'search',provider:'kaggle'},'alice@example.com');await f.service.save('interest','sizes',{name:'Sizes',terms:['images'],sourceIds:['sized-source'],defaults:{fetchLimits:{maxDownloadBytes:2048}}},'alice@example.com');
  const fetch=vi.fn(async(url:URL)=>Response.json(new URL(url).searchParams.get('page')==='1'?[{ref:'owner/big',subtitle:'Sizes',totalBytes:4096}]:[]));vi.stubGlobal('fetch',fetch);
  try{
   await f.service.createBatch({interestIds:['sizes']},'alice@example.com','oversized');await f.service.reconcile();await f.service.reconcile();
   expect(await f.service.repo.batchItems('oversized')).toHaveLength(0);expect((await f.service.repo.batch('oversized'))!.reason).toBe('Selected sources exhausted');
   await f.service.repo.run('DELETE FROM discovery_cursors');await f.service.createBatch({interestIds:['sizes'],overrides:{fetchLimits:{maxDownloadBytes:8192}}},'alice@example.com','override');await f.service.reconcile();expect(await f.service.repo.batchItems('override')).toHaveLength(1);
  }finally{vi.unstubAllGlobals();}
 });
 it('reconstructs ETA from persisted timing events without exposing config or raw metrics',async()=>{
  const f=fixture();await f.project('eta');await f.service.queue('eta','analysis','alice@example.com','eta-run');await claimRun(f.env,'eta-run','singleton');await updateRun(f.env,'eta-run','running');
  const now=Date.now()/1000,events=[{event:'sampling_started',timestamp:now-5,screeningTrainImages:1000},{event:'downsampled',timestamp:now-4,trainCount:1800,holdoutCount:200},{event:'features_extracted',timestamp:now-2,images:16},{event:'features_extracted',timestamp:now-1,images:32}];
  for(let i=0;i<events.length;i++)await f.service.repo.run('INSERT INTO feasibility_events(run_id,sequence,payload) VALUES(?,?,?)','eta-run',i+1,JSON.stringify(events[i]));
  const response=await (await f.request('/pipeline')).json() as any;expect(response.jobs[0].eta).toMatchObject({state:'estimated',budgetRisk:false});expect(response.jobs[0].eta.remainingSeconds).toBeGreaterThan(85);expect(response.jobs[0].config).toBeUndefined();expect(response.jobs[0].timing).toBeUndefined();
  expect((await new WorkspaceService(f.env).repo.pipeline()).jobs[0].eta.state).toBe('estimated');
  await updateRun(f.env,'eta-run','completed',null,{holdoutMetrics:{accuracy:.9}});expect((await f.service.repo.pipeline()).jobs).toEqual([]);
 });
 it('reports full pipeline totals separately from bounded progress rows and retains archived active work',async()=>{
  const f=fixture();for(let i=0;i<28;i++){await f.project('progress'+i);await f.service.queue('progress'+i,'analysis','alice@example.com','progress-run'+i);}
  await f.service.repo.archive('progress0','alice@example.com',true);await claimRun(f.env,'progress-run0','singleton');await updateRun(f.env,'progress-run0','running');
  for(let i=1;i<=3;i++)await f.service.repo.run('INSERT INTO feasibility_events(run_id,sequence,payload) VALUES(?,?,?)','progress-run0',i,JSON.stringify({event:'fold_metrics',fold:i,timestamp:100+i}));
  await f.project('good');await f.service.repo.run("UPDATE dataset_projects SET feasibility='good',stage='completed' WHERE id='good'");
  await f.project('archived-good');await f.service.repo.run("UPDATE dataset_projects SET feasibility='good',stage='completed',archived_at='2026-01-01' WHERE id='archived-good'");
  const result=await (await f.request('/pipeline')).json() as any;
  expect(result.inventory).toMatchObject({good:1,usable:1});expect(result.capacity).toEqual({analysis:6,fetch:2});expect(result.jobs).toHaveLength(25);
  expect(result.counts.reduce((n:number,r:any)=>n+r.count,0)).toBe(28);expect(result.jobs[0]).toMatchObject({id:'progress-run0',completedFolds:3,totalFolds:15,latestEvent:{timestamp:103},archived_at:expect.any(String)});
 });
});
it('reports validation folds for unique learning rates, matching Python normalization',async()=>{
 const f=fixture();await f.project('duplicates');await f.service.queue('duplicates','analysis','alice@example.com','duplicates-run',{analysisConfig:{expandSample:false,trainingProtocol:'resnet152-v1',epochs:1,learningRates:[.001,.001],seed:42,maxRunSeconds:60,samplingMode:'adaptive',maxAnalysisImages:2000}});
 const data=await f.service.repo.pipeline();expect(data.jobs[0].totalFolds).toBe(5);
 expect((await f.request('/datasets/duplicates/analyze','POST',{analysisConfig:{epochs:21}})).status).toBe(400);
});

describe('expert workflows and project discussions',()=>{
 it('counts ready inventory and filters unassigned Good independently of assigned, archived and Poor projects',async()=>{
  const f=fixture();await f.interest();for(const id of ['ready','assigned','archived','poor','pending'])await f.project(id);
  await f.service.repo.run("UPDATE dataset_projects SET stage='completed',feasibility='good' WHERE id IN ('ready','assigned','archived')");await f.service.repo.assign('assigned','staff','Student');await f.service.repo.archive('archived','staff',true);
  await f.service.repo.run("UPDATE dataset_projects SET stage='completed',feasibility='poor' WHERE id='poor'");await f.service.queue('pending','analysis','staff','pending-run');
  const inventory=await (await f.request('/interests/inventory')).json() as any;expect(inventory.items.find((i:any)=>i.id==='plants')).toMatchObject({ready:1,pending:1});
  const list=await (await f.request('/datasets?filter=ready')).json() as any;expect(list.datasets.map((p:any)=>p.id)).toEqual(['ready']);
 });
 it('shows current analysis and format failures while history retains resolved and archived attempts',async()=>{
  const f=fixture();for(const id of ['analysis','format','archived','resolved']){await f.project(id);await f.service.queue(id,id==='format'?'fetch':'analysis','staff',id+'-failure');await updateRun(f.env,id+'-failure','failed',id==='format'?'No supported images found':'Configured job time budget reached');}
  await f.service.repo.archive('archived','staff',true);await f.service.queue('resolved','analysis','staff','newer');
  const current=await (await f.request('/failures')).json() as any;expect(current.total).toBe(2);expect(current.items.every((i:any)=>i.retryAvailable)).toBe(true);
  const history=await (await f.request('/failures?history=true')).json() as any;expect(history.total).toBe(4);expect(history.items.filter((i:any)=>!i.retryAvailable)).toHaveLength(2);
  expect((await (await f.request('/failed-imports')).json() as any).total).toBe(0);
 });
 it('saves shared AI exchanges once with actor-scoped idempotency and excludes student assignment from context',async()=>{
  const f=fixture();await f.project('chat');await f.service.repo.assign('chat','staff','Student Secret');
  const run=vi.fn(async()=>({response:'Compare two models using a group-separated holdout.'}));f.env.AI={run} as any;
  const body={message:'Design a fair comparison.',requestKey:crypto.randomUUID()};
  const response=await f.request('/datasets/chat/discussion','POST',body);expect(response.status).toBe(200);const turn=await response.json() as any;expect(turn).toMatchObject({actor:'alice@example.com',question:body.message,answer:expect.any(String)});
  expect((await f.request('/datasets/chat/discussion','POST',body)).status).toBe(200);expect(run).toHaveBeenCalledTimes(1);
  expect((await f.request('/datasets/chat/discussion','POST',{...body,message:'Different question'})).status).toBe(409);
  const list=await (await f.request('/datasets/chat/discussion')).json() as any;expect(list.turns).toHaveLength(1);
  const payload=JSON.stringify((run.mock.calls as any)[0]);expect(payload).toContain('Flowers');expect(payload).not.toContain('Student Secret');
  expect(f.sqlite.prepare("SELECT COUNT(*) n FROM project_audit WHERE action='discussion_added'").get()!.n).toBe(1);
 });
 it('rejects invalid requests and unknown datasets before AI calls; retries an unavailable model without orphan turns',async()=>{
  const f=fixture();await f.project('chat-errors');const run=vi.fn().mockRejectedValueOnce(new Error('provider secret')).mockResolvedValue({response:'Try a controlled comparison.'});f.env.AI={run} as any;
  const body={message:'Help',requestKey:crypto.randomUUID()};
  expect((await f.request('/datasets/missing/discussion','POST',body)).status).toBe(404);
  for(const invalid of [{...body,message:''},{...body,message:'x'.repeat(3001)},{...body,role:'system'},{...body,requestKey:'invalid'}])expect((await f.request('/datasets/chat-errors/discussion','POST',invalid)).status).toBe(400);
  expect(run).not.toHaveBeenCalled();const failed=await f.request('/datasets/chat-errors/discussion','POST',body);expect(failed.status).toBe(503);expect(await failed.text()).not.toContain('provider secret');
  expect(f.sqlite.prepare('SELECT COUNT(*) n FROM dataset_discussion_turns').get()!.n).toBe(0);
  expect((await f.request('/datasets/chat-errors/discussion','POST',body)).status).toBe(200);expect(f.sqlite.prepare('SELECT COUNT(*) n FROM dataset_discussion_turns').get()!.n).toBe(1);
 });
 it('serializes overlapping discussion turns and persists context across service recreation',async()=>{
  const f=fixture();await f.project('concurrent-chat');let release!:(v:any)=>void,entered!:()=>void;const started=new Promise<void>(r=>entered=r);
  const run=vi.fn().mockImplementationOnce(()=>{entered();return new Promise(r=>release=r);}).mockResolvedValue({response:'Next steps.'});f.env.AI={run} as any;
  const first=f.request('/datasets/concurrent-chat/discussion','POST',{message:'First question',requestKey:crypto.randomUUID()});await started;
  expect((await f.request('/datasets/concurrent-chat/discussion','POST',{message:'Overlapping',requestKey:crypto.randomUUID()})).status).toBe(409);release({response:'First answer'});expect((await first).status).toBe(200);
  expect((await f.request('/datasets/concurrent-chat/discussion','POST',{message:'Follow up',requestKey:crypto.randomUUID()})).status).toBe(200);
  expect(JSON.stringify((run.mock.calls as any)[1])).toContain('First answer');expect((await (await f.request('/datasets/concurrent-chat/discussion')).json() as any).turns).toHaveLength(2);
 });
 it('paginates saved discussion and isolates project context',async()=>{
  const f=fixture();await f.project('history');await f.project('other');const run=vi.fn(async()=>({response:'Brief answer'}));f.env.AI={run} as any;
  for(let i=0;i<22;i++)await f.service.repo.run('INSERT INTO dataset_discussion_turns(project_id,actor,request_key,question,answer,model,created_at) VALUES(?,?,?,?,?,?,?)','history','staff',String(i),'Question '+i,'Answer '+i,'test',new Date().toISOString());
  const page=await (await f.request('/datasets/history/discussion')).json() as any;expect(page.turns).toHaveLength(20);expect(page.hasMore).toBe(true);
  const earlier=await (await f.request('/datasets/history/discussion?before='+page.turns[0].id)).json() as any;expect(earlier.turns).toHaveLength(2);expect(earlier.hasMore).toBe(false);
  await f.request('/datasets/other/discussion','POST',{message:'Different project',requestKey:crypto.randomUUID()});expect(JSON.stringify(run.mock.calls)).not.toContain('Answer 21');
 });
});

it('retries failed analysis once and rejects stale or archived attempts',async()=>{
 const f=fixture();await f.project('retry-analysis');await f.service.queue('retry-analysis','analysis','staff','failed-analysis');await updateRun(f.env,'failed-analysis','failed','Time limit');
 const body={analysisConfig:{epochs:1,learningRates:[.001],seed:42,maxRunSeconds:600},qualityThreshold:.85};
 const first=await f.request('/failures/failed-analysis/retry-analysis','POST',body,'analysis-retry');expect(first.status).toBe(202);const queued=await first.json() as any;
 expect((await f.request('/failures/failed-analysis/retry-analysis','POST',body,'analysis-retry')).status).toBe(202);
 expect((await f.request('/failures/failed-analysis/retry-analysis','POST',body,'stale-retry')).status).toBe(409);
 await updateRun(f.env,queued.runId,'failed','Time limit');await f.service.repo.archive('retry-analysis','staff',true);
 expect((await f.request('/failures/'+queued.runId+'/retry-analysis','POST',body,'archived-retry')).status).toBe(409);
 expect(f.sqlite.prepare("SELECT COUNT(*) n FROM feasibility_runs WHERE project_id='retry-analysis'").get()!.n).toBe(2);
 expect(JSON.parse(f.sqlite.prepare('SELECT input_spec FROM feasibility_runs WHERE id=?').get(queued.runId)!.input_spec as string).qualityThreshold).toBe(.85);
});

it('skips irrelevant metadata without reserving sources or consuming download attempts',async()=>{
 const f=fixture();
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json([{id:'owner/medical-ocr',cardData:{pretty_name:'Noisy Medical Document Images (OCR)'}},{id:'owner/galaxy10',cardData:{pretty_name:'Galaxy10 DECaLS'}}])));
 try{
 await f.service.createBatch({interestIds:['aiclub-space'],sourceIds:['huggingface'],maxDatasets:1,maxAttempts:1},'alice@example.com','relevance');await f.service.reconcile();
 expect((await f.service.repo.batchItems('relevance')).map(i=>i.name)).toEqual(['Galaxy10 DECaLS']);
 expect(await f.service.repo.registry(JSON.stringify(['huggingface','owner/medical-ocr','main','']))).toBeNull();
 const skipped=(await f.service.repo.activityPage(0)).find(r=>r.action==='candidate_skipped');expect(JSON.parse(skipped!.details).reason).toContain('No subject evidence');
 expect((await f.request('/dataset-imports','POST',{url:'https://huggingface.co/datasets/owner/medical-ocr',subjectArea:'Healthcare & medical imaging'})).status).toBe(202);
 }finally{vi.unstubAllGlobals();}
});
it('preserves explicit full sampling, defaults new work to adaptive, and retains threshold in local kits',async()=>{
 const f=fixture();const p=await f.project('adaptive');await f.service.queue(p.id,'analysis','alice@example.com','adaptive-run');
 const r=await f.service.repo.first('SELECT config FROM feasibility_runs WHERE id=?','adaptive-run');expect(JSON.parse(r!.config)).toMatchObject({trainingProtocol:'feature-screen-v1',samplingMode:'adaptive',maxAnalysisImages:2000});
 const kit=unzipSync(localKit(p,undefined,'test',r!.config,.91));expect(JSON.parse(strFromU8(kit['dataset.json'])).qualityThreshold).toBe(.91);expect(strFromU8(kit['feature_screen.py'])).toContain('run_screen');expect(JSON.parse(strFromU8(kit['config.json'])).trainingProtocol).toBe('feature-screen-v1');
 const q=await f.project('full');await f.service.queue(q.id,'analysis','alice@example.com','full-run',{analysisConfig:{expandSample:false,trainingProtocol:'resnet152-v1',epochs:1,learningRates:[.001],seed:42,maxRunSeconds:60,samplingMode:'full',maxAnalysisImages:2000}});
 expect(JSON.parse((await f.service.repo.first('SELECT config FROM feasibility_runs WHERE id=?','full-run'))!.config).samplingMode).toBe('full');
});
it('counts both adaptive validation stages in progress without inflating legacy totals',async()=>{
 const f=fixture();await f.project('expanded');await f.service.queue('expanded','analysis','alice@example.com','expanded-run');
 await f.service.repo.run("UPDATE feasibility_runs SET status='running' WHERE id='expanded-run'");
 await f.service.repo.run("INSERT INTO feasibility_events(run_id,sequence,payload) VALUES('expanded-run',1,?)",JSON.stringify({event:'sampling_decision',expand:true}));
 expect((await f.service.repo.pipeline()).jobs.find((r:any)=>r.id==='expanded-run')!.totalFolds).toBe(30);
});

it('exposes a persisted continuation event after service reconstruction',async()=>{
 const f=fixture();await f.project('continuation');await f.service.queue('continuation','analysis','alice@example.com','continued-run');
 await f.service.repo.run("UPDATE feasibility_runs SET status='running' WHERE id='continued-run'");
 const event={event:'time_budget_extended',timestamp:Date.now()/1000,deadline:Date.now()/1000+600,addedSeconds:600};
 await f.service.repo.run('INSERT INTO feasibility_events(run_id,sequence,payload) VALUES(?,?,?)','continued-run',1,JSON.stringify(event));
 const fresh=new WorkspaceService(f.env);expect((await fresh.repo.pipeline()).jobs.find((j:any)=>j.id==='continued-run')?.timeExtension).toMatchObject({event:'time_budget_extended',deadline:event.deadline});
});

describe('manual quality review and contextual dashboard',()=>{
 async function poor(){const f=fixture(),p=await f.project();await f.service.queue(p.id,'analysis','alice@example.com','review-run');await updateRun(f.env,'review-run','completed',null,{holdoutMetrics:{accuracy:.78947}});return {...f,p};}
 it('persists an audited override without changing measurements, supports replay and undo',async()=>{
  const f=await poor(),path='/datasets/'+f.p.id;const before=await f.service.repo.first("SELECT result FROM feasibility_runs WHERE id='review-run'");
  expect((await f.request(path+'/mark-good','POST',{runId:'review-run'},'accept')).status).toBe(200);
  expect((await f.request(path+'/mark-good','POST',{runId:'review-run'},'accept')).status).toBe(200);
  const p=await new WorkspaceService(f.env).repo.dataset(f.p.id);expect(p).toMatchObject({feasibility:'good',accuracy:.78947,quality_threshold:.8});expect(JSON.parse(p!.quality_override)).toMatchObject({by:'alice@example.com',runId:'review-run',accuracy:.78947});
  expect(await f.service.repo.first("SELECT result FROM feasibility_runs WHERE id='review-run'")).toEqual(before);
  expect((await f.service.repo.all("SELECT * FROM project_audit WHERE action='quality_overridden'")).length).toBe(1);
  expect((await f.request(path+'/mark-good','POST',{runId:'review-run'})).status).toBe(409);
  await updateRun(f.env,'review-run','completed',null,{holdoutMetrics:{accuracy:.78947}});expect((await f.service.repo.dataset(f.p.id))!.feasibility).toBe('good');
  expect((await f.request(path+'/undo-quality-override','POST',{runId:'review-run'})).status).toBe(200);expect(await f.service.repo.dataset(f.p.id)).toMatchObject({feasibility:'poor',accuracy:.78947,quality_override:null});
 });
 it('rejects stale, archived and spoofed reviews and atomically rolls back audit on failure',async()=>{
  const f=await poor(),path='/datasets/'+f.p.id+'/mark-good';expect((await f.request(path,'POST',{runId:'old'})).status).toBe(409);expect((await f.request(path,'POST',{runId:'review-run',by:'admin'})).status).toBe(400);
  f.sqlite.exec("CREATE TRIGGER reject_override BEFORE UPDATE OF quality_override ON dataset_projects WHEN NEW.quality_override IS NOT NULL BEGIN SELECT RAISE(ABORT,'test rejection'); END;");expect((await f.request(path,'POST',{runId:'review-run'})).status).toBe(500);expect(await f.service.repo.all("SELECT * FROM project_audit WHERE action='quality_overridden'")).toHaveLength(0);f.sqlite.exec('DROP TRIGGER reject_override');
  await f.service.repo.archive(f.p.id,'alice',true);expect((await f.request(path,'POST',{runId:'review-run'})).status).toBe(409);
 });
 it('guards competing reviews and resets acceptance for new analysis',async()=>{
  const f=await poor(),p=(await f.service.repo.dataset(f.p.id))!;await f.service.overrideQuality(p.id,{runId:'review-run'},'alice','first');await expect(f.service.repo.setQualityOverride(p,{runId:'review-run'},'bob','stale')).rejects.toThrow('Dataset changed');expect(await f.service.repo.all("SELECT * FROM project_audit WHERE action='quality_overridden'")).toHaveLength(1);
  await f.service.queue(p.id,'analysis','alice','next-run');expect((await f.service.repo.dataset(p.id))!.quality_override).toBeNull();await updateRun(f.env,'review-run','completed',null,{holdoutMetrics:{accuracy:.78947}});expect((await f.service.repo.dataset(p.id))!.feasibility).toBe('unknown');await updateRun(f.env,'next-run','completed',null,{holdoutMetrics:{accuracy:.78}});expect((await f.service.repo.dataset(p.id))!.feasibility).toBe('poor');
 });
 it('uses persisted holdout metrics when the result is stored in R2',async()=>{
  const f=await poor();await f.service.repo.run("UPDATE feasibility_runs SET result='{}' WHERE id='review-run'");await f.service.repo.run('INSERT INTO feasibility_events(run_id,sequence,payload) VALUES(?,?,?)','review-run',1,JSON.stringify({event:'holdout_metrics',metrics:{accuracy:.78947}}));const data=await (await f.request('/dashboard/datasets?state=poor')).json() as any;expect(data.datasets[0].accuracy).toBe(.78947);expect((await f.request('/datasets/'+f.p.id+'/mark-good','POST',{runId:'review-run'})).status).toBe(200);
 });
 it('enriches paginated active rows with their own last completed step, ignoring later warnings',async()=>{
  const f=fixture();for(let i=0;i<26;i++){const id='progress'+String(i).padStart(2,'0');await f.project(id);await f.service.queue(id,'analysis','alice','run-'+id);}
  await f.service.repo.run('INSERT INTO feasibility_events(run_id,sequence,payload) VALUES(?,?,?)','run-progress25',1,JSON.stringify({event:'epoch',epoch:2,phase:'final',timestamp:new Date().toISOString()}));await f.service.repo.run('INSERT INTO feasibility_events(run_id,sequence,payload) VALUES(?,?,?)','run-progress25',2,JSON.stringify({event:'warning'}));
  const data=await (await f.request('/dashboard/datasets?state=in_progress&page=2')).json() as any;expect(data.datasets).toHaveLength(1);expect(data.datasets[0].progress.lastCompletedEvent).toMatchObject({event:'epoch',epoch:2});expect(data.datasets[0].progress.eta.state).toBe('waiting');
 });
 it('offers bounded time-limit recovery and rejects a stale retry',async()=>{
  const f=fixture(),p=await f.project();await f.service.queue(p.id,'fetch','alice','timeout');await updateRun(f.env,'timeout','failed','Public download time limit exceeded');const data=await (await f.request('/dashboard/datasets?state=failed')).json() as any;expect(data.datasets[0]).toMatchObject({current_run_kind:'fetch',current_run_status:'failed',error:'Public download time limit exceeded'});
  const input={fetchLimits:{maxSeconds:3600}};expect((await f.request('/failed-imports/timeout/retry','POST',input,'recovery')).status).toBe(202);expect((await f.request('/failed-imports/timeout/retry','POST',input,'recovery')).status).toBe(202);expect((await f.request('/failed-imports/timeout/retry','POST',input)).status).toBe(409);const run=await f.service.repo.first("SELECT * FROM feasibility_runs WHERE id LIKE 'recovery-%'");expect(run!.execution_mode).toBe('dedicated');expect(JSON.parse(run!.input_spec).limits.maxSeconds).toBe(3600);
 });
});

it('adds quality metadata to populated records without changing existing runs or assignment',()=>{
 const db=new DatabaseSync(':memory:');for(const file of readdirSync('migrations').filter(f=>f.endsWith('.sql')&&f<'0019').sort())db.exec(readFileSync('migrations/'+file,'utf8'));
 db.exec("INSERT INTO dataset_projects(id,name,subject_area,source_provider,source_repository,source_spec,fetch_limits,analysis_config,created_by,created_at,updated_at,assigned_to,feasibility) VALUES('p','Images','Plants','huggingface','owner/images','{}','{}','{}','a','then','then','Student','poor'); INSERT INTO project_audit VALUES('a','p','a','created','{}','then'); INSERT INTO feasibility_runs(id,owner,name,config,result,created_at,updated_at,project_id) VALUES('r','a','r','{}','{\"holdoutMetrics\":{\"accuracy\":0.78}}','then','then','p');");
 db.exec(readFileSync('migrations/0019_quality_override.sql','utf8'));expect(db.prepare('SELECT assigned_to,feasibility,quality_override FROM dataset_projects').get()).toMatchObject({assigned_to:'Student',feasibility:'poor',quality_override:null});expect(db.prepare('SELECT result FROM feasibility_runs').get()!.result).toContain('0.78');expect(db.prepare('SELECT id FROM project_audit').get()!.id).toBe('a');expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
});

// Research post-processing is independent of trainer dispatch and the Good decision.
import {ResearchRepository} from '../src/worker/repositories/research';
import {ResearchService} from '../src/worker/services/research';
const researchOutput={summary:'Two testable directions.',covered:'No direct use evidence found.',futureWork:'No explicit future work in metadata.',limitations:'Metadata only; novelty unverified.',ideas:[{title:'Science fair robustness',gap:'Unverified shift sensitivity.',evidenceIds:[],novelty:'Test a controlled shift.',experiment:'Keep the holdout fixed.',codexPrompt:'Inspect the local runner and add a reproducible brightness ablation.'},{title:'Publication benchmark',gap:'Unverified calibration gap.',evidenceIds:[],novelty:'Compare calibration.',experiment:'Use group splits.',codexPrompt:'Inspect the runner; add calibration evaluation without tuning on holdout.'}]};
async function researchFixture(accuracy=.9){const f=fixture();await f.project('research');await f.service.queue('research','analysis','alice','research-run');await updateRun(f.env,'research-run','completed',null,{categories:['a','b'],holdoutMetrics:{accuracy}});return {...f,research:new ResearchRepository(f.env)};}
describe('durable research post-processing',()=>{
 it('backfills current Good runs once, including manual promotion, and leaves training untouched',async()=>{
  const f=await researchFixture(.78);await f.research.enqueue();expect(await f.research.get('research')).toBeNull();
  expect((await f.request('/datasets/research/mark-good','POST',{runId:'research-run'})).status).toBe(200);
  await f.research.enqueue();await f.research.enqueue();expect((await f.research.get('research')).status).toBe('queued');
  expect(f.sqlite.prepare('SELECT COUNT(*) n FROM dataset_research').get()!.n).toBe(1);
  expect((await f.service.repo.dataset('research'))!.accuracy).toBe(.78);expect(f.start).not.toHaveBeenCalled();
  await f.request('/datasets/research/undo-quality-override','POST',{runId:'research-run'});expect(await f.research.claim()).toBeNull();expect(await f.research.get('research')).toBeNull();
 });
 it('claims once across overlapping workers, recovers expired leases and fences old completion',async()=>{
  const f=await researchFixture();await f.research.enqueue();const [a,b]=await Promise.all([f.research.claim(),new ResearchRepository(f.env).claim()]);expect([a,b].filter(Boolean)).toHaveLength(1);const first=a??b;
  await f.service.repo.run("UPDATE dataset_research SET lease_until='2000-01-01'");const second=await f.research.claim();expect(second.attempts).toBe(2);
  await f.research.finish(first,{...researchOutput} as any,null);expect((await f.research.get('research')).status).toBe('running');
  await f.research.finish(second,{...researchOutput} as any,null);expect((await f.research.get('research')).status).toBe('completed');
  await f.research.finish(second,null,'late failure');expect((await f.research.get('research')).status).toBe('completed');
  expect(f.sqlite.prepare("SELECT COUNT(*) n FROM workspace_activity WHERE action='research_completed'").get()!.n).toBe(1);
 });
 it('persists retries with backoff, bounds attempts, and lets staff retry failures only',async()=>{
  const f=await researchFixture();await f.research.enqueue();
  for(let i=1;i<=3;i++){const job=await f.research.claim();expect(job.attempts).toBe(i);await f.research.finish(job,null,'Search unavailable');if(i<3){expect(await f.research.claim()).toBeNull();await f.service.repo.run("UPDATE dataset_research SET retry_at='2000-01-01'");}}
  expect((await f.research.get('research')).status).toBe('failed');expect(await f.research.claim()).toBeNull();
  const retry=await f.request('/datasets/research/research','POST',{});expect(retry.status).toBe(202);expect((await f.research.get('research')).attempts).toBe(0);
  const running=await f.research.claim();await f.request('/datasets/research/research','POST',{});expect((await f.research.get('research')).lease_token).toBeUndefined();expect(await f.research.claim()).toBeNull();
  expect((await f.request('/datasets/research/research','POST',{actor:'admin'})).status).toBe(400);expect((await f.request('/datasets/missing/research')).status).toBe(404);
  await f.research.finish(running,{...researchOutput} as any,null);await f.request('/datasets/research/research','POST',{});expect((await f.research.get('research')).status).toBe('completed');
 });
 it('keeps prior research historical when a new analysis starts or fails',async()=>{
  const f=await researchFixture();await f.research.enqueue();const job=await f.research.claim();await f.research.finish(job,{...researchOutput} as any,null);
  await f.service.queue('research','analysis','alice','new-run');expect(await f.research.get('research')).toBeNull();await updateRun(f.env,'new-run','failed','Error');await f.research.enqueue();expect(await f.research.claim()).toBeNull();
  expect((await f.request('/datasets/research/research','POST',{})).status).toBe(409);
  expect(f.sqlite.prepare('SELECT COUNT(*) n FROM dataset_research').get()!.n).toBe(1);
  await updateRun(f.env,'new-run','completed',null,{holdoutMetrics:{accuracy:.95}});await f.research.enqueue();expect((await f.research.get('research')).run_id).toBe('new-run');
 });
 it('processes bounded scholarly searches, saves the report and supplies it to discussion without student names',async()=>{
  const f=await researchFixture();await f.service.repo.assign('research','alice','Private Student');const ai=vi.fn(async()=>({response:JSON.stringify(researchOutput)}));f.env.AI={run:ai} as any;
  const fetcher=vi.fn(async()=>Response.json({message:{items:[],'total-results':0}}));vi.stubGlobal('fetch',fetcher);
  try{await new ResearchService(f.env).process();await new ResearchService(f.env).process();expect(ai).toHaveBeenCalledTimes(1);expect(fetcher).toHaveBeenCalledTimes(3);const result=await f.research.get('research');expect(result.report.ideas).toHaveLength(2);expect(result.report.provider).toBe('Crossref');expect(JSON.stringify(ai.mock.calls)).not.toContain('Private Student');
   ai.mockResolvedValue({response:'The saved search found no direct evidence.'});expect((await f.request('/datasets/research/discussion','POST',{message:'What is the gap?',requestKey:crypto.randomUUID()})).status).toBe(200);expect(JSON.stringify(ai.mock.calls[1])).toContain('Unverified shift sensitivity');expect(JSON.stringify(ai.mock.calls[1])).not.toContain('Private Student');
  }finally{vi.unstubAllGlobals();}
 });
 it('does not change Good or trainer work when scholarly providers fail',async()=>{
  const f=await researchFixture();vi.stubGlobal('fetch',vi.fn(async()=>new Response('',{status:429})));
  try{await new ResearchService(f.env).process();expect((await f.research.get('research')).status).toBe('queued');expect((await f.service.repo.dataset('research'))!.feasibility).toBe('good');expect(f.start).not.toHaveBeenCalled();}finally{vi.unstubAllGlobals();}
 });
});
it('bounds research concurrency globally and makes repeatedly interrupted jobs retryable failures',async()=>{
 const f=await researchFixture();for(let i=0;i<2;i++){const id='research-extra'+i;await f.project(id);await f.service.queue(id,'analysis','alice',id+'-run');await updateRun(f.env,id+'-run','completed',null,{holdoutMetrics:{accuracy:.9}});}
 await f.research.enqueue();expect(await f.research.claim()).not.toBeNull();expect(await f.research.claim()).not.toBeNull();expect(await f.research.claim()).toBeNull();
 await f.service.repo.run("UPDATE dataset_research SET attempts=3,lease_until='2000-01-01' WHERE status='running'");await f.research.expire();expect(f.sqlite.prepare("SELECT COUNT(*) n FROM dataset_research WHERE status='failed'").get()!.n).toBe(2);expect(await f.research.claim()).not.toBeNull();
});
it('adds research persistence without changing populated run, quality override, assignment or artifact records',()=>{
 const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');for(const file of readdirSync('migrations').filter(f=>f.endsWith('.sql')&&f<'0020').sort())db.exec(readFileSync('migrations/'+file,'utf8'));
 db.exec("INSERT INTO dataset_projects(id,name,subject_area,source_provider,source_repository,source_spec,fetch_limits,analysis_config,created_by,created_at,updated_at,assigned_to,quality_override) VALUES('p','Plants','Plants','huggingface','owner/plants','{}','{}','{}','a','now','now','Student','{\"runId\":\"r\"}'); INSERT INTO feasibility_runs(id,owner,name,config,created_at,updated_at,project_id) VALUES('r','a','r','{}','now','now','p');");
 const before=db.prepare('SELECT * FROM dataset_projects').all();db.exec(readFileSync('migrations/0020_dataset_research.sql','utf8'));expect(db.prepare('SELECT * FROM dataset_projects').all()).toEqual(before);expect(db.prepare('SELECT project_id FROM feasibility_runs').get()!.project_id).toBe('p');expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);db.close();
});
it('downloads a stored research brief and rejects unavailable/stale reports',async()=>{
 const f=await researchFixture();expect((await f.request('/datasets/research/research/brief')).status).toBe(409);await f.research.enqueue();const job=await f.research.claim();await f.research.finish(job,{...researchOutput,papers:[],queries:['Flowers']} as any,null);
 const response=await f.request('/datasets/research/research/brief');expect(response.status).toBe(200);expect(response.headers.get('content-disposition')).toContain('research-codex-brief.md');expect(await response.text()).toContain('Codex brief');
 await f.service.queue('research','analysis','alice','later');expect((await f.request('/datasets/research/research/brief')).status).toBe(409);
});
it('supersedes queued old research generations while preserving completed history',async()=>{
 const f=await researchFixture();await f.service.repo.run("INSERT INTO dataset_research(run_id,version,project_id,status,created_at,updated_at) VALUES('research-run',1,'research','queued','old','old')");await f.research.enqueue();expect((await f.research.get('research')).version).toBe(2);expect(f.sqlite.prepare('SELECT status FROM dataset_research WHERE version=1').get()!.status).toBe('failed');expect((await f.research.claim()).version).toBe(2);
});
it('links research outcomes to their datasets and repairs early activity rows',async()=>{
 const f=await researchFixture();await f.research.enqueue();const job=await f.research.claim();await f.research.finish(job,{...researchOutput} as any,null);
 const activity=await f.service.repo.activityPage(0,'research');expect(activity.some(a=>a.action==='research_completed'&&a.dataset_name==='Flowers'&&a.project_id==='research')).toBe(true);
 await f.service.repo.run("UPDATE workspace_activity SET project_id=NULL WHERE action='research_completed'");await f.research.enqueue();expect((await f.service.repo.activityPage(0,'research')).some(a=>a.action==='research_completed')).toBe(true);
});

describe('source options, snapshot sizes and extension backfill',()=>{
 it('adds enabled source choices through authenticated routes and retains source validation',async()=>{
  const f=fixture();const sources=await (await f.request('/sources')).json() as any;
  for(const provider of ['zenodo','uci'])expect(sources.items.find((s:any)=>s.id===provider)).toMatchObject({provider,enabled:true,kind:'search'});
  expect((await f.request('/sources','POST',{name:'Bad',kind:'search',provider:'arbitrary'})).status).toBe(400);
  expect((await f.request('/sources','POST',{name:'Zenodo saved query',kind:'search',provider:'zenodo',query:'plant disease'})).status).toBe(201);
 });
 it('backfills app/hardware ideas for old and promoted Good runs without altering study plans or active work',async()=>{
  const f=fixture();for(const id of ['old','promoted']){await f.project(id);await f.service.queue(id,'analysis','alice@example.com',id+'-analysis');await updateRun(f.env,id+'-analysis','completed',null,{holdoutMetrics:{accuracy:id==='old'?.9:.7}});}
  await f.service.overrideQuality('promoted',{runId:'promoted-analysis'},'alice@example.com','promote');
  const old=f.sqlite.prepare('SELECT ideas FROM dataset_project_ideas WHERE run_id=?').get('old-analysis')!.ideas;
  f.sqlite.exec('DELETE FROM dataset_extension_ideas');await f.project('active');await f.service.queue('active','analysis','alice@example.com','active-run');
  await backfillProjectIdeas(f.env);await backfillProjectIdeas(f.env);
  expect(f.sqlite.prepare('SELECT COUNT(*) n FROM dataset_extension_ideas').get()!.n).toBe(2);
  expect(f.sqlite.prepare('SELECT ideas FROM dataset_project_ideas WHERE run_id=?').get('old-analysis')!.ideas).toBe(old);
  expect(f.sqlite.prepare('SELECT status FROM feasibility_runs WHERE id=?').get('active-run')!.status).toBe('queued');
  const detail=await f.service.repo.detail('old');expect((detail!.extensionIdeas as any).app.title).toContain('Flowers');
  await f.service.queue('old','analysis','alice@example.com','new-run');await backfillProjectIdeas(f.env);expect((await f.service.repo.detail('old'))!.extensionIdeas).toBeNull();expect(f.sqlite.prepare('SELECT COUNT(*) n FROM dataset_extension_ideas').get()!.n).toBe(2);
 });
 it('reads sizes from the current immutable snapshot, never from an unrelated run or older snapshot',async()=>{
  const f=fixture();const p=await f.project();await f.service.repo.snapshot(p,{id:'fetch-stats',created_at:'2026-11-01'},{size:2340000},{imageCount:120});
  for(const data of [await f.service.repo.dataset(p.id),(await f.service.repo.datasets({search:'',subject:'',filter:'',archived:'no',page:1,pageSize:25,sort:'name',direction:'asc'})).datasets[0],(await f.service.repo.dashboardDatasets({subject:'Plants',state:undefined,page:1,pageSize:25})).datasets[0]])expect(data).toMatchObject({dataset_bytes:2340000,sample_count:120});
  await f.service.repo.run('UPDATE dataset_projects SET dataset_key=? WHERE id=?','new-snapshot',p.id);expect(await f.service.repo.dataset(p.id)).toMatchObject({dataset_bytes:null,sample_count:null});
 });
 it('recovers validated counts from an uploaded analysis while preserving unknown counts on unfinished uploads',async()=>{
  const f=fixture();await f.project();await f.service.queue('dataset1','analysis','alice@example.com','count-run');await updateRun(f.env,'count-run','completed',null,{inspection:{originalCounts:{a:30,b:40}},holdoutMetrics:{accuracy:.9}});
  expect(await f.service.repo.dataset('dataset1')).toMatchObject({sample_count:70});await f.project('other');expect(await f.service.repo.dataset('other')).toMatchObject({sample_count:null});
 });
});

it('applies source/options migration to populated data without changing existing sources, jobs or study ideas',()=>{
 const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');
 for(const file of readdirSync('migrations').filter(f=>f.endsWith('.sql')&&f<'0021').sort())db.exec(readFileSync('migrations/'+file,'utf8'));
 db.exec(`INSERT INTO workspace_settings VALUES('zenodo','source','Custom Zenodo','{"kind":"search","provider":"zenodo","enabled":false}','old','old');
 INSERT INTO dataset_projects(id,name,subject_area,source_provider,source_repository,source_spec,fetch_limits,analysis_config,created_by,created_at,updated_at,stage,current_run_id) VALUES('old-project','Old','Plants','upload','old-run','{}','{}','{}','staff','old','old','analyzing','old-run');
 INSERT INTO feasibility_runs(id,owner,name,status,config,created_at,updated_at,project_id,job_kind) VALUES('old-run','staff','Old','running','{}','old','old','old-project','analysis');
 INSERT INTO dataset_project_ideas VALUES('old-run','old-project',1,'[{"type":"Science fair"}]','old');`);
 db.exec(readFileSync('migrations/0021_source_options_and_extension_ideas.sql','utf8'));
 expect(db.prepare("SELECT status FROM feasibility_runs WHERE id='old-run'").get()!.status).toBe('running');
 expect(db.prepare("SELECT config FROM workspace_settings WHERE id='zenodo'").get()!.config).toContain('"enabled":false');
 expect(db.prepare('SELECT COUNT(*) n FROM dataset_project_ideas').get()!.n).toBe(1);expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);db.close();
});

it('returns direct live progress for an authorized run, and not a different owner’s private upload',async()=>{
 const f=fixture(),now=Date.now();
 await f.project('progress-detail');
 await f.service.queue('progress-detail','analysis','alice@example.com','progress-detail-run');
 await claimRun(f.env,'progress-detail-run','singleton');
 await f.service.repo.run("UPDATE feasibility_runs SET config=json_set(config,'$.trainingProtocol',?) WHERE id=?",'resnet152-v1','progress-detail-run');
 await updateRun(f.env,'progress-detail-run','running');
 for(const [i,payload] of [
  {event:'fold_parallelism',stage:'screening',workers:2,timestamp:(now-30000)/1000},
  {event:'fold_started',stage:'screening',fold:1,learningRate:.001,timestamp:(now-29000)/1000},
  {event:'epoch',phase:'screening-fold-1',epoch:1,learningRate:.001,timestamp:(now-20000)/1000},
  {event:'epoch',phase:'screening-fold-1',epoch:2,learningRate:.001,timestamp:(now-10000)/1000},
 ].entries())await f.service.repo.run('INSERT INTO feasibility_events(run_id,sequence,payload) VALUES(?,?,?)','progress-detail-run',i,JSON.stringify(payload));
 const result=await f.request('/feasibility/runs/progress-detail-run/progress');
 expect(result.status).toBe(200);
 expect(await result.json()).toMatchObject({id:'progress-detail-run',status:'running',asOf:expect.any(String),lastCompletedEvent:{event:'epoch',epoch:2},latestEvent:{event:'epoch'},eta:{state:'estimated',basis:expect.stringContaining('2 validation folds at once')}});
 await f.service.repo.run('INSERT INTO feasibility_runs(id,owner,name,config,created_at,updated_at) VALUES(?,?,?,?,?,?)','private','bob@example.com','Private','{}',new Date(now).toISOString(),new Date(now).toISOString());
 expect((await f.request('/feasibility/runs/private/progress')).status).toBe(404);
 expect((await f.request('/feasibility/runs/missing/progress')).status).toBe(404);
});

it('publishes one leased current-run review, preserves technical status and blocks top-ups during review',async()=>{
 const f=fixture();await f.interest();await f.project('review-job');await f.markTechnicalGood('review-job');
 const repo=new WorkshopPublicationRepository(f.env),rule=ruleConfig.parse({name:'Daily usable',interestId:'plants',sourceIds:['huggingface'],inventory:'usable',target:5,maxDatasets:1,maxAttempts:3,maxAnalyses:1});
 expect(await repo.enqueue('test')).toBe(1);expect(await repo.enqueue('test')).toBe(0);
 expect(await f.service.preview(rule)).toMatchObject({usable:0,downloads:0});
 const [job,other]=await Promise.all([repo.claim(),repo.claim()]);
 expect(job?.run_id).toBe('review-job-run');expect(other).toBeNull();
 if(!job)throw new Error('expected job');
 await repo.finish({...job,lease_token:'wrong'},'poor',{rationale:'Not supported'});
 expect((await repo.get('review-job'))?.status).toBe('running');
 await repo.finish(job,'poor',{rationale:'Not supported'});
 expect((await repo.get('review-job'))?.status).toBe('poor');
 expect((await f.service.repo.dataset('review-job'))?.feasibility).toBe('good');
 expect((await f.service.repo.dashboard()).totals.unassigned_good).toBe(1);
 expect(await f.service.preview(rule)).toMatchObject({usable:0,downloads:1});
});

it('limits ongoing reviews to new runs and closes stale projects without touching the assignment',async()=>{
 const f=fixture();await f.interest();
 for(const id of ['old-run','new-run-one','new-run-two']){await f.project(id);await f.markTechnicalGood(id);}
 f.sqlite.exec("UPDATE feasibility_runs SET finished_at=CASE id WHEN 'old-run-run' THEN '2026-12-14T00:00:00Z' ELSE '2026-12-16T05:00:00Z' END");
 const repo=new WorkshopPublicationRepository(f.env),cutoff='2026-12-16T00:00:00Z';
 expect(await repo.enqueue('scheduled:2026-12-16',10,cutoff,1)).toBe(1);
 expect(await repo.enqueue('scheduled:2026-12-16',10,cutoff,1)).toBe(0);
 const queued=(await f.service.repo.first("SELECT project_id FROM workshop_publication_reviews"))!.project_id;
 expect(queued).not.toBe('old-run');
 await f.service.repo.assign(queued,'staff@example.com','Student');
 expect(await repo.claim()).toBeNull();
 expect((await repo.get(queued))?.status).toBe('needs_review');
 expect((await f.service.repo.dataset(queued))?.assigned_to).toBe('Student');
});

it('fails closed when an analysis result contains archive wrappers as class labels',async()=>{
 const f=fixture();await f.project('bad-labels');await f.service.queue('bad-labels','analysis','alice@example.com','bad-labels-run');
 await updateRun(f.env,'bad-labels-run','completed',null,{categories:['RESIZED_DATASET','RESIZED_TESTING_DATA'],holdoutMetrics:{accuracy:.82}});
 const row=await f.service.repo.dataset('bad-labels');
 expect(row).toMatchObject({stage:'failed',feasibility:'unknown',invalid_result:1});
 expect(f.sqlite.prepare("SELECT action FROM project_audit WHERE action='invalid_result_quarantined'").get()).toBeTruthy();
});

it('blocks new unsupported assignments at the API while allowing unassignment',async()=>{
 const f=fixture();f.env.ASSIGNMENT_EVIDENCE_REQUIRED='true';await f.project('evidence-required');await f.markTechnicalGood('evidence-required');
 let r=await f.request('/datasets/evidence-required/assignment','POST',{studentName:'Untested student assignment'});
 expect(r.status).toBe(409);expect((await r.json() as {error:string}).error).toContain('Not ready to assign');
 expect((await f.service.repo.dataset('evidence-required'))?.assigned_to).toBeNull();
 await f.service.repo.run("UPDATE dataset_projects SET assigned_to='Existing assignment' WHERE id='evidence-required'");
 r=await f.request('/datasets/evidence-required/assignment','POST',{studentName:'Existing assignment'});expect(r.status).toBe(200);
 r=await f.request('/datasets/evidence-required/assignment','POST',{studentName:null});expect(r.status).toBe(200);
 expect((await f.service.repo.dataset('evidence-required'))?.assigned_to).toBeNull();
});

describe('isolated workshop experiment queue',()=>{
 async function preregister(f:ReturnType<typeof fixture>,id:string,project:string,archive:string,manifest:string,now:string){
  await f.service.repo.run("INSERT INTO workshop_experiment_requests VALUES(?,?,?,?,?)",project,project+'-run','snapshot-'+project,'curator',now);
  await f.service.repo.run(`INSERT INTO workshop_experiment_plans(job_id,project_id,source_run_id,snapshot_key,source_provider,source_repository,
   archive_sha256,manifest_sha256,recipe,plan_json,plan_sha256,curator_email,curator_subject,registered_at)
   SELECT ?,id,current_run_id,dataset_key,source_provider,source_repository,?,?,'paired-image-robustness-v1','{}',?,'curator@example.com','curator',?
   FROM dataset_projects WHERE id=?`,id,archive,manifest,'0'.repeat(64),now,project);
 }
 it('claims only one vetted run, fences a lease, retries once and never mutates the technical run',async()=>{
  const {WorkshopJobs}=await import('../src/worker/repositories/workshop-experiment-jobs');
  const f=fixture();await f.project('qualified');await f.markTechnicalGood('qualified');await f.project('unverified');await f.markTechnicalGood('unverified');
  const now=new Date().toISOString(),h='f'.repeat(64),m='c'.repeat(64);
  const push=(id:string,project:string)=>f.service.repo.run("INSERT INTO workshop_experiment_jobs(id,project_id,source_run_id,snapshot_key,archive_sha256,manifest_sha256,recipe,status,created_at,updated_at) VALUES (?,?,?,?,?,?,'paired-image-robustness-v1','queued',?,?)",id,project,project+'-run','snapshot-'+project,h,m,now,now);
  await f.service.repo.run("INSERT INTO workshop_publication_reviews(project_id,run_id,status,result_json,updated_at,requested_by) VALUES ('qualified','qualified-run','needs_review',json_object('provenance','verified'),?,'test')",now);
  await push('job1','qualified');await push('job2','unverified');
  await preregister(f,'job1','qualified',h,m,now);
  const jobs=new WorkshopJobs(f.env),j=await jobs.claim();expect(j).toMatchObject({id:'job1',attempts:1});
  expect(await jobs.claim()).toBeNull();
  expect(await jobs.current(j!.id,j!.lease_token)).toBe(true);
  expect(await jobs.current(j!.id,crypto.randomUUID())).toBe(false);
  await jobs.finish({...j!,lease_token:crypto.randomUUID()},'completed',null,h);
  expect((await jobs.statusFor('qualified'))?.status).toBe('running');
  await jobs.finish(j!,'failed','Worker interruption, no result.');
  expect((await jobs.statusFor('qualified'))?.status).toBe('queued');
  const retry=(await jobs.claim())!;expect(retry).toMatchObject({id:'job1',attempts:2});
  await jobs.finish(retry,'failed','Retry failed, no result.');
  expect((await jobs.statusFor('qualified'))?.status).toBe('failed');
  expect((await jobs.statusFor('unverified'))?.status).toBe('superseded');
  expect(await jobs.claim()).toBeNull();
  expect(await f.service.repo.dataset('qualified')).toMatchObject({stage:'completed',feasibility:'good',current_run_id:'qualified-run',assigned_to:null});
 });
 it('does not promote artifacts collected after the project changed',async()=>{
  const {WorkshopJobs}=await import('../src/worker/repositories/workshop-experiment-jobs');
  const f=fixture();await f.project('stale');await f.markTechnicalGood('stale');const now=new Date().toISOString(),h='e'.repeat(64);
  await f.service.repo.run("INSERT INTO workshop_publication_reviews(project_id,run_id,status,result_json,updated_at,requested_by) VALUES ('stale','stale-run','needs_review',json_object('provenance','verified'),?,'test')",now);
  await f.service.repo.run("INSERT INTO workshop_experiment_jobs(id,project_id,source_run_id,snapshot_key,archive_sha256,manifest_sha256,recipe,status,created_at,updated_at) VALUES ('job','stale','stale-run','snapshot-stale',?,?,'paired-image-robustness-v1','queued',?,?)",h,h,now,now);
  await preregister(f,'job','stale',h,h,now);
  const jobs=new WorkshopJobs(f.env),job=(await jobs.claim())!;
  await f.service.repo.run("UPDATE dataset_projects SET dataset_key='new-snapshot' WHERE id='stale'");
  expect(await jobs.current(job.id,job.lease_token)).toBe(false);
  await jobs.finish(job,'completed',null,h);
  const stored=await f.service.repo.first("SELECT status FROM workshop_experiment_jobs WHERE id='job'");expect(stored?.status).toBe('superseded');
  expect(await jobs.statusFor('stale')).toBeNull();
 });
});

it('lets staff request an alternate experiment once without starting unverified work',async()=>{
 const {WorkshopJobs}=await import('../src/worker/repositories/workshop-experiment-jobs');
 const f=fixture(),repo=new WorkshopJobs(f.env);
 await f.project('staff-request');await f.markTechnicalGood('staff-request');
 expect(await repo.request('staff-request','staff@example.com')).toBeNull();
 await f.service.repo.run("INSERT INTO workshop_publication_reviews(project_id,run_id,status,result_json,updated_at,requested_by) VALUES ('staff-request','staff-request-run','needs_review',json_object('provenance','verified'),?,'test')",new Date().toISOString());
 const first=await repo.request('staff-request','staff@example.com');
 expect(first?.requested_at).toBeTruthy();
 expect(await repo.request('staff-request','another@example.com')).toEqual(first);
 expect(await repo.statusFor('staff-request')).toBeNull();
 expect(await repo.claim()).toBeNull();
 await f.service.repo.run("UPDATE dataset_projects SET dataset_key='changed' WHERE id='staff-request'");
 expect(await repo.requestFor('staff-request')).toBeNull();
});

it('offers a reviewed staff handoff only while its source is current, eligible and unassigned',async()=>{
 const {AssignmentReadinessRepository}=await import('../src/worker/repositories/assignment-readiness');
 const f=fixture(),now=new Date().toISOString();
 await f.service.repo.run("INSERT INTO completed_feasibilities(id,project_code,title,modality,domain,report_url,dataset_url,summary,owner,created_at,updated_at,outcome) VALUES ('s-verified','PRJ-STUDY','Staff evidence','Image','Test','https://example.com/r','https://example.com/d','Study notes','staff@example.com',?,?,'successful')",now,now);
 await f.service.repo.run("INSERT INTO workshop_staff_handoffs VALUES ('s-verified','Staff evidence','https://example.com/r','Question','First experiment','Bench result','https://example.com/d','IEEE Workshop','https://example.com/cfp','2027-04-15',?)",now);
 const repo=new AssignmentReadinessRepository(f.env);
 expect(await repo.staffHandoffs('2026-12-17')).toEqual([expect.objectContaining({code:'PRJ-STUDY',firstStep:'First experiment'})]);
 expect(await repo.staffHandoffs('2027-04-16')).toEqual([]);
 await f.service.repo.run("UPDATE completed_feasibilities SET student_name='An existing student', assigned_by='staff@example.com', assigned_at='2026-12-16' WHERE id='s-verified'");
 expect(await repo.staffHandoffs('2026-12-17')).toEqual([]);
 await f.service.repo.run("UPDATE completed_feasibilities SET student_name=NULL,assigned_by=NULL,assigned_at=NULL,report_url='https://example.com/changed' WHERE id='s-verified'");
 expect(await repo.staffHandoffs('2026-12-17')).toEqual([]);
});

it('counts candidate phases per category and does not turn prepared inputs into measured results',async()=>{
 const {WorkshopSourcing}=await import('../src/worker/repositories/workshop-sourcing');
 const f=fixture();await f.interest();await f.service.save('interest','clean',{name:'Clean energy',terms:['solar'],sourceIds:['huggingface']},'alice@example.com');
 const save=(key:string,phase:string)=>f.service.repo.run("INSERT INTO workshop_sourcing_candidates VALUES (?,'plants',?,'https://example.com/source','https://example.com/reference','CC BY 4.0','sites','Question','tabular',?,'Pending',NULL,?)",key,key,phase,new Date().toISOString());
 await save('one','dataset_preflight');await save('two','needs_adapter');await save('three','measured');
 const repo=new WorkshopSourcing(f.env),cats=await repo.categories();
 expect(cats.filter(c=>c.id==='clean'||c.id==='plants')).toEqual([expect.objectContaining({id:'clean',prospects:0,measured:0}),expect.objectContaining({id:'plants',prospects:3,preflight:1,admitted:0,running:0,measured:1,blocked:1})]);
 expect((await repo.candidates('plants')).map(x=>x.key).sort()).toEqual(['one','three','two']);
 await expect(save('one','running')).rejects.toThrow();
});

it('reconciles both dashboard and dataset views, without overwriting jobs or human uploads',async()=>{
 const f=fixture();
 for(const id of ['curated-good','curated-weak','curated-failed','human-upload','unprocessed']){await f.project(id);await f.service.repo.run("UPDATE dataset_projects SET stage='completed',feasibility=? WHERE id=?",id==='curated-good'?'poor':'good',id);}
 await f.service.repo.run("UPDATE dataset_projects SET source_provider='upload' WHERE id='human-upload'");
 await f.service.repo.run("UPDATE dataset_projects SET stage='fetched',feasibility='unknown' WHERE id='unprocessed'");
 const before=f.sqlite.prepare("SELECT * FROM dataset_projects ORDER BY id").all();
 const insert="INSERT INTO publication_catalog_decisions (project_id,decision,reason,report_url,dataset_url,target_name,target_url,reviewed_at,review_ref) VALUES (?,?,?,?,?,?,?,?,?)";
 await expect(f.service.repo.run(insert,'unprocessed','good','Missing links',null,null,null,null,'2026-12-18','test')).rejects.toThrow();
 for(const [id,status,report,folder,target,url] of [
 ['curated-good','good','https://docs.google.com/document/d/a/edit','https://drive.google.com/drive/folders/b','IEEE workshop','https://example.org/cfp'],
 ['curated-weak','weak',null,null,null,null],['curated-failed','failed',null,null,null,null]
 ])await f.service.repo.run(insert,id,status,'Review decision',report,folder,target,url,'2026-12-18','test');
 expect(f.sqlite.prepare("SELECT * FROM dataset_projects ORDER BY id").all()).toEqual(before);
 const view=await (await f.request('/dashboard')).json() as any;expect(view.totals).toMatchObject({unassigned_good:2,weak:1,failed:1,unprocessed:1,total:5});expect(view.goodBySource).toEqual({staff:1,automator:0,dotReviewed:0,unverified:1});
 for(const [state,id] of [['weak','curated-weak'],['failed','curated-failed']]){
  const dash=await (await f.request('/dashboard/datasets?state='+state)).json() as any;
  const list=await (await f.request('/datasets?filter='+state)).json() as any;
  expect(dash.datasets.map((r:any)=>r.id)).toEqual([id]);expect(list.datasets.map((r:any)=>r.id)).toEqual([id]);
 }
 const good=await (await f.request('/dashboard/datasets?state=unassigned_good')).json() as any;
 expect(good.datasets).toEqual(expect.arrayContaining([expect.objectContaining({id:'curated-good',catalog_report_url:'https://docs.google.com/document/d/a/edit',catalog_dataset_url:'https://drive.google.com/drive/folders/b',feasibility:'poor'}),expect.objectContaining({id:'human-upload',catalog_decision:null,feasibility:'good'})]));
 const detail=await (await f.request('/datasets/curated-good')).json() as any;
 expect(detail.dataset).toMatchObject({catalog_decision:'good',catalog_target_name:'IEEE workshop',feasibility:'poor'});
 expect(f.JOBS.send).not.toHaveBeenCalled();
});

it('isolates dashboard totals and selected Good rows from unrelated malformed run metadata',async()=>{
 const f=fixture();
 await f.project('healthy-good');await f.markTechnicalGood('healthy-good');
 await f.project('bad-legacy');
 await f.service.repo.run("UPDATE dataset_projects SET stage='failed',current_run_id='bad-run' WHERE id='bad-legacy'");
 await f.service.repo.run("INSERT INTO feasibility_runs(id,owner,name,status,config,created_at,updated_at,result,project_id,job_kind) VALUES('bad-run','staff@example.com','legacy','failed','{}','2026-12-18','2026-12-18','invalid JSON','bad-legacy','analysis')");
 const summary=await f.request('/dashboard');expect(summary.status).toBe(200);
 const matrix=await summary.json() as any;expect(matrix.totals).toMatchObject({failed:1,unassigned_good:1,total:2});
 const drill=await f.request('/dashboard/datasets?state=unassigned_good&pageSize=1');expect(drill.status).toBe(200);
 const reviewed=await drill.json() as any;expect(reviewed.total).toBe(1);expect(reviewed.datasets.map((x:any)=>x.id)).toEqual(['healthy-good']);
});

it('assigns one immutable exact-searchable AUTO ID only when creation provenance is confirmed',async()=>{
 const f=fixture();await f.interest();
 const exact='import-'+('0'.repeat(63))+'1',direct='import-'+('0'.repeat(63))+'2',batch='00000000-0000-4000-8000-000000000001',upload='upload-test';
 for(const id of [exact,direct,upload])await f.project(id);
 await f.service.repo.run("UPDATE dataset_projects SET source_provider='upload' WHERE id=?",upload);
 await f.service.repo.run("INSERT INTO publication_catalog_decisions(project_id,decision,reason,reviewed_at,review_ref) VALUES (?,'weak','Reviewed','2026-12-18','reconciled-publication-inventory-2026-12-18-v1')",exact);
 const job=await f.service.repo.createBatch('origin-test','alice@example.com',{},null);
 await f.service.repo.importCandidate(job!,batch,'origin-run','Batch Flower',{id:'plants',name:'Plants'},{provider:'huggingface',repository:'origin/test'},{},'origin-test-source');
 await f.service.repo.run("UPDATE dataset_projects SET dataset_key='fixture' WHERE id=?",batch);
 const dash=await (await f.request('/dashboard/datasets')).json() as any;
 expect(dash.datasets.find((p:any)=>p.id===exact)).toMatchObject({dataset_origin:'automator',automator_project_code:automatorProjectCode(exact)});
 expect(dash.datasets.find((p:any)=>p.id===batch)).toMatchObject({dataset_origin:'automator',automator_project_code:automatorProjectCode(batch)});
 expect(dash.datasets.find((p:any)=>p.id===direct)).toMatchObject({dataset_origin:'unverified'});
 expect(dash.datasets.find((p:any)=>p.id===direct)).not.toHaveProperty('automator_project_code');
 expect(dash.datasets.find((p:any)=>p.id===upload)).toMatchObject({dataset_origin:'staff_upload'});
 const url='/datasets?search='+encodeURIComponent(automatorProjectCode(exact).toLowerCase());
 expect((await (await f.request(url)).json() as any).datasets.map((p:any)=>p.id)).toEqual([exact]);
 expect((await (await f.request('/datasets?search='+automatorProjectCode(direct))).json() as any).total).toBe(0);
 const read=async()=>await (await f.request('/datasets/'+exact)).json() as any;
 expect((await read()).dataset.automator_project_code).toBe(automatorProjectCode(exact));
 await f.service.repo.run("UPDATE dataset_projects SET name='Renamed',current_run_id=NULL WHERE id=?",exact);
 expect((await read()).dataset.automator_project_code).toBe(automatorProjectCode(exact));
 const encoded=[exact,direct,batch,'00000000-0000-4000-8000-000000000002','legacy-∆'].map(automatorProjectCode);
 expect(new Set(encoded).size).toBe(5);
 for(const [i,id] of [exact,direct,batch,'00000000-0000-4000-8000-000000000002','legacy-∆'].entries())expect(projectIdFromAutomatorCode(encoded[i])).toBe(id);
 expect(projectIdFromAutomatorCode(encoded[2].slice(0,-1)+'1')).toBeNull();
});

it('filters native and staff Good TIE dates without promoting unknown or changing assignment state',async()=>{
 const f=fixture();vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2026-12-18T17:00:00Z'));
 try{
  await f.project('tie-native');await f.markTechnicalGood('tie-native');
  await f.project('tie-unknown');await f.markTechnicalGood('tie-unknown');
  const recorded=f.sqlite.prepare("SELECT anchor_date,anchor_kind,recorded_at FROM dataset_project_tie WHERE project_id='tie-native'").get();
  expect(recorded).toMatchObject({anchor_date:'2026-12-18',anchor_kind:'recorded_creation'});
  f.sqlite.exec("UPDATE dataset_project_tie SET anchor_date='2026-09-30',basis='public_ml',evidence='Single public dataset with ML' WHERE project_id='tie-native'");
  f.sqlite.exec("INSERT INTO completed_feasibilities(id,project_code,title,modality,domain,report_url,dataset_url,summary,owner,created_at,updated_at,outcome,student_name,assigned_by,assigned_at) VALUES('tie-staff','TIE-101','Staff original','Image','Plants','https://example.com/r','https://example.com/d','summary','alice','2026-09-15','2026-09-15','successful','Assigned Student','alice','2026-09-15')");
  f.sqlite.exec("INSERT INTO feasibility_publication(project_id,submission_date,tie_basis,calculated_expiry,effective_expiry,override_expiry,override_reason,evidence) VALUES('tie-staff','2026-09-15','public_ml','2026-12-15','2026-12-24','2026-12-24','Reviewed change','Staff evidence')");
  const list=async(q:string)=>(await f.request('/dashboard/datasets?'+q)).json() as Promise<any>;
  const soon=await list('expiringSoon=true');
  expect(soon.datasets.map((r:any)=>[r.id,r.tie_expiry,r.dashboard_state])).toEqual([['tie-staff','2026-12-24','assigned_good'],['tie-native','2026-12-30','unassigned_good']]);
  expect((await list('tieMonths=3&expiryFrom=2026-12-29&expiryTo=2026-12-30')).datasets.map((r:any)=>r.id)).toEqual(['tie-native']);
  expect((await list('tieStatus=needs_review')).datasets.map((r:any)=>r.id)).toEqual(['tie-unknown']);
 }finally{vi.useRealTimers();}
});

it('backfills missing legacy anchors without rewriting real submission, creation, outcome, or staff override fields',()=>{
 const db=new DatabaseSync(':memory:');
 for(const p of readdirSync('migrations').filter(x=>x.endsWith('.sql')&&x<'0039').sort())db.exec(readFileSync('migrations/'+p,'utf8'));
 db.exec("INSERT INTO dataset_projects(id,name,subject_area,source_provider,source_repository,source_spec,fetch_limits,analysis_config,created_by,created_at,updated_at,feasibility) VALUES('native','Native','Plants','zip','https://example.com/data.zip','{}','{}','{}','staff','2025-01-01','2025-01-02','good')");
 for(const [id,submitted] of [['old',null],['known','2025-05-03T05:23:00Z'],['confirmed',null]])
  db.prepare("INSERT INTO completed_feasibilities(id,project_code,title,modality,domain,report_url,dataset_url,summary,owner,created_at,updated_at,outcome,submitted_at) VALUES(?,?,?,'Image','Plants','https://example.com/r','https://example.com/d','summary','alice','2025-05-01','2025-05-01','successful',?)").run(id,'STUDY-'+id,id,submitted);
 db.exec("INSERT INTO feasibility_publication(project_id,submission_date,override_expiry) VALUES('confirmed','2025-05-02','2026-01-01')");
 db.exec(readFileSync('migrations/0039_project_tie_register.sql','utf8'));
 expect(db.prepare("SELECT anchor_date,anchor_kind,basis FROM dataset_project_tie WHERE project_id='native'").get()).toMatchObject({anchor_date:'2026-12-18',anchor_kind:'legacy_policy',basis:null});
 expect(db.prepare("SELECT created_at,feasibility FROM dataset_projects WHERE id='native'").get()).toMatchObject({created_at:'2025-01-01',feasibility:'good'});
 expect(db.prepare('SELECT project_id,anchor_date FROM staff_project_legacy_tie').all()).toMatchObject([{project_id:'old',anchor_date:'2026-12-18'}]);
 expect(db.prepare("SELECT submitted_at FROM completed_feasibilities WHERE id='known'").get()).toMatchObject({submitted_at:'2025-05-03T05:23:00Z'});
 expect(db.prepare("SELECT submission_date,override_expiry FROM feasibility_publication WHERE project_id='confirmed'").get()).toMatchObject({submission_date:'2025-05-02',override_expiry:'2026-01-01'});
 db.close();
});

it('assigns a clear category during raw upload sharing and preserves metadata on repeat',async()=>{
 const f=fixture();
 await f.service.repo.run("INSERT INTO workspace_settings(id,kind,name,config,created_at,updated_at) VALUES('astro-fixture','interest','Astronomy & space science','{}','2026-10-01','2026-10-01')");
 await f.service.repo.run("INSERT INTO feasibility_runs(id,owner,name,status,config,created_at,updated_at) VALUES('metadata-fixture','old@example.com','Mars_surface_frost.zip','uploading','{}','2026-10-01','2026-10-02')");
 f.objects.set('runs/metadata-fixture/dataset.zip','PKxx');
 expect(await f.service.shareUpload('metadata-fixture')).toBe('upload-metadata-fixture');
 expect(await f.service.repo.dataset('upload-metadata-fixture')).toMatchObject({name:'Mars surface frost',subject_area:'Astronomy & space science',stage:'fetched'});
 await f.service.repo.run("UPDATE dataset_projects SET name='Staff correction',subject_area='Edited by staff' WHERE id='upload-metadata-fixture'");
 expect(await f.service.shareUpload('metadata-fixture')).toBe('upload-metadata-fixture');
 expect(await f.service.repo.dataset('upload-metadata-fixture')).toMatchObject({name:'Staff correction',subject_area:'Edited by staff',stage:'fetched'});
});

it('finds all Biology outcomes and retains a linked staff category and title without double counting',async()=>{
 const f=fixture();
 for(const id of ['biology-native','biology-linked'])await f.project(id);
 await f.service.repo.run("UPDATE dataset_projects SET subject_area='Biology',stage='completed',feasibility='good' WHERE id='biology-native'");
 await f.service.repo.run("INSERT INTO publication_catalog_decisions(project_id,decision,reason,reviewed_at,review_ref) VALUES('biology-native','weak','Not shortlisted','2026-12-18','fixture')");
 await f.service.repo.run("UPDATE dataset_projects SET subject_area='Uncategorized' WHERE id='biology-linked'");
 await f.service.repo.run("INSERT INTO feasibility_runs(id,project_id,owner,name,status,config,created_at,updated_at) VALUES('biology-run','biology-linked','alice','Native archive','completed','{}','2026-12-18','2026-12-18')");
 await f.service.repo.run("UPDATE dataset_projects SET current_run_id='biology-run' WHERE id='biology-linked'");
 const add=async(id:string,code:string,domain:string,title:string)=>f.service.repo.run("INSERT INTO completed_feasibilities(id,project_code,title,modality,domain,report_url,dataset_url,summary,owner,created_at,updated_at,outcome) VALUES(?,?,?,'Image',?,'https://example.com/r','https://example.com/d','summary','alice','2026-12-18','2026-12-18','successful')",id,code,title,domain);
 await add('linked-staff','STAFF-BIOLOGY','Biology','Staff project title');
 await f.service.repo.run("UPDATE feasibility_project_ids SET run_id='biology-run' WHERE study_id='linked-staff' AND code='STAFF-BIOLOGY'");
 await add('540a3149-b4f0-4e5a-a8fb-14926154ed54','FEAS-5E8CF90D-E477','Image Processing','Verified staff topic');
 await add('unrelated-staff','STAFF-OTHER','Image Processing','Unrelated project');
 const summary=await (await f.request('/dashboard')).json() as any;
 expect(summary.rows.find((r:any)=>r.subject==='Biology & drug discovery')).toMatchObject({total:3,weak:1,unprocessed:0,unassigned_good:2});
 const resp=await (await f.request('/dashboard/datasets?subject=Biology&q=STAFF-BIOLOGY')).json() as any;
 expect(resp.total).toBe(1);
 expect(resp.datasets[0]).toMatchObject({id:'biology-linked',linked_study_title:'Staff project title',project_code:'STAFF-BIOLOGY'});
 expect((await f.service.repo.first("SELECT domain FROM completed_feasibilities WHERE id='540a3149-b4f0-4e5a-a8fb-14926154ed54'"))?.domain).toBe('Image Processing');
});

it('applies the editorial staff default without rewriting technical Poor or auto-rating incomplete uploads',async()=>{
 const f=fixture();
 for(const id of ['staff-saved','staff-incomplete','automator-poor'])await f.project(id);
 await f.service.repo.run("UPDATE dataset_projects SET source_provider='upload',dataset_key='saved',stage='failed',feasibility='poor' WHERE id='staff-saved'");
 await f.service.repo.run("UPDATE dataset_projects SET source_provider='upload',dataset_key=NULL,stage='failed',feasibility='poor' WHERE id='staff-incomplete'");
 await f.service.repo.run("UPDATE dataset_projects SET stage='completed',feasibility='poor' WHERE id='automator-poor'");
 const get=async(state:string)=>(await (await f.request('/dashboard/datasets?state='+state)).json() as any).datasets;
 expect(await get('unassigned_good')).toEqual([expect.objectContaining({id:'staff-saved',staff_quality:'good',stage:'failed',feasibility:'poor'})]);
 expect(await get('failed')).toEqual([expect.objectContaining({id:'staff-incomplete',staff_quality:null})]);
 expect(await get('poor')).toEqual([expect.objectContaining({id:'automator-poor',staff_quality:null})]);
});

it('recognizes only Dot-created Nature records with matching audit evidence, without changing quality or assigning AUTO IDs',async()=>{
 const f=fixture();
 const ref='nature-20261219-fixture';
 for(const id of ['dot-verified','dot-weak','dot-missing-audit','dot-bad-audit','staff-reviewed']){
  await f.project(id);
  if(id!=='staff-reviewed')await f.service.repo.run("UPDATE dataset_projects SET created_by='Dot' WHERE id=?",id);
  const weak=id==='dot-weak';
  await f.service.repo.run("INSERT INTO publication_catalog_decisions(project_id,decision,reason,report_url,dataset_url,target_name,target_url,reviewed_at,review_ref) VALUES(?,?,?,?,?,?,?,?,?)",id,weak?'weak':'good','Review',
   weak?null:'https://docs.google.com/document/d/a/edit',weak?null:'https://drive.google.com/drive/folders/b',weak?null:'IEEE target',weak?null:'https://example.com/cfp','2026-12-19',ref);
  if(id!=='dot-missing-audit')await f.service.repo.run("INSERT INTO project_audit(id,project_id,actor,action,details,created_at) VALUES(?,?,'Dot','publication_review_recorded',?,'2026-12-19')",id+'-audit',id,
    id==='dot-bad-audit'?'invalid JSON':JSON.stringify({reviewRef:ref,descriptor:'https://doi.org/10.1038/s41597-026-12345-x'}));
 }
 const matrix=await (await f.request('/dashboard')).json() as any;
 expect(matrix.totals).toMatchObject({unassigned_good:4,weak:1});
 expect(matrix.goodBySource).toEqual({staff:0,automator:0,dotReviewed:1,unverified:3});
 const dash=await (await f.request('/dashboard/datasets?state=unassigned_good')).json() as any;
 const row=dash.datasets.find((p:any)=>p.id==='dot-verified');
 expect(row).toMatchObject({dataset_origin:'dot_reviewed',catalog_decision:'good'});
 expect(row).not.toHaveProperty('automator_project_code');
 expect(dash.datasets.filter((p:any)=>p.dataset_origin==='unverified')).toHaveLength(3);
 const detail=await (await f.request('/datasets/dot-weak')).json() as any;
 expect(detail.dataset).toMatchObject({dataset_origin:'dot_reviewed',catalog_decision:'weak'});
 expect(f.JOBS.send).not.toHaveBeenCalled();
});

describe('dashboard student placements',()=>{
 const student=(row:any)=>row.dashboard_state==='assigned_good'?row.assigned_to:row.dashboard_state==='suggested_good'?row.suggested_to:null;
 const change=(f:ReturnType<typeof fixture>,row:any,state:string,name:string|null)=>f.request('/dashboard/projects/'+row.source+'/'+row.id+'/placement','PATCH',{state,student:name,expected:{state:row.dashboard_state,version:row.placement_version,student:student(row)}});
 const get=async(f:ReturnType<typeof fixture>,id:string)=> (await (await f.request('/dashboard/datasets?pageSize=100')).json() as any).datasets.find((p:any)=>p.id===id);
 const staff=async(f:ReturnType<typeof fixture>,id='new-study',rating='good')=>f.service.repo.run('INSERT INTO completed_feasibilities(id,project_code,title,modality,domain,report_url,dataset_url,summary,outcome,owner,created_at,updated_at,staff_quality) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',id,'PRJ-110000','Faculty report','Image','Plants','https://docs.google.com/document/d/sample','https://example.com/data','','not_assessed','alice@example.com','2026-01-01','2026-01-01',rating);
 it('supports same or different students, releases placement, and keeps row totals across three Good buckets',async()=>{
  const f=fixture();await staff(f);await f.project('native');await f.markTechnicalGood('native');
  for(const id of ['new-study','native']){
   const first=await get(f,id);
   expect(await change(f,first,'suggested','Student One')).toHaveProperty('status',200);
   expect(await change(f,first,'assigned','Student Two')).toHaveProperty('status',409);
   const suggested=(await (await f.request('/dashboard/datasets?state=suggested_good')).json() as any).datasets;
   expect(suggested.map((p:any)=>p.id)).toEqual([id]);
   const closed=await get(f,id);
   expect(closed).toMatchObject({dashboard_state:'suggested_good',suggested_to:'Student One',assigned_to:null});
   expect(await change(f,closed,'assigned','Student One')).toHaveProperty('status',200);
   expect(await get(f,id)).toMatchObject({dashboard_state:'assigned_good',suggested_to:null,assigned_to:'Student One'});
   expect(await change(f,await get(f,id),'suggested','Student Two')).toHaveProperty('status',200);
   expect(await get(f,id)).toMatchObject({dashboard_state:'suggested_good',suggested_to:'Student Two',assigned_to:null});
   expect(await change(f,await get(f,id),'suggested','Student Three')).toHaveProperty('status',200);
   expect(await change(f,await get(f,id),'assigned','Student Four')).toHaveProperty('status',200);
   expect(await change(f,await get(f,id),'unassigned',null)).toHaveProperty('status',200);
   expect(await get(f,id)).toMatchObject({dashboard_state:'unassigned_good',suggested_to:null,assigned_to:null});
  }
  expect((await f.service.repo.dashboard()).totals).toMatchObject({unassigned_good:2,suggested_good:0,assigned_good:0,total:2});
 });
 it('clears a linked project’s prior native placement without resurrecting or duplicating it',async()=>{
  const f=fixture();await staff(f);await f.project('native');await f.markTechnicalGood('native');
  await f.service.repo.run("UPDATE dataset_projects SET assigned_to='Legacy Student' WHERE id='native'");
  await f.service.repo.run("UPDATE feasibility_project_ids SET run_id='native-run' WHERE code='PRJ-110000'");
  const row=await get(f,'native');expect(row).toMatchObject({dashboard_state:'assigned_good',assigned_to:'Legacy Student',library_study_id:'new-study'});
  expect(await change(f,row,'suggested','Next Student')).toHaveProperty('status',200);
  expect(await get(f,'native')).toMatchObject({dashboard_state:'suggested_good',assigned_to:null,suggested_to:'Next Student'});
  expect(await f.service.repo.first("SELECT assigned_to FROM dataset_projects WHERE id='native'")).toMatchObject({assigned_to:null});
  expect(await f.service.repo.first("SELECT student_name,suggested_to FROM completed_feasibilities WHERE id='new-study'")).toMatchObject({student_name:null,suggested_to:'Next Student'});
  expect((await f.service.repo.dashboard()).totals).toMatchObject({suggested_good:1,total:1});
 });
 it('does not bypass required research evidence or place a Poor file-only upload',async()=>{
  const f=fixture();f.env.ASSIGNMENT_EVIDENCE_REQUIRED='true';
  await f.project('native');await f.markTechnicalGood('native');
  expect(await change(f,await get(f,'native'),'suggested','Student One')).toHaveProperty('status',200);
  expect(await change(f,await get(f,'native'),'assigned','Student One')).toHaveProperty('status',409);
  expect(await get(f,'native')).toMatchObject({dashboard_state:'suggested_good',assigned_to:null});
  await f.project('upload');await f.markTechnicalGood('upload');
  await f.service.repo.run("UPDATE dataset_projects SET source_provider='upload',feasibility='poor' WHERE id='upload'");
  const poor=await get(f,'upload');
  expect(poor).toMatchObject({dashboard_state:'poor',staff_quality:null});
  expect(await change(f,{...poor,dashboard_state:'unassigned_good'},'suggested','Student One')).toHaveProperty('status',409);
  await f.service.repo.run("UPDATE dataset_projects SET assigned_to='Existing Student' WHERE id='upload'");
  expect(await get(f,'upload')).toMatchObject({dashboard_state:'assigned_good',assigned_to:'Existing Student'});
  await f.service.repo.run("UPDATE dataset_projects SET assigned_to=NULL,quality_override='{}' WHERE id='upload'");
  expect(await get(f,'upload')).toMatchObject({dashboard_state:'unassigned_good'});
 });
 it('preserves explicit linked ratings over the technical result of a native upload',async()=>{
  const f=fixture();await staff(f);await f.project('upload');await f.markTechnicalGood('upload');
  await f.service.repo.run("UPDATE dataset_projects SET source_provider='upload',feasibility='poor' WHERE id='upload'");
  await f.service.repo.run("UPDATE feasibility_project_ids SET run_id='upload-run' WHERE code='PRJ-110000'");
  expect(await get(f,'upload')).toMatchObject({dashboard_state:'unassigned_good',staff_quality:'good'});
  await f.service.repo.run("UPDATE completed_feasibilities SET staff_quality='weak' WHERE id='new-study'");
  expect(await get(f,'upload')).toMatchObject({dashboard_state:'weak',staff_quality:'weak'});
 });
});

describe('mentor idea feasibility',()=>{
 it('dispatches only mentor work and advances its download-to-analysis handoff with bulk delivery paused',async()=>{
  const f=fixture();const url='https://huggingface.co/datasets/example/flowers';
  const bulk=await f.service.importURL({url},'alice@example.com','bulk');
  const mentor=await f.service.importURL({url},'alice@example.com','mentor',{proposer:'Mentor',description:'Compare flower image classification baselines.'});
  const archived=await f.service.importURL({url},'alice@example.com','archived',{proposer:'Mentor',description:'Compare flower image classification baselines.'});
  await f.service.repo.run("UPDATE dataset_projects SET archived_at='2026-12-20' WHERE id=?",archived.datasetId);
  f.start.mockClear();
  await f.service.processMentorCompute();
  expect(f.start).toHaveBeenCalledTimes(1);
  expect(JSON.parse((f.start.mock.calls as unknown as [string,{body:string}][])[0][1].body)).toEqual({runId:mentor.runId});
  expect((await f.service.repo.dataset(bulk.datasetId))?.stage).toBe('fetch_queued');
  f.objects.set('runs/'+mentor.runId+'/dataset.zip','PKxx');
  await updateRun(f.env,mentor.runId,'completed',null,{kind:'fetch'});
  f.start.mockClear();
  await f.service.processMentorCompute();
  expect(f.start).toHaveBeenCalledTimes(1);
  expect(JSON.parse((f.start.mock.calls as unknown as [string,{body:string}][])[0][1].body)).toEqual({runId:'analysis-'+mentor.runId});
  expect(JSON.parse(String((await f.service.repo.first('SELECT config FROM feasibility_runs WHERE id=?','analysis-'+mentor.runId))?.config)).mentorExperiments).toEqual(['mobilenet-v3-small','efficientnet-b0','compact-image']);
 });
 it('retries an oversized normalized mentor snapshot with a smaller balanced sample without raising safety limits',async()=>{
  const f=fixture();
  const m=await f.service.importURL({url:'https://huggingface.co/datasets/test/flowers',controls:{fetchLimits:{maxImages:1600,maxSnapshotBytes:2147483648,maxDownloadBytes:2147483648}}},'alice@example.com','large-mentor',{proposer:'Mentor',description:'Compare classification models using flower images.'});
  await updateRun(f.env,m.runId,'failed','Normalized dataset ZIP exceeds configured snapshot byte budget');
  const t=Date.now();
  await f.service.repo.run("UPDATE feasibility_runs SET finished_at=? WHERE id=?",new Date(t-120000).toISOString(),m.runId);
  expect(await requeueRecoverableRuns(f.env,true,t)).toBe(1);
  const queued=await f.service.repo.first("SELECT * FROM feasibility_runs WHERE id=?",'auto-retry-1-'+m.runId);
  expect(queued).toMatchObject({status:'queued',job_kind:'fetch',parent_run_id:m.runId,owner:'alice@example.com'});
  expect(JSON.parse(String(queued?.input_spec)).limits).toMatchObject({maxImages:960,maxSnapshotBytes:2147483648,maxDownloadBytes:2147483648});
  expect(await requeueRecoverableRuns(f.env,true,t)).toBe(0);
 });
 it('automatically retries a recoverable mentor experiment twice without replaying a permanent or bulk failure',async()=>{
  const f=fixture();const url='https://huggingface.co/datasets/example/flowers';
  const proposal={proposer:'Mentor',description:'Compare compact models on flower photographs.'};
  const m=await f.service.importURL({url},'alice@example.com','retry-study',proposal);
  const permanent=await f.service.importURL({url},'alice@example.com','bad-study',proposal);
  const bulk=await f.service.importURL({url},'alice@example.com','bad-bulk');
  const cfg={trainingProtocol:'feature-screen-v1',mentorExperiments:['compact-image'],maxRunSeconds:1800};
  const input={datasetKey:'runs/data/dataset.zip',limits:{maxSnapshotBytes:2147483648},qualityThreshold:.8};
  const t=Date.now(),older=new Date(t-10*60_000).toISOString();
  await f.service.repo.run("UPDATE feasibility_runs SET job_kind='analysis',config=?,input_spec=?,auto_analyze=0 WHERE id=?",JSON.stringify(cfg),JSON.stringify(input),m.runId);
  await f.service.repo.run("UPDATE dataset_projects SET dataset_key=? WHERE id=?",input.datasetKey,m.datasetId);
  await updateRun(f.env,m.runId,'failed',"No module named 'time_budget'");
  await updateRun(f.env,permanent.runId,'failed','Provider returned HTTP 404');
  await updateRun(f.env,bulk.runId,'failed','Provider returned HTTP 503');
  await f.service.repo.run("UPDATE feasibility_runs SET finished_at=? WHERE status='failed'",older);
  expect(await requeueRecoverableRuns(f.env,true,t)).toBe(1);
  expect(await requeueRecoverableRuns(f.env,true,t)).toBe(0);
  const first='auto-retry-1-'+m.runId,second='auto-retry-2-'+m.runId;
  expect(await f.service.repo.first('SELECT * FROM feasibility_runs WHERE id=?',first)).toMatchObject({owner:'alice@example.com',job_kind:'analysis',status:'queued',parent_run_id:m.runId,input_spec:JSON.stringify(input),config:JSON.stringify(cfg)});
  expect(await f.service.repo.dataset(m.datasetId)).toMatchObject({current_run_id:first,stage:'analysis_queued',dataset_key:input.datasetKey,created_by:'alice@example.com'});
  await updateRun(f.env,first,'failed','Job container stopped unexpectedly');
  await f.service.repo.run("UPDATE feasibility_runs SET finished_at=? WHERE id=?",new Date(t-60_000).toISOString(),first);
  expect(await requeueRecoverableRuns(f.env,true,t)).toBe(0);
  await f.service.repo.run("UPDATE feasibility_runs SET finished_at=? WHERE id=?",older,first);
  expect(await requeueRecoverableRuns(f.env,true,t)).toBe(1);
  await updateRun(f.env,second,'failed','Job container stopped unexpectedly');
  await f.service.repo.run("UPDATE feasibility_runs SET finished_at=? WHERE id=?",older,second);
  expect(await requeueRecoverableRuns(f.env,true,t)).toBe(0);
  expect(await f.service.repo.dataset(permanent.datasetId)).toMatchObject({stage:'failed'});
  expect(await f.service.repo.dataset(bulk.datasetId)).toMatchObject({stage:'failed'});
  expect((await f.service.repo.first("SELECT count(*) n FROM project_audit WHERE project_id=? AND action='automatic_retry_queued'",m.datasetId))?.n).toBe(2);
 });
 const idea={url:'https://huggingface.co/datasets/test/flower-pictures',proposal:{proposer:'  Mentor Name  ',description:'Compare classification of flower photographs grouped by camera.'}};
 it('keeps two ideas on one public dataset distinct and finds the author and current outcome',async()=>{
  const f=fixture();const model=vi.fn(async()=>({response:{eligible:true}}));f.env.AI={run:model} as any;
  const base=await f.request('/dataset-imports','POST',{url:idea.url},'existing');expect(base.status).toBe(202);
  const first=await f.request('/mentor-ideas','POST',idea,'one');expect(first.status).toBe(202);const a=await first.json() as any;
  const retry=await (await f.request('/mentor-ideas','POST',idea,'one')).json();expect(retry).toEqual(a);
  const second=await f.request('/mentor-ideas','POST',{...idea,proposal:{...idea.proposal,proposer:'Other Mentor'}},'two');
  expect(second.status).toBe(202);const b=await second.json() as any;expect(a.datasetId).not.toBe(b.datasetId);
  expect(a.datasetId).not.toBe((await base.json() as any).datasetId);
  expect(model).toHaveBeenCalledTimes(2);expect(JSON.stringify(model.mock.calls)).not.toContain('Mentor Name');
  expect(await f.service.repo.dataset(a.datasetId)).toMatchObject({created_by:'alice@example.com',idea_proposer:'Mentor Name',mentor_idea:idea.proposal.description});
  const query='/dashboard/datasets?q=mentor%20NAME';
  const list=async()=>await (await f.request(query)).json() as any;
  expect((await list()).datasets).toEqual([expect.objectContaining({id:a.datasetId,dashboard_state:'in_progress'})]);
  await updateRun(f.env,a.runId,'completed',null,{});f.objects.set('runs/'+a.runId+'/dataset.zip','PKxx');
  await f.service.followups();const run='analysis-'+a.runId;await updateRun(f.env,run,'completed',null,{holdoutMetrics:{accuracy:.98}});
  const repo=new WorkshopPublicationRepository(f.env);
  expect((await list()).datasets[0]).toMatchObject({dashboard_state:'in_progress',feasibility:'good'});
  expect(await repo.pendingMentor()).toBe(run);
  const claim=await repo.claimMentor(run);expect(claim).toBeTruthy();expect(await repo.claimMentor(run)).toBeNull();
  expect(await repo.claim()).toBeNull();
  await repo.finish(claim!,'needs_review',{rationale:'Baseline only; hypothesis untested.'});
  expect((await list()).datasets[0]).toMatchObject({dashboard_state:'needs_publication_review',idea_verdict_reason:'Baseline only; hypothesis untested.'});
  expect((await f.request('/datasets/'+a.datasetId+'/assignment','POST',{studentName:'Sample Student'})).status).toBe(409);
  await updateRun(f.env,b.runId,'failed','Import unreadable.');
  expect((await (await f.request('/dashboard/datasets?q=other%20mentor')).json() as any).datasets[0]).toMatchObject({dashboard_state:'needs_publication_review'});
  const overview=await (await f.request('/dashboard')).json() as any;
  expect(overview.rows.find((x:any)=>x.subject==='Needs classification')).toMatchObject({needs_publication_review:2,weak:0,failed:0,total:2,unassigned_good:0});
 });
 it('preserves the original proposal, records revisions once, and classifies only after acceptance',async()=>{
  const f=fixture();f.env.AI={run:vi.fn(async()=>({response:{eligible:true}}))} as any;
  const original=await (await f.request('/mentor-ideas','POST',idea,'lifecycle')).json() as any;
  const id=original.datasetId, path='/datasets/'+id+'/mentor-feedback';
  await updateRun(f.env,original.runId,'failed','Upstream dataset unavailable.');
  const draft={runId:original.runId,action:'revisit',comment:'Please retry the verified public archive and review the held-out split.'};
  expect((await f.request('/datasets/'+id+'/fetch','POST',{})).status).toBe(409);
  const a=await f.request(path,'POST',draft,'round2');expect(a.status).toBe(202);const next=await a.json() as any;
  expect(await (await f.request(path,'POST',draft,'round2')).json()).toEqual(next);
  expect((await f.request(path,'POST',{runId:original.runId,action:'accept'})).status).toBe(409);
  expect(await f.service.repo.dataset(id)).toMatchObject({mentor_idea:idea.proposal.description,current_run_id:next.runId});
  const detail=await (await f.request('/datasets/'+id)).json() as any;
  expect(detail.mentorHistory).toEqual([expect.objectContaining({run_id:next.runId,previous_run_id:original.runId,comment:draft.comment})]);
  await updateRun(f.env,next.runId,'failed','Still unavailable.');
  const before=await (await f.request('/dashboard/datasets?q=Mentor')).json() as any;
  expect(before.datasets[0].dashboard_state).toBe('needs_publication_review');
  await expect(f.service.mentorFeedback(id,{runId:next.runId,action:'accept'},'other@example.com','other')).rejects.toMatchObject({status:403});
  const accept={runId:next.runId,action:'accept'};
  expect((await f.request(path,'POST',accept,'final')).status).toBe(200);
  expect((await f.request(path,'POST',accept,'final')).status).toBe(200);
  expect((await f.request(path,'POST',{...draft,runId:next.runId})).status).toBe(409);
  expect(await f.service.repo.dataset(id)).toMatchObject({catalog_decision:'failed',mentor_accepted_run_id:next.runId});
  expect((await (await f.request('/dashboard/datasets?q=Mentor')).json() as any).datasets[0].dashboard_state).toBe('failed');
 });
 it('records requested but unscheduled work in a queued mentor round and used metrics after it finishes',async()=>{
  const f=fixture();f.env.AI={run:vi.fn(async()=>({response:{eligible:true}}))} as any;
  const {datasetId,runId}=await (await f.request('/mentor-ideas','POST',idea,'scope-trace')).json() as any;
  const url='/datasets/'+datasetId, revision=url+'/mentor-feedback';
  await updateRun(f.env,runId,'completed',null,{});
  f.objects.set('runs/'+runId+'/dataset.zip','PK');
  await f.service.followups();
  const original='analysis-'+runId;
  await updateRun(f.env,original,'failed','Static test failure');
  const unsched='Measure actual electrical power in watts and compare the models.';
  expect(mentorImageRevision(unsched).kind).toBe('unsupported');
  expect((await f.request(revision,'POST',{runId:original,action:'revisit',comment:unsched},'cascade-alone')).status).toBe(400);
  const comment='Rerun MobileNetV3, compare a full spectrum of heavy and cheap models, and evaluate confidence-based routing and knowledge distillation.';
  const queued=await f.request(revision,'POST',{runId:original,action:'revisit',comment},'split-scope');
  expect(queued.status).toBe(202);
  const result=await queued.json() as any;
  expect(result).toMatchObject({status:'queued',experiments:['mobilenet-v3-small','mobilenet-v2','efficientnet-b0','compact-image','confidence-cascade','distilled-compact'],deferred:[]});
  expect(mentorDeferred(comment)).toEqual(['cascade','distillation','spectrum']);
  let detail=await (await f.request(url)).json() as any;
  const rounds=mentorRounds(detail.mentorTimeline);
  expect(rounds).toMatchObject([{initial:true,runs:[{id:runId},{id:original}]},{number:1,comment,runs:[{id:result.runId,status:'queued',recorded_start:null}]}]);
  await updateRun(f.env,result.runId,'running');
  await updateRun(f.env,result.runId,'completed',null,{mentorExperiment:{holdoutImages:40,baseline:{accuracy:.625},variants:[{id:'mobilenet-v3-small',accuracy:.675}],unmeasuredVariants:[{id:'efficientnet-b0',reason:'time_budget'}]}});
  detail=await (await f.request(url)).json() as any;
  expect(mentorRounds(detail.mentorTimeline)[1].runs[0]).toMatchObject({status:'failed',recorded_start:expect.any(String),finished_at:expect.any(String),image:{holdoutImages:40,variants:[{id:'mobilenet-v3-small',accuracy:.675}]}});
  expect((await f.request(revision,'POST',{runId:result.runId,action:'accept'},'no-partial-final')).status).toBe(409);
  const shared=await f.service.repo.mentorTimeline(datasetId,false);
  expect(shared.revisions).toEqual([expect.objectContaining({run_id:result.runId,deferred:['cascade','distillation','spectrum']})]);
  expect(JSON.stringify(shared.revisions)).not.toContain(comment);
 });
 it('queues all requested tests before an initial mentor idea can reach a verdict',async()=>{
  const f=fixture();f.env.AI={run:vi.fn(async()=>({response:{eligible:true}}))} as any;
  const description='Compare a full spectrum of heavy and cheap image models, confidence-based routing, knowledge distillation and compute-aware selection.';
  const {datasetId,runId}=await (await f.request('/mentor-ideas','POST',{...idea,proposal:{...idea.proposal,description}},'initial-multi-test')).json() as any;
  await updateRun(f.env,runId,'completed',null,{});
  f.objects.set('runs/'+runId+'/dataset.zip','PK');
  await f.service.followups();
  const current='analysis-'+runId;
  const row=await f.service.repo.dataset(datasetId);
  expect(row).toMatchObject({stage:'analysis_queued',current_run_id:current});
  const detail=await (await f.request('/datasets/'+datasetId)).json() as any;
  const timeline=detail.mentorTimeline.runs.find((r:any)=>r.id===current);
  const expected=['mobilenet-v3-small','mobilenet-v2','efficientnet-b0','compact-image','confidence-cascade','distilled-compact','compute-frontier'];
  expect(JSON.parse(timeline.experiments)).toEqual(expected);
  expect(JSON.parse(timeline.required)).toEqual(expected);
  await updateRun(f.env,current,'completed',null,{mentorExperiment:{variants:[{id:'mobilenet-v3-small'}]}});
  expect(await f.service.repo.dataset(datasetId)).toMatchObject({stage:'failed',error:expect.stringContaining('incomplete')});
  expect((await f.request('/datasets/'+datasetId+'/mentor-feedback','POST',{runId:current,action:'accept'})).status).toBe(409);
 });
 it('does not let an exploratory baseline stand in for an unavailable initial test',async()=>{
  const f=fixture();f.env.AI={run:vi.fn(async()=>({response:{eligible:true}}))} as any;
  const description='Measure actual electrical power in watts on a Raspberry Pi.';
  const {datasetId,runId}=await (await f.request('/mentor-ideas','POST',{...idea,proposal:{...idea.proposal,description}},'unavailable-initial')).json() as any;
  await updateRun(f.env,runId,'completed',null,{});
  f.objects.set('runs/'+runId+'/dataset.zip','PK');
  await f.service.followups();
  const current='analysis-'+runId;
  const detail=await (await f.request('/datasets/'+datasetId)).json() as any;
  expect(JSON.parse(detail.mentorTimeline.runs.find((r:any)=>r.id===current).deferred)).toEqual(['power','unmapped']);
  await updateRun(f.env,current,'failed','Exploratory baseline did not complete.');
  expect((await f.request('/datasets/'+datasetId+'/mentor-feedback','POST',{runId:current,action:'accept'})).status).toBe(409);
 });
 it('queues supported non-image CSV input without routing it to the image trainer',async()=>{
  const f=fixture();f.env.AI={run:vi.fn(async()=>({response:{eligible:true}}))} as any;
  const r=await f.request('/mentor-ideas','POST',{url:'https://github.com/sample/project/blob/main/data.csv',proposal:{proposer:'CSV Mentor',description:'Compare classification of non-sensitive sample labels.\nTarget: category\nFeatures: magnitude\nIndependent rows: yes'}},'csv');
  expect(r.status).toBe(202);const payload=await r.json() as any;
  expect(await f.service.repo.dataset(payload.datasetId)).toMatchObject({current_run_kind:'mentor_tabular',mentor_workflow:1});
  expect(await f.service.repo.pendingMentorCompute()).toBeNull();
  const csv='magnitude,category\n'+Array.from({length:100},(_,i)=>i+','+(i<50?'left':'right')).join('\n');
  const get=vi.fn(async()=>new Response(csv,{headers:{'Content-Type':'text/csv'}}));
  vi.stubGlobal('fetch',get);
  try {expect(await dispatchMentorTabular(f.env)).toMatchObject({id:payload.runId,status:'completed'});}
  finally{vi.unstubAllGlobals();}
  expect(get).toHaveBeenCalledWith('https://raw.githubusercontent.com/sample/project/main/data.csv',expect.objectContaining({redirect:'error'}));
  expect(await f.service.repo.dataset(payload.datasetId)).toMatchObject({mentor_measured_verdict:'weak'});
  expect(JSON.parse((await f.service.repo.first('SELECT result FROM feasibility_runs WHERE id=?',payload.runId))!.result).evidence).toMatchObject({holdoutRows:20,crossValidation:expect.any(Array),testedVariant:{deltaBalancedAccuracy:expect.any(Number)}});
  expect((await f.request('/datasets/'+payload.datasetId+'/mentor-feedback','POST',{runId:payload.runId,action:'revisit',comment:'Use the documented group split before calculating accuracy.'},'csv-retry')).status).toBe(400);
  expect((await f.request('/datasets/'+payload.datasetId+'/mentor-feedback','POST',{runId:payload.runId,action:'revisit',comment:'Compare robust scaling on the same holdout.'},'csv-robust')).status).toBe(202);
 });
 it('identifies the concern and reruns scope review on a clarified tomato study',async()=>{
  const f=fixture();
  const model=vi.fn()
   .mockResolvedValueOnce({response:{eligible:false,reason:'unclear'}})
   .mockResolvedValueOnce({response:{eligible:false,reason:'unclear'}})
   .mockResolvedValueOnce({response:{eligible:true,category:'Agriculture & food security'}});
  f.env.AI={run:model} as any;
  const crop={...idea,url:'https://huggingface.co/datasets/sample/tomato-leaf-bacterial-disease-photos',proposal:{...idea.proposal,description:'Study tomato bacterial disease.'}};
  const rejected=await f.request('/mentor-ideas','POST',crop,'tomato1');
  expect(rejected.status).toBe(400);
  expect(await rejected.json()).toMatchObject({code:'mentor_scope_review',concern:'unclear',error:expect.stringContaining('does not make clear')});
  const stillUnclear=await f.request('/mentor-ideas','POST',{...crop,proposal:{...crop.proposal,description:'Study an unspecified tomato crop problem.'}},'tomato2');
  expect(stillUnclear.status).toBe(400);
  expect((await f.service.repo.first('SELECT count(*) n FROM dataset_projects'))?.n).toBe(0);
  expect(f.JOBS.send).not.toHaveBeenCalled();
  const description='Use existing public tomato leaf photos for visual diagnosis of crop disease symptoms; compare accuracy across cameras. No biological experiments.';
  const clarified=await f.request('/mentor-ideas','POST',{...crop,proposal:{...crop.proposal,description}},'tomato3');
  expect(clarified.status).toBe(202);
  const {datasetId}=await clarified.json() as any;
  expect(await f.service.repo.dataset(datasetId)).toMatchObject({mentor_idea:description,subject_area:'Agriculture & food security'});
  expect(model).toHaveBeenCalledTimes(3);
 });
 it('keeps direct concerns blocked, and does not treat a missing screening decision as approval',async()=>{
  const f=fixture();
  const run=vi.fn().mockResolvedValue({response:{eligible:false,reason:'biosecurity'}});f.env.AI={run} as any;
  const rejected=await f.request('/mentor-ideas','POST',idea,'scope-a');
  expect(rejected.status).toBe(400);
  expect(await rejected.json()).toMatchObject({code:'mentor_scope_review',concern:'biosecurity',error:expect.stringContaining('harmful biological capability')});
  const retried=await f.request('/mentor-ideas','POST',{...idea,proposal:{...idea.proposal,description:idea.proposal.description+' This is for class.'}},'scope-b');
  expect(retried.status).toBe(400);
  run.mockResolvedValueOnce({response:{eligible:true,reason:'biosecurity'}});
  expect((await f.request('/mentor-ideas','POST',idea,'scope-c')).status).toBe(503);
  expect((await f.service.repo.first('SELECT count(*) n FROM dataset_projects'))?.n).toBe(0);
  expect(f.JOBS.send).not.toHaveBeenCalled();
 });
 it('rejects incomplete, oversized, unsafe and nonpublic requests before enqueue',async()=>{
  const f=fixture();const model=vi.fn(async()=>({response:{eligible:true}}));f.env.AI={run:model} as any;
  for(const input of [{...idea,proposal:{proposer:'',description:idea.proposal.description}},{...idea,proposal:{...idea.proposal,description:'x'.repeat(3001)}},
    {...idea,proposal:{...idea.proposal,description:'Test missile guidance from these images.'}}, {...idea,url:'https://user:secret@example.com/data.zip'},{...idea,owner:'other@example.com'}]){
   expect((await f.request('/mentor-ideas','POST',input)).status).toBe(400);
  }
  expect(model).not.toHaveBeenCalled();expect(f.JOBS.send).not.toHaveBeenCalled();
  const serviceUser=fixture('service');
  expect((await serviceUser.request('/mentor-ideas','POST',idea)).status).toBe(403);
  expect(serviceUser.JOBS.send).not.toHaveBeenCalled();
 });
});

it('retries an old contradictory-image fetch in place without changing provenance or limits',async()=>{
 const f=fixture();
 await f.project('repair-study');
 await f.service.repo.run("UPDATE dataset_projects SET idea_proposer='Mentor',mentor_idea='Original research idea',created_by='mentor@example.com' WHERE id='repair-study'");
 await f.service.queue('repair-study','fetch','mentor@example.com','old-conflict');
 const before=await f.service.repo.first("SELECT input_spec FROM feasibility_runs WHERE id='old-conflict'");
 await updateRun(f.env,'old-conflict','failed','Identical decoded image occurs under conflicting category labels');
 const bad=await f.request('/failed-imports/old-conflict/retry','POST',{fetchLimits:{maxSeconds:3600}});
 expect(bad.status).toBe(400);
 const repaired=await f.request('/failed-imports/old-conflict/retry','POST',{},'clean');
 expect(repaired.status).toBe(202);
 const next=(await repaired.json() as {runId:string}).runId;
 const run=await f.service.repo.first('SELECT * FROM feasibility_runs WHERE id=?',next);
 expect(run).toMatchObject({parent_run_id:'old-conflict',execution_mode:'dedicated',project_id:'repair-study',status:'queued'});
 expect(JSON.parse(run!.input_spec)).toEqual(JSON.parse(before!.input_spec));
 expect(await f.service.repo.dataset('repair-study')).toMatchObject({idea_proposer:'Mentor',mentor_idea:'Original research idea',created_by:'mentor@example.com'});
 expect((await f.request('/failed-imports/old-conflict/retry','POST',{},'another')).status).toBe(409);
});


it('dispatches a bounded measured mentor comparison and never reruns the baseline for unsupported requests',async()=>{
 const f=fixture();
 f.env.AI={run:vi.fn(async()=>({response:{eligible:true}}))} as any;
 await f.project('solar-edge');
 await f.service.repo.run("UPDATE dataset_projects SET idea_proposer='Amit',mentor_idea='Assess image classification feasibility.' WHERE id='solar-edge'");
 await f.service.queue('solar-edge','fetch','alice@example.com','solar-edge-fetch');
 f.objects.set('runs/solar-edge-fetch/dataset.zip','PKxx');
 await updateRun(f.env,'solar-edge-fetch','completed',null,{kind:'fetch'});
 await f.service.followups();
 const previous='analysis-solar-edge-fetch';
 await updateRun(f.env,previous,'completed',null,{holdoutMetrics:{accuracy:.77}});
 await f.service.repo.run("INSERT INTO workshop_publication_reviews(project_id,run_id,status,requested_by,updated_at) VALUES('solar-edge',?,'needs_review','mentor-idea','now')",previous);
 const path='/datasets/solar-edge/mentor-feedback';
 expect((await f.request(path,'POST',{runId:previous,action:'revisit',comment:'Try training an unimplemented custom architecture for this dataset.'},'unknown')).status).toBe(400);
 expect((await f.service.repo.dataset('solar-edge'))?.current_run_id).toBe(previous);
 const body={runId:previous,action:'revisit',comment:'Try a low power angle as well as grayscale.'};
 const response=await f.request(path,'POST',body,'power');
 expect(response.status).toBe(202);
 const result=await response.json() as any;
 expect(result).toMatchObject({plan:'experiment',experiments:['compact-image','grayscale-image']});
 const job=await f.service.repo.first('SELECT * FROM feasibility_runs WHERE id=?',result.runId);
 expect(JSON.parse(job!.config)).toMatchObject({mentorExperiments:['compact-image','grayscale-image'],maxRunSeconds:1800});
 expect(JSON.parse(job!.input_spec)).toMatchObject({datasetKey:'runs/solar-edge-fetch/dataset.zip'});
 expect(await (await f.request(path,'POST',body,'power')).json()).toEqual(result);
 expect((await f.service.repo.all('SELECT * FROM mentor_idea_revisions WHERE project_id=?','solar-edge')).length).toBe(1);
});
