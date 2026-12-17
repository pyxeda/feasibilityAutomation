import {DurableObject} from 'cloudflare:workers';
import {z} from 'zod';
import type {Env} from '../types';
import {WorkshopJobs,type WorkshopExperimentJob} from '../repositories/workshop-experiment-jobs';

const CAP=800*1024*1024;
const TIME_LIMIT=8*60_000;
const sha=z.string().regex(/^[a-f0-9]{64}$/);
const runJob=z.object({id:z.string().regex(/^(?:[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/),project_id:z.string().min(1).max(160),source_run_id:z.string().min(1).max(160),
 snapshot_key:z.string().regex(/^runs\/[a-zA-Z0-9_-]{1,160}\/dataset\.zip$/),archive_sha256:sha,manifest_sha256:sha,
 recipe:z.literal('paired-image-robustness-v1'),attempts:z.number().int().min(1).max(2),lease_token:z.uuid()}).strict();
const bytesHash=async(bytes:ArrayBuffer)=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(x=>x.toString(16).padStart(2,'0')).join('');
const jobStatus=z.object({jobId:z.string(),status:z.enum(['running','complete','failed']),error:z.string().nullable().optional()}).strip();
type Active={job:WorkshopExperimentJob;deadline:number;phase:'staging'|'running'};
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
 async alarm(){
  const active=await this.ctx.storage.get<Active>('active');if(!active)return;
  const {job}=active,repo=this.repo();
  try{
   if(Date.now()>=active.deadline)throw Error('Research time budget ended.');
   if(active.phase==='staging'){await this.stage(active);return;}
   if(!await repo.current(job.id,job.lease_token)){await repo.finish(job,'superseded','Technical run or source changed.');await this.stop();return;}
   if(!this.ctx.container?.running)throw Error('Isolated research container stopped before results.');
   await this.ctx.container.setInactivityTimeout(120_000);
   const r=await this.port().fetch('http://container/status',{headers:{authorization:'Bearer '+job.lease_token},signal:AbortSignal.timeout(10000)});
   if(!r.ok)throw Error('Research status unavailable.');
   const status=jobStatus.parse(await r.json());if(status.jobId!==job.id)throw Error('Wrong research job.');
   if(status.status==='running'){await this.ctx.storage.setAlarm(Date.now()+12_000);return;}
   if(status.status==='failed'){await repo.finish(job,'blocked','The pinned dataset or split did not complete the experiment. No scientific verdict.');await this.stop();return;}
   const prefix='workshop/jobs/'+job.id+'/'+job.lease_token+'/';
   let digest='';const artifacts:Record<string,string>={};
   for(const name of ['predictions.csv','split.csv','results.json']){
    const response=await this.port().fetch('http://container/artifacts/'+name,{headers:{authorization:'Bearer '+job.lease_token},signal:AbortSignal.timeout(15000)});
    if(!response.ok||!response.body||Number(response.headers.get('content-length'))>2_000_000){await response.body?.cancel();throw Error('Measured artifact missing or oversized.');}
    const reader=response.body.getReader(),parts:Uint8Array[]=[];let size=0;
    try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>2_000_000)throw Error('Measured artifact oversized.');parts.push(value);}}
    finally{await reader.cancel().catch(()=>{});}
    const data=new Uint8Array(size);let at=0;for(const p of parts){data.set(p,at);at+=p.length;}
    const hash=await bytesHash(data.buffer);
    if(name==='results.json'){
     const proof=z.object({version:z.literal(1),archive_sha256:sha,manifest_sha256:sha,grouped:z.literal(true),splits_disjoint:z.literal(true),
      train_n:z.number().int().min(8).max(2400),test_n:z.number().int().min(8).max(2400),artifacts:z.record(z.string(),sha)}).passthrough().parse(JSON.parse(new TextDecoder().decode(data)));
     if(proof.archive_sha256!==job.archive_sha256||proof.manifest_sha256!==job.manifest_sha256||proof.train_n+proof.test_n>2400||
       proof.artifacts['predictions.csv']!==artifacts['predictions.csv']||proof.artifacts['split.csv']!==artifacts['split.csv'])throw Error('Measured outputs do not match frozen inputs.');
     digest=hash;
    }else artifacts[name]=hash;
    await this.env.ARTIFACTS.put(prefix+name,data);
   }
   if(!digest)throw Error('Measured result checksum missing.');
   await repo.finish(job,'completed','Measured outputs are stored. Publication contribution and venue still require evidence assessment.',digest,prefix+'results.json');
   await this.stop();
  }catch{
   await repo.finish(job,'failed','Cloud research execution could not complete. No scientific verdict.');
   await this.stop();
  }
 }
}
