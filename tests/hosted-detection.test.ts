import {describe,expect,it,vi} from 'vitest';
vi.mock('cloudflare:workers',()=>({DurableObject:class{
 constructor(readonly ctx:unknown,readonly env:unknown){}
}}));
import {DetectionHost} from '../src/worker/services/detection-host';
import {detection} from '../src/worker/routes/detection';
import {computePlan,detectionDraft} from '../src/shared/hosted-detection';
import {Hono} from 'hono';
import type {AppBindings} from '../src/worker/types';

const who='a'.repeat(64),other='b'.repeat(64);
const base={name:'Synthetic boxes',model:'yolo26n',mode:'pilot',imageSize:320,epochs:1,maxImagesPerSplit:80,reviewedGroups:false,removeOverlap:false};
const zip=new Uint8Array([80,75,3,4,1,2,3,4]);
const js=(body:unknown)=>({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
function fixture(config:Record<string,unknown>={}){
 const kv=new Map<string,any>(),objects=new Map<string,Uint8Array>(),calls:{path:string;method?:string;body?:unknown}[]=[];
 const uploads=new Map<string,Map<number,Uint8Array>>();
 let remoteStatus='running',remoteMode='pilot',remoteId='',remoteCorrupt=false;
 const box={
  running:false,images:{base:"test-image"},
  start:vi.fn(()=>{box.running=true;}),
  destroy:vi.fn(async()=>{box.running=false;}),
  setInactivityTimeout:vi.fn(async()=>undefined),
  getTcpPort:()=>({fetch:async(seen:string,init:RequestInit)=>{
   const path=new URL(seen).pathname;
   const body=typeof init.body==='string'?JSON.parse(init.body):undefined;
   calls.push({path,method:init.method,body});
   if(path==='/health')return Response.json({preflight:true,ready:true,models:['yolo26n'],checkpointResume:true});
   if(path==='/v1/runs'){remoteId=body.runId;remoteMode=body.config.mode;return Response.json({ok:true},{status:202});}
   if(path.endsWith('/results.json')){
    const report=JSON.stringify({schemaVersion:1,task:'object-detection',config:{model:'yolo26n',mode:remoteMode},status:remoteCorrupt?'wrong':remoteMode==='preflight'?'validated':remoteStatus,section:{completedEpochs:1}});
    return new Response(report,{headers:{'Content-Length':String(new TextEncoder().encode(report).byteLength)}});
   }
   if(path.endsWith('/resume.tar'))return new Response('checkpoint',{headers:{'Content-Length':'10'}});
   if(path.includes('/input/'))return Response.json({ok:true});
   return Response.json({runId:remoteId,status:remoteStatus,events:[{sequence:1,event:{event:'epoch-finished',completedEpochs:1}}],nextCursor:1});
  }}),
 };
 const store={
  get:async(k:string)=>structuredClone(kv.get(k)),
  put:async(k:string|Record<string,unknown>,v?:unknown)=>{if(typeof k==='string')kv.set(k,structuredClone(v));else for(const [n,val] of Object.entries(k))kv.set(n,structuredClone(val));},
  delete:async(k:string)=>kv.delete(k),setAlarm:vi.fn(async()=>undefined),deleteAlarm:vi.fn(async()=>undefined)
 };
 const r2={
  createMultipartUpload:async(k:string)=>{uploads.set(k,new Map());return {uploadId:'upload'};},
  resumeMultipartUpload:(k:string)=>({
   uploadPart:async(n:number,data:ArrayBuffer)=>{uploads.get(k)!.set(n,new Uint8Array(data));return {partNumber:n,etag:'part-'+n};},
   complete:async(parts:{partNumber:number}[])=>{objects.set(k,Uint8Array.from(parts.flatMap(p=>[...uploads.get(k)!.get(p.partNumber)!])));uploads.delete(k);return {};},
   abort:async()=>{uploads.delete(k);}
  }),
  head:async(k:string)=>objects.has(k)?{size:objects.get(k)!.byteLength}:null,
  get:async(k:string)=>objects.has(k)?{size:objects.get(k)!.byteLength,body:new Response(new Uint8Array(objects.get(k)!)).body}:null,
  put:async(k:string,body:BodyInit)=>{const data=new Uint8Array(await new Response(body).arrayBuffer());objects.set(k,data);return {size:data.byteLength};},
  list:async({prefix}:{prefix:string})=>({truncated:false,objects:[...objects.keys()].filter(k=>k.startsWith(prefix)).map(key=>({key}))}),
  delete:async(k:string|string[])=>{for(const x of Array.isArray(k)?k:[k])objects.delete(x);},
 };
 const f=new DetectionHost({storage:store,container:box,blockConcurrencyWhile:<T>(fn:()=>Promise<T>)=>fn()} as any,{DETECTION_HOSTED_ENABLED:'true',DETECTION_HOSTED_MODELS:'yolo26n',ARTIFACTS:r2,...config} as any);
 const req=(path:string,init:RequestInit={},owner=who)=>{
  const h=new Headers(init.headers);h.set('X-Detection-Owner',owner);
  return f.fetch(new Request('https://internal'+path,{...init,headers:h}));
 };
 const create=async(v=base,owner=who)=>{
  const r=await req('/runs',js(v),owner);expect(r.status).toBe(201);return (await r.json() as {id:string}).id;
 };
 const prepare=async(id:string,owner=who)=>{
  const start=await req(`/runs/${id}/multipart`,js({size:zip.byteLength}),owner);expect(start.status).toBe(200);
  const part=await req(`/runs/${id}/multipart/1`,{method:'PUT',body:zip,headers:{'Content-Length':String(zip.byteLength)}},owner);
  expect(part.status).toBe(200);const receipt=await part.json();
  const finish=await req(`/runs/${id}/multipart/complete`,js({parts:[receipt]}),owner);expect(finish.status).toBe(200);
 };
 const job=async(id:string)=>(await (await req('/runs/'+id)).json()) as Record<string,any>;
 return {f,req,prepare,create,job,kv,box,r2,objects,calls,status:(s:string)=>{remoteStatus=s;},corrupt:()=>{remoteCorrupt=true;}};
}
describe('Hosted detection',()=>{
 it('bounds pilot, full and preflight settings',()=>{
  expect(detectionDraft.safeParse({...base,epochs:40}).success).toBe(false);
  expect(detectionDraft.safeParse({...base,mode:'full',epochs:50,reviewedGroups:false}).success).toBe(false);
  expect(detectionDraft.safeParse({...base,mode:'full',epochs:50,maxImagesPerSplit:0,reviewedGroups:true}).success).toBe(true);
  expect(computePlan(detectionDraft.parse(base)).maxRunSeconds).toBe(900);
 });
 it('rejects oversized YOLOX pilots before creating a run or writing data',async()=>{
  const x=fixture({DETECTION_HOSTED_MODELS:'yolox-nano,yolo26n'});
  const bad=await x.req('/runs',js({...base,model:'yolox-nano',maxImagesPerSplit:1000}));
  expect(bad.status).toBe(400);expect(await bad.json()).toMatchObject({error:expect.stringContaining('500')});
  expect(x.kv.size).toBe(0);expect(x.objects.size).toBe(0);
  expect((await x.req('/runs',js({...base,model:'yolox-nano',maxImagesPerSplit:500}))).status).toBe(201);
  expect((await x.req('/runs',js({...base,maxImagesPerSplit:1000}))).status).toBe(201);
 });
 it('blocks cross-owner access and refuses training without approved models',async()=>{
  const x=fixture({DETECTION_HOSTED_MODELS:''}),preflight={...base,mode:'preflight',maxImagesPerSplit:0};
  expect((await x.req('/runs',js(base))).status).toBe(503);const id=await x.create(preflight);
  expect((await x.req('/runs/'+id,{},other)).status).toBe(404);
  expect((await x.req('/runs/'+id+'/results',{},other)).status).toBe(404);
  expect((await x.req('/runs/'+id+'/start',js({}),other)).status).toBe(404);
  await x.prepare(id);
  expect((await x.req('/runs/'+id+'/start',js({}))).status).toBe(202);
  await x.f.alarm();x.status('completed');await x.f.alarm();
  expect((await x.job(id)).phase).toBe('completed');
  expect((await x.req('/runs/'+id+'/results')).status).toBe(200);
  expect(x.box.destroy).toHaveBeenCalledOnce();
 });
 it('limits cloud compute to one slot, seals inputs and cancels safely',async()=>{
  const x=fixture(),id=await x.create(),id2=await x.create(base,other);
  await x.prepare(id);await x.prepare(id2,other);
  expect((await x.req('/runs/'+id+'/start',js({}))).status).toBe(202);
  expect((await x.req('/runs/'+id+'/start',js({}))).status).toBe(202);
  expect((await x.req('/runs/'+id2+'/start',js({}),other)).status).toBe(409);
  await x.f.alarm();
  expect(x.box.start).toHaveBeenCalledWith(expect.objectContaining({enableInternet:false,instance:'standard-1'}));
  expect((await x.req('/runs/'+id+'/multipart',js({size:8}))).status).toBe(409);
  x.status('running');await x.f.alarm();expect((await x.job(id)).runningEpochs).toBe(1);
  await x.req('/runs/'+id+'/cancel',js({}));await x.f.alarm();
  expect((await x.job(id)).phase).toBe('cancelled');
  expect(x.box.destroy).toHaveBeenCalledOnce();
  expect((await x.req('/runs/'+id2+'/start',js({}),other)).status).toBe(202);
 });
 it('stores the verified paused receipt and checkpoint before destruction and restages them on manual resume',async()=>{
  const x=fixture(),id=await x.create({...base,mode:'full',epochs:3,maxImagesPerSplit:0,reviewedGroups:true});
  await x.prepare(id);
  expect((await x.req('/runs/'+id+'/start',js({}))).status).toBe(400);
  const sidecar='image,group\n';await x.req('/runs/'+id+'/inputs/groups.csv',{method:'PUT',body:sidecar,headers:{'Content-Length':String(sidecar.length)}});
  await x.req('/runs/'+id+'/start',js({}));await x.f.alarm();x.status('paused');await x.f.alarm();
  expect(await x.job(id)).toMatchObject({phase:'paused',hasReceipt:true,canResume:true,completedEpochs:1});
  expect(x.objects.has(`detection/${id}/attempt-1/resume.tar`)).toBe(true);
  const before=x.calls.length;
  expect(x.box.running).toBe(false);
  expect((await x.req('/runs/'+id+'/resume',js({}))).status).toBe(202);await x.f.alarm();
  expect(x.calls.slice(before).some(c=>c.path.endsWith('/input/resume.tar'))).toBe(true);
  expect(x.calls.at(-1)?.body).toMatchObject({runId:id,resume:true});
  x.status('completed');await x.f.alarm();
  expect(await x.job(id)).toMatchObject({phase:'completed',hasReceipt:true,canResume:false});
  expect(x.objects.has(`detection/${id}/attempt-1/resume.tar`)).toBe(false);
 });
 it('never publishes a malformed receipt and eventually releases the compute slot',async()=>{
  const x=fixture(),id=await x.create();await x.prepare(id);await x.req('/runs/'+id+'/start',js({}));await x.f.alarm();
  x.corrupt();x.status('completed');await x.f.alarm();await x.f.alarm();await x.f.alarm();
  expect((await x.job(id)).phase).toBe('failed');expect((await x.job(id)).hasReceipt).toBe(false);expect(x.box.running).toBe(false);
 });
 it('injects the authenticated user boundary and drops any caller-supplied owner header',async()=>{
  const app=new Hono<AppBindings>();
  app.use('*',async(c,next)=>{if(c.req.header('X-Test')==='service')c.set('identity',{kind:'service',email:'service:test',subject:'s',displayName:'Service'});else c.set('identity',{email:'test@example.com',subject:'u',displayName:'Tester'});await next();});
  app.route('/api/detection',detection);let owner='';
  const env={DETECTION_HOSTED_ENABLED:'true',DETECTION_HOST:{idFromName:()=>1,get:()=>({fetch:async(r:Request)=>{owner=r.headers.get('X-Detection-Owner')??'';return Response.json({ok:true});}})}} as any;
  expect((await app.request('https://example.test/api/detection/config',{headers:{'X-Test':'service'}},env)).status).toBe(403);
  expect((await app.request('https://example.test/api/detection/config',{headers:{'X-Detection-Owner':other}},env)).status).toBe(200);
  expect(owner).toMatch(/^[a-f0-9]{64}$/);expect(owner).not.toBe(other);
 });
});
