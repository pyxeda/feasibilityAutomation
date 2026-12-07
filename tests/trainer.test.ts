import {beforeEach,describe,expect,it,vi} from 'vitest';
vi.mock('cloudflare:workers',()=>({DurableObject:class {ctx:any;env:any;constructor(ctx:any,env:any){this.ctx=ctx;this.env=env;}}}));
vi.mock('../src/worker/repositories/runs',()=>({findRun:vi.fn(),updateRun:vi.fn(),logEvent:vi.fn(),claimRun:vi.fn()}));
import {Trainer} from '../src/worker/services/trainer';
import {findRun,updateRun,logEvent,claimRun} from '../src/worker/repositories/runs';
function setup(active?:any){
 const data=new Map<string,any>();if(active)data.set('active',active);
 const fetch=vi.fn(async(url:string)=>new Response(JSON.stringify(url.includes('/events')?{events:[]}:{status:'running'})));
 const container={running:true,getTcpPort:()=>({fetch}),setInactivityTimeout:vi.fn(),destroy:vi.fn(),start:vi.fn(),images:{base:'image',recovery:'recovery-image',singlepass:'singlepass-image',continuation:'continuation-image'}};
 const storage={get:vi.fn(async(k:string)=>data.get(k)),put:vi.fn(async(k:string,v:any)=>{data.set(k,structuredClone(v));}),delete:vi.fn(async(k:string)=>data.delete(k)),setAlarm:vi.fn(),deleteAlarm:vi.fn()};
 const background:Promise<unknown>[]=[];
 let lock=Promise.resolve();const ctx={id:{toString:()=>'test-slot'},container,storage,waitUntil:(p:Promise<unknown>)=>{background.push(p);},blockConcurrencyWhile:(fn:any)=>{const next=lock.then(fn);lock=next.catch(()=>{});return next;}};
 const artifacts={get:vi.fn(async()=>({body:new ReadableStream({start(c){c.enqueue(new Uint8Array([1]));c.close();}}),size:1})),put:vi.fn()};
 const trainer=new Trainer(ctx as any,{ARTIFACTS:artifacts} as any);
 return {trainer,container,storage,fetch,artifacts,data,background};
}
const req=(runId:string)=>new Request('https://worker/start',{method:'POST',body:JSON.stringify({runId})});
beforeEach(()=>{vi.clearAllMocks();vi.mocked(claimRun).mockResolvedValue(true);vi.mocked(findRun).mockResolvedValue({status:'queued',config:JSON.stringify({maxRunSeconds:14400})} as any);});
describe('Trainer orchestration',()=>{
 it('rejects another job and idempotently acknowledges current one',async()=>{
  const {trainer,fetch}=setup({runId:'first',started:Date.now(),deadline:Date.now()+100000,cursor:0});
  expect((await trainer.fetch(req('other'))).status).toBe(409);expect((await trainer.fetch(req('first'))).status).toBe(200);expect(fetch).not.toHaveBeenCalled();
 });
 it('serializes parallel new starts before any container work',async()=>{
  const {trainer,fetch}=setup();fetch.mockImplementation(async(url:string)=>new Response(url.endsWith('/health')?'{}':'{}'));
  const [a,b]=await Promise.all([trainer.fetch(req('a')),trainer.fetch(req('b'))]);
  expect([a.status,b.status].sort()).toEqual([200,409]);expect(fetch.mock.calls.filter(([url])=>url.endsWith('/run'))).toHaveLength(1);
 });
 it('drains more than one event page and final tail before completion',async()=>{
  const {trainer,fetch,container,artifacts}=setup({runId:'r',started:Date.now(),deadline:Date.now()+100000,cursor:0});let phase=0;
  fetch.mockImplementation(async(url:string)=>{
   if(url.includes('/events')){const after=Number(new URL(url).searchParams.get('after'));const end=phase?102:101;return Response.json({events:Array.from({length:Math.min(100,Math.max(0,end-after))},(_,i)=>({sequence:after+i+1,event:{n:after+i+1}}))});}
   if(url.endsWith('/status')){phase=1;return Response.json({status:'completed',result:{accuracy:1}});}
   return new Response('artifact');
  });
  await trainer.alarm();expect(logEvent).toHaveBeenCalledTimes(102);expect(artifacts.put).toHaveBeenCalledTimes(4);expect(container.destroy).toHaveBeenCalledTimes(1);expect(updateRun).toHaveBeenCalledWith(expect.anything(),'r','completed',null,{accuracy:1});
 });
 it('persists partial log and stops after budget expires',async()=>{
  const {trainer,container,artifacts,storage}=setup({runId:'r',started:0,deadline:0,cursor:0});await trainer.alarm();
  expect(updateRun).toHaveBeenCalledWith(expect.anything(),'r','failed','Configured job time budget reached');expect(artifacts.put).toHaveBeenCalledWith('runs/r/log.jsonl',expect.anything());expect(container.destroy).toHaveBeenCalledOnce();expect(storage.delete).toHaveBeenCalledWith('active');
 });
 it('fails stopped containers instead of silently restarting training',async()=>{
  const {trainer,container}=setup({runId:'r',started:Date.now(),deadline:Date.now()+100000,cursor:0});container.running=false;await trainer.alarm();expect(container.start).not.toHaveBeenCalled();expect(updateRun).toHaveBeenCalledWith(expect.anything(),'r','failed','Job container stopped unexpectedly');
 });
});

