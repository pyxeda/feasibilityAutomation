import {unzipSync,strFromU8} from 'fflate';
import {beforeAll,describe,it,expect,vi} from 'vitest';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import {generateKeyPair,exportJWK,SignJWT} from 'jose';
import type {Env} from '../src/worker/types';
const keys=vi.hoisted(()=>({jwks:{keys:[] as object[]}}));
vi.mock('jose',async importOriginal=>{const actual=await importOriginal<typeof import('jose')>();return {...actual,createRemoteJWKSet:()=>actual.createLocalJWKSet(keys.jwks as never)};});
vi.mock('cloudflare:workers',()=>({WorkerEntrypoint:class{constructor(_ctx:unknown,public env:Env){}}}));
vi.mock('../src/worker/services/trainer',()=>({Trainer:class{}}));
vi.mock('../src/worker/services/detection-host',()=>({DetectionHost:class{}}));
vi.mock('../src/worker/services/workshop-executor',()=>({WorkshopExecutor:class{},dispatchWorkshopExperiment:async()=>{}}));
import worker,{HiveDatasetReader} from '../src/worker/index';
import {authenticate} from '../src/worker/adapters/cloudflareAccess';
let privateKey:CryptoKey;
beforeAll(async()=>{const key=await generateKeyPair('RS256');privateKey=key.privateKey;keys.jwks.keys=[{...await exportJWK(key.publicKey),kid:'test',alg:'RS256',use:'sig'}];});
const config={learningRates:[.001,.0001],epochs:1,seed:42,maxRunSeconds:60};
function fixture(){
 const sqlite=new DatabaseSync(':memory:');for(const p of readdirSync('migrations').filter(x=>x.endsWith('.sql')).sort())sqlite.exec(readFileSync('migrations/'+p,'utf8'));
 const DB={prepare(query:string){const stmt=sqlite.prepare(query);let params:unknown[]=[];return {bind(...p:unknown[]){params=p;return this;},async run(){const r=stmt.run(...params as never[]);return {success:true,results:[],meta:{changes:Number(r.changes)}};},async first(){return stmt.get(...params as never[])??null;},async all(){const results=stmt.all(...params as never[]);return {success:true,results,meta:{changes:Number((sqlite.prepare('SELECT changes() AS n').get() as any).n)}};},async raw(){stmt.setReturnArrays(true);return stmt.all(...params as never[]);}};},async batch(statements:{all:()=>Promise<unknown>}[]){return Promise.all(statements.map(s=>s.all()));}};
 const objects=new Map<string,Uint8Array>();
 const ARTIFACTS={put:vi.fn(async(key:string,body:unknown)=>{const bytes=new Uint8Array(await new Response(body as BodyInit).arrayBuffer());objects.set(key,bytes);return {}; }),head:vi.fn(async(key:string)=>objects.has(key)?{size:objects.get(key)!.length}:null),get:vi.fn(async(key:string)=>{const bytes=objects.get(key);return bytes?{body:new Response(bytes as BodyInit).body,size:bytes.length,text:async()=>new TextDecoder().decode(bytes)}:null;}),delete:vi.fn(async(key:string)=>{objects.delete(key);})};
 const JOBS={send:vi.fn(async()=>{})};
 const env={DB,ARTIFACTS,JOBS,ENVIRONMENT:'local',ALLOW_DEV_AUTH:'true',APP_URL:'http://localhost',CF_ACCESS_TEAM_DOMAIN:'schovia.cloudflareaccess.com',CF_ACCESS_AUD:'test-audience',WORKSPACE_ID:'test',TRAINING_ENABLED:'true',APP_RELEASE_VERSION:'test',ASSETS:{fetch:async()=>new Response('app')}} as unknown as Env;
 const request=(path:string,options:RequestInit={},email='owner@example.com')=>worker.fetch(new Request('http://localhost'+path,{...options,headers:{'X-Dev-Auth-Email':email,...options.headers}}),env);
 const create=async(email='owner@example.com')=>{const r=await request('/api/feasibility/runs',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:'Test',config})},email);expect(r.status).toBe(201);return (await r.json() as {id:string}).id;};
 return {env,request,create,objects,JOBS,ARTIFACTS,sqlite};
}
async function token(overrides:{aud?:string;iss?:string;exp?:number;email?:string}={}){return new SignJWT({email:overrides.email??'Staff@Example.com',name:'Staff'}).setProtectedHeader({alg:'RS256',kid:'test'}).setSubject('staff-id').setIssuer(overrides.iss??'https://schovia.cloudflareaccess.com').setAudience(overrides.aud??'test-audience').setExpirationTime(overrides.exp??Math.floor(Date.now()/1000)+3600).sign(privateKey);}
describe('Access authentication',()=>{
 it('requires verified authentication for quality review and recovery',async()=>{const {env}=fixture();env.ENVIRONMENT='production';for(const path of ['/api/datasets/p/research','/api/datasets/p/mark-good','/api/datasets/p/undo-quality-override','/api/failed-imports/r/retry'])expect((await worker.fetch(new Request('https://feasibility.schovia.work'+path,{method:'POST',headers:{'content-type':'application/json'},body:'{}'}),env)).status).toBe(401);});

 it('keeps Access-authenticated identity usable when the D1 presence upsert fails',async()=>{
  const {env}=fixture();env.ENVIRONMENT='production';
  const writes=vi.spyOn(env.DB,'prepare').mockImplementation(()=>{throw new Error('D1 overloaded');});
  const pending:Promise<unknown>[]=[];
  const response=await worker.fetch(new Request('https://feasibility.schovia.work/api/me',{headers:{'Cf-Access-Jwt-Assertion':await token({email:'overload@example.com'})}}),env,{waitUntil:(task:Promise<unknown>)=>pending.push(task)} as unknown as ExecutionContext);
  expect(response.status).toBe(200);expect(await response.json()).toMatchObject({email:'overload@example.com'});
  expect(pending).toHaveLength(1);await expect(Promise.all(pending)).resolves.toEqual([undefined]);
  expect((await worker.fetch(new Request('https://feasibility.schovia.work/api/me'),env)).status).toBe(401);
  expect(writes).toHaveBeenCalledTimes(1);
 });
 it('returns browser sign-in to this app only and preserves the selected view',async()=>{
  const {request}=fixture();
  const response=await request('/api/auth/complete?view=%23datasets%2Fexample');
  expect(response.status).toBe(302);expect(response.headers.get('location')).toBe('/?api_signin=complete#datasets/example');
  for(const view of ['https://attacker.example','//attacker.example','#bad\r\nLocation: evil']){
   expect((await request('/api/auth/complete?view='+encodeURIComponent(view))).headers.get('location')).toBe('/?api_signin=complete#dashboard');
  }
 });
 it('verifies the dedicated API audience and does not register service tokens as users',async()=>{
  const {env,sqlite}=fixture();env.ENVIRONMENT='production';env.CF_ACCESS_API_AUD='api-audience';env.CF_ACCESS_SERVICE_IDS='known.access';
  const staffToken=await token({aud:'api-audience'});
  const req=(path:string,value:string)=>new Request('https://feasibility.schovia.work'+path,{headers:{'Cf-Access-Jwt-Assertion':value}});
  expect((await worker.fetch(req('/api/auth/complete',staffToken),env)).status).toBe(302);
  await expect(authenticate(req('/',staffToken),env)).rejects.toMatchObject({status:401});
  const serviceToken=await new SignJWT({common_name:'known.access'}).setProtectedHeader({alg:'RS256',kid:'test'}).setIssuer('https://schovia.cloudflareaccess.com').setAudience('api-audience').setExpirationTime('1h').sign(privateKey);
  expect(await authenticate(req('/api/overview',serviceToken),env)).toMatchObject({kind:'service'});
  for(const path of ['/api/me','/api/auth/complete'])expect((await worker.fetch(req(path,serviceToken),env)).status).toBe(403);
  expect(sqlite.prepare('SELECT COUNT(*) AS n FROM app_users').get()!.n).toBe(0);
 });
 it('does not permit production dev-auth even on localhost',async()=>{const {env}=fixture();env.ENVIRONMENT='production';await expect(authenticate(new Request('http://localhost/api/me',{headers:{'X-Dev-Auth-Email':'owner@example.com'}}),env)).rejects.toMatchObject({status:401});});
 it('does not permit local dev-auth on an external hostname',async()=>{const {env}=fixture();await expect(authenticate(new Request('https://feasibility.schovia.work/api/me',{headers:{'X-Dev-Auth-Email':'owner@example.com'}}),env)).rejects.toMatchObject({status:401});});
 it('cryptographically verifies signature, audience, issuer, expiry and identity',async()=>{const {env}=fixture();env.ENVIRONMENT='production';const req=(value:string)=>new Request('https://feasibility.schovia.work/api/me',{headers:{'Cf-Access-Jwt-Assertion':value}});expect(await authenticate(req(await token()),env)).toMatchObject({email:'staff@example.com',subject:'staff-id'});for(const value of [await token({aud:'wrong'}),await token({iss:'https://attacker.example'}),await token({exp:1}),await token({email:'invalid'}),'not-a-jwt'])await expect(authenticate(req(value),env)).rejects.toMatchObject({status:401});const valid=await token();await expect(authenticate(req(valid.slice(0,-10)+'AAAAAAAAAA'),env)).rejects.toMatchObject({status:401});});
 it('rejects foreign origins for authenticated mutations',async()=>{const {request}=fixture();expect((await request('/api/feasibility/runs',{method:'POST',headers:{Origin:'https://attacker.example','Content-Type':'application/json'},body:JSON.stringify({name:'Test',config})})).status).toBe(403);});
});
describe('feasibility API isolation and lifecycle',()=>{
 it('creates and lists only owner runs; denies details/events/artifacts/start/upload for another user',async()=>{const f=fixture(),id=await f.create();await f.create('other@example.com');const list=await f.request('/api/feasibility/runs');expect(await list.json()).toHaveLength(1);for(const [suffix,method] of [['','GET'],['/events','GET'],['/artifacts/results.json','GET'],['/start','POST'],['/dataset','PUT']]){const res=await f.request('/api/feasibility/runs/'+id+suffix,{method},'other@example.com');expect(res.status,suffix).toBe(404);}expect(f.JOBS.send).not.toHaveBeenCalled();expect(f.ARTIFACTS.put).not.toHaveBeenCalled();});
 it('uploads dataset and enqueues once; repeat starts cannot duplicate jobs or overwrite locked dataset',async()=>{const f=fixture(),id=await f.create();expect((await f.request(`/api/feasibility/runs/${id}/start`,{method:'POST'})).status).toBe(409);expect((await f.request(`/api/feasibility/runs/${id}/dataset`,{method:'PUT',headers:{'Content-Length':'4','Content-Type':'application/zip'},body:'PKxx'})).status).toBe(200);const starts=await Promise.all([f.request(`/api/feasibility/runs/${id}/start`,{method:'POST'}),f.request(`/api/feasibility/runs/${id}/start`,{method:'POST'})]);expect(starts.map(r=>r.status).sort()).toEqual([202,202]);expect(f.JOBS.send).toHaveBeenCalledTimes(1);expect((await f.request(`/api/feasibility/runs/${id}/dataset`,{method:'PUT',headers:{'Content-Length':'4'},body:'PKxx'})).status).toBe(409);});
 it('handles R2 upload and queue failures without silently starting training',async()=>{const f=fixture(),id=await f.create();f.ARTIFACTS.put.mockRejectedValueOnce(new Error('storage unavailable'));expect((await f.request(`/api/feasibility/runs/${id}/dataset`,{method:'PUT',headers:{'Content-Length':'4'},body:'PKxx'})).status).toBe(500);expect(f.JOBS.send).not.toHaveBeenCalled();f.objects.set(`runs/${id}/dataset.zip`,new TextEncoder().encode('PKxx'));f.JOBS.send.mockRejectedValueOnce(new Error('queue unavailable'));expect((await f.request(`/api/feasibility/runs/${id}/start`,{method:'POST'})).status).toBe(202);expect(f.sqlite.prepare('SELECT status FROM feasibility_runs WHERE id=?').get(id)).toMatchObject({status:'queued'});expect((await f.request(`/api/feasibility/runs/${id}/start`,{method:'POST'})).status).toBe(202);});
 it('rejects invalid config and missing or oversized upload length',async()=>{const f=fixture();for(const invalid of [{...config,epochs:0},{...config,learningRates:[]},{...config,learningRates:[2]},{...config,maxRunSeconds:14401}])expect((await f.request('/api/feasibility/runs',{method:'POST',body:JSON.stringify({name:'Test',config:invalid})})).status).toBe(400);const id=await f.create();for(const headers of [{},{'Content-Length':String(101*1024*1024)}] as Record<string,string>[])expect((await f.request(`/api/feasibility/runs/${id}/dataset`,{method:'PUT',headers,body:'PKxx'})).status).toBe(413);});
 it('will not dispatch when training is disabled',async()=>{const f=fixture(),id=await f.create();f.env.TRAINING_ENABLED='false';expect((await f.request(`/api/feasibility/runs/${id}/start`,{method:'POST'})).status).toBe(503);expect(f.JOBS.send).not.toHaveBeenCalled();});
});
describe('feasibility boundary regression cases',()=>{
 it('rejects negative upload length before storage',async()=>{const f=fixture(),id=await f.create();const response=await f.request(`/api/feasibility/runs/${id}/dataset`,{method:'PUT',headers:{'Content-Length':'-1'},body:'PKxx'});expect(response.status).toBe(413);expect(f.ARTIFACTS.put).not.toHaveBeenCalled();});
 it('rejects malformed create JSON as a client error',async()=>{const f=fixture();expect((await f.request('/api/feasibility/runs',{method:'POST',headers:{'Content-Type':'application/json'},body:'{'})).status).toBe(400);});
 it('rejects invalid event cursors',async()=>{const f=fixture(),id=await f.create();for(const after of ['abc','Infinity','1.5'])expect((await f.request(`/api/feasibility/runs/${id}/events?after=${after}`)).status).toBe(400);});
});
it('blocks replacement uploads and start while dataset bytes are still streaming',async()=>{
 const f=fixture(),id=await f.create();f.objects.set(`runs/${id}/dataset.zip`,new TextEncoder().encode('old'));
 let release!:()=>void;const pending=new Promise<void>(resolve=>{release=resolve;});let entered!:()=>void;const entering=new Promise<void>(resolve=>{entered=resolve;});
 f.ARTIFACTS.put.mockImplementationOnce(async()=>{entered();await pending;return {};});
 const uploading=f.request(`/api/feasibility/runs/${id}/dataset`,{method:'PUT',headers:{'Content-Length':'4'},body:'PKxx'});await entering;
 expect((await f.request(`/api/feasibility/runs/${id}/start`,{method:'POST'})).status).toBe(409);
 expect((await f.request(`/api/feasibility/runs/${id}/dataset`,{method:'PUT',headers:{'Content-Length':'4'},body:'PKyy'})).status).toBe(409);
 release();expect((await uploading).status).toBe(200);expect((await f.request(`/api/feasibility/runs/${id}/start`,{method:'POST'})).status).toBe(202);
});

