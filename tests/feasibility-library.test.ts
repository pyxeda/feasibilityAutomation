import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import {Hono} from 'hono';
import {describe,expect,it} from 'vitest';
import {addThreeMonths,submissionTiming} from '../src/shared/feasibility-library';
import {sendPendingStudyEmails} from '../src/worker/services/study-email';
import {feasibilityLibrary} from '../src/worker/routes/feasibility-library';
import type {Env,AppBindings} from '../src/worker/types';
const base={projectCode:'ESP32-2026-01',title:'Low-power edge study',modality:'Hardware / edge',domain:'Embedded ML',
 reportUrl:'https://docs.google.com/document/d/1FakeDocExample0000/edit?usp=sharing',
 datasetUrl:'https://drive.google.com/drive/folders/example-dataset',summary:'Completed study with a reproducible dataset.',
 notify:['Mentor@example.test','mentor@example.test','ops@example.test']};
function scenario(email?:Env['STUDY_EMAIL'],executionCtx?:ExecutionContext){
 const sqlite=new DatabaseSync(':memory:');
 for(const file of readdirSync('migrations').filter(x=>x.endsWith('.sql')).sort())sqlite.exec(readFileSync('migrations/'+file,'utf8'));
 sqlite.exec("INSERT INTO app_users(email,display_name,last_seen) VALUES ('mentor@example.test','Mentor','2026-12-10'),('ops@example.test','Ops','2026-12-10')");
 const prepare=(sql:string)=>{
  let bindings:(string|number|null)[]=[];
  const statement=sqlite.prepare(sql);
  const runSync=()=>/^SELECT /i.test(sql)?({meta:{changes:0},results:statement.all(...bindings)}):({meta:{changes:Number(statement.run(...bindings).changes)},results:[]});
  return {bind(...args:typeof bindings){bindings=args;return this;},async first(){return statement.get(...bindings)??null;},async all(){return {results:statement.all(...bindings)};},run:async()=>runSync(),runSync};
 };
 const DB={prepare,async batch(statements:ReturnType<typeof prepare>[]){
  sqlite.exec('BEGIN');try{const result=statements.map(s=>s.runSync());sqlite.exec('COMMIT');return result;}catch(e){sqlite.exec('ROLLBACK');throw e;}
 }};
 const app=new Hono<AppBindings>();
 app.use('*',async(c,next)=>{const email=c.req.header('X-Test-Actor');if(email)c.set('identity',{email,subject:email,displayName:email,kind:email.startsWith('service:')?'service':'user'});await next();});
 app.onError((_e,c)=>c.json({error:'Invalid request'},400));
 app.route('/api/completed-feasibilities',feasibilityLibrary);
 const env={DB,STUDY_EMAIL:email,STUDY_EMAIL_FROM:'feasibility@schovia.work'} as unknown as Env;
 return {sqlite,env,send:(path='',method='GET',value?:unknown,email:string|null='ops@example.test')=>app.request('/api/completed-feasibilities'+path,{
  method,headers:{'Content-Type':'application/json',...(email?{'X-Test-Actor':email}:{})},body:value===undefined?undefined:JSON.stringify(value),
 },env,executionCtx)};
}
describe('Completed Feasibilities',()=>{
 it('requires a staff identity and refuses service credentials',async()=>{
  const {send}=scenario();
  expect((await send('','GET',undefined,null)).status).toBe(403);
  expect((await send('/notices','GET',undefined,'service:internal')).status).toBe(403);
  expect((await send('','POST',base,'service:internal')).status).toBe(403);
 });
 it('creates an available study once, filters it, and scopes notifications to the named recipient',async()=>{
  const {send,sqlite}=scenario();
  const response=await send('','POST',base);expect(response.status).toBe(201);
  const p=await response.json() as {id:string;notified:number};expect(p.notified).toBe(1);
  expect((await send('','POST',{...base,projectCode:base.projectCode.toLowerCase()})).status).toBe(409);
  expect(sqlite.prepare('SELECT count(*) AS n FROM feasibility_library_notices').get()).toMatchObject({n:1});
  const row=await (await send('?q=edge&domain=embedded&status=available&modality=Hardware%20%2F%20edge')).json();
  expect(row).toMatchObject({items:[{id:p.id,student_name:null,report_url:'https://docs.google.com/document/d/1FakeDocExample0000/edit'}],hasNext:false});
  expect(await (await send('?status=assigned')).json()).toMatchObject({items:[]});
  expect(await (await send('/notices')).json()).toEqual({items:[]});
  expect(await (await send('/notices','GET',undefined,'mentor@example.test')).json()).toMatchObject({items:[{project_id:p.id,read_at:null}]});
  expect((await send('/notices/'+p.id+'/read','POST')).status).toBe(404);
  expect((await send('/notices/'+p.id+'/read','POST',undefined,'MENTOR@example.test')).status).toBe(200);
  const notices=await (await send('/notices','GET',undefined,'mentor@example.test')).json();
  expect(notices).toMatchObject({items:[{project_id:p.id,read_at:expect.any(String)}]});
 });
 it('rejects invalid or credential-bearing URLs and unknown recipients without saving a project',async()=>{
  const {send,sqlite}=scenario();
  for(const data of [{reportUrl:'https://docs.google.com.evil.example/document/d/123456789ABC'},
   {datasetUrl:'https://user:pass@example.test/data'},{datasetUrl:'javascript:alert(1)'},
   {datasetUrl:'http://example.test/file'},{datasetUrl:'https://example.test/?X-Amz-Signature=test'},
   {notify:['unregistered@example.test']},{projectCode:'bad/id'}, {modality:'invalid'}])
   expect((await send('','POST',{...base,...data})).status).toBe(400);
  expect(sqlite.prepare('SELECT count(*) AS n FROM completed_feasibilities').get()).toMatchObject({n:0});
 });
 it('makes simultaneous claims mutually exclusive and refuses out-of-date releases',async()=>{
  const {send}=scenario();
  const p=await (await send('','POST',base)).json() as {id:string};
  const path='/'+p.id+'/assignment';
  const doAssign=(studentName:string|null,revision:number)=>send(path,'PATCH',{studentName,revision});
  const claimed=await Promise.all([doAssign('Student One',0),doAssign('Student Two',0)]);
  expect(claimed.map(r=>r.status).sort()).toEqual([200,409]);
  expect((await doAssign('Other student',1)).status).toBe(409);
  expect((await doAssign(null,0)).status).toBe(409);
  expect((await doAssign(null,1)).status).toBe(200);
  expect((await doAssign('Other student',2)).status).toBe(200);
  expect(await (await send('?status=assigned')).json()).toMatchObject({items:[{student_name:'Other student',revision:3}]});
 });
 it('retains unsuccessful reports but excludes and blocks new assignments',async()=>{
  const {send}=scenario();
  const p=await (await send('','POST',{...base,notify:[],outcome:'unsuccessful'})).json() as {id:string};
  expect(await (await send('?status=available')).json()).toMatchObject({items:[]});
  expect(await (await send('?q=edge&outcome=unsuccessful')).json()).toMatchObject({items:[{id:p.id,outcome:'unsuccessful',report_url:expect.any(String)}]});
  expect((await send('/'+p.id+'/assignment','PATCH',{studentName:'Student One',revision:0})).status).toBe(409);
  expect(await (await send('/notices')).json()).toEqual({items:[]});
 });
 it('records the performer and TIE at entry and updates without changing other fields',async()=>{
  const {send}=scenario();
  expect((await send('','POST',{...base,tieMonths:0})).status).toBe(400);
  const {id}=await (await send('','POST',{...base,performedBy:' Research Lead ',tieMonths:6})).json() as {id:string};
  const path='/'+id+'/details';
  expect(await (await send()).json()).toMatchObject({items:[{performed_by:'Research Lead',tie_months:6,revision:0}]});
  expect((await send(path,'PATCH',{revision:0,performedBy:'Another Researcher',tieMonths:2.5},null)).status).toBe(403);
  const patch=()=>send(path,'PATCH',{revision:0,performedBy:'Another Researcher',tieMonths:2.5});
  expect((await Promise.all([patch(),patch()])).map(r=>r.status).sort()).toEqual([200,409]);
  expect(await (await send()).json()).toMatchObject({items:[{performed_by:'Another Researcher',tie_months:2.5,revision:1,student_name:null,outcome:'not_assessed'}]});
 });
 it('preserves pre-migration modalities and lets staff update mixed modalities and clear complexity',async()=>{
  const {send,sqlite}=scenario();
  const {id}=await (await send('','POST',base)).json() as {id:string};
  sqlite.prepare('UPDATE completed_feasibilities SET modalities_json=NULL WHERE id=?').run(id);
  expect(await (await send('?modality=Hardware%20%2F%20edge')).json()).toMatchObject({items:[{id,modalities:['Hardware / edge'],complexity:null}]});
  for(const bad of [{modalities:[]},{modalities:['Invalid']},{complexity:'Extreme'}]){
   expect((await send('/'+id+'/details','PATCH',{revision:0,...bad})).status).toBe(400);
  }
  const details={revision:0,modalities:['Audio','Image','Audio'],complexity:'High'};
  expect((await send('/'+id+'/details','PATCH',details)).status).toBe(200);
  expect((await send('/'+id+'/details','PATCH',details)).status).toBe(409);
  for(const modality of ['Audio','Image','Multimodal']){
   expect(await (await send('?complexity=High&modality='+modality)).json()).toMatchObject({
    items:[{id,modalities:['Audio','Image'],complexity:'High'}],totals:{successful:0,unsuccessful:0,not_assessed:1},
   });
  }
  expect(await (await send('?modality=Text')).json()).toMatchObject({items:[]});
  expect((await send('/'+id+'/details','PATCH',{revision:1,complexity:null})).status).toBe(200);
  expect(await (await send()).json()).toMatchObject({items:[{id,modalities:['Audio','Image'],complexity:null}]});
 });
 it('counts each listed project once across pages, honoring active filters',async()=>{
  const {send}=scenario();
  for(let i=0;i<29;i++){
   const result=await send('','POST',{...base,modality:undefined,modalities:['Image','Text'],notify:[],projectCode:'MIX-'+i,
    outcome:i<25?'successful':i<28?'unsuccessful':'not_assessed',complexity:i<28?'Medium':'Low'});
   expect(result.status).toBe(201);
  }
  const first=await (await send('?modality=Image&page=1')).json() as {items:unknown[];totals:unknown;hasNext:boolean};
  expect(first.items).toHaveLength(25);expect(first.hasNext).toBe(true);
  expect(first.totals).toEqual({successful:25,unsuccessful:3,not_assessed:1});
  expect(await (await send('?modality=Image&page=2')).json()).toMatchObject({totals:first.totals,hasNext:false});
  expect(await (await send('?complexity=Medium&outcome=unsuccessful')).json()).toMatchObject({totals:{successful:0,unsuccessful:3,not_assessed:0}});
  expect(await (await send('?modality=Audio')).json()).toMatchObject({items:[],totals:{successful:0,unsuccessful:0,not_assessed:0}});
 });
 it('queues one private email for a same-organization group without an account and does not duplicate sends',async()=>{
  const deliveries:unknown[]=[];
  const {send,env,sqlite}=scenario({send:async m=>{deliveries.push(m);return {messageId:'accepted'};}});
  const data={...base,outcome:'successful',emailNotify:['Research-Team@pyxeda.ai','research-team@pyxeda.ai']};
  expect((await send('','POST',{...base,emailNotify:['test@pyxeda.ai.evil.test']})).status).toBe(400);
  expect((await send('','POST',data,'service:internal')).status).toBe(403);
  const res=await send('','POST',data);expect(res.status).toBe(201);
  expect(await res.json()).toMatchObject({notified:1,emailQueued:1});
  expect((await send('','POST',data)).status).toBe(409);
  expect(deliveries).toHaveLength(0);
  expect(sqlite.prepare("SELECT count(*) n FROM app_users WHERE email='research-team@pyxeda.ai'").get()).toMatchObject({n:0});
  const now=new Date('2099-01-01T00:00:00Z');
  await Promise.all([sendPendingStudyEmails(env,now),sendPendingStudyEmails(env,now)]);
  expect(deliveries).toHaveLength(1);
  expect(deliveries[0]).toMatchObject({to:'research-team@pyxeda.ai',from:'feasibility@schovia.work',text:expect.stringContaining('https://feasibility.schovia.work/#completed')});
  for(const forbidden of [base.title,base.reportUrl,base.datasetUrl,base.projectCode,'Feasibility outcome:'])expect(JSON.stringify(deliveries)).not.toContain(forbidden);
  expect(await (await send()).json()).toMatchObject({items:[{email_total:1,email_accepted:1,email_issue:0}]});
  expect(await (await send('','GET',undefined,'mentor@example.test')).json()).toMatchObject({items:[{email_total:0,email_accepted:0,email_issue:0}]});
 });
 it('keeps email optional, retries explicit rate limiting, and never auto-retries an unclear send',async()=>{
  const unavailable=scenario();
  expect((await unavailable.send('','POST',{...base,emailNotify:['team@pyxeda.ai']})).status).toBe(503);
  expect((await unavailable.send('','POST',base)).status).toBe(201);
  const calls:string[]=[];
  const {send,env,sqlite}=scenario({send:async ({to})=>{
   calls.push(to);
   if(to==='limit@pyxeda.ai'&&calls.filter(t=>t===to).length===1)throw Object.assign(new Error(),{code:'E_RATE_LIMIT_EXCEEDED'});
   if(to==='uncertain@pyxeda.ai')throw new Error('timeout');
   return {messageId:'accepted'};
  }});
  expect((await send('','POST',{...base,emailNotify:['limit@pyxeda.ai','uncertain@pyxeda.ai','orphan@pyxeda.ai']})).status).toBe(201);
  sqlite.exec("UPDATE feasibility_email_outbox SET state='sending' WHERE recipient='orphan@pyxeda.ai'");
  await sendPendingStudyEmails(env,new Date('2099-01-01T00:00:00Z'));
  await sendPendingStudyEmails(env,new Date('2099-01-01T00:01:00Z'));
  expect(calls).toEqual(['limit@pyxeda.ai','uncertain@pyxeda.ai']);
  await sendPendingStudyEmails(env,new Date('2099-01-01T00:02:00Z'));
  expect(calls).toEqual(['limit@pyxeda.ai','uncertain@pyxeda.ai','limit@pyxeda.ai']);
  expect(await (await send()).json()).toMatchObject({items:[{email_total:3,email_accepted:1,email_issue:2}]});
 });
 it('validates outcomes, keeps existing assignments, and makes edits revision-safe',async()=>{
  const {send}=scenario();
  expect((await send('','POST',{...base,outcome:'invalid'})).status).toBe(400);
  const p=await (await send('','POST',{...base,notify:[]})).json() as {id:string};
  expect(await (await send('?outcome=not_assessed')).json()).toMatchObject({items:[{id:p.id}]});
  const patch=(outcome:string,revision:number,actor?:string|null)=>send('/'+p.id+'/outcome','PATCH',{outcome,revision},actor);
  expect((await patch('unsuccessful',0,null)).status).toBe(403);
  expect((await patch('unsuccessful',0,'service:internal')).status).toBe(403);
  expect((await patch('invalid',0)).status).toBe(400);
  expect((await send('/missing/outcome','PATCH',{outcome:'successful',revision:0})).status).toBe(404);
  expect((await send('/'+p.id+'/assignment','PATCH',{studentName:'Existing Student',revision:0})).status).toBe(200);
  expect((await patch('unsuccessful',0)).status).toBe(409);
  const updates=await Promise.all([patch('unsuccessful',1),patch('unsuccessful',1)]);
  expect(updates.map(r=>r.status).sort()).toEqual([200,409]);
  expect(await (await send('?status=assigned&outcome=unsuccessful')).json()).toMatchObject({items:[{id:p.id,student_name:'Existing Student',revision:2}]});
  expect((await send('/'+p.id+'/assignment','PATCH',{studentName:null,revision:2})).status).toBe(200);
  expect((await patch('successful',3)).status).toBe(200);
  expect(await (await send('?status=available&outcome=successful')).json()).toMatchObject({items:[{id:p.id,student_name:null,revision:4}]});
 });
 it('migrates existing studies without inferring an outcome or clearing their assignments',()=>{
  const db=new DatabaseSync(':memory:');
  try{
   db.exec(readFileSync('migrations/0023_completed_feasibilities.sql','utf8'));
   db.exec("INSERT INTO completed_feasibilities (id,project_code,title,modality,domain,report_url,dataset_url,summary,owner,created_at,updated_at,student_name,assigned_by,assigned_at,revision) VALUES ('old','OLD','Old','Image','X','https://example.test','https://example.test','','staff','2026','2026','Student','staff','2026',3)");
   db.exec(readFileSync('migrations/0024_completed_feasibility_outcomes.sql','utf8'));
   expect(db.prepare("SELECT outcome,student_name,revision FROM completed_feasibilities WHERE id='old'").get()).toMatchObject({outcome:'not_assessed',student_name:'Student',revision:3});
   expect(()=>db.exec("UPDATE completed_feasibilities SET outcome='other'")).toThrow();
   db.exec("UPDATE completed_feasibilities SET outcome='successful' WHERE id='old'");
   db.exec(readFileSync('migrations/0025_completed_feasibility_planning.sql','utf8'));
   expect(db.prepare("SELECT outcome,student_name,revision,planning_json FROM completed_feasibilities WHERE id='old'").get()).toMatchObject({outcome:'successful',student_name:'Student',revision:3,planning_json:null});
   expect(()=>db.exec("UPDATE completed_feasibilities SET planning_json='[]'")).toThrow();
  }finally{db.close();}
 });
 it('paginates and treats SQL wildcards as literal search text',async()=>{
  const {send}=scenario();
  for(let n=0;n<26;n++)expect((await send('','POST',{...base,projectCode:'LIB-'+n,notify:[]})).status).toBe(201);
  const one=await (await send()).json() as {items:unknown[];hasNext:boolean};
  const two=await (await send('?page=2')).json() as {items:unknown[];hasNext:boolean};
  expect(one.items).toHaveLength(25);expect(one.hasNext).toBe(true);
  expect(two.items).toHaveLength(1);expect(two.hasNext).toBe(false);
  expect(await (await send('?q=%25')).json()).toMatchObject({items:[]});
 });
});