it('does not resurrect a run when its deadline alarm finishes during startup',async()=>{
 const {trainer,fetch,data}=setup();let release!:()=>void;let entered!:()=>void;const pending=new Promise<void>(resolve=>{release=resolve});const entering=new Promise<void>(resolve=>{entered=resolve});
 fetch.mockImplementation(async(url:string)=>{if(url.endsWith('/run')){entered();await pending;}return new Response('{}');});
 const startup=trainer.fetch(req('r'));await entering;data.get('active').deadline=0;await trainer.alarm();release();expect((await startup).status).toBe(409);expect(vi.mocked(updateRun).mock.calls.some(call=>call[2]==='running')).toBe(false);
});
it('dispatches public fetch jobs with bounded source options and no input upload',async()=>{
 vi.mocked(findRun).mockResolvedValue({status:'queued',job_kind:'fetch',config:'{}',input_spec:JSON.stringify({source:{provider:'huggingface',repository:'test/images'},limits:{maxSeconds:900,maxDownloadBytes:104857600,maxImages:2000}})} as any);
 const {trainer,fetch,container,artifacts,data}=setup();container.running=false;fetch.mockImplementation(async()=>new Response('{}'));
 expect((await trainer.fetch(req('fetch1'))).status).toBe(200);expect(container.start).toHaveBeenCalledWith(expect.objectContaining({enableInternet:true,instance:'standard-4'}));expect(artifacts.get).not.toHaveBeenCalled();expect(fetch.mock.calls.some(([url])=>url.endsWith('/fetch'))).toBe(true);expect(data.get('active')).toMatchObject({kind:'fetch',phase:'running'});
});
it('persists normalized fetched dataset and provenance before marking fetch complete',async()=>{
 const {trainer,fetch,artifacts,container}=setup({runId:'f',kind:'fetch',phase:'running',started:Date.now(),deadline:Date.now()+100000,cursor:0});fetch.mockImplementation(async(url:string)=>url.includes('/events')?Response.json({events:[]}):url.endsWith('/status')?Response.json({status:'completed',result:{kind:'fetch'}}):new Response('artifact'));
 await trainer.alarm();expect(artifacts.put.mock.calls.map(c=>c[0])).toEqual(['runs/f/log.jsonl','runs/f/fetch.json','runs/f/dataset.zip']);expect(updateRun).toHaveBeenCalledWith(expect.anything(),'f','completed',null,{kind:'fetch'});expect(container.destroy).toHaveBeenCalledOnce();
});
it('does not prematurely fail a container while bounded startup is in progress',async()=>{
 const {trainer,container,storage}=setup({runId:'f',kind:'fetch',phase:'starting',started:Date.now(),deadline:Date.now()+100000,cursor:0});container.running=false;await trainer.alarm();expect(updateRun).not.toHaveBeenCalled();expect(container.destroy).not.toHaveBeenCalled();expect(storage.setAlarm).toHaveBeenCalled();
});