it('retains queued work when the trainer is busy even after many wake deliveries',async()=>{
 const f=fixture(),id=await f.create();f.sqlite.prepare("UPDATE feasibility_runs SET status='queued' WHERE id=?").run(id);f.env.TRAINER={idFromName:()=>id,get:()=>({fetch:async()=>new Response('',{status:409})})} as any;const ack=vi.fn(),retry=vi.fn();await worker.queue({messages:[{body:{runId:id},attempts:100,ack,retry}]} as any,f.env);expect(ack).toHaveBeenCalledOnce();expect(retry).not.toHaveBeenCalled();expect(f.sqlite.prepare('SELECT status FROM feasibility_runs WHERE id=?').get(id)).toMatchObject({status:'queued'});
});
it('keeps oversized metrics and event payloads out of D1 rows without losing R2 event data',async()=>{
 const f=fixture(),id=await f.create();const {updateRun,logEvent}=await import('../src/worker/repositories/runs');const payload={metrics:'x'.repeat(600000)};await updateRun(f.env,id,'completed',null,payload);await logEvent(f.env,id,1,payload);const run=f.sqlite.prepare('SELECT result FROM feasibility_runs WHERE id=?').get(id) as any;expect(JSON.parse(run.result).artifact).toBe('results.json');const event=f.sqlite.prepare('SELECT payload FROM feasibility_events WHERE run_id=?').get(id) as any;expect(JSON.parse(event.payload).event).toBe('large_event');expect(f.objects.get(`runs/${id}/events/00000001.json`)!.length).toBeGreaterThan(600000);
});
it('connects shared fetched projects to analysis, quality and audited assignment without exposing private uploads',async()=>{
 const f=fixture();const create=await f.request('/api/projects',{method:'POST',body:JSON.stringify({name:'Shared images',subjectArea:'Agriculture',source:{provider:'huggingface',repository:'AI-Lab-Makerere/beans'},qualityThreshold:.8})});expect(create.status).toBe(201);const {project}=await create.json() as any;const id=project.id;
 const fetchResponse=await f.request(`/api/projects/${id}/fetch`,{method:'POST'});expect(fetchResponse.status).toBe(202);const fetchJob=await fetchResponse.json() as any;
 const {updateRun}=await import('../src/worker/repositories/runs');await updateRun(f.env,fetchJob.runId,'running');await updateRun(f.env,fetchJob.runId,'completed',null,{kind:'fetch',imageCount:30});f.objects.set(`runs/${fetchJob.runId}/dataset.zip`,new TextEncoder().encode('PKxx'));
 expect((await f.request(`/api/feasibility/runs/${fetchJob.runId}`,{},'teammate@example.com')).status).toBe(200);expect((await f.request(`/api/projects/${id}`,{},'teammate@example.com')).status).toBe(200);
 const analysis=await f.request(`/api/projects/${id}/analyze`,{method:'POST'},'teammate@example.com');expect(analysis.status).toBe(202);const analysisJob=await analysis.json() as any;await updateRun(f.env,analysisJob.runId,'completed',null,{holdoutMetrics:{accuracy:.79}});
 let detail=await(await f.request(`/api/projects/${id}`)).json() as any;expect(detail.project).toMatchObject({stage:'completed',feasibility:'poor',dataset_key:`runs/${fetchJob.runId}/dataset.zip`});expect(detail.project.fetched_at).toBeTruthy();expect(detail.project.analyzed_at).toBeTruthy();
 const assigned=await f.request(`/api/projects/${id}/assignment`,{method:'POST',body:JSON.stringify({email:'teammate@example.com'})});expect(assigned.status).toBe(200);expect((await assigned.json() as any).project).toMatchObject({label:'Assigned',feasibility:'poor'});
 await f.request(`/api/projects/${id}/assignment`,{method:'POST',body:'{"email":null}'});detail=await(await f.request(`/api/projects/${id}`)).json() as any;expect(detail.project.label).toBe('Poor');expect(detail.audit.some((a:any)=>a.actor==='system'&&a.action==='completed')).toBe(true);
});

