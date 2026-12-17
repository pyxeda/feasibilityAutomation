import {DurableObject} from 'cloudflare:workers';
import {z} from 'zod';
import type {Env} from '../types';
import {WorkshopJobs,type WorkshopExperimentJob} from '../repositories/workshop-experiment-jobs';
import {reconcileCompletedWorkshopJob} from './workshop-evidence-integration';
import type {MeasuredReceipt} from './workshop-evidence-reconcile';

const CAP=800*1024*1024;
const TIME_LIMIT=8*60_000;
const sha=z.string().regex(/^[a-f0-9]{64}$/);
const runJob=z.object({id:z.string().regex(/^(?:[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/),project_id:z.string().min(1).max(160),source_run_id:z.string().min(1).max(160),
 snapshot_key:z.string().regex(/^runs\/[a-zA-Z0-9_-]{1,160}\/dataset\.zip$/),archive_sha256:sha,manifest_sha256:sha,
 recipe:z.literal('paired-image-robustness-v1'),attempts:z.number().int().min(1).max(2),lease_token:z.uuid()}).strict();
const bytesHash=async(bytes:ArrayBuffer)=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(x=>x.toString(16).padStart(2,'0')).join('');
const jobStatus=z.object({jobId:z.string(),status:z.enum(['running','complete','failed']),error:z.string().nullable().optional()}).strip();
const outputNames=['predictions.csv','split.csv','results.json'] as const;
type Active={job:WorkshopExperimentJob;deadline:number;phase:'staging'|'running'|'collecting'|'reconciling';index?:number;hashes?:Record<string,string>;failures?:number;receipt?:MeasuredReceipt};
export async function dispatchWorkshopExperiment(env:Env){
 if(env.ENVIRONMENT!=='production'||env.WORKSHOP_EXPERIMENTS_ENABLED!=='true'||!env.WORKSHOP_EXECUTOR)return;
 const repo=new WorkshopJobs(env),job=await repo.claim();if(!job)return;
 try{
  const r=await env.WORKSHOP_EXECUTOR.getByName(job.id).fetch('https://workshop.internal/start',{method:'POST',body:JSON.stringify(job)});
  await r.body?.cancel();
  if(!r.ok)await repo.finish(job,'failed','Could not start the isolated experiment; no research conclusion.');
 }catch{await repo.finish(job,'failed','Experiment dispatch was interrupted; no research conclusion.');}
}
export class WorkshopExecutor extends DurableObject<Env>{
 private repo(){return new WorkshopJobs(this.env);}
 private port(){return this.ctx.container!.getTcpPort(8080);}
 private async sendObject(obj:R2ObjectBody,path:string,job:WorkshopExperimentJob,checksum:string){
  // A FixedLengthStream is required for the TCP bridge to reliably send Content-Length.
  const stream=new FixedLengthStream(obj.size), controller=new AbortController(), timeout=setTimeout(()=>controller.abort(),120_000);
  const pumping=obj.body.pipeTo(stream.writable,{signal:controller.signal});
  try{
   const sending=this.port().fetch('http://container/input/'+path,{method:'PUT',headers:{'content-type':'application/octet-stream',authorization:'Bearer '+job.lease_token,'X-Job-Id':job.id,'X-Content-SHA256':checksum},body:stream.readable,signal:controller.signal});
   const r=await sending;await r.body?.cancel();if(!r.ok)throw Error('Input staging rejected.');
   await pumping;
  }finally{clearTimeout(timeout);controller.abort();await pumping.catch(()=>{});}
 }
 private async stop(){
  try{if(this.ctx.container?.running)await this.ctx.container.destroy();}
  finally{await this.ctx.storage.delete('active');await this.ctx.storage.deleteAlarm();}
 }
 async fetch(r:Request){
  if(r.method!=='POST'||new URL(r.url).pathname!=='/start'||this.env.WORKSHOP_EXPERIMENTS_ENABLED!=='true')return new Response(null,{status:404});
  const parsed=runJob.safeParse(await r.json().catch(()=>null));
  if(!parsed.success)return new Response(null,{status:400});
  const job=parsed.data,repo=this.repo();
  const accepted=await this.ctx.blockConcurrencyWhile(async()=>{
   const old=await this.ctx.storage.get<Active>('active');
   if(old)return old.job.lease_token===job.lease_token?'duplicate':'occupied';
   await this.ctx.storage.put('active',{job,deadline:Date.now()+TIME_LIMIT,phase:'staging'} satisfies Active);
   await this.ctx.storage.setAlarm(Date.now()+1000);return 'accepted';
  });
  return new Response(null,{status:accepted==='occupied'?409:202});
 }
 private async stage(active:Active){
  const {job}=active,repo=this.repo(),container=this.ctx.container;
  if(!await repo.current(job.id,job.lease_token)){await repo.finish(job,'superseded','Technical run or source changed.');await this.stop();return;}
  if(!container)throw Error('No hosted container binding.');
  const [archive,manifest]=await Promise.all([this.env.ARTIFACTS.get(job.snapshot_key),this.env.ARTIFACTS.get('workshop/input/manifests/'+job.manifest_sha256+'.csv')]);
  if(!archive||!manifest||archive.size<=0||archive.size>CAP||manifest.size<=0||manifest.size>512_000){
   await archive?.body.cancel();await manifest?.body.cancel();await repo.finish(job,'blocked','Pinned archive or audited split manifest missing or too large; no experiment ran.');await this.stop();return;
  }
  if(!container.running)container.start({image:container.images.base,instance:'standard-2',enableInternet:false,env:{RESEARCH_PROBE_TOKEN:job.lease_token}});
  await container.setInactivityTimeout(180_000);
  let ready=false;
  for(let i=0;i<55&&Date.now()<active.deadline;i++){
   try{const health=await this.port().fetch('http://container/health',{signal:AbortSignal.timeout(2500)});ready=health.ok;await health.body?.cancel();if(ready)break;}catch{ /* startup */ }
   await new Promise(resolve=>setTimeout(resolve,1000));
  }
  if(!ready){await archive.body.cancel();await manifest.body.cancel();throw Error('Workshop container did not become healthy.');}
  await this.sendObject(archive,'archive',job,job.archive_sha256);await this.sendObject(manifest,'manifest',job,job.manifest_sha256);
  const response=await this.port().fetch('http://container/run',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+job.lease_token},body:JSON.stringify({jobId:job.id,archiveSha256:job.archive_sha256,manifestSha256:job.manifest_sha256,allowImageSplit:false}),signal:AbortSignal.timeout(8000)});
  await response.body?.cancel();if(!response.ok)throw Error('Experiment start rejected; check pinned digest and manifest.');
  await this.ctx.storage.put('active',{...active,phase:'running'});
  await this.ctx.storage.setAlarm(Date.now()+12_000);
 }
 private async finishMeasured(active:Active){
  const {job,receipt}=active;
  if(!receipt)throw Error('Completed workshop receipt missing.');
  // Idempotent on the current running lease; repeats after a successful D1 response are harmless.
  // Leave any uncertain D1 result to normal Durable Object alarm retries. Do not mark this run failed or retrain.
  await this.repo().finish(job,'completed','Measured outputs are stored. Publication contribution and venue still require evidence assessment.',receipt.resultSha256,receipt.resultKey);
  try{await reconcileCompletedWorkshopJob(this.env,job.id,receipt);}
  catch{
   const attempts=(active.failures??0)+1;
   if(attempts<=3){
    await this.ctx.storage.transaction(async t=>{
     await t.put('active',{...active,failures:attempts});
     await t.setAlarm(Date.now()+attempts*10_000);
    });return;
   }
   // While no evidence is committed, the ordinary measured report remains available.
   console.warn('Workshop evidence reconciliation exhausted retries.',{jobId:job.id});
  }
  await this.stop();
 }
 async alarm(){
  const active=await this.ctx.storage.get<Active>('active');if(!active)return;
  const {job}=active,repo=this.repo();
  if(active.phase==='reconciling'){await this.finishMeasured(active);return;}
  try{
   if(Date.now()>=active.deadline)throw Error('Research time budget ended.');
   if(active.phase==='staging'){await this.stage(active);return;}
   if(!await repo.current(job.id,job.lease_token)){await repo.finish(job,'superseded','Technical run or source changed.');await this.stop();return;}
   if(!this.ctx.container?.running)throw Error('Isolated research container stopped before results.');
   await this.ctx.container.setInactivityTimeout(120_000);
   if(active.phase==='running'){
    const r=await this.port().fetch('http://container/status',{headers:{authorization:'Bearer '+job.lease_token},signal:AbortSignal.timeout(10000)});
    if(!r.ok){await r.body?.cancel();throw Error('Research status unavailable.');}
    const status=jobStatus.parse(await r.json());if(status.jobId!==job.id)throw Error('Wrong research job.');
    if(status.status==='running'){
     await this.ctx.storage.put('active',{...active,failures:0});await this.ctx.storage.setAlarm(Date.now()+12_000);return;
    }
    if(status.status==='failed'){await repo.finish(job,'blocked','The pinned dataset or split did not complete the experiment. No scientific verdict.');await this.stop();return;}
    await this.ctx.storage.put('active',{...active,phase:'collecting',index:0,hashes:{},failures:0});
    await this.ctx.storage.setAlarm(Date.now()+5_000);return;
   }
   // Read one artifact per alarm, persist verified partial receipts, and retry a transient
   // bridge failure without rerunning a completed experiment or publishing partial evidence.
   const index=active.index??0,name=outputNames[index],hashes=active.hashes??{};
   if(!name)throw Error('Artifact cursor invalid.');
   const prefix='workshop/jobs/'+job.id+'/'+job.lease_token+'/';
   const response=await this.port().fetch('http://container/artifacts/'+name,{headers:{authorization:'Bearer '+job.lease_token},signal:AbortSignal.timeout(15000)});
   if(!response.ok||!response.body||Number(response.headers.get('content-length'))>2_000_000){await response.body?.cancel();throw Error('Measured artifact missing or oversized.');}
   const reader=response.body.getReader(),parts:Uint8Array[]=[];let size=0;
   try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>2_000_000)throw Error('Measured artifact oversized.');parts.push(value);}}
   finally{await reader.cancel().catch(()=>{});}
   const data=new Uint8Array(size);let at=0;for(const part of parts){data.set(part,at);at+=part.length;}
   const digest=await bytesHash(data.buffer);
   if(name==='results.json'){
    const proof=z.object({version:z.literal(1),archive_sha256:sha,manifest_sha256:sha,grouped:z.literal(true),splits_disjoint:z.literal(true),
     train_n:z.number().int().min(8).max(2400),test_n:z.number().int().min(8).max(2400),artifacts:z.record(z.string(),sha)}).passthrough().parse(JSON.parse(new TextDecoder().decode(data)));
    if(proof.archive_sha256!==job.archive_sha256||proof.manifest_sha256!==job.manifest_sha256||proof.train_n+proof.test_n>2400||
       proof.artifacts['predictions.csv']!==hashes['predictions.csv']||proof.artifacts['split.csv']!==hashes['split.csv']){
      await repo.finish(job,'blocked','The measured result failed integrity checks. No scientific verdict.');await this.stop();return;
    }
   }
   await this.env.ARTIFACTS.put(prefix+name,data);
   if(name==='results.json'){
    // Commit the intent and its follow-up alarm atomically before closing the measurement lease.
    // Recovery reuses the immutable verified receipt and never asks the trainer for it again.
    await this.ctx.storage.transaction(async t=>{
     await t.put('active',{...active,phase:'reconciling',receipt:{resultKey:prefix+'results.json',resultSha256:digest},failures:0} satisfies Active);
     await t.setAlarm(Date.now()+1000);
    });return;
   }
   await this.ctx.storage.put('active',{...active,index:index+1,hashes:{...hashes,[name]:digest},failures:0});
   await this.ctx.storage.setAlarm(Date.now()+5_000);
  }catch{
   const failures=(active.failures??0)+1;
   if(active.phase!=='staging'&&this.ctx.container?.running&&failures<=3&&Date.now()+20_000<active.deadline){
    await this.ctx.storage.put('active',{...active,failures});await this.ctx.storage.setAlarm(Date.now()+failures*5_000);return;
   }
   await repo.finish(job,'failed',active.phase==='collecting'?'Training completed but its output could not be verified. No scientific verdict.':'Cloud research execution could not complete. No scientific verdict.');
   await this.stop();
  }
 }
}