const plan={
 noveltyBasis:'public_basic_ml',referenceDate:'2026-01-31',reviewDate:'2026-04-30',reason:'',estimatedFinish:'2026-04-15',
 conferences:[
  {name:'Venue One',track:'Main papers',url:'https://example.test/cfp',deadline:'2026-04-01',timezone:'AoE',verifiedOn:'2026-01-01'},
  {name:'Venue Two',track:'Short papers',url:'https://example.test/short',deadline:null,timezone:null,verifiedOn:null},
 ],
};
describe('Successful project planning',()=>{
 it('defaults to three calendar months and distinguishes late, same-day, unverified and early dates',()=>{
  expect(addThreeMonths('2026-01-31')).toBe('2026-04-30');
  expect(addThreeMonths('2027-11-30')).toBe('2028-02-29');
  expect(addThreeMonths('2026-02-30')).toBe('');
  expect(submissionTiming(plan.estimatedFinish,plan.conferences[0])).toContain('after');
  expect(submissionTiming('2026-04-01',plan.conferences[0])).toContain('Same day');
  expect(submissionTiming('2026-03-31',plan.conferences[0])).toContain('before');
  expect(submissionTiming('2026-03-31',{...plan.conferences[0],verifiedOn:null})).toContain('not verified');
 });
 it('persists multiple conferences without changing outcome or an assignment; retains data when hidden',async()=>{
  const {send,sqlite}=scenario();
  const {id}=await (await send('','POST',{...base,notify:[],outcome:'successful'})).json() as {id:string};
  const path='/'+id+'/plan';
  expect(await (await send(path)).json()).toEqual({plan:null,revision:0});
  expect((await send('/'+id+'/assignment','PATCH',{studentName:'Existing Student',revision:0})).status).toBe(200);
  expect((await send(path,'PATCH',{plan,revision:0})).status).toBe(409);
  const attempts=await Promise.all([send(path,'PATCH',{plan,revision:1}),send(path,'PATCH',{plan,revision:1})]);
  expect(attempts.map(r=>r.status).sort()).toEqual([200,409]);
  expect(await (await send(path)).json()).toEqual({plan,revision:2});
  expect(sqlite.prepare('SELECT outcome,student_name FROM completed_feasibilities').get()).toMatchObject({outcome:'successful',student_name:'Existing Student'});
  expect((await send('/'+id+'/outcome','PATCH',{outcome:'unsuccessful',revision:2})).status).toBe(200);
  expect((await send(path)).status).toBe(409);
  expect((await send(path,'PATCH',{plan,revision:3})).status).toBe(409);
  expect((await send('/'+id+'/outcome','PATCH',{outcome:'successful',revision:3})).status).toBe(200);
  expect(await (await send(path)).json()).toEqual({plan,revision:4});
 });
 it('rejects anonymous/service, invalid dates, unreasoned changes, duplicates, and unsafe links',async()=>{
  const {send}=scenario();
  const {id}=await (await send('','POST',{...base,notify:[],outcome:'successful'})).json() as {id:string};
  const path='/'+id+'/plan', c=plan.conferences[0];
  expect((await send(path,'GET',undefined,null)).status).toBe(403);
  expect((await send(path,'PATCH',{plan,revision:0},'service:internal')).status).toBe(403);
  expect((await send('/missing/plan','PATCH',{plan,revision:0})).status).toBe(404);
  for(const changes of [
   {reviewDate:'2026-04-29'}, {referenceDate:null}, {estimatedFinish:'2026-02-30'},
   {conferences:[c,c]}, {conferences:[{...c,timezone:'Mars/Olympus'}]},
   {conferences:[{...c,url:'https://example.test/?X-Amz-Signature=secret'}]},
   {conferences:[{...c,url:'javascript:alert(1)'}]}, {conferences:[{...c,verifiedOn:'9999-01-01'}]},
  ])expect((await send(path,'PATCH',{plan:{...plan,...changes},revision:0})).status).toBe(400);
  expect(await (await send(path)).json()).toEqual({plan:null,revision:0});
 });
});