it('routes public discovery through the complete app without falling through to SPA assets',async()=>{
 const f=fixture();vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify([{id:'owner/beans',cardData:{license:'mit'}}]),{headers:{'Content-Type':'application/json'}})));
 try{const response=await f.request('/api/projects/discover?provider=huggingface&query=beans&limit=10');expect(response.status).toBe(200);expect(response.headers.get('content-type')).toContain('application/json');expect(await response.json()).toMatchObject({candidates:[{repository:'owner/beans'}]});}finally{vi.unstubAllGlobals();}
});

it('returns JSON for filtered project lists and unknown API routes, never SPA HTML',async()=>{
 const f=fixture();const filtered=await f.request('/api/projects?subject=Plants&stage=completed');expect(filtered.status).toBe(200);expect(await filtered.json()).toMatchObject({projects:[],total:0});
 const trailing=await f.request('/api/projects/?subject=Plants&stage=completed');expect(trailing.status).toBe(200);expect(await trailing.json()).toMatchObject({projects:[],total:0});
 const missing=await f.request('/api/projects/no-such-route/extra?query=beans');expect(missing.status).toBe(404);expect(await missing.json()).toMatchObject({error:'API route not found'});
 expect(await (await f.request('/some-spa-route')).text()).toBe('app');
});

