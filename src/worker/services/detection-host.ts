import {DurableObject} from 'cloudflare:workers';
import type {Env} from '../types';
import {computePlan,detectionDraft,detectionStateForAction,interpretHostedConfig,hostedZipStart,hostedZipFinish,type DetectionDraft,type DetectionStatus} from '../../shared/hosted-detection';
import {DATASET_PART_BYTES,expectedPartSize,isCompletePartList} from '../../shared/multipart-upload';

type Job={id:string;owner:string;actorToken:string;createdAt:number;updatedAt:number;phase:DetectionStatus;attempt:number;input:DetectionDraft;bytes?:number;upload?:{id?:string;size:number;phase:'opening'|'open'|'sealing'|'aborting'};extra?:Partial<Record<InputKind,number>>;receipt?:string;resume?:string;detail?:string;completedEpochs?:number;runningEpochs?:number;approxSeconds?:number};
type Active={id:string;attempt:number;queuedAt:number;deadline:number;stage:'active'|'cleanup';retry:number;cursor?:number};
type InputKind='manifest.json'|'groups.csv';
type TrainerState={runId?:string;status?:string;phase?:string;artifacts?:string[];completedEpochs?:number;events?:{sequence:number;event?:Record<string,unknown>}[];nextCursor?:number};
const extraLimit:Record<InputKind,number>={'manifest.json':8*1024**2,'groups.csv':16*1024**2};
const maxReport=2*1024**2,maxResume=600*1024**2;
const json=(status:number,value:unknown)=>Response.json(value,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const fail=(status:number,error:string)=>json(status,{error});
const key=(id:string)=>'job:'+id;
const blobKey=(id:string,name:string)=>`detection/${id}/${name}`;
const latest=(who:string)=>`owner:${who}:latest`;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
function publicJob(job:Job){
 const {id,createdAt,updatedAt,phase,attempt,input,bytes,detail,completedEpochs,runningEpochs,approxSeconds,receipt}=job;
 return {id,createdAt,updatedAt,phase,attempt,input,bytes,detail,completedEpochs,runningEpochs,approxSeconds,hasReceipt:!!receipt,canResume:!!job.resume&&['paused','failed','cancelled'].includes(phase)};
}
function knownSize(r:Request|Response){const n=Number(r.headers.get('content-length'));return Number.isSafeInteger(n)&&n>0?n:0;}
function safeStatus(error:unknown){
 const reason=error instanceof Error?error.message:'';
 const allowed=['The selected model is not available on this cloud runner.','The cloud trainer did not become ready.','Dataset was not sealed correctly.','The cloud trainer stopped before the run finished.','The cloud trainer reached its time limit.','The detector did not publish a usable receipt.','The detector did not publish a resumable checkpoint.','This detection job could not prepare its inputs.','The detection trainer could not start this run.'];
 return allowed.includes(reason)?reason:'The cloud detector could not finish this section. Review inputs and try a new run.';
}
export class DetectionHost extends DurableObject<Env>{
 private async job(id:string){return this.ctx.storage.get<Job>(key(id));}
 private async write(job:Job,phase=job.phase){job.phase=phase;job.updatedAt=Date.now();await this.ctx.storage.put(key(job.id),job);}
 private async current(active:Active){const now=await this.ctx.storage.get<Active>('active');return now?.id===active.id&&now.attempt===active.attempt&&now.stage==='active';}
 private async mayContinue(active:Active){return await this.current(active)&&(await this.job(active.id))?.phase!=='cancelling';}
 private enabled(){return this.env.DETECTION_HOSTED_ENABLED==='true'&&!!this.ctx.container;}
 private models(){return interpretHostedConfig(this.env.DETECTION_HOSTED_MODELS);}
 async fetch(req:Request){
  const url=new URL(req.url),owner=req.headers.get('X-Detection-Owner')??'';
  if(!/^[a-f0-9]{64}$/.test(owner))return fail(403,'User sign-in required.');
  const p=url.pathname.split('/').filter(Boolean);
  if(p.join('/')==='config'&&req.method==='GET')return json(200,{enabled:this.enabled(),models:this.models(),maximumConcurrentRuns:1});
  if(!this.enabled())return fail(503,'The cloud detection runtime is not enabled yet.');
  if(p[0]!=='runs')return fail(404,'Not found.');
  if(p.length===1&&req.method==='GET'){
   const ids=(await this.ctx.storage.get<string[]>(latest(owner)))??[];
   return json(200,{runs:(await Promise.all(ids.map(id=>this.job(id)))).filter((j):j is Job=>!!j&&j.owner===owner).map(publicJob)});
  }
  if(p.length===1&&req.method==='POST'){
   const parsed=detectionDraft.safeParse(await req.json().catch(()=>null));if(!parsed.success)return fail(400,parsed.error.issues[0]?.message??'Invalid detection run settings.');
   if(parsed.data.mode!=='preflight'&&!this.models().includes(parsed.data.model))return fail(503,'The selected model is not enabled for cloud training.');
   return this.ctx.blockConcurrencyWhile(async()=>{
    const ids=(await this.ctx.storage.get<string[]>(latest(owner)))??[];
    const previous=await Promise.all(ids.map(id=>this.job(id)));
    if(previous.filter(v=>v?.phase==='draft'||v?.phase==='ready').length>=3)return fail(409,'Cancel or delete an existing upload draft before creating another.');
    if(ids.length>=20)return fail(409,'You have reached the 20-run history limit. Delete an old result first.');
    const now=Date.now(),id=crypto.randomUUID();
    const job:Job={id,owner,actorToken:crypto.randomUUID()+crypto.randomUUID(),createdAt:now,updatedAt:now,phase:'draft',attempt:0,input:parsed.data};
    await this.ctx.storage.put({[key(id)]:job,[latest(owner)]:[id,...ids]});return json(201,{id});
   });
  }
  const id=p[1]??'';
  if(!uuid.test(id))return fail(404,'Run not found.');
  const job=await this.job(id);
  if(job?.owner!==owner)return fail(404,'Run not found.');
  const part=p[2];
  if(!part&&req.method==='GET')return json(200,publicJob(job));
  if(!part&&req.method==='DELETE')return this.remove(job);
  if(part==='multipart')return this.multipart(job,p[3],req);
  if(part==='inputs'&&req.method==='PUT'&&p.length===4&&Object.hasOwn(extraLimit,p[3]))return this.putExtra(job,p[3] as InputKind,req);
  if(part==='results'&&req.method==='GET'&&job.receipt){
   const payload=await this.env.ARTIFACTS.get(job.receipt);
   return payload?new Response(payload.body,{headers:{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}}):fail(404,'Result not found.');
  }
  if(req.method==='POST'&&(part==='start'||part==='resume'||part==='cancel'))return this.action(job,part);
  return fail(404,'Not found.');
 }
 private async putExtra(j:Job,input:InputKind,req:Request){
  const length=knownSize(req);if(!length||length>extraLimit[input])return fail(413,'That supplemental file is too large or missing a length.');
  if(!req.body)return fail(400,'Choose a supplemental file.');
  const data=await req.arrayBuffer();if(data.byteLength!==length)return fail(400,'Supplemental file did not match its declared size.');
  return this.ctx.blockConcurrencyWhile(async()=>{
   const job=await this.job(j.id);
   if(!job||job.attempt!==0||!['draft','ready'].includes(job.phase))return fail(409,'Inputs are locked after a run starts.');
   await this.env.ARTIFACTS.put(blobKey(j.id,input),data);
   job.extra={...job.extra,[input]:length};await this.write(job);return json(200,{ok:true});
  });
 }
 private async multipart(job:Job,arg:string|undefined,req:Request){
  const blob=blobKey(job.id,'dataset.zip');
  if(!arg&&req.method==='POST'){
   const parsed=hostedZipStart.safeParse(await req.json().catch(()=>null));if(!parsed.success)return fail(413,'Choose a ZIP up to 2 GiB.');
   const size=parsed.data.size;
   const locked=await this.ctx.blockConcurrencyWhile(async()=>{
    const j=await this.job(job.id);if(j?.phase!=='draft')return 'invalid';
    if(j.upload?.phase==='open'&&j.upload.size===size)return 'open';
    if(j.upload)return 'invalid';
    j.upload={size,phase:'opening'};await this.write(j);return 'locked';
   });
   if(locked==='open')return json(200,{partBytes:DATASET_PART_BYTES});
   if(locked!=='locked')return fail(409,'Upload is already in progress or sealed.');
   let upload:R2MultipartUpload|undefined;
   try{
    upload=await this.env.ARTIFACTS.createMultipartUpload(blob);
    const j=await this.job(job.id);if(!j||j.upload?.phase!=='opening')throw new Error('Opening upload state changed.');
    j.upload={id:upload.uploadId,size,phase:'open'};await this.write(j);return json(200,{partBytes:DATASET_PART_BYTES});
   }catch{
    if(upload)await upload.abort().catch(()=>undefined);
    const j=await this.job(job.id);if(j?.upload?.phase==='opening'){delete j.upload;await this.write(j);}
    return fail(503,'Could not open the ZIP upload. Try again.');
   }
  }
  if(req.method==='POST'&&arg==='complete'){
   const parsed=hostedZipFinish.safeParse(await req.json().catch(()=>null));if(!parsed.success)return fail(400,'Invalid ZIP part list.');
   const parts=parsed.data.parts;
   const locked=await this.ctx.blockConcurrencyWhile(async()=>{
    const j=await this.job(job.id);if(j?.phase==='ready')return 'ready' as const;
    if(!j?.upload?.id||j.upload.phase!=='open')return null;
    if(!isCompletePartList(j.upload.size,parts))return null;
    j.upload.phase='sealing';await this.write(j);return j.upload as {id:string;size:number};
   });
   if(locked==='ready')return json(200,{ok:true});
   if(!locked)return fail(409,'No matching upload is ready to seal.');
   try{await this.env.ARTIFACTS.resumeMultipartUpload(blob,locked.id).complete(parts);}catch{/* Read back after an ambiguous completion. */}
   const stored=await this.env.ARTIFACTS.head(blob);
   const j=await this.job(job.id);if(!j||j.upload?.phase!=='sealing')return fail(409,'Upload changed before sealing.');
   if(stored?.size!==locked.size){j.upload.phase='open';await this.write(j);return fail(409,'ZIP could not be sealed. Retry the upload.');}
   j.bytes=stored.size;delete j.upload;await this.write(j,'ready');return json(200,{ok:true});
  }
  if(!arg&&req.method==='DELETE'){
   const j=await this.ctx.blockConcurrencyWhile(async()=>{
    const j=await this.job(job.id);if(j?.upload?.phase!=='open'||!j.upload.id)return null;
    j.upload.phase='aborting';await this.write(j);return j;
   });
   if(!j?.upload?.id)return fail(409,'No open upload to abort.');
   const upload=j.upload;
   try{await this.env.ARTIFACTS.resumeMultipartUpload(blob,j.upload.id).abort();delete j.upload;await this.write(j);return json(200,{ok:true});}
   catch{upload.phase='open';j.upload=upload;await this.write(j);return fail(503,'Could not abort this upload. Try again.');}
  }
  if(req.method==='PUT'&&arg&&/^\d{1,3}$/.test(arg)){
   const state=(await this.job(job.id))?.upload;if(state?.phase!=='open'||!state.id)return fail(409,'No active upload.');
   const n=Number(arg),expected=expectedPartSize(state.size,n);
   if(!expected||knownSize(req)!==expected)return fail(413,'Unexpected ZIP chunk size.');
   const data=await req.arrayBuffer();if(data.byteLength!==expected)return fail(413,'Unexpected ZIP chunk size.');
   const b=new Uint8Array(data);if(n===1&&(b[0]!==80||b[1]!==75||b[2]!==3||b[3]!==4))return fail(400,'Choose a nonempty ZIP archive.');
   return json(200,await this.env.ARTIFACTS.resumeMultipartUpload(blob,state.id).uploadPart(n,data));
  }
  return fail(404,'Not found.');
 }
 private async remove(job:Job){
  return this.ctx.blockConcurrencyWhile(async()=>{
   const j=await this.job(job.id);const active=await this.ctx.storage.get<Active>('active');
   if(!j||active?.id===j.id||j.upload)return fail(409,'Cancel the job or its active upload before deleting.');
   const objects=await this.env.ARTIFACTS.list({prefix:`detection/${j.id}/`,limit:1000});
   if(objects.truncated)return fail(409,'This run needs administrator-assisted cleanup.');
   if(objects.objects.length)await this.env.ARTIFACTS.delete(objects.objects.map(x=>x.key));
   const ids=(await this.ctx.storage.get<string[]>(latest(j.owner)))??[];
   await this.ctx.storage.put(latest(j.owner),ids.filter(v=>v!==j.id));await this.ctx.storage.delete(key(j.id));return json(200,{ok:true});
  });
 }
 private async action(job:Job,action:'start'|'resume'|'cancel'){
  return this.ctx.blockConcurrencyWhile(async()=>{
   const j=await this.job(job.id),current=await this.ctx.storage.get<Active>('active');
   if(!j)return fail(404,'Run not found.');
   if(action==='cancel'){
    if(!detectionStateForAction(j.phase,action)||current?.id!==j.id)return fail(409,'No active cloud run to cancel.');
    await this.write(j,'cancelling');await this.ctx.storage.setAlarm(Date.now()+200);return json(202,publicJob(j));
   }
   if(current?.id===j.id&&['queued','starting','running'].includes(j.phase))return json(202,publicJob(j));
   if(!detectionStateForAction(j.phase,action)||!j.bytes||(action==='resume'&&!j.resume))return fail(409,'This run is not ready for that action.');
   if(j.extra?.['manifest.json']&&j.extra?.['groups.csv'])return fail(400,'Choose either a reviewed manifest or group CSV, not both.');
   if(j.input.mode==='full'&&!j.extra?.['manifest.json']&&!j.extra?.['groups.csv'])return fail(400,'Add a reviewed scene group CSV or reviewed manifest before full training.');
   if(j.input.mode!=='preflight'&&!this.models().includes(j.input.model))return fail(503,'That detector is unavailable for cloud training.');
   if(current)return fail(409,'Another detection run is using the cloud slot. Try after it pauses or finishes.');
   if(j.attempt>=Math.max(j.input.epochs+1,2))return fail(409,'The continuation limit has been reached.');
   j.attempt++;
   const now=Date.now(),deadline=now+(computePlan(j.input).maxRunSeconds+((j.bytes??0)>500*1024**2?510:180))*1000;
   j.phase='queued';j.updatedAt=now;j.runningEpochs=j.completedEpochs??0;delete j.detail;
   await this.ctx.storage.put({[key(j.id)]:j,active:{id:j.id,attempt:j.attempt,queuedAt:now,deadline,stage:'active',retry:0} satisfies Active});
   await this.ctx.storage.setAlarm(now+200);
   return json(202,publicJob(j));
  });
 }
 private port(){return this.ctx.container!.getTcpPort(8080);}
 private call(j:Job,path:string,init:RequestInit={}){const h=new Headers(init.headers);h.set('Authorization',`Bearer ${j.actorToken}`);return this.port().fetch('http://detector'+path,{...init,headers:h});}
 private async untilReady(j:Job,a:Active){
  const box=this.ctx.container!;
  if(!box.running){
   const signing=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('checkpoint-signing-v1:'+j.actorToken));
   const signingKey=Array.from(new Uint8Array(signing),n=>n.toString(16).padStart(2,'0')).join('');
   box.start({image:box.images.base,instance:(j.bytes??0)>500*1024**2||j.input.mode==='full'?'standard-3':'standard-1',enableInternet:false,env:{YOLO_TRAINER_TOKEN:j.actorToken,YOLO_CHECKPOINT_SIGNING_KEY:signingKey}});
  }
  await box.setInactivityTimeout(180000);
  const until=Math.min(a.deadline,Date.now()+90000);
  while(Date.now()<until&&await this.mayContinue(a)){
   try{
    const r=await this.call(j,'/health',{signal:AbortSignal.timeout(2500)});
    if(r.ok){
     const h=await r.json() as {ready?:boolean;preflight?:boolean;models?:string[];checkpointResume?:boolean};
     if(j.input.mode==='preflight'&&h.preflight)return;
     if(h.ready&&h.models?.includes(j.input.model)&&(j.input.mode!=='full'||h.checkpointResume))return;
     throw new Error('The selected model is not available on this cloud runner.');
    }await r.body?.cancel();
   }catch(e){if(e instanceof Error&&e.message==='The selected model is not available on this cloud runner.')throw e;}
   await new Promise(resolve=>setTimeout(resolve,900));
  }
  throw new Error('The cloud trainer did not become ready.');
 }
 private async stageInput(j:Job,a:Active,remote:string,storageKey:string){
  if(!await this.mayContinue(a))return;
  const obj=await this.env.ARTIFACTS.get(storageKey);
  if(!obj)throw new Error('Dataset was not sealed correctly.');
  const response=await this.call(j,`/v1/runs/${j.id}/input/${remote}`,{method:'PUT',body:obj.body,
   headers:{'Content-Length':String(obj.size),'Content-Type':'application/octet-stream'},signal:AbortSignal.timeout(obj.size>500*1024**2?240000:120000)});
  if(!response.ok){await response.body?.cancel();throw new Error('This detection job could not prepare its inputs.');}
  await response.body?.cancel();
 }
 private async start(j:Job,a:Active){
  await this.untilReady(j,a);
  await this.stageInput(j,a,'dataset.zip',blobKey(j.id,'dataset.zip'));
  for(const name of ['manifest.json','groups.csv'] as const)if(j.extra?.[name])await this.stageInput(j,a,name,blobKey(j.id,name));
  if(j.resume)await this.stageInput(j,a,'resume.tar',j.resume);
  if(!await this.mayContinue(a))return;
  const payload=JSON.stringify({runId:j.id,config:computePlan(j.input),resume:!!j.resume});
  const r=await this.call(j,'/v1/runs',{method:'POST',headers:{'Content-Type':'application/json','Content-Length':String(new TextEncoder().encode(payload).byteLength)},
   body:payload,signal:AbortSignal.timeout(12000)});
  const good=r.ok;await r.body?.cancel();if(!good)throw new Error('The detection trainer could not start this run.');
  await this.ctx.blockConcurrencyWhile(async()=>{const latest=await this.job(j.id);if(latest?.attempt===a.attempt&&latest.phase!=='cancelling')await this.write(latest,'running');});
 }
 private async finish(j:Job,a:Active,phase:DetectionStatus,patch:Partial<Job>={}){
  await this.ctx.blockConcurrencyWhile(async()=>{
   const active=await this.ctx.storage.get<Active>('active'),latest=await this.job(j.id);
   if(active?.id!==a.id||active.attempt!==a.attempt||!latest)return;
   if(latest.phase==='cancelling'){phase='cancelled';patch={detail:'Stopped by request.'};}
   Object.assign(latest,patch);
   await this.write(latest,phase);
   a.stage='cleanup';await this.ctx.storage.put('active',a);
  });
  await this.cleanup(a);
 }
 private async cleanup(a:Active){
  const still=await this.ctx.storage.get<Active>('active');
  if(still?.id!==a.id||still.attempt!==a.attempt||still.stage!=='cleanup')return;
  // Never release the slot until the previous container is destroyed.
  try{
   if(this.ctx.container?.running)await this.ctx.container.destroy();
   await this.ctx.blockConcurrencyWhile(async()=>{
    const now=await this.ctx.storage.get<Active>('active');
    if(now?.id===a.id&&now.attempt===a.attempt&&now.stage==='cleanup'){
     await this.ctx.storage.deleteAlarm();await this.ctx.storage.delete('active');
    }
   });
  }catch{await this.ctx.storage.setAlarm(Date.now()+15000);}
 }
 private async saveArtifacts(j:Job,a:Active,status:TrainerState){
  const r=await this.call(j,`/v1/runs/${j.id}/artifacts/results.json`,{signal:AbortSignal.timeout(15000)});
  if(!r.ok||!knownSize(r)||knownSize(r)>maxReport)throw new Error('The detector did not publish a usable receipt.');
  const body=await r.arrayBuffer();
  if(body.byteLength>maxReport)throw new Error('The detector did not publish a usable receipt.');
  const doc=JSON.parse(new TextDecoder().decode(body)) as {schemaVersion?:number;config?:{model?:string;mode?:string};task?:string;status?:string;section?:{completedEpochs?:number}};
  const expected=j.input.mode==='preflight'?'validated':status.status;
  if(doc.schemaVersion!==1||doc.task!=='object-detection'||doc.config?.model!==j.input.model||doc.config?.mode!==j.input.mode||doc.status!==expected)throw new Error('The detector did not publish a usable receipt.');
  if(!await this.mayContinue(a))return;
  const base=`attempt-${a.attempt}/`,receipt=blobKey(j.id,base+'results.json');
  await this.env.ARTIFACTS.put(receipt,body);
  const update:Partial<Job>={receipt,approxSeconds:Math.ceil((Date.now()-a.queuedAt)/1000)};
  if(status.status==='paused'){
   const epoch=doc.section?.completedEpochs??0;
   if(!Number.isInteger(epoch)||epoch<=(j.completedEpochs??0)||epoch>=j.input.epochs)throw new Error('The detector did not publish a resumable checkpoint.');
   const checkpoint=await this.call(j,`/v1/runs/${j.id}/artifacts/resume.tar`,{signal:AbortSignal.timeout(120000)});
   const n=knownSize(checkpoint);
   if(!checkpoint.ok||!checkpoint.body||!n||n>maxResume)throw new Error('The detector did not publish a resumable checkpoint.');
   const resume=blobKey(j.id,base+'resume.tar');
   const saved=await this.env.ARTIFACTS.put(resume,checkpoint.body);
   if(saved?.size!==n)throw new Error('The detector did not publish a resumable checkpoint.');
   update.resume=resume;update.completedEpochs=epoch;
  }else{update.resume=undefined;update.completedEpochs=j.input.mode==='preflight'?0:j.input.epochs;}
  await this.finish(j,a,status.status==='paused'?'paused':'completed',update);
  if(j.resume&&j.resume!==update.resume)await this.env.ARTIFACTS.delete(j.resume).catch(()=>undefined);
 }
 async alarm(){
  const a=await this.ctx.storage.get<Active>('active');if(!a)return;
  if(a.stage==='cleanup'){await this.cleanup(a);return;}
  const j=await this.job(a.id);
  if(!j||j.attempt!==a.attempt){a.stage='cleanup';await this.ctx.storage.put('active',a);await this.cleanup(a);return;}
  try{
   if(j.phase==='cancelling'){
    if(this.ctx.container?.running)try{const cancel=await this.call(j,`/v1/runs/${j.id}`,{method:'DELETE',signal:AbortSignal.timeout(5000)});await cancel.body?.cancel();}catch{/* destruction below ends execution even if the trainer no longer responds */}
    await this.finish(j,a,'cancelled',{detail:'Stopped by request.'});return;
   }
   if(Date.now()>=a.deadline){await this.finish(j,a,'failed',{detail:'The cloud trainer reached its time limit.'});return;}
   await this.ctx.storage.setAlarm(Date.now()+10000);
   if(j.phase==='queued'){
    await this.ctx.blockConcurrencyWhile(async()=>{const latest=await this.job(j.id);if(latest?.phase==='queued')await this.write(latest,'starting');});
    if(await this.mayContinue(a))await this.start(j,a);return;
   }
   if(!this.ctx.container?.running)throw new Error('The cloud trainer stopped before the run finished.');
   await this.ctx.container.setInactivityTimeout(180000);
   const r=await this.call(j,`/v1/runs/${j.id}?after=${a.cursor??0}`,{signal:AbortSignal.timeout(10000)});
   if(!r.ok)throw new Error('The cloud trainer stopped before the run finished.');
   const status=await r.json() as TrainerState;
   if(status.runId!==j.id)throw new Error('The cloud trainer stopped before the run finished.');
   if(status.status==='paused'||status.status==='completed'){await this.saveArtifacts(j,a,status);return;}
   if(['failed','cancelled','timed_out'].includes(status.status??'')){
    const errors:Record<string,string>={
     'dataset_invalid':'The dataset did not pass validation. Check the ZIP layout, labels, classes and train/validation/test groups.',
     'bad-input':'The dataset did not pass validation. Check the ZIP layout, labels, classes and train/validation/test groups.',
     'deadline_exceeded':'The cloud trainer reached its time limit.',
     'resume_artifact_invalid':'The saved checkpoint no longer matches these inputs. Create a fresh run.',
    };
    const code=(status as TrainerState&{errorCode?:unknown}).errorCode;
    const detail=typeof code==='string'?errors[code]:undefined;
    await this.finish(j,a,status.status==='cancelled'?'cancelled':'failed',{detail:detail??'The cloud detector reported a failure. Check the input or retry with a smaller pilot.'});return;
   }
   if(status.status==='running'){
    const steps=(status.events??[]).filter(e=>e.event?.event==='epoch-finished').map(e=>Number(e.event?.completedEpochs)).filter(n=>Number.isInteger(n)&&n>=0&&n<=j.input.epochs);
    const progress=Math.max(j.runningEpochs??0,...steps);
    await this.ctx.blockConcurrencyWhile(async()=>{
     const latest=await this.job(j.id);
     if(latest?.attempt===a.attempt&&latest.phase!=='cancelling'&&(progress>(latest.runningEpochs??0)||latest.phase==='starting')){
      latest.runningEpochs=progress;await this.write(latest,'running');
     }
     if(await this.current(a)){
      if(Number.isSafeInteger(status.nextCursor)&&status.nextCursor!>=(a.cursor??0))a.cursor=status.nextCursor;
      a.retry=0;await this.ctx.storage.put('active',a);
     }
    });
   }
  }catch(error){
   const latest=await this.job(j.id);
   if(latest?.phase==='cancelling'){await this.finish(latest,a,'cancelled',{detail:'Stopped by request.'});return;}
   if(j.phase==='queued'||j.phase==='starting'||a.retry>=2||Date.now()>=a.deadline){await this.finish(j,a,'failed',{detail:safeStatus(error)});return;}
   a.retry++;await this.ctx.storage.put('active',a);await this.ctx.storage.setAlarm(Date.now()+10000);
  }
 }
}