describe('Permanent project registry and searchable study records',()=>{
 it('allocates IDs atomically, permits repeated reservations, and claims a reserved ID only once',async()=>{
  const {send,sqlite}=scenario();
  expect((await send('/project-ids','POST',{count:0})).status).toBe(400);
  expect((await send('/project-ids','POST',{count:1},null)).status).toBe(403);
  const [a,b]=await Promise.all([send('/project-ids','POST',{count:2}),send('/project-ids','POST',{count:2})]);
  const first=await a.json() as {codes:string[]},second=await b.json() as {codes:string[]};
  expect(new Set([...first.codes,...second.codes]).size).toBe(4);
  const code=first.codes[0];
  const claim=()=>send('','POST',{...base,projectCode:code,notify:[]});
  expect((await Promise.all([claim(),claim()])).map(r=>r.status).sort()).toEqual([201,409]);
  expect((await send('','POST',{...base,projectCode:'PRJ-999999999',notify:[]})).status).toBe(409);
  const auto=await send('','POST',{...base,projectCode:undefined,notify:[]});
  expect(auto.status).toBe(201);expect(await auto.json()).toMatchObject({projectCode:expect.stringMatching(/^PRJ-\d+$/)});
  expect(await (await send('/project-ids')).json()).toMatchObject({items:expect.arrayContaining([{code,created_at:expect.any(String),linked:1}])});
  expect(()=>sqlite.prepare('DELETE FROM feasibility_project_ids WHERE code=?').run(code)).toThrow();
  sqlite.prepare('DELETE FROM completed_feasibilities WHERE project_code=?').run(code);
  expect((await claim()).status).toBe(409);
 });
 it('automatically links native reports that meet their own threshold, without publishing to the team library',async()=>{
  const {send,sqlite}=scenario();
  const begin=sqlite.prepare("INSERT INTO feasibility_runs(id,owner,name,status,config,created_at,updated_at,input_spec) VALUES (?,'ops@example.test','Synthetic','running','{}','now','now',?)");
  const finish=sqlite.prepare("UPDATE feasibility_runs SET result=?,status='completed' WHERE id=?");
  for(const id of ['good','poor','invalid'])begin.run(id,'{"qualityThreshold":0.72}');
  finish.run('{"holdoutMetrics":{"accuracy":0.72}}','good');
  finish.run('{"holdoutMetrics":{"accuracy":0.71}}','poor');
  finish.run('{"holdoutMetrics":{"accuracy":"0.95"}}','invalid');
  finish.run('{"holdoutMetrics":{"accuracy":0.89}}','good');
  expect(sqlite.prepare('SELECT code,run_id FROM feasibility_project_ids').all()).toEqual([{code:expect.stringMatching(/^PRJ-/),run_id:'good'}]);
  expect(await (await send()).json()).toMatchObject({items:[]});
  const listing=await (await send('/native-reports?q=synthetic+image')).json() as {items:{code:string}[]};
  expect(listing.items).toHaveLength(1);
  expect(await (await send('/native-reports','GET',undefined,'mentor@example.test')).json()).toMatchObject({items:[]});
  expect(await (await send('/native-reports?tieMax=4')).json()).toMatchObject({items:[]});
  const input={...base,projectCode:listing.items[0].code,reportUrl:undefined,notify:[],outcome:'successful'};
  expect((await send('','POST',input,'mentor@example.test')).status).toBe(409);
  const linked=await send('','POST',input);
  expect(linked.status).toBe(201);
  expect(await (await send()).json()).toMatchObject({items:[{project_code:input.projectCode,report_url:'/api/feasibility/runs/good/deliverables/feasibility-report.pdf'}]});
  expect(await (await send('/native-reports')).json()).toMatchObject({items:[]});
 });
 it('downloads an uploaded report only to staff and combines search terms, TIE, deadlines and availability',async()=>{
  const {send}=scenario();
  const created=await send('','POST',{...base,projectCode:'0006',reportUrl:undefined,uploadedReport:{filename:'report.md',content:'Aquifer telemetry and conductivity.'},
   resources:[{label:'Field notebook',url:'https://example.test/notebook'}],tieMonths:6,outcome:'successful',notify:[]});
  expect(created.status).toBe(201);const {id}=await created.json() as {id:string};
  expect((await send('/'+id+'/report','GET',undefined,null)).status).toBe(403);
  const file=await send('/'+id+'/report');expect(file.headers.get('Content-Disposition')).toBe('attachment; filename="report.md"');
  expect(await file.text()).toBe('Aquifer telemetry and conductivity.');
  expect((await send('/'+id+'/plan','PATCH',{plan,revision:0})).status).toBe(200);
  expect(await (await send('?q=conductivity%20aquifer&status=available&tieMin=5&tieMax=6&conferenceFrom=2026-03-01&conferenceTo=2026-04-01')).json())
   .toMatchObject({items:[{project_code:'0006',resource_links:expect.stringContaining('Field notebook')}]});
  expect(await (await send('?q=aquifer&tieMax=5')).json()).toMatchObject({items:[]});
  expect(await (await send('?q=aquifer&conferenceFrom=2026-04-02')).json()).toMatchObject({items:[]});
  expect((await send('?tieMin=7&tieMax=6')).status).toBe(400);
  expect((await send('?conferenceFrom=2026-04-02&conferenceTo=2026-04-01')).status).toBe(400);
 });
 it('saves immutable attributed comments only with a successful record update',async()=>{
  const {send}=scenario();
  const {id}=await (await send('','POST',{...base,notify:[],comment:'Initial context'})).json() as {id:string};
  const path='/'+id;
  const patch=(comment:string)=>send(path+'/details','PATCH',{revision:0,performedBy:'Analyst',tieMonths:1,comment});
  expect((await Promise.all([patch('First change'),patch('Stale change')])).map(r=>r.status)).toEqual([200,409]);
  expect(await (await send(path+'/comments')).json()).toMatchObject({items:[{author:'ops@example.test',body:'First change'},{body:'Initial context'}],hasNext:false});
  expect(await (await send()).json()).toMatchObject({items:[{comment_count:2}]});
  expect((await send(path+'/outcome','PATCH',{outcome:'successful',revision:1,comment:'Qualified'})).status).toBe(200);
  expect((await send(path+'/plan','PATCH',{plan,revision:2,comment:'Deadline captured'})).status).toBe(200);
  expect((await send(path+'/assignment','PATCH',{studentName:'Synthetic student',revision:3,comment:'Assigned after review'})).status).toBe(200);
  expect(await (await send()).json()).toMatchObject({items:[{comment_count:5}]});
 });
 it.each([['successful','Successful'],['unsuccessful','Unsuccessful'],['not_assessed','Not assessed']])('queues the precise approved details and %s outcome, substituting only the generated ID',async(outcome,label)=>{
  const deliveries:unknown[]=[];
  const {send,env,sqlite}=scenario({send:async m=>{deliveries.push(m);return {messageId:'ok'};}});
  const data={...base,outcome,projectCode:undefined,performedBy:'Sam Reviewer',comment:'Ready for second review',notify:[],emailNotify:['research@pyxeda.ai'],emailMode:'details'};
  const preview=['Project ID: (assigned on save)','Project title: '+base.title,'Feasibility outcome: '+label,'Domain: '+base.domain,'Feasibility performed by: Sam Reviewer','Summary: '+base.summary,'Comment: Ready for second review','','View the study using your staff sign-in: https://feasibility.schovia.work/#completed','This email does not grant access to the app or linked files.'].join('\n');
  expect((await send('','POST',data)).status).toBe(400);
  expect((await send('','POST',{...data,emailPreview:preview,comment:'Changed'})).status).toBe(400);
  expect((await send('','POST',{...data,emailPreview:preview,outcome:outcome==='successful'?'unsuccessful':'successful'})).status).toBe(400);
  expect((await send('','POST',{...data,emailPreview:preview.replace('Feasibility outcome: '+label+'\n','')})).status).toBe(400);
  const created=await send('','POST',{...data,emailPreview:preview});expect(created.status).toBe(201);
  const {projectCode}=await created.json() as {projectCode:string};
  await sendPendingStudyEmails(env,new Date('2099-01-01T00:00:00Z'));
  expect(deliveries).toEqual([expect.objectContaining({to:'research@pyxeda.ai',text:preview.replace('(assigned on save)',projectCode)})]);
  expect(sqlite.prepare('SELECT state FROM feasibility_email_outbox').get()).toMatchObject({state:'accepted'});
 });
});


 it('saves pasted source links and key-field names while queuing only a sign-in notice',async()=>{
  const deliveries:any[]=[];
  const {send,env,sqlite}=scenario({send:async m=>{deliveries.push(m);return {messageId:'ok'};}});
  const data={...base,notify:[],emailNotify:['research@pyxeda.ai'],emailMode:'details',projectCode:undefined,summary:'Primary key: study_id. Schema source: https://example.test/schema',comment:'Contact reviewer@example.test.'};
  const result=await send('','POST',data);
  expect(result.status).toBe(201);
  const body=await result.json() as {id:string;detailsReplacedWithLink:boolean};
  expect(body.detailsReplacedWithLink).toBe(true);
  expect(sqlite.prepare('SELECT summary FROM completed_feasibilities WHERE id=?').get(body.id)).toMatchObject({summary:data.summary});
  expect(sqlite.prepare('SELECT approved_text FROM feasibility_email_outbox WHERE project_id=?').get(body.id)).toMatchObject({approved_text:null});
  await sendPendingStudyEmails(env,new Date('2099-01-01T00:00:00Z'));
  expect(deliveries[0].text).toContain('existing staff sign-in');
  expect(deliveries[0].text).not.toMatch(/study_id|reviewer@example|example.test\/schema/);
  expect((await send('','POST',{...data,datasetUrl:'https://example.test/?access_token=private'})).status).toBe(400);
 });