it('reports persisted occupancy without starting a container',async()=>{
 const {trainer,container}=setup({runId:'legacy',deadline:Date.now()+10000});
 expect(await (await trainer.fetch(new Request('https://trainer/status'))).json()).toEqual({busy:true,runId:'legacy'});
 expect(container.start).not.toHaveBeenCalled();
});
it('does not start a job already claimed by another pool slot',async()=>{
 vi.mocked(claimRun).mockResolvedValue(false);const {trainer,fetch}=setup();
 expect((await trainer.fetch(req('shared'))).status).toBe(409);expect(fetch).not.toHaveBeenCalled();
});

it('retries artifact persistence without reporting completion or destroying the running container',async()=>{
 const {trainer,fetch,artifacts,container,storage}=setup({runId:'persist',phase:'running',started:Date.now(),deadline:Date.now()+100000,cursor:0});
 fetch.mockImplementation(async(url:string)=>url.includes('/events')?Response.json({events:[]}):url.endsWith('/status')?Response.json({status:'completed',result:{accuracy:1}}):new Response('artifact'));
 artifacts.put.mockRejectedValueOnce(new Error('R2 temporarily unavailable'));await trainer.alarm();
 expect(updateRun).not.toHaveBeenCalled();expect(container.destroy).not.toHaveBeenCalled();expect(storage.setAlarm).toHaveBeenCalled();
 await trainer.alarm();expect(updateRun).toHaveBeenCalledWith(expect.anything(),'persist','completed',null,{accuracy:1});expect(container.destroy).toHaveBeenCalledOnce();
});

it('selects the single-pass image for queued legacy recovery and propagates bounded snapshot limits to analysis',async()=>{
 vi.mocked(findRun).mockResolvedValue({status:'queued',job_kind:'analysis',config:JSON.stringify({maxRunSeconds:600}),input_spec:JSON.stringify({datasetKey:'snapshot',limits:{maxFiles:200000,maxImages:100000,maxSnapshotBytes:2*1024**3}})} as any);
 const f=setup();f.container.running=false;f.fetch.mockImplementation(async()=>new Response('{}'));
 expect((await f.trainer.fetch(req('recovery-analysis'))).status).toBe(200);
 expect(f.container.start).toHaveBeenCalledWith({image:'continuation-image',instance:'standard-4',enableInternet:false});
 const calls=vi.mocked(f.fetch).mock.calls as unknown as [string,RequestInit][];
 const payload=JSON.parse(calls.find(([url])=>url.endsWith('/run'))![1].body as string);
 expect(payload.dataLimits).toEqual({maxFiles:200000,maxExtractedBytes:2*1024**3});
});