it('denies anonymous access to failed-import history and retry operations',async()=>{
 const f=fixture();f.env.ENVIRONMENT='production';f.env.ALLOW_DEV_AUTH='false';
 for(const [path,method] of [['/api/failed-imports','GET'],['/api/failed-imports/run/retry','POST']])expect((await worker.fetch(new Request('https://feasibility.schovia.work'+path,{method}),f.env)).status).toBe(401);
 expect(f.JOBS.send).not.toHaveBeenCalled();
});

it('protects pipeline progress with the same verified Access identities as dataset operations',async()=>{
 const {env}=fixture();env.ENVIRONMENT='production';env.CF_ACCESS_API_AUD='api-audience';env.CF_ACCESS_SERVICE_IDS='known.access';
 const req=(jwt?:string)=>new Request('https://feasibility.schovia.work/api/pipeline',{headers:jwt?{'Cf-Access-Jwt-Assertion':jwt}:{}});
 expect((await worker.fetch(req(),env)).status).toBe(401);
 expect((await worker.fetch(req(await token({aud:'wrong-audience'})),env)).status).toBe(401);
 const service=await new SignJWT({common_name:'known.access'}).setProtectedHeader({alg:'RS256',kid:'test'}).setIssuer('https://schovia.cloudflareaccess.com').setAudience('api-audience').setExpirationTime('1h').sign(privateKey);
 const response=await worker.fetch(req(service),env);expect(response.status).toBe(200);expect(await response.json()).toMatchObject({capacity:{fetch:2,analysis:6},jobs:[]});
});
it('rejects epochs unsupported by the Python trainer before creating an upload run',async()=>{
 const f=fixture();const response=await f.request('/api/feasibility/runs',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:'Invalid epochs',config:{...config,epochs:21}})});
 expect(response.status).toBe(400);expect(f.sqlite.prepare('SELECT COUNT(*) n FROM feasibility_runs').get()!.n).toBe(0);
});
it('requires verified Access for AI discussion, inventory and issue routes',async()=>{
 const {env}=fixture();env.ENVIRONMENT='production';
 for(const path of ['/api/datasets/example/research','/api/datasets/example/discussion','/api/interests/inventory','/api/failures','/api/dashboard','/api/dashboard/datasets'])expect((await worker.fetch(new Request('https://feasibility.schovia.work'+path),env)).status).toBe(401);
 expect((await worker.fetch(new Request('https://feasibility.schovia.work/api/datasets/example/discussion',{method:'POST',body:JSON.stringify({message:'Help',requestKey:crypto.randomUUID()})}),env)).status).toBe(401);
});