describe('TIE and publication',()=>{
 it('stores new submission timestamps, leaves legacy dates unknown, and caps new estimates',async()=>{
  const {send,sqlite}=scenario();
  expect((await send('','POST',{...base,tieMonths:13})).status).toBe(400);
  expect((await send('','POST',{...base,tieBasis:'public_ml'})).status).toBe(400);
  const row=await (await send('','POST',{...base,tieBasis:'public_ml',tieEvidence:'ML was run on a single public dataset.'})).json() as {id:string};
  const path='/'+row.id+'/publication';
  expect(await (await send(path)).json()).toMatchObject({submittedAt:expect.any(String),submissionDate:new Date().toISOString().slice(0,10),calculatedExpiry:expect.any(String)});
  sqlite.prepare('DELETE FROM feasibility_publication WHERE project_id=?').run(row.id);
  sqlite.prepare('UPDATE completed_feasibilities SET submitted_at=NULL,tie_months=18 WHERE id=?').run(row.id);
  expect(await (await send(path)).json()).toMatchObject({submittedAt:null,submissionDate:null,calculatedExpiry:null});
  expect((await send('/'+row.id+'/details','PATCH',{revision:0,tieMonths:18})).status).toBe(200);
  expect((await send('/'+row.id+'/details','PATCH',{revision:1,tieMonths:19})).status).toBe(400);
 });
 it('uses calendar month caps, protects timestamps and audits set/reset once per revision',async()=>{
  const {send,sqlite}=scenario();
  const {id}=await (await send('','POST',base)).json() as {id:string};
  sqlite.prepare("UPDATE completed_feasibilities SET submitted_at='2025-11-30T23:50:00Z' WHERE id=?").run(id);
  const path='/'+id+'/publication';
  const v={revision:0,submissionDate:'2025-10-01',basis:'public_ml',evidence:'The study trains ML with one public dataset.',overrideExpiry:null,overrideReason:'',staff:null};
  expect((await send(path,'PATCH',{...v,overrideExpiry:'2026-12-01',overrideReason:'Additional evidence.'})).status).toBe(400);
  expect((await send(path,'PATCH',{...v,overrideExpiry:'2026-05-30'})).status).toBe(400);
  const payload={...v,overrideExpiry:'2026-05-30',overrideReason:'A hardware experiment is needed before publication.'};
  expect((await Promise.all([send(path,'PATCH',payload),send(path,'PATCH',payload)])).map(r=>r.status).sort()).toEqual([200,409]);
  expect(await (await send(path)).json()).toMatchObject({submissionDate:'2025-11-30',calculatedExpiry:'2026-02-28',effectiveExpiry:'2026-05-30',history:[{actor:expect.stringContaining('ops@example.test'),old_override:null,new_override:'2026-05-30',calculated_expiry:'2026-02-28'}]});
  expect((await send(path,'PATCH',{...v,revision:1})).status).toBe(400);
  expect((await send(path,'PATCH',{...v,revision:1,overrideReason:'The original estimate is appropriate.'})).status).toBe(200);
  expect(await (await send(path)).json()).toMatchObject({effectiveExpiry:'2026-02-28',history:[{new_override:null},{new_override:'2026-05-30'}]});
 });
 it('filters effective expiry and staff venue; filters and history remain staff scoped',async()=>{
  const {send,sqlite}=scenario();
  const {id}=await (await send('','POST',base)).json() as {id:string};
  const path='/'+id+'/publication';
  const today=new Date().toISOString().slice(0,10), yesterday=new Date(Date.now()-86400000).toISOString().slice(0,10);
  sqlite.prepare('UPDATE completed_feasibilities SET submitted_at=? WHERE id=?').run(yesterday+'T12:00:00Z',id);
  const v={revision:0,submissionDate:null,basis:'public_ml',evidence:'One public dataset and ML.',overrideExpiry:today,overrideReason:'New findings shorten research window.',staff:{venue:{name:'Example ML Conference',track:'Research track'},fit:'promising',pitch:'Test a robust method.',rationale:'Review once complete.'}};
  expect((await send(path,'PATCH',v)).status).toBe(200);
  expect(await (await send('?expiringSoon=true&targetVenue=ML%20conference')).json()).toMatchObject({items:[{id,effective_expiry:today,staff_venue:'Example ML Conference'}]});
  expect(await (await send('?targetVenue=Other')).json()).toMatchObject({items:[]});
  expect((await send(path,'GET',undefined,null)).status).toBe(403);
  expect((await send(path,'PATCH',v,'service:internal')).status).toBe(403);
 });
 it('does not accept fabricated model quotes or venues; persists model and staff separately',async()=>{
  const {send,env}=scenario();
  const {id}=await (await send('','POST',{...base,summary:'We train a classifier on one public dataset of plants.'})).json() as {id:string};
  const path='/'+id+'/publication';
  const staff={venue:{name:'Staff venue',track:'Staff track'},fit:'needs_review',pitch:'Staff pitch',rationale:'Await results.'};
  expect((await send(path,'PATCH',{revision:0,submissionDate:null,basis:null,evidence:'',overrideExpiry:null,overrideReason:'',staff})).status).toBe(200);
  (env as any).AI={run:async()=>({response:JSON.stringify({basis:'custom_data',quote:'Fabricated data is not supplied here.',fit:'promising',pitch:'Model pitch.',rationale:'Conditional on data.',venue:'Invented conference'})})};
  expect((await send(path+'/analyze','POST',{revision:1,excerpt:'',venueIndex:0})).status).toBe(400);
  expect((await send(path+'/analyze','POST',{revision:1,excerpt:'',venueIndex:null})).status).toBe(200);
  expect(await (await send(path)).json()).toMatchObject({basis:null,staff,model:{fit:'needs_review',basis:null,venue:null,pitch:'Model pitch.'}});
  (env as any).AI={run:async()=>({response:JSON.stringify({basis:'public_ml',quote:'We train a classifier on one public dataset of plants.',fit:'needs_review',pitch:'Model pitch 2.',rationale:'Venue unknown.'})})};
  expect((await send(path+'/analyze','POST',{revision:2,excerpt:'',venueIndex:null})).status).toBe(200);
  expect(await (await send(path)).json()).toMatchObject({basis:'public_ml',staff,calculatedExpiry:expect.any(String)});
  (env as any).AI={run:async()=>({response:'not JSON'})};
  expect((await send(path+'/analyze','POST',{revision:3,excerpt:'',venueIndex:null})).status).toBe(503);
  expect(await (await send(path)).json()).toMatchObject({revision:3,basis:'public_ml',staff});
 });
 it('implements all five rule windows and the leap-day clamp',async()=>{
  const {expiryDate}=await import('../src/shared/study-publication');
  expect(expiryDate('2023-11-30','public_ml')).toBe('2024-02-29');
  expect(expiryDate('2024-08-31','public_ml_hw')).toBe('2025-02-28');
  expect(expiryDate('2024-08-31','merged_ml')).toBe('2025-02-28');
  expect(expiryDate('2024-01-31','merged_ml_hw')).toBe('2024-10-31');
  expect(expiryDate('2024-02-29','custom_data')).toBe('2025-02-28');
 });
});

