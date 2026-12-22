import {prepareCompletedDeliverables,type DeliverableRun} from './run-deliverables';
import {DurableObject} from 'cloudflare:workers';
import {downloadInstance,preflightSource} from './dataset-preflight';
import {sourceSpec} from '../../shared/projects';
import type {Env} from '../types';
import {findRun,updateRun,logEvent,claimRun} from '../repositories/runs';
type Active={runId:string;started:number;deadline:number;cursor:number;kind?:'fetch'|'analysis';phase?:'starting'|'running';originalDeadline?:number;extensionSeconds?:number;extended?:boolean;totalFolds?:number;qualityThreshold?:number;artifactDeadline?:number};
export class Trainer extends DurableObject<Env>{
 private starting:Promise<void>|undefined;
 async ready(kind:'fetch'|'analysis'='analysis',recovery=false,economy=false,instance:'standard-2'|'standard-4'='standard-4',screening=false,singlepass=false,continuation=false,mentorExperiment=false){
  const container=this.ctx.container!;
  if(mentorExperiment&&!container.images.experiment)throw new Error('Mentor experiment runner is not configured; no baseline was run');
  // Only the fixed public-source importer requires Internet. Uploaded dataset code is never executed.
  if(!container.running)container.start({image:kind==='fetch'&&container.images.importer?container.images.importer:mentorExperiment?container.images.experiment:continuation?container.images.continuation:singlepass?container.images.singlepass:screening?container.images.screening:economy?container.images.economy:recovery?container.images.recovery:container.images.base,instance,enableInternet:kind==='fetch'});
  await container.setInactivityTimeout(180000);
  const port=container.getTcpPort(8080),until=Date.now()+180000;
  let error='No response';
  for(let i=0;Date.now()<until;i++){
   try{const r=await port.fetch('http://container/health',{signal:AbortSignal.timeout(3000)});await r.body?.cancel();if(r.ok)return;error=`HTTP ${r.status}`;}
   catch(e){error=e instanceof Error?e.message:'Connection failed';}
   if(i===0||i%15===0)console.warn(JSON.stringify({event:'container_waiting',attempt:i,error}));
   await new Promise(r=>setTimeout(r,1000));
  }
  throw new Error(`Container readiness timeout: ${error}`);
 }
 async fetch(req:Request){
  if(req.method==='GET'&&new URL(req.url).pathname==='/status'){
   const active=await this.ctx.storage.get<Active>('active');
   return Response.json({busy:!!active,runId:active?.runId??null});
  }
  const {runId}=await req.json() as {runId:string};let state:Active|undefined,run:Record<string,any>|null=null;let preflightLogged=false;
  const blocked=await this.ctx.blockConcurrencyWhile(async()=>{
   const active=await this.ctx.storage.get<Active>('active');
   if(active)return active.runId===runId?200:409;
   run=await findRun(this.env,runId);if(!run||run.status!=='queued')return 409;
   if(!await claimRun(this.env,runId,this.ctx.id.toString()))return 409;
   // Admission persists this policy atomically; already active runs are untouched.
   if(run.job_kind!=='fetch')run.config=JSON.stringify({...JSON.parse(run.config),expandSample:false,timeExtensionPolicy:'promising-v1'});
   const config=JSON.parse(run.config),input=JSON.parse(run.input_spec??'{}');
   const kind=run.job_kind==='fetch'?'fetch':'analysis';
   const seconds=kind==='fetch'?input.limits.maxSeconds:config.maxRunSeconds;
   state={runId,kind,phase:'starting',started:Date.now(),deadline:Date.now()+Math.min(seconds,14400)*1000,cursor:0};
   if(kind==='analysis')Object.assign(state,{originalDeadline:state.deadline,extensionSeconds:Math.min(seconds,14400),totalFolds:5*(config.trainingProtocol==='feature-screen-v1'?3:new Set(config.learningRates??[.0001,.001,.01]).size),qualityThreshold:input.qualityThreshold??.8});
   await this.ctx.storage.put('active',state);await this.ctx.storage.setAlarm(Date.now()+60000);return 0;
  });
  if(blocked)return new Response('',{status:blocked});
  try{
   const row=run as unknown as Record<string,any>,config=JSON.parse(row.config),input=JSON.parse(row.input_spec??'{}');
   const continuation=state!.kind==='analysis'&&config.timeExtensionPolicy==='promising-v1',singlepass=config.expandSample===false,screening=['feature-screen-v1','resnet152-v1'].includes(config.trainingProtocol),economy=screening||!!config.samplingMode;let instance:'standard-2'|'standard-4'='standard-4';
   if(economy&&state!.kind==='fetch'){
    const preflight=await preflightSource(sourceSpec.parse(input.source),input.limits.maxDownloadBytes);
    await logEvent(this.env,runId,0,{event:'source_preflight',timestamp:Date.now()/1000,...preflight,instance:downloadInstance(input.limits,preflight)});preflightLogged=true;
    if(preflight.reason)throw new Error('Preflight: '+preflight.reason);
    instance=downloadInstance(input.limits,preflight);
   }
   console.log(JSON.stringify({event:'container_selected',runId,instance,kind:state!.kind,economy,singlepass}));
   this.starting??=this.ready(state!.kind,!!input.limits&&(!!input.limits.maxSnapshotBytes||!!input.limits.maxExtractedBytes||!!input.limits.maxFiles||input.limits.maxDownloadBytes>21474836480||input.limits.maxImages>10000),economy,instance,screening,singlepass,continuation,Array.isArray(config.mentorExperiments)).finally(()=>{this.starting=undefined});await this.starting;
   const port=this.ctx.container!.getTcpPort(8080);
   if(state!.kind!=='fetch'){
    const dataset=await this.env.ARTIFACTS.get(input.datasetKey??`runs/${runId}/dataset.zip`);
    if(!dataset)throw new Error('Dataset missing');
    const upload=await port.fetch('http://container/dataset',{method:'PUT',body:dataset.body,signal:AbortSignal.timeout(120000),headers:{'content-length':String(dataset.size),'content-type':'application/zip'}});
    if(!upload.ok)throw new Error('Dataset upload failed');await upload.body?.cancel();
   }
   const stillActive=await this.ctx.storage.get<Active>('active');
   if(stillActive?.runId!==runId||stillActive.started!==state!.started||Date.now()>=stillActive.deadline)return new Response('Startup expired',{status:409});
   const payload=state!.kind==='fetch'?{runId,pullMode:true,source:input.source,limits:input.limits}:{runId,pullMode:true,config,qualityThreshold:input.qualityThreshold??.8,maxRunSeconds:config.maxRunSeconds,...((screening||singlepass)?{analysisDeadline:state!.deadline/1000}:{}),dataLimits:input.limits?{maxFiles:Math.max(input.limits.maxFiles??100000,(input.limits.maxImages??10000)+1),maxExtractedBytes:input.limits.maxSnapshotBytes}:undefined};
   const response=await port.fetch(state!.kind==='fetch'?'http://container/fetch':'http://container/run',{method:'POST',signal:AbortSignal.timeout(15000),headers:{'content-type':'application/json'},body:JSON.stringify(payload)});
   if(!response.ok){let detail='';try{detail=(await response.text()).slice(0,500);}catch{}throw new Error(`Job start failed (${response.status}): ${detail}`);}await response.body?.cancel();
   const current=await this.ctx.blockConcurrencyWhile(async()=>{
    const active=await this.ctx.storage.get<Active>('active');
    if(active?.runId!==runId||active.started!==state!.started||Date.now()>=active.deadline)return false;
    active.phase='running';await this.ctx.storage.put('active',active);await updateRun(this.env,runId,'running');return true;
   });
   return new Response(current?'started':'Startup expired',{status:current?200:409});
  }catch(e){
   await this.ctx.blockConcurrencyWhile(async()=>{
    const active=await this.ctx.storage.get<Active>('active');
    if(active?.runId===runId&&active.started===state!.started){
     const error=e instanceof Error?e.message:'Start failed';
     await logEvent(this.env,runId,preflightLogged?1:0,{event:'startup_failed',error});
     await this.env.ARTIFACTS.put(`runs/${runId}/log.jsonl`,JSON.stringify({event:'startup_failed',error})+'\n');
     await updateRun(this.env,runId,'failed',error);await this.stop();
    }
   });
   return new Response('failed',{status:500});
  }
 }
 async drain(state:Active){
  const port=this.ctx.container!.getTcpPort(8080);
  for(let page=0;page<100;page++){
   const er=await port.fetch(`http://container/events?after=${state.cursor}`,{signal:AbortSignal.timeout(10000)});
   if(!er.ok)throw new Error('Log polling failed');
   const logs=await er.json() as {events:{sequence:number;event:unknown}[]};
   for(const e of logs.events){
    const event=e.event as Record<string,unknown>;
    if(event?.event==='time_budget_extended'&&!state.extended&&state.kind==='analysis'&&state.originalDeadline&&state.extensionSeconds){
     const deadline=Number(event.deadline)*1000,completed=Number(event.completedFolds),best=Number(event.bestCVAccuracy);
     if(event.policy==='promising-v1'&&event.addedSeconds===state.extensionSeconds&&event.totalFolds===state.totalFolds&&Number.isInteger(completed)&&completed>state.totalFolds!/2&&completed<=state.totalFolds!&&Number.isFinite(best)&&best+1e-12>=Math.max(0,(state.qualityThreshold??.8)-.05)&&best<=1&&Number.isFinite(deadline)&&deadline>state.originalDeadline&&deadline<=state.originalDeadline+state.extensionSeconds*1000+1000){
      state.deadline=Math.min(deadline,state.originalDeadline+state.extensionSeconds*1000);state.extended=true;await this.ctx.storage.put('active',state);
     }
    }
    await logEvent(this.env,state.runId,e.sequence,e.event);state.cursor=e.sequence;
   }
   await this.ctx.storage.put('active',state);if(logs.events.length<100)return;
  }
 }
 async stop(){await this.ctx.container?.destroy();await this.ctx.storage.delete('active');await this.ctx.storage.deleteAlarm();try{await this.env.JOBS.send({runId:'workspace-dispatch'});}catch{/* Scheduled reconciliation wakes the durable pending list. */}}
 async alarm(){
  const state=await this.ctx.storage.get<Active>('active');if(!state)return;
  try{
   if(state.phase==='starting'){
    if(Date.now()>=state.deadline){await updateRun(this.env,state.runId,'failed','Configured job time budget reached');await this.stop();return;}
    await this.ctx.storage.setAlarm(Date.now()+15000);return;
   }
   if(!this.ctx.container?.running){await updateRun(this.env,state.runId,'failed','Job container stopped unexpectedly');await this.stop();return;}
   const port=this.ctx.container.getTcpPort(8080);await this.ctx.container.setInactivityTimeout(120000);await this.drain(state);
   const sr=await port.fetch('http://container/status',{signal:AbortSignal.timeout(10000)});if(!sr.ok)throw new Error('Status polling failed');
   const status=await sr.json() as {status:string;result?:unknown;error?:string};
   if(['completed','failed','cancelled','timed_out'].includes(status.status)){
    state.artifactDeadline??=Date.now()+300000;await this.ctx.storage.put('active',state);
    await this.drain(state);
    const names=state.kind==='fetch'?['log.jsonl',...(status.status==='completed'?['fetch.json','dataset.zip']:[])]:['manifest.json','results.json','log.jsonl',...(status.status==='completed'?['model.pt']:[])];
    for(const name of names){
     const r=await port.fetch(`http://container/artifacts/${name}`,{signal:AbortSignal.timeout(120000)});
     if(r.ok)await this.env.ARTIFACTS.put(`runs/${state.runId}/${name}`,r.body);
     else if(status.status==='completed')throw new Error(`Missing ${name}`);else await r.body?.cancel();
    }
    await updateRun(this.env,state.runId,status.status==='completed'?'completed':'failed',status.error??null,status.result);
    await this.stop();
    if(state.kind!=='fetch'&&status.status==='completed')this.ctx.waitUntil((async()=>{
     const row=await findRun(this.env,state.runId);
     if(row?.project_id&&await this.env.DB.prepare("SELECT 1 FROM dataset_projects WHERE id=? AND idea_proposer IS NOT NULL AND current_run_id=? AND stage='completed'").bind(row.project_id,state.runId).first())
      await this.env.JOBS.send({runId:'mentor-review'}).catch(()=>undefined);
     if(row)await prepareCompletedDeliverables(this.env,row as DeliverableRun,status.result);
    })().catch(()=>console.warn(JSON.stringify({event:'deliverables_export_failed',runId:state.runId}))));
    return;
   }
   if(Date.now()>=state.deadline){
    const log=await port.fetch('http://container/artifacts/log.jsonl',{signal:AbortSignal.timeout(10000)});if(log.ok)await this.env.ARTIFACTS.put(`runs/${state.runId}/log.jsonl`,log.body);else await log.body?.cancel();
    await updateRun(this.env,state.runId,'failed',state.extended?'Analysis time budget reached after promising-run extension':'Configured job time budget reached');await this.stop();return;
   }
   await this.ctx.storage.setAlarm(Date.now()+15000);
  }catch(e){console.error(JSON.stringify({event:'job_poll_failed',runId:state.runId,error:e instanceof Error?e.message:'Unknown error'}));if(Date.now()>=(state.artifactDeadline??state.deadline)){await updateRun(this.env,state.runId,'failed','Job unreachable at time limit');await this.stop();}else await this.ctx.storage.setAlarm(Date.now()+15000);}
 }
}