it('offers image PDFs for measured runs and notebooks only at the recorded passing threshold, regardless of later labels',async()=>{
 const f=fixture(),id=await f.create();
 const root='/api/feasibility/runs/'+id+'/deliverables';
 const save=f.sqlite.prepare("UPDATE feasibility_runs SET status=?,input_spec=?,result=? WHERE id=?");
 const results=(accuracy:number)=>JSON.stringify({holdoutMetrics:{accuracy},holdoutCount:30});
 save.run('completed',JSON.stringify({qualityThreshold:.85}),results(.84),id);
 expect(await (await f.request(root)).json()).toMatchObject({report:true,notebook:false,measuredAccuracy:.84,qualityThreshold:.85});
 expect((await f.request(root+'/feasibility-notebook.ipynb')).status).toBe(404);
 const pdf=await f.request(root+'/feasibility-report.pdf');
 expect(pdf.headers.get('content-type')).toBe('application/pdf');expect(await pdf.text()).toMatch(/^%PDF-/);
 expect(pdf.headers.get('content-disposition')).toBe('attachment; filename="feasibility-report.pdf"');
 const view=await f.request(root+'/feasibility-report.pdf?view=inline');
 expect(view.headers.get('content-disposition')).toBe('inline; filename="feasibility-report.pdf"');
 expect(view.headers.get('cache-control')).toBe('no-store');
 expect(await view.text()).toMatch(/^%PDF-/);
 expect((await f.request(root+'/feasibility-report.pdf?view=inline',{},'another@example.com')).status).toBe(404);
 save.run('completed',JSON.stringify({qualityThreshold:.85}),results(.85),id);
 f.objects.set('runs/'+id+'/dataset.zip',new TextEncoder().encode('snapshot'));
 expect(await (await f.request(root)).json()).toMatchObject({report:true,notebook:true,snapshotAvailable:true});
 const docx=await f.request(root+'/feasibility-report.docx?view=inline');
 expect(docx.headers.get('content-disposition')).toBe('attachment; filename="feasibility-report.docx"');
 expect(docx.status).toBe(200);
 expect(docx.headers.get('content-type')).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
 const editable=unzipSync(new Uint8Array(await docx.arrayBuffer()));
 expect(strFromU8(editable['word/document.xml'])).toContain('Generated by Feasibility Automator');
 expect(strFromU8(editable['word/document.xml'])).toContain('Not assessed');
 expect(strFromU8(editable['word/_rels/document.xml.rels'])).toContain(root+'/evaluation-dataset.zip');
 const notebook=await f.request(root+'/feasibility-notebook.ipynb');
 expect(notebook.status).toBe(200);expect(await notebook.json()).toMatchObject({nbformat:4});
 expect(await (await f.request(root+'/evaluation-dataset.zip')).text()).toBe('snapshot');
 expect((await f.request(root+'/training-kit.zip')).headers.get('content-type')).toBe('application/zip');
 for(const path of [root,root+'/feasibility-report.docx',root+'/feasibility-notebook.ipynb',root+'/evaluation-dataset.zip']){
  expect((await f.request(path,{},'another@example.com')).status).toBe(404);
 }
 expect(f.JOBS.send).not.toHaveBeenCalled();
 expect(f.ARTIFACTS.put).not.toHaveBeenCalled(); // Historical downloads are computed, not written.
 save.run('failed',JSON.stringify({qualityThreshold:.85}),results(.90),id);
 expect(await (await f.request(root)).json()).toMatchObject({report:false,notebook:false});
 expect((await f.request(root+'/feasibility-report.pdf')).status).toBe(404);
});