it('saves two links in one step, attributes to the signed-in user, and optionally queues one link-only group notice',async()=>{
 const {send,env,sqlite}=scenario({send:async()=>({messageId:'fixture'})} as unknown as Env['STUDY_EMAIL']);
 env.COMPLETED_STUDY_UPLOAD_NOTIFY_TO='feasibility-uploads@pyxeda.ai';
 const added=await send('','POST',{quickImport:true,staffQuality:"good",reportUrl:'https://docs.google.com/document/d/example-document-id/edit',datasetUrl:'https://example.test/dataset',domain:'Education & learning',excerpt:'Project title: EdTech Fixture\nModalities: Image, Text\nTIE basis: one public dataset + machine learning'});
 expect(added.status).toBe(201);
 const body=await added.json() as {id:string;emailQueued:number};
 expect(body.emailQueued).toBe(1);
 const duplicate=await send('','POST',{quickImport:true,staffQuality:"good",reportUrl:'https://docs.google.com/document/d/example-document-id/edit',datasetUrl:'https://example.test/dataset',excerpt:'Duplicate content'});
 expect(await duplicate.json()).toMatchObject({id:body.id,emailQueued:0});
 expect(sqlite.prepare('SELECT owner,title,tie_months,modalities_json FROM completed_feasibilities WHERE id=?').get(body.id)).toMatchObject({owner:'ops@example.test',title:'EdTech Fixture',tie_months:3,modalities_json:'["Image","Text"]'});
 expect(sqlite.prepare('SELECT recipient,approved_text FROM feasibility_email_outbox WHERE project_id=?').all(body.id)).toEqual([{recipient:'feasibility-uploads@pyxeda.ai',approved_text:null}]);
 expect((await send('/'+body.id+'/details','PATCH',{revision:0,title:'EdTech revised'})).status).toBe(200);
 expect(sqlite.prepare('SELECT title FROM completed_feasibilities WHERE id=?').get(body.id)).toMatchObject({title:'EdTech revised'});
 expect((await send('/'+body.id+'/details','PATCH',{revision:0,title:'Stale change'})).status).toBe(409);
});