it('preflights new fetches on a smaller instance while leaving training and old runs on standard-4',async()=>{
 vi.mocked(findRun).mockResolvedValue({status:'queued',job_kind:'fetch',config:JSON.stringify({samplingMode:'adaptive'}),input_spec:JSON.stringify({source:{provider:'kaggle',repository:'owner/images'},limits:{maxSeconds:900,maxDownloadBytes:21474836480,maxImages:2000}})} as any);
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({totalBytes:1000000})));
 try{
 const f=setup();(f.container.images as any).economy='economy-image';f.container.running=false;f.fetch.mockImplementation(async()=>new Response('{}'));
 expect((await f.trainer.fetch(req('small-fetch'))).status).toBe(200);
 expect(f.container.start).toHaveBeenCalledWith(expect.objectContaining({instance:'standard-2',image:'economy-image'}));
 expect(logEvent).toHaveBeenCalledWith(expect.anything(),'small-fetch',0,expect.objectContaining({event:'source_preflight',instance:'standard-2'}));
 }finally{vi.unstubAllGlobals();}
});
it('fails unsupported new imports without starting any container or downloading dataset bytes',async()=>{
 vi.mocked(findRun).mockResolvedValue({status:'queued',job_kind:'fetch',config:JSON.stringify({samplingMode:'adaptive'}),input_spec:JSON.stringify({source:{provider:'huggingface',repository:'owner/text'},limits:{maxSeconds:900,maxDownloadBytes:21474836480,maxImages:2000}})} as any);
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({tags:['task_categories:text-classification']})));
 try{const f=setup();f.container.running=false;expect((await f.trainer.fetch(req('text-fetch'))).status).toBe(500);expect(f.container.start).not.toHaveBeenCalled();expect(f.fetch).not.toHaveBeenCalled();expect(logEvent).toHaveBeenCalledWith(expect.anything(),'text-fetch',1,expect.objectContaining({event:'startup_failed'}));expect(updateRun).toHaveBeenCalledWith(expect.anything(),'text-fetch','failed',expect.stringContaining('Preflight'));}finally{vi.unstubAllGlobals();}
});

it.each(['feature-screen-v1','resnet152-v1'])('selects the updated image for new %s work and passes the original wall-clock deadline',async(trainingProtocol)=>{
 vi.mocked(findRun).mockResolvedValue({status:'queued',job_kind:'analysis',config:JSON.stringify({trainingProtocol,samplingMode:'adaptive',maxRunSeconds:60})} as any);
 const f=setup();f.container.running=false;(f.container.images as any).screening='screen-image';
 f.fetch.mockImplementation(async()=>new Response('{}'));
 expect((await f.trainer.fetch(req('screen-run'))).status).toBe(200);
 expect(f.container.start).toHaveBeenCalledWith({image:'continuation-image',instance:'standard-4',enableInternet:false});
 const call=(f.fetch.mock.calls as any[]).find(([url])=>url.endsWith('/run'));const payload=JSON.parse(call[1].body);
 expect(payload.config.expandSample).toBe(false);expect(payload.analysisDeadline).toBe(f.data.get('active').deadline/1000);expect(payload.maxRunSeconds).toBe(60);
});