it('uses persisted holdout evidence for oversized results and never substitutes unrelated snapshot paths',async()=>{
 const f=fixture(),id=await f.create();
 f.sqlite.prepare("UPDATE feasibility_runs SET status='completed',input_spec=?,result=? WHERE id=?")
  .run(JSON.stringify({datasetKey:'runs/unrelated/dataset.zip'}),JSON.stringify({artifact:'results.json'}),id);
 f.sqlite.prepare('INSERT INTO feasibility_events(run_id,sequence,payload) VALUES(?,?,?)')
  .run(id,2,JSON.stringify({event:'holdout_metrics',metrics:{accuracy:.9},images:42}));
 f.objects.set('runs/unrelated/dataset.zip',new TextEncoder().encode('private'));
 const root='/api/feasibility/runs/'+id+'/deliverables';
 expect(await (await f.request(root)).json()).toMatchObject({report:true,notebook:true,measuredAccuracy:.9,snapshotAvailable:false});
 expect((await f.request(root+'/evaluation-dataset.zip')).status).toBe(404);
});

describe('Dataset task preview',()=>{
 it('uses only pinned metadata and does not submit a run',async()=>{
  const {request,JOBS,ARTIFACTS}=fixture();
  const fetcher=vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response(JSON.stringify({id:'org/dataset',tags:['task_categories:object-detection']}),{headers:{'content-type':'application/json'}}));
  try{
   const post=(url:string)=>request('/api/dataset-task-preview',{method:'POST',body:JSON.stringify({url})});
   const r=await post('https://huggingface.co/datasets/org/dataset');
   expect(r.status).toBe(200);expect(await r.json()).toMatchObject({task:'detection'});
   expect(fetcher).toHaveBeenCalledWith('https://huggingface.co/api/datasets/org/dataset',expect.objectContaining({redirect:'manual'}));
   expect(await (await post('https://example.com/dataset.zip')).json()).toMatchObject({task:'review'});
   expect((await post('http://127.0.0.1/private')).status).toBe(400);
   expect(fetcher).toHaveBeenCalledTimes(1);expect(JOBS.send).not.toHaveBeenCalled();expect(ARTIFACTS.put).not.toHaveBeenCalled();
  }finally{fetcher.mockRestore();}
 });
});