it('keeps explicit upload title/category, saves staff corrections, and preserves them on duplicate submission',async()=>{
 const {send,sqlite}=scenario();
 const payload={quickImport:true,staffQuality:"good",title:'My staff title',domain:'Manual category',reportUrl:'https://docs.google.com/document/d/example-document-id/edit',datasetUrl:'https://example.test/dataset',excerpt:'Project Title: Conflicting report title\nDomain: Astronomy & space science'};
 const added=await send('','POST',payload);expect(added.status).toBe(201);
 const {id}=await added.json() as {id:string};
 expect(sqlite.prepare('SELECT title,domain FROM completed_feasibilities WHERE id=?').get(id)).toMatchObject({title:'My staff title',domain:'Manual category'});
 expect((await send('/'+id+'/details','PATCH',{revision:0,domain:'Corrected category'})).status).toBe(200);
 await send('','POST',{...payload,title:'Retry title'});
 expect(sqlite.prepare('SELECT title,domain FROM completed_feasibilities WHERE id=?').get(id)).toMatchObject({title:'My staff title',domain:'Corrected category'});
});

it('requires an explicit quick-upload rating, preserves historical assessment, and filters each rating',async()=>{
 const {send,sqlite}=scenario();
 const common={quickImport:true,reportUrl:'https://docs.google.com/document/d/example-document-id/edit',domain:'Education & learning',excerpt:'Project Title: Staff review fixture'};
 for(const staffQuality of [undefined,'unknown'])expect((await send('','POST',{...common,datasetUrl:'https://example.test/invalid',staffQuality})).status).toBe(400);
 for(const staffQuality of ['good','poor','failed','weak']){
  const result=await send('','POST',{...common,datasetUrl:'https://example.test/'+staffQuality,staffQuality});
  expect(result.status).toBe(201);const {id}=await result.json() as {id:string};
  expect(sqlite.prepare('SELECT outcome,staff_quality FROM completed_feasibilities WHERE id=?').get(id)).toMatchObject({outcome:'not_assessed',staff_quality:staffQuality});
  expect((await (await send('?staffQuality='+staffQuality)).json() as any).items.some((item:any)=>item.id===id&&item.staff_quality===staffQuality)).toBe(true);
  if(staffQuality!=='good')expect((await send('/'+id+'/assignment','PATCH',{revision:0,studentName:'Student'})).status).toBe(409);
 }
 const legacy=await send('','POST',{title:'Unrated legacy',domain:'Fixture',modality:'Text',reportUrl:common.reportUrl,datasetUrl:'https://example.test/legacy'});
 expect(legacy.status).toBe(201);const {id}=await legacy.json() as {id:string};
 expect((await (await send('?staffQuality=good')).json() as any).items.some((item:any)=>item.id===id&&item.outcome==='not_assessed'&&item.staff_quality==='good')).toBe(true);
 expect((await send('/'+id+'/outcome','PATCH',{revision:0,staffQuality:'weak'})).status).toBe(200);
 expect(sqlite.prepare('SELECT outcome,staff_quality FROM completed_feasibilities WHERE id=?').get(id)).toMatchObject({outcome:'not_assessed',staff_quality:'weak'});
});


