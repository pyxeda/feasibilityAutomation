import {DurableObject} from 'cloudflare:workers';
import {z} from 'zod';
import type {Env} from '../types';
import {WorkshopJobs,workshopConcurrency,type WorkshopExperimentJob} from '../repositories/workshop-experiment-jobs';
import {reconcileCompletedWorkshopJob} from './workshop-evidence-integration';
import type {MeasuredReceipt} from './workshop-evidence-reconcile';

const CAP=800*1024*1024;
const TIME_LIMIT=8*60_000;
const sha=z.string().regex(/^[a-f0-9]{64}$/);
const workshopJobId=z.string().regex(/^(?:[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/);
const leaseIdentity=z.object({id:workshopJobId,lease_token:z.uuid()}).strict();
const runJob=z.object({id:workshopJobId,project_id:z.string().min(1).max(160),source_run_id:z.string().min(1).max(160),
 snapshot_key:z.string().regex(/^runs\/[a-zA-Z0-9_-]{1,160}\/dataset\.zip$/),archive_sha256:sha,manifest_sha256:sha,
 recipe:z.literal('paired-image-robustness-v1'),attempts:z.number().int().min(1).max(2),lease_token:z.uuid()}).strict();
const bytesHash=async(bytes:ArrayBuffer)=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(x=>x.toString(16).padStart(2,'0')).join('');
const jobStatus=z.object({jobId:z.string(),status:z.enum(['running','complete','failed']),error:z.string().nullable().optional()}).strip();
const outputNames=['predictions.csv','split.csv','results.json'] as const;
type Active={job:WorkshopExperimentJob;deadline:number;phase:'staging'|'running'|'collecting'|'reconciling';index?:number;hashes?:Record<string,string>;failures?:number;receipt?:MeasuredReceipt};
export async function dispatchWorkshopExperiment(env:Env){
 if(env.ENVIRONMENT!=='production'||env.WORKSHOP_EXPERIMENTS_ENABLED!=='true'||!env.WORKSHOP_EXECUTOR)return;
 const repo=new WorkshopJobs(env),executor=env.WORKSHOP_EXECUTOR,limit=workshopConcurrency(env.WORKSHOP_EXPERIMENT_CONCURRENCY);
 const send=async (path:'expire'|'start',job:{id:string;lease_token:string})=>{
  try{
   const r=await executor.getByName(job.id).fetch('https://workshop.internal/'+path,{method:'POST',body:JSON.stringify(job),signal:AbortSignal.timeout(12_000)});
   await r.body?.cancel();
   if(!r.ok)console.warn('Workshop dispatch response not accepted.',{jobId:job.id,path,status:r.status});
  }catch{console.warn('Workshop dispatch confirmation unavailable; lease retained.',{jobId:job.id,path});}
 };
 // Never release uncertain capacity in Cron: only the owning DO knows the
 // physical container stopped. Dead leases are retried on subsequent ticks.
 await Promise.all((await repo.expired()).map(job=>send('expire',job)));
 const sends:Promise<void>[]=[];
 for(let i=0;i<limit;i++){
  const job=await repo.claim(limit);if(!job)break;
  sends.push(send('start',job));
 }
 await Promise.all(sends);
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
 private async destroyCompute(){
  const container=this.ctx.container;
  if(container?.running){await container.destroy();if(container.running)throw Error('Workshop container still stopping.');}
 }
 private async clearCompletion(){
  await this.ctx.storage.transaction(async t=>{await t.delete('active');await t.deleteAlarm();});
 }
 private async saveActive(active:Active,when:number){
  await this.ctx.storage.transaction(async t=>{
   const latest=await t.get<Active>('active');
   if(latest?.job.lease_token!==active.job.lease_token)return;
   await t.put('active',active);await t.setAlarm(when);
  });
 }
 private async terminal(job:WorkshopExperimentJob,status:'blocked'|'failed'|'superseded',message:string){
  await this.ctx.blockConcurrencyWhile(async()=>{
   const active=await this.ctx.storage.get<Active>('active');
   if(active?.job.lease_token!==job.lease_token)return;
   // The D1 active count can drop only after physical teardown. Forget this
   // stopped attempt first so a subsequent claim sees a free executor.
   await this.destroyCompute();
   await this.clearCompletion();
   const repo=this.repo();
   if(await repo.isExpired(job.id,job.lease_token))await repo.finishExpired(job.id,job.lease_token);
   else await repo.finish(job,status,message);
  });
 }
 private owns(jobId:string){
  return !!this.env.WORKSHOP_EXECUTOR?.idFromName(jobId).equals(this.ctx.id);
 }
 private async expire(job:{id:string;lease_token:string}){
  return this.ctx.blockConcurrencyWhile(async()=>{
   const repo=this.repo();
   if(!await repo.isExpired(job.id,job.lease_token))return new Response(null,{status:204});
   const active=await this.ctx.storage.get<Active>('active');
   if(active&&(active.job.id!==job.id||active.job.lease_token!==job.lease_token))return new Response(null,{status:409});
   // A verified result already staged for reconciliation is not an abandoned experiment.
   if(active?.phase==='reconciling'){
    await this.ctx.storage.setAlarm(Date.now()+1000);
    return new Response(null,{status:202});
   }
   await this.destroyCompute();
   await this.clearCompletion();
   await repo.finishExpired(job.id,job.lease_token);
   return new Response(null,{status:204});
  });
 }
 async fetch(r:Request){
  const path=new URL(r.url).pathname;
  if(r.method!=='POST'||this.env.WORKSHOP_EXPERIMENTS_ENABLED!=='true')return new Response(null,{status:404});
  if(path==='/expire'){
   const exp=leaseIdentity.safeParse(await r.json().catch(()=>null));
   return exp.success&&this.owns(exp.data.id)?this.expire(exp.data):new Response(null,{status:400});
  }
  if(path!=='/start')return new Response(null,{status:404});
  const parsed=runJob.safeParse(await r.json().catch(()=>null));
  if(!parsed.success||!this.owns(parsed.data.id))return new Response(null,{status:400});
  const job=parsed.data,repo=this.repo();
  const accepted=await this.ctx.blockConcurrencyWhile(async()=>{
   const old=await this.ctx.storage.get<Active>('active');
   if(old)return old.job.lease_token===job.lease_token?'duplicate':'occupied';
   if(!await repo.current(job.id,job.lease_token))return 'stale';
   await this.ctx.storage.transaction(async t=>{
    await t.put('active',{job,deadline:Date.now()+TIME_LIMIT,phase:'staging'} satisfies Active);
    await t.setAlarm(Date.now()+1000);
   });return 'accepted';
  });
  return new Response(null,{status:accepted==='occupied'||accepted==='stale'?409:202});
 }
 private async stage(active:Active){
  const {job}=active,repo=this.repo(),container=this.ctx.container;
  if(!await repo.current(job.id,job.lease_token)){await this.terminal(job,'superseded','Technical run, frozen plan or source changed.');return;}
  if(!container)throw Error('No hosted container binding.');
  const [archive,manifest]=await Promise.all([this.env.ARTIFACTS.get(job.snapshot_key),this.env.ARTIFACTS.get('workshop/input/manifests/'+job.manifest_sha256+'.csv')]);
  if(!archive||!manifest||archive.size<=0||archive.size>CAP||manifest.size<=0||manifest.size>512_000){
   await archive?.body.cancel();await manifest?.body.cancel();await this.terminal(job,'blocked','Pinned archive or audited split manifest missing or too large; no experiment ran.');return;
  }
  const started=await this.ctx.blockConcurrencyWhile(async()=>{
   const latest=await this.ctx.storage.get<Active>('active');
   if(latest?.job.lease_token!==job.lease_token||!await repo.current(job.id,job.lease_token))return false;
   if(!container.running)container.start({image:container.images.base,instance:'standard-2',enableInternet:false,env:{RESEARCH_PROBE_TOKEN:job.lease_token}});
   await container.setInactivityTimeout(180_000);return true;
  });
  if(!started){await archive.body.cancel();await manifest.body.cancel();return;}
  let ready=false;
  for(let i=0;i<55&&Date.now()<active.deadline;i++){
   try{const health=await this.port().fetch('http://container/health',{signal:AbortSignal.timeout(2500)});ready=health.ok;await health.body?.cancel();if(ready)break;}catch{ /* startup */ }
   await new Promise(resolve=>setTimeout(resolve,1000));
  }
  if(!ready){await archive.body.cancel();await manifest.body.cancel();throw Error('Workshop container did not become healthy.');}
  await this.sendObject(archive,'archive',job,job.archive_sha256);await this.sendObject(manifest,'manifest',job,job.manifest_sha256);
  const response=await this.port().fetch('http://container/run',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+job.lease_token},body:JSON.stringify({jobId:job.id,archiveSha256:job.archive_sha256,manifestSha256:job.manifest_sha256,allowImageSplit:false}),signal:AbortSignal.timeout(8000)});
  await response.body?.cancel();if(!response.ok)throw Error('Experiment start rejected; check pinned digest and manifest.');
  await this.saveActive({...active,phase:'running'},Date.now()+12_000);
 }
 private async finishMeasured(active:Active){
  const {job,receipt}=active;
  if(!receipt)throw Error('Completed workshop receipt missing.');
  // Idempotent on the current running lease; repeats after a successful D1 response are harmless.
  // Leave any uncertain D1 result to normal Durable Object alarm retries. Do not mark this run failed or retrain.
  await this.destroyCompute();
  await this.repo().finish(job,'completed','Measured outputs are stored. Publication contribution and venue still require evidence assessment.',receipt.resultSha256,receipt.resultKey);
  try{await reconcileCompletedWorkshopJob(this.env,job.id,receipt);}
  catch{
   const attempts=(active.failures??0)+1;
   if(attempts<=3){
    await this.saveActive({...active,failures:attempts},Date.now()+attempts*10_000);return;
   }
   // While no evidence is committed, the ordinary measured report remains available.
   console.warn('Workshop evidence reconciliation exhausted retries.',{jobId:job.id});
  }
  await this.clearCompletion();
 }
 async alarm(){
  const active=await this.ctx.storage.get<Active>('active');if(!active)return;
  const {job}=active,repo=this.repo();
  if(active.phase==='reconciling'){await this.finishMeasured(active);return;}
  try{
   if(Date.now()>=active.deadline)throw Error('Research time budget ended.');
   if(active.phase==='staging'){await this.stage(active);return;}
   if(!await repo.current(job.id,job.lease_token)){await this.terminal(job,'superseded','Technical run, frozen plan or source changed.');return;}
   if(!this.ctx.container?.running)throw Error('Isolated research container stopped before results.');
   await this.ctx.container.setInactivityTimeout(120_000);
   if(active.phase==='running'){
    const r=await this.port().fetch('http://container/status',{headers:{authorization:'Bearer '+job.lease_token},signal:AbortSignal.timeout(10000)});
    if(!r.ok){await r.body?.cancel();throw Error('Research status unavailable.');}
    const status=jobStatus.parse(await r.json());if(status.jobId!==job.id)throw Error('Wrong research job.');
    if(status.status==='running'){
     await this.saveActive({...active,failures:0},Date.now()+12_000);return;
    }
    if(status.status==='failed'){await this.terminal(job,'blocked','The pinned dataset or split did not complete the experiment. No scientific verdict.');return;}
    await this.saveActive({...active,phase:'collecting',index:0,hashes:{},failures:0},Date.now()+5_000);return;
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
      await this.terminal(job,'blocked','The measured result failed integrity checks. No scientific verdict.');return;
    }
   }
   await this.env.ARTIFACTS.put(prefix+name,data);
   if(name==='results.json'){
    // Commit the intent and its follow-up alarm atomically before closing the measurement lease.
    // Recovery reuses the immutable verified receipt and never asks the trainer for it again.
    await this.saveActive({...active,phase:'reconciling',receipt:{resultKey:prefix+'results.json',resultSha256:digest},failures:0},Date.now()+1000);return;
   }
   await this.saveActive({...active,index:index+1,hashes:{...hashes,[name]:digest},failures:0},Date.now()+5_000);
  }catch{
   const failures=(active.failures??0)+1;
   if(active.phase!=='staging'&&this.ctx.container?.running&&failures<=3&&Date.now()+20_000<active.deadline){
    await this.saveActive({...active,failures},Date.now()+failures*5_000);return;
   }
   await this.terminal(job,'failed',active.phase==='collecting'?'Training completed but its output could not be verified. No scientific verdict.':'Cloud research execution could not complete. No scientific verdict.');
  }
 }
}