function continuationState(){const end=Date.now()-1000;return {runId:'continued',kind:'analysis',phase:'running',started:end-60000,deadline:end,originalDeadline:end,extensionSeconds:60,totalFolds:10,qualityThreshold:.8,cursor:0};}
function grant(state:any,extra={}){return {event:'time_budget_extended',policy:'promising-v1',deadline:(state.originalDeadline+60000)/1000,addedSeconds:60,completedFolds:6,totalFolds:10,bestCVAccuracy:.8,...extra};}
it('recovers an earned extension from logs at the base deadline and persists it across alarms without stacking',async()=>{
 const state=continuationState(),f=setup(state);
 f.fetch.mockImplementation(async(url:string)=>url.includes('/events')?Response.json({events:new URL(url).searchParams.get('after')==='0'?[{sequence:1,event:grant(state)}]:[]}):Response.json({status:'running'}));
 await f.trainer.alarm();expect(f.data.get('active')).toMatchObject({extended:true,deadline:state.originalDeadline+60000,cursor:1});expect(f.container.destroy).not.toHaveBeenCalled();
 await f.trainer.alarm();expect(f.data.get('active').deadline).toBe(state.originalDeadline+60000);expect(updateRun).not.toHaveBeenCalled();
});
it.each([{completedFolds:5},{bestCVAccuracy:.74},{deadline:Date.now()/1000+100000},{totalFolds:20},{addedSeconds:120},{policy:'unknown'}])('rejects invalid extension evidence %j',async(extra)=>{
 const state=continuationState(),f=setup(state);f.fetch.mockImplementation(async(url:string)=>url.includes('/events')?Response.json({events:new URL(url).searchParams.get('after')==='0'?[{sequence:1,event:grant(state,extra)}]:[]}):Response.json({status:'running'}));
 await f.trainer.alarm();expect(f.container.destroy).toHaveBeenCalledOnce();expect(updateRun).toHaveBeenCalledWith(expect.anything(),'continued','failed','Configured job time budget reached');
});
it('keeps legacy/fetch budgets and stops even when container polling fails at expiry',async()=>{
 const state={...continuationState(),kind:'fetch',extensionSeconds:undefined},f=setup(state);f.fetch.mockRejectedValue(new Error('offline'));
 await f.trainer.alarm();expect(f.container.destroy).toHaveBeenCalledOnce();expect(updateRun).toHaveBeenCalledWith(expect.anything(),'continued','failed','Job unreachable at time limit');
});
it('saves completed results observed after deadline and allows bounded artifact retry',async()=>{
 const f=setup(continuationState());f.fetch.mockImplementation(async(url:string)=>url.includes('/events')?Response.json({events:[]}):url.endsWith('/status')?Response.json({status:'completed',result:{accuracy:.9}}):new Response('artifact'));
 f.artifacts.put.mockRejectedValueOnce(new Error('R2 outage'));await f.trainer.alarm();expect(f.container.destroy).not.toHaveBeenCalled();expect(f.data.get('active').artifactDeadline).toBeGreaterThan(Date.now());
 await f.trainer.alarm();expect(updateRun).toHaveBeenCalledWith(expect.anything(),'continued','completed',null,{accuracy:.9});expect(f.container.destroy).toHaveBeenCalledOnce();
});
it('stops at the extended hard limit without granting another extension',async()=>{
 const state={...continuationState(),extended:true},f=setup(state);await f.trainer.alarm();expect(f.container.destroy).toHaveBeenCalledOnce();expect(updateRun).toHaveBeenCalledWith(expect.anything(),'continued','failed','Analysis time budget reached after promising-run extension');
});
it('persists the earned deadline before retryable event-storage failures',async()=>{
 const state=continuationState(),f=setup(state);f.fetch.mockImplementation(async(url:string)=>url.includes('/events')?Response.json({events:new URL(url).searchParams.get('after')==='0'?[{sequence:1,event:grant(state)}]:[]}):Response.json({status:'running'}));
 vi.mocked(logEvent).mockRejectedValueOnce(new Error('R2 offline'));await f.trainer.alarm();expect(f.data.get('active')).toMatchObject({extended:true,cursor:0});expect(f.container.destroy).not.toHaveBeenCalled();
 await f.trainer.alarm();expect(f.data.get('active').cursor).toBe(1);expect(f.data.get('active').deadline).toBe(state.originalDeadline+60000);
});

it('automatically exports measured qualifying runs after freeing the trainer, without approval',async()=>{
 const now=Date.now(),f=setup({runId:'qualified',kind:'analysis',phase:'running',started:now,deadline:now+100000,cursor:0});
 const metrics={holdoutMetrics:{accuracy:.85},holdoutCount:30};
 vi.mocked(findRun).mockResolvedValue({status:'completed',job_kind:'analysis',id:'qualified',name:'Practice images',created_at:'2026-11-18',config:'{}',input_spec:'{"qualityThreshold":0.85}'} as any);
 f.fetch.mockImplementation(async(url:string)=>url.includes('/events')?Response.json({events:[]}):url.endsWith('/status')?Response.json({status:'completed',result:metrics}):new Response('artifact'));
 await f.trainer.alarm();
 expect(f.container.destroy).toHaveBeenCalledOnce();
 await Promise.all(f.background);
 expect(f.artifacts.put.mock.calls.map(c=>c[0])).toEqual(expect.arrayContaining([
  'runs/qualified/deliverables/v1/feasibility-report.pdf','runs/qualified/deliverables/v1/feasibility-notebook.ipynb',
 ]));
});