it('accepts a private report without title or category and keeps the chosen rating',async()=>{
 const {send,sqlite}=scenario();
 const reportUrl='https://drive.google.com/file/d/example-document-id/view';
 const payload={quickImport:true,staffQuality:'good',reportUrl,datasetUrl:'https://example.test/freshdata'};
 expect((await send('/report-intake','POST',{reportUrl,datasetUrl:payload.datasetUrl})).status).toBe(200);
 const response=await send('','POST',payload);
 expect(response.status).toBe(201);
 const saved=await response.json() as {id:string;projectCode:string;intakeReview:string[]};
 expect(saved.intakeReview).toEqual(expect.arrayContaining([expect.stringMatching(/not readable/),expect.stringMatching(/category needs/)]));
 expect(sqlite.prepare('SELECT report_url,title,domain,staff_quality,tie_months,modalities_json FROM completed_feasibilities WHERE id=?').get(saved.id)).toEqual({
  report_url:reportUrl,title:'Staff feasibility study',domain:'Needs classification',staff_quality:'good',tie_months:null,modalities_json:'["Other"]',
 });
 expect((await (await send('?staffQuality=good')).json() as any).items).toMatchObject([{id:saved.id}]);
 expect(await (await send('','POST',{...payload,excerpt:'Project title: Retry name'})).json()).toMatchObject({id:saved.id,emailQueued:0});
 expect(sqlite.prepare('SELECT count(*) AS n FROM feasibility_project_ids').get()).toEqual({n:1});
 expect(sqlite.prepare('SELECT count(*) AS n FROM feasibility_email_outbox').get()).toEqual({n:0});
});
it('saves when the report is readable but offers no grounded title, category, or TIE',async()=>{
 const {send,sqlite}=scenario();
 const response=await send('','POST',{quickImport:true,staffQuality:'weak',reportUrl:'https://drive.google.com/file/d/example-document-id/view',datasetUrl:'https://example.test/freshdata',excerpt:'A report is unreadable.'});
 expect(response.status).toBe(201);
 const {id}=await response.json() as {id:string};
 expect(sqlite.prepare('SELECT title,domain,staff_quality,tie_months FROM completed_feasibilities WHERE id=?').get(id)).toEqual({
  title:'Staff feasibility study',domain:'Needs classification',staff_quality:'weak',tie_months:null,
 });
});
it('fills missing title and category on the detailed staff submission without dropping other fields',async()=>{
 const {send,sqlite}=scenario();
 sqlite.prepare("INSERT INTO workspace_settings(id,kind,name,config,created_at,updated_at) VALUES('a','interest','Astronomy & space science','{}','2026-12-19','2026-12-19')").run();
 const response=await send('','POST',{title:'',reportUrl:'https://drive.google.com/file/d/example-document-id/view',datasetUrl:'https://example.test/moon',reportText:'Mapping lunar craters',staffQuality:'poor',modalities:['Image'],summary:'Staff summary'});
 expect(response.status).toBe(201);
 const {id}=await response.json() as {id:string};
 expect(sqlite.prepare('SELECT title,domain,staff_quality,summary FROM completed_feasibilities WHERE id=?').get(id)).toEqual({
  title:'Mapping lunar craters',domain:'Astronomy & space science',staff_quality:'poor',summary:'Staff summary',
 });
});
it('persists title, canonical category and deadline for a staff PDF excerpt, without changing its original link or rating',async()=>{
 const {send,sqlite}=scenario();
 sqlite.prepare("INSERT INTO workspace_settings(id,kind,name,config,created_at,updated_at) VALUES('a','interest','Astronomy & space science','{}','2026-12-19','2026-12-19')").run();
 const reportUrl='https://drive.google.com/file/d/example-document-id/view';
 const added=await send('','POST',{quickImport:true,staffQuality:'weak',reportUrl,datasetUrl:'https://example.test/moon',excerpt:'Publication Feasibility Study\n\nMapping lunar craters\n\nTIE basis: one publicly available dataset + machine learning + planned hardware'});
 expect(added.status).toBe(201);const {id}=await added.json() as {id:string};
 expect(sqlite.prepare('SELECT title,domain,tie_months,report_url,staff_quality FROM completed_feasibilities WHERE id=?').get(id)).toEqual({title:'Mapping lunar craters',domain:'Astronomy & space science',tie_months:6,report_url:reportUrl,staff_quality:'weak'});
 expect(sqlite.prepare('SELECT tie_basis,evidence,effective_expiry FROM feasibility_publication WHERE project_id=?').get(id)).toMatchObject({tie_basis:'public_ml_hw',evidence:'one publicly available dataset + machine learning + planned hardware',effective_expiry:expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/)});
});