it('opens exactly the requested legacy staff study rather than a similarly named project',async()=>{
 const {sqlite,request}=fixture();
 const add=sqlite.prepare("INSERT INTO completed_feasibilities(id,project_code,title,modality,domain,report_url,dataset_url,summary,owner,created_at,updated_at,outcome) VALUES(?,?,?,'Image','Plants','https://docs.google.com/document/d/r/edit','https://example.org/data','Summary','alice@example.com','2026-12-15','2026-12-15','successful')");
 add.run('t1','TEST1','First study');
 add.run('t10','TEST10','Another study mentioning TEST1');
 const res=await request('/api/completed-feasibilities?projectCode=test1');
 expect(res.status).toBe(200);const body=await res.json() as {items:{project_code:string}[]};
 expect(body.items.map(x=>x.project_code)).toEqual(['TEST1']);
});

it('exposes both Good dashboard states to Hive without assignment identities',async()=>{
 const {sqlite,env}=fixture();
 const add=sqlite.prepare(`INSERT INTO completed_feasibilities
   (id,project_code,title,modality,domain,report_url,dataset_url,summary,owner,created_at,updated_at,outcome,student_name,assigned_by,assigned_at)
   VALUES(?,?,?,'Image','Plants','https://docs.google.com/document/d/r/edit','https://example.org/data','Summary','alice@example.com','2026-12-15','2026-12-15',?,?,?,?)`);
 add.run('good1','GOOD1','First good study','successful',null,null,null);
 add.run('good2','GOOD2','Second good study','successful','Private student','staff@example.com','2026-12-15');
 add.run('poor','POOR','Poor study','unsuccessful',null,null,null);
 const reader=new HiveDatasetReader({} as ExecutionContext,env);
 expect(await reader.listGoodProjects()).toEqual([
   {reference:'study:GOOD1',name:'First good study',subject:'Plants',assigned:false},
   {reference:'study:GOOD2',name:'Second good study',subject:'Plants',assigned:true},
 ]);
 const dataset=await reader.getDatasetRecord('study:GOOD2');
 expect(dataset?.dataset).toMatchObject({name:'Second good study',assigned:true,feasibility:'good'});
 expect(JSON.stringify(dataset)).not.toContain('Private student');
});