it('dispatches only a newly saved quick upload without a scheduled handler and filters by author or uploader',async()=>{
 const jobs:Promise<unknown>[]=[];const notices:unknown[]=[];
 const {send,env,sqlite}=scenario({send:async(msg:unknown)=>{notices.push(msg);return {messageId:'fixture'};}} as unknown as Env['STUDY_EMAIL'],{waitUntil:(job:Promise<unknown>)=>jobs.push(job)} as unknown as ExecutionContext);
 const payload={quickImport:true,staffQuality:'good',reportUrl:'https://docs.google.com/document/d/example-document-id/edit',datasetUrl:'https://example.test/flow1',domain:'Climate',excerpt:'Project Title: Adaptive Ensemble Learning\nfor Streamflow Forecasting\nunder Sensor Outages\n\nSummary: Verified example'};
 env.COMPLETED_STUDY_UPLOAD_NOTIFY_TO='feasibility-uploads@pyxeda.ai';
 const earlier=await (await send('','POST',payload)).json() as {id:string};
 await Promise.all(jobs.splice(0));
 sqlite.prepare("UPDATE feasibility_email_outbox SET state='pending' WHERE project_id=?").run(earlier.id);
 notices.length=0;
 const added=await send('','POST',{...payload,datasetUrl:'https://example.test/flow2'});
 expect(added.status).toBe(201);
 const {id}=await added.json() as {id:string};
 await Promise.all(jobs.splice(0));
 expect(notices).toHaveLength(1);
 expect(sqlite.prepare("SELECT state FROM feasibility_email_outbox WHERE project_id=?").get(earlier.id)).toMatchObject({state:'pending'});
 expect(sqlite.prepare("SELECT state,approved_text FROM feasibility_email_outbox WHERE project_id=?").get(id)).toMatchObject({state:'accepted',approved_text:null});
 expect((await (await send('?person=OPS%40example.test')).json() as {items:unknown[]}).items).toHaveLength(2);
 expect((await (await send('?person=no-match')).json() as {items:unknown[]}).items).toHaveLength(0);
 await send('/'+id+'/details','PATCH',{revision:0,performedBy:'Lachin Fernando'});
 expect((await (await send('?person=lachin+fernando')).json() as {items:unknown[]}).items).toMatchObject([{id,performed_by:'Lachin Fernando',created_at:expect.any(String),title:'Adaptive Ensemble Learning for Streamflow Forecasting under Sensor Outages'}]);
});


it('filters Date added inclusively, independently of edits and TIE dates',async()=>{
 const {send,sqlite}=scenario();
 const create=async (code:string,created:string)=>{
  const response=await send('','POST',{...base,projectCode:code,notify:[],performedBy:'Lachin Fernando'});
  expect(response.status).toBe(201);
  const {id}=await response.json() as {id:string};
  sqlite.prepare("UPDATE completed_feasibilities SET created_at=?,updated_at='2026-12-31T12:00:00Z',submitted_at='2026-12-31T12:00:00Z' WHERE id=?").run(created,id);
  return id;
 };
 const a=await create('DAY-A','2026-12-20T23:59:59.999Z');
 const b=await create('DAY-B','2026-12-21T00:00:00.000Z');
 const c=await create('DAY-C','2026-12-21T23:59:59.999Z');
 const d=await create('DAY-D','2026-12-22');
 const ids=async(q:string)=>{
  const result=await send(q);expect(result.status).toBe(200);
  return ((await result.json()) as {items:{id:string}[]}).items.map(x=>x.id);
 };
 expect(await ids('?addedFrom=2026-12-21&addedTo=2026-12-21&person=lachin')).toEqual([c,b]);
 expect(await ids('?addedFrom=2026-12-21')).toEqual([d,c,b]);
 expect(await ids('?addedTo=2026-12-20')).toEqual([a]);
 expect(await ids('?addedTo=2026-12-22&addedFrom=2026-12-22')).toEqual([d]);
 expect(await ids('?addedFrom=2026-12-31')).toEqual([]);
 expect(await ids('?addedFrom=2026-12-21&expiringSoon=true')).toEqual([]);
 expect((await send('?addedFrom=2026-12-23&addedTo=2026-12-22')).status).toBe(400);
 expect((await send('?addedFrom=2026-02-30')).status).toBe(400);
});
