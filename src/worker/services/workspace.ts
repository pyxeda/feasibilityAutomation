import {requeueRecoverableRuns} from './run-retry';
import {retryTiming} from '../../shared/run-retry';
import {queueMentorTabularRevision} from './mentor-tabular-persistence';
import {reportDraft,uploadTitle} from './report-intake';
import {resolveZenodoRecord} from '../adapters/public-datasets';
import {importFailureReason} from '../../shared/import-failures';
import {controls,qualityOverrideInput} from '../../shared/workspace';
import {runConfig} from '../../shared/contracts';
import {backfillProjectIdeas} from '../repositories/project-ideas';
import {WorkspaceRepository,type Row,timestamp} from '../repositories/workspace';
import {batchConfig,urlImport,ruleConfig,sourceConfig,interestConfig,parseJSON,type BatchConfig,type RuleConfig,type Controls} from '../../shared/workspace';
import {sourceSpec,fetchLimits} from '../../shared/projects';
import {trainingSlots,downloadSlots} from '../../shared/pipeline';
import type {Env} from '../types';
import {AppError} from '../lib/errors';
import {relevanceReason} from './dataset-preflight';
import {discoverProjects} from './project-discovery';
import {findRun,updateRun} from '../repositories/runs';
import {mentorDeferred,autoselectMentorImageExperiments,mentorFeedback,mentorImageRevision,mentorResult,type MentorProposal} from '../../shared/mentor-ideas';
import {assessMentorScope,MentorScopeError} from './mentor-ideas';
export const fail=(message:string,status:400|401|403|404|409|413|503=409):never=>{throw new AppError(status,'workspace_error',message);};
export function sourceKey(source:Row){return JSON.stringify([source.provider,source.provider==='zip'?new URL(source.repository).href:source.repository,source.revision??'main',source.subset??'']);}
export function localClock(date:Date,timezone:string){const parts=new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(date);const get=(name:string)=>parts.find(p=>p.type===name)!.value;return {date:`${get('year')}-${get('month')}-${get('day')}`,time:`${get('hour')}:${get('minute')}`};}
export function nextRun(rule:RuleConfig,now=new Date()){const today=localClock(now,rule.timezone);let next=new Date(Math.max(Math.floor(now.getTime()/60000)*60000+60000,rule.startsOn?Date.parse(rule.startsOn+'T00:00:00Z')-14*3600000:0));for(let i=0;i<3000;i++,next=new Date(next.getTime()+60000)){const c=localClock(next,rule.timezone);if((!rule.startsOn||c.date>=rule.startsOn)&&c.time>=rule.time&&(c.date!==today.date||today.time<rule.time))return next.toISOString();}return null;}
export class WorkspaceService {
 readonly repo:WorkspaceRepository;
 constructor(readonly env:Env){this.repo=new WorkspaceRepository(env);}
 async locked<T>(name:string,fn:()=>Promise<T>):Promise<T>{const token=crypto.randomUUID();if(!await this.repo.lock(name,token))return fail('Another operation is updating this workspace; retry shortly');try{return await fn();}finally{await this.repo.unlock(name,token);}}
 async idempotent(actor:string,key:string|undefined,scope:string,payload:unknown,fn:(id:string)=>Promise<unknown>){if(!key)return fn(crypto.randomUUID());if(key.length>200)return fail('Idempotency-Key is too long',400);const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(actor+'\n'+scope+'\n'+key));const id=Array.from(new Uint8Array(digest)).map(n=>n.toString(16).padStart(2,'0')).join('');const fingerprint=JSON.stringify(payload);return this.locked('request:'+id,async()=>{const prior=await this.repo.request(id);if(prior){if(prior.fingerprint!==fingerprint)return fail('Idempotency key was already used for a different request');return parseJSON(prior.result);}const result=await fn(id);await this.repo.saveRequest(id,fingerprint,result);return result;});}
 async save(kind:string,id:string,input:unknown,actor:string){const config=kind==='source'?sourceConfig.parse(input):kind==='interest'?interestConfig.parse(input):ruleConfig.parse(input);if('sourceIds' in config)for(const sourceId of config.sourceIds)if(!await this.repo.setting(sourceId,'source'))return fail('A selected source no longer exists',400);if('interestId' in config&&!await this.repo.setting(config.interestId,'interest'))return fail('Choose an existing interest',400);return this.repo.saveSetting(id,kind,config,actor);}
 async wake(){try{await this.env.JOBS.send({runId:'workspace-dispatch'});}catch(error){console.error(JSON.stringify({event:'dispatch_wake_deferred',error:error instanceof Error?error.name:'unknown'}));}}
 async queue(id:string,kind:'fetch'|'analysis',actor:string,operationId:string=crypto.randomUUID(),overrides:Controls={},parent:string|null=null,mode:'pool'|'dedicated'='pool',expectedRunId?:string,initialMentorScope?:{required:string[];deferred:string[]}){
 const prior=await findRun(this.env,operationId);if(prior)return {runId:operationId,status:prior.status,statusUrl:`/api/feasibility/runs/${operationId}`};
 const p=await this.repo.dataset(id);if(!p)return fail('Dataset not found',404);
 if(expectedRunId&&(p.current_run_id!==expectedRunId||p.stage!=='failed'))return fail('This attempt has newer work. Open the dataset for its current state.');
 if(this.env.TRAINING_ENABLED!=='true')return fail('Compute runtime is not configured',503);
 if(p.archived_at&&!parent)return fail('Restore the dataset before starting new work');
 if(['fetch_queued','fetching','analysis_queued','analyzing'].includes(p.stage))return fail('Dataset already has queued or running work');
 if(kind==='fetch'&&p.source_provider==='upload')return fail('Upload a new dataset instead of fetching an uploaded source',400);
 if(kind==='analysis'&&p.invalid_result)return fail('This analysis was withdrawn. Fetch a fresh source to correct the labels.');
 if(kind==='analysis'&&(!p.dataset_key||!await this.env.ARTIFACTS.head(p.dataset_key)))return fail('Download or upload a dataset successfully before analysis');
 if(kind==='analysis'&&!overrides.fetchLimits&&String(p.dataset_key).startsWith('runs/')){const snapshotRun=await findRun(this.env,String(p.dataset_key).split('/')[1]);if(snapshotRun&&snapshotRun.project_id===p.id)overrides={...overrides,fetchLimits:parseJSON<Row>(snapshotRun.input_spec).limits};}
 await this.repo.enqueue(p,kind,actor,operationId,overrides,parent,mode,undefined,initialMentorScope);await this.wake();return {runId:operationId,status:'queued',statusUrl:`/api/feasibility/runs/${operationId}`};
 }
 async overrideQuality(id:string,input:unknown,actor:string,operationId:string,undo=false){
 const body=qualityOverrideInput.parse(input),p=await this.repo.dataset(id);if(!p)return fail('Dataset not found',404);
 if(p.current_run_id!==body.runId||p.stage!=='completed'||p.current_run_status!=='completed'||p.current_run_kind!=='analysis'||p.archived_at||!p.dataset_key)return fail('Only the current completed, active dataset can be reviewed. Refresh the dataset.');
 const prior=parseJSON<Row>(p.quality_override);
 if(undo){if(p.feasibility!=='good'||prior.runId!==body.runId)return fail('There is no current manual override to undo.');}
 else if(p.feasibility!=='poor')return fail('Only Poor datasets can be marked Good.');
 if(typeof p.accuracy!=='number'||!Number.isFinite(p.accuracy)||p.accuracy<0||p.accuracy>1)return fail('A measured holdout accuracy is required.');
 return this.repo.setQualityOverride(p,undo?null:{id:operationId,runId:body.runId,by:actor,at:timestamp(),accuracy:p.accuracy,threshold:p.measured_threshold,reason:body.reason||'Accepted for project use',previousFeasibility:'poor'},actor,operationId);
 }
 async retryAnalysis(runId:string,input:unknown,actor:string,operationId:string){
 const previous=await findRun(this.env,runId);if(!previous||previous.job_kind!=='analysis'||previous.status!=='failed')return fail('Choose a failed analysis',400);
 const accepted=await findRun(this.env,operationId);if(accepted)return {runId:accepted.id,status:accepted.status,statusUrl:'/api/feasibility/runs/'+accepted.id};
 const p=await this.repo.dataset(previous.project_id);if(!p||p.current_run_id!==runId||p.stage!=='failed')return fail('This attempt has newer work. Open the dataset for its current state.');
 return this.queue(p.id,'analysis',actor,operationId,controls.parse(input),null,'pool',runId);
 }
 async retryImport(runId:string,input:unknown,actor:string,operationId:string){
 const previous=await findRun(this.env,runId),reason=importFailureReason(previous?.error);
 if(!previous||previous.job_kind!=='fetch'||previous.status!=='failed'||!reason)return fail('Choose a recoverable import failure',400);
 const accepted=await findRun(this.env,'recovery-'+operationId);if(accepted)return {runId:accepted.id,status:accepted.status,statusUrl:'/api/feasibility/runs/'+accepted.id};
 const p=await this.repo.dataset(previous.project_id);if(!p||p.current_run_id!==runId||p.stage!=='failed')return fail('This attempt has newer work. Open the dataset for its current state.');
 if(reason==='conflicting-labels'){
  if(p.archived_at||p.assigned_to||p.mentor_accepted_run_id||p.catalog_decision)return fail('Only an active, unassigned study without a final decision can be retried.');
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length)return fail('Label cleanup keeps the existing dataset and settings.',400);
  const priorInput=parseJSON<Row>(previous.input_spec);
  return this.queue(p.id,'fetch',actor,'recovery-'+operationId,{fetchLimits:priorInput.limits,analysisConfig:parseJSON(previous.config),qualityThreshold:priorInput.qualityThreshold},runId,'dedicated',runId);
 }
 const overrides=controls.parse(input);if(!overrides.fetchLimits)return fail('Specify retry limits',400);
 overrides.fetchLimits={maxFiles:100000,maxExtractedBytes:1073741824,maxSnapshotBytes:1073741824,...overrides.fetchLimits};
 return this.queue(p.id,'fetch',actor,'recovery-'+operationId,overrides,null,'dedicated',runId);
 }
 async followups(mentorOnly=false){for(const run of await this.repo.followups(mentorOnly)){const p=await this.repo.dataset(run.project_id);if(!p||p.current_run_id!==run.id||p.stage!=='fetched')continue;const obj=await this.env.ARTIFACTS.head(p.dataset_key);if(!obj)continue;await this.repo.snapshot(p,run,obj,parseJSON(run.result));
 const input=parseJSON<Row>(run.input_spec),base=runConfig.parse(parseJSON(run.config));
 const initial=!!p.idea_proposer&&String(run.id).replace(/^auto-retry-[12]-/,'').startsWith('import-fetch-');
 const idea=String(p.mentor_idea??'');
 const plan=initial?mentorImageRevision(idea):null;
 const variants=initial?autoselectMentorImageExperiments(idea):[];
 const scope=initial?{required:plan?.kind==='experiment'?plan.variants:[],deferred:plan?.kind==='unsupported'?[...(mentorDeferred(idea).includes('power')?['power']:[]),'unmapped']:[]}:undefined;
 const analysisConfig=variants.length?{...base,trainingProtocol:'feature-screen-v1' as const,mentorExperiments:variants,maxRunSeconds:Math.min(base.maxRunSeconds,2400)}:base;
 await this.queue(p.id,'analysis',run.owner,'analysis-'+run.id,{fetchLimits:input.limits,analysisConfig,qualityThreshold:input.qualityThreshold},run.id,run.execution_mode??'pool',undefined,scope);}}
 async dispatch(){
 // Keep the original slot name so an in-flight singleton job survives rollout.
 for(const run of await this.repo.abandonedClaims())await updateRun(this.env,run.id,'failed','Trainer startup was interrupted. Retry manually.');
 const dedicated=await this.repo.all("SELECT id FROM feasibility_runs WHERE status='queued' AND execution_mode='dedicated' AND trainer_slot IS NULL ORDER BY created_at,id LIMIT 10");
 const poolTasks=[...trainingSlots.map(name=>({name,kind:'analysis' as const})),...downloadSlots.map(name=>({name,kind:'fetch' as const}))].map(async ({name,kind})=>{
 const stub=this.env.TRAINER.get(this.env.TRAINER.idFromName(name));
 try{const response=await stub.fetch('https://trainer/status');if(!response.ok){await response.body?.cancel();return;}if((await response.json() as {busy:boolean}).busy)return;}catch{return;}
 for(let attempt=0;attempt<(kind==='analysis'?trainingSlots.length:3);attempt++){
 const pending=await this.repo.pending(kind);if(!pending)return;
 try{const response=await stub.fetch('https://trainer/start',{method:'POST',body:JSON.stringify({runId:pending.id})});await response.body?.cancel();if(response.ok)return;if(response.status===409)continue;throw new Error('Trainer dispatch failed');}
 catch{const run=await this.repo.dispatchFailed(pending.id);if(run?.status==='queued'&&run.dispatch_attempts>=5)await updateRun(this.env,pending.id,'failed','Could not dispatch the job after five attempts. Retry manually.');return;}
 }
 });
 const dedicatedTasks=dedicated.map(pending=>this.startDedicated(pending.id,'ondemand-'+pending.id));
 await Promise.all([...poolTasks,...dedicatedTasks]);
 }
 async processMentorCompute(){
 if(this.env.TRAINING_ENABLED!=='true')return;
 await this.locked('mentor-followups',()=>this.followups(true));
 for(const run of await this.repo.abandonedMentorClaims())await updateRun(this.env,run.id,'failed','Mentor job startup was interrupted. Retry manually.');
 await requeueRecoverableRuns(this.env,true);
 const pending=await this.repo.pendingMentorCompute();
 if(pending)await this.startDedicated(String(pending.id),'mentor-on-demand');
 }
 private async startDedicated(runId:string,name:string){
 const stub=this.env.TRAINER.get(this.env.TRAINER.idFromName(name));
 try{const response=await stub.fetch('https://trainer/start',{method:'POST',body:JSON.stringify({runId})});await response.body?.cancel();if(response.ok||response.status===409)return;throw new Error('Dedicated dispatch failed');}
 catch{const run=await this.repo.dispatchFailed(runId);if(run?.status==='queued'&&run.dispatch_attempts>=5)await updateRun(this.env,runId,'failed','Could not dispatch the dedicated job after five attempts. Retry manually.');}
 }

 async mentorFeedback(id:string,input:unknown,actor:string,operationId:string){
 const body=mentorFeedback.parse(input),p=await this.repo.dataset(id);
 if(!p?.idea_proposer)return fail('Mentor idea not found',404);
 if(p.created_by!==actor)return fail('Only the submitting account may revisit or accept this idea.',403);
 const runId=(p.current_run_kind==='mentor_tabular'?'mentor-tabular-':'mentor-revision-')+operationId;
 if(body.action==='revisit'){
  const prior=await this.repo.first('SELECT run_id FROM mentor_idea_revisions WHERE run_id=? AND project_id=? AND actor=?',runId,id,actor);
  if(prior){const recorded=await findRun(this.env,runId);return {id,runId,status:recorded?.status??'queued',experiments:parseJSON<Row>(recorded?.config??'{}').mentorExperiments,deferred:parseJSON<Row>(recorded?.input_spec??'{}').mentorScope?.deferred??[]};}
 }else if(p.mentor_accepted_run_id===body.runId)return {id,runId:body.runId,status:'accepted'};
 const verdict=mentorResult(p);
 if(!verdict||p.current_run_id!==body.runId||p.archived_at||p.mentor_accepted_run_id||p.catalog_decision||p.assigned_to)
  return fail('There is no current provisional verdict to review. Refresh the project.');
 if(p.stage==='failed'&&retryTiming(await findRun(this.env,body.runId)??{},Date.now(),true))return fail('The Automator will retry this recovery automatically.');
 if(body.action==='accept'){
  const current=await findRun(this.env,body.runId);
  const scope=parseJSON<Row>(current?.input_spec).mentorScope;
  const experiment=parseJSON<Row>(current?.result).mentorExperiment;
  const legacy=scope?null:await this.repo.first('SELECT comment FROM mentor_idea_revisions WHERE project_id=? AND run_id=?',id,body.runId.replace(/^auto-retry-[12]-/,''));
  if(scope?.deferred?.length||(scope?.required?.length&&scope.required.some((id:string)=>!experiment?.variants?.some((v:Row)=>v.id===id)))||(legacy&&mentorDeferred(String(legacy.comment??'')).length))
   return fail('The requested tests do not all have measured results. Retry or narrow the scope before accepting a verdict.');
  const now=timestamp(), reason=verdict==='failed'?'The submitter accepted the failed feasibility verdict. See the latest run for the reason.':'The submitter accepted the weak feasibility verdict. See the latest run and publication review for the evidence.';
  const guard=`id=? AND created_by=? AND current_run_id=? AND updated_at=? AND archived_at IS NULL AND mentor_accepted_run_id IS NULL
    AND NOT EXISTS(SELECT 1 FROM publication_catalog_decisions d WHERE d.project_id=dataset_projects.id)`;
  const args=[id,actor,body.runId,p.updated_at];
  const result=await this.env.DB.batch([
   this.repo.statement(`INSERT INTO publication_catalog_decisions(project_id,decision,reason,reviewed_at,review_ref)
    SELECT id,?,?,?,? FROM dataset_projects WHERE ${guard}`,verdict,reason,now,'mentor-accepted:'+body.runId,...args),
   this.repo.statement(`UPDATE dataset_projects SET mentor_workflow=1,mentor_accepted_run_id=?,updated_at=?
    WHERE id=? AND created_by=? AND current_run_id=? AND EXISTS(SELECT 1 FROM publication_catalog_decisions d WHERE d.project_id=dataset_projects.id AND d.review_ref=?)`,
    body.runId,now,id,actor,body.runId,'mentor-accepted:'+body.runId)
  ]);
  if(!result[0].meta.changes)return fail('The verdict changed. Refresh and retry.');
  return {id,runId:body.runId,status:'accepted'};
 }
 if(this.env.TRAINING_ENABLED!=='true')return fail('Compute runtime is not configured',503);
 const comment=body.comment!;
 const scope=await assessMentorScope(this.env,String(p.mentor_idea)+'\nRevision comment: '+comment,String(p.source_repository));
 if(scope===null)return fail('The idea eligibility check is temporarily unavailable. No run was started.',503);
 if(!scope.eligible)throw new MentorScopeError(scope.reason??'unclear');
 if(p.current_run_kind==='mentor_tabular'){
  const explicitComparison=/^\s*(?:Target|Features|Independent rows|Timestamp|Time column)\s*:\s*\S/gim.test(comment)||/\b(?:robust scaling|median.?iqr|standard scal(?:ing|er)|gaussian|forward split|chronological|time[ -]series|forecast\w*|rolling origin|repeat the baseline|rerun the baseline)\b/i.test(comment);
  if(!explicitComparison||/\b(?:group(?:ed)? split|geographic|patient|multimodal)\b/i.test(comment))
   return fail('This CSV suggestion has no implemented experiment yet. No baseline was rerun. Supported: change target/features, compare scaling or test a one-step forecast with forward splits.',400);
  const queued=await queueMentorTabularRevision(this.env,{id:operationId,projectId:id,previousRunId:body.runId,comment,actor});
  if(!queued)return fail('The verdict changed. Refresh and retry.');
  return queued;
 }
 const plan=mentorImageRevision(comment);
 if(plan.kind==='unsupported')return fail('No round queued. The requested experiment is not available. Use a supported model, cascade, compact distillation, CPU trade-off comparison, or data cleanup. Actual device power requires a separate hardware measurement.',400);
 const sourceAvailable=p.dataset_key&&!p.invalid_result&&await this.env.ARTIFACTS.head(p.dataset_key);
 if(plan.kind==='experiment'&&!sourceAvailable)return fail('A usable dataset snapshot is required for this experiment. Request dataset cleanup or a new download first.',400);
 const kind=plan.kind==='repair'||!sourceAvailable?'fetch':'analysis';
 const previous=await findRun(this.env,body.runId);
 const base=runConfig.parse(parseJSON(previous?.config??p.analysis_config));
 const {mentorExperiments:priorVariants,...baseWithoutVariants}=base;
 const previousInput=parseJSON<Row>(previous?.input_spec??'{}');
 const assetRun=sourceAvailable&&String(p.dataset_key).startsWith('runs/')?await findRun(this.env,String(p.dataset_key).split('/')[1]):null;
 const snapshotLimits=assetRun?.project_id===p.id?parseJSON<Row>(assetRun?.input_spec??'{}').limits:undefined;
 const overrides=plan.kind==='experiment'
  ?{analysisConfig:{...baseWithoutVariants,trainingProtocol:'feature-screen-v1' as const,mentorExperiments:plan.variants,maxRunSeconds:Math.min(base.maxRunSeconds,1800)},fetchLimits:snapshotLimits??previousInput.limits,qualityThreshold:previousInput.qualityThreshold}
  :{analysisConfig:baseWithoutVariants,fetchLimits:snapshotLimits??previousInput.limits,qualityThreshold:previousInput.qualityThreshold};
 const deferred=mentorDeferred(comment).filter(x=>x==='spectrum'&&plan.kind!=='experiment');
 await this.repo.enqueue(p,kind,actor,runId,overrides,null,'dedicated',{comment,previousRunId:body.runId,deferred,required:plan.kind==='experiment'?plan.variants:[]});
 return {id,runId,status:'queued',plan:plan.kind,deferred,...(plan.kind==='experiment'?{experiments:plan.variants}:{})};
 }
 async importURL(input:unknown,actor:string,id:string,proposal?:MentorProposal){return this.locked('orchestration',async()=>{
 const config=urlImport.parse(input),url=new URL(config.url);
 if(url.protocol!=='https:'||url.username||url.password||url.hash||(url.port&&url.port!=='443'))return fail('Use a public HTTPS dataset URL without credentials or a fragment',400);
 const parts=url.pathname.split('/').filter(Boolean);let source:Row;let resolvedName:string|undefined;
 if(['kaggle.com','www.kaggle.com','huggingface.co','www.huggingface.co'].includes(url.hostname)){
 if(parts.length!==3||parts[0]!=='datasets')return fail('Use the dataset repository URL: https://provider/datasets/owner/name',400);
 source={provider:url.hostname.includes('kaggle')?'kaggle':'huggingface',repository:parts.slice(1).join('/')};
 }else if(url.hostname==='zenodo.org'&&parts.length===2&&parts[0]==='records'&&/^\d{1,20}$/.test(parts[1])){
  const metadata=await resolveZenodoRecord(parts[1]).catch(()=>null);
  if(!metadata)return fail('This Zenodo record could not be resolved to one public ZIP. Paste the specific ZIP download link instead.',400);
  resolvedName=metadata.name;source={provider:'zip',repository:metadata.url};
 }else source={provider:'zip',repository:url.href};
 source=sourceSpec.parse(source);const key=sourceKey(source),existing=proposal?null:await this.repo.registry(key);
 const projectId=existing?.project_id??'import-'+id;
 if(!existing&&!await this.repo.dataset(projectId))await this.repo.insertProject(projectId,actor,config.name??resolvedName??parts.at(-1)?.slice(0,150)??'Imported dataset',config.subjectArea,source,config.controls,null,proposal?undefined:key,proposal);
 const operation=await this.queue(projectId,'fetch',actor,'import-fetch-'+id,config.controls,null,'dedicated');
 return {...operation,datasetId:projectId,executionMode:'dedicated'};
 });}
 async createBatch(input:unknown,actor:string,id:string=crypto.randomUUID(),execution:string|null=null){
 const existing=await this.repo.batch(id);if(existing)return existing;
 const config=batchConfig.parse(input);const work:Row[]=[];
 for(const interestId of config.interestIds){const interest=await this.repo.setting(interestId,'interest');if(!interest)return fail('Choose an existing interest',400);for(const sourceId of config.sourceIds??interest.sourceIds as string[]){const source=await this.repo.setting(sourceId,'source');if(!source||!source.enabled)continue;for(const term of source.kind==='search'?(source.query?[source.query]:interest.terms as string[]):[''])work.push({interest,source,term,cursorKey:JSON.stringify([interestId,sourceId,term,source])});}}
 if(!work.length)return fail('Choose at least one enabled source for the selected interests',400);
 const batch=await this.repo.createBatch(id,actor,{...config,work},execution);await this.repo.activity(id,actor,'batch_started',{target:config.maxDatasets,maxAttempts:config.maxAttempts},'queued',id+'-started');await this.wake();return batch;
 }
 async candidate(work:Row,batch:Row):Promise<Row|null>{
 const state=await this.repo.cursor(work.cursorKey);let candidates=parseJSON<Row[]>(state?.candidates,[]);let cursor=state?.cursor??null,exhausted=!!state?.exhausted;
 if(!candidates.length&&!exhausted){
 if(work.source.kind==='search'){
 if(batch.searches>=30)return null;
 try{const found=await discoverProjects(work.source.provider,work.term,50,cursor??undefined);candidates=found.candidates.map(c=>({name:c.name,description:c.description,bytes:c.bytes,preflightReason:c.preflightReason,source:{provider:c.provider,repository:c.repository}}));cursor=found.nextCursor;exhausted=!cursor;}
 catch(error){exhausted=false;await this.repo.activity(batch.id,'system','source_search_failed',{source:work.source.name,error:error instanceof Error?error.message:'Search failed'},'failed');}
 batch.searches++;
 }else{candidates=[{name:work.source.name,source:work.source.source}];exhausted=true;}
 }
 // Prefer smaller known archives within each source page; unknown sizes still get a turn.
 candidates.sort((a,b)=>(a.bytes??Number.MAX_SAFE_INTEGER)-(b.bytes??Number.MAX_SAFE_INTEGER));
 const limit=fetchLimits.parse({...work.interest.defaults?.fetchLimits,...parseJSON<BatchConfig>(batch.config).overrides?.fetchLimits}).maxDownloadBytes;
 while(candidates.length){
 const current=candidates[0];
 const reason=typeof current.bytes==='number'&&current.bytes>limit?'Provider-reported size exceeds download budget. Import the URL with an override to try it explicitly.':work.source.kind==='search'?(relevanceReason({...current,repository:current.source.repository},work.interest)??current.preflightReason):undefined;
 if(!reason)break;
 const skipped=candidates.shift()!;await this.repo.activity(batch.id,'system','candidate_skipped',{name:skipped.name,source:skipped.source,reportedBytes:skipped.bytes,maxDownloadBytes:limit,reason},'completed');
 }
 const candidate=candidates.shift()??null;await this.repo.saveCursor(work.cursorKey,cursor,exhausted,candidates);return candidate;
 }
 async stepBatch(batch:Row){
 const config=parseJSON<BatchConfig&{work:Row[]}>(batch.config),items=await this.repo.batchItems(batch.id);
 const successes=items.filter(i=>i.status==='completed').length,pending=items.filter(i=>!['completed','failed'].includes(i.status)).length;
 if(successes>=config.maxDatasets)return this.repo.finishBatch(batch.id,'Successful-download target reached');
 if(items.length>=config.maxAttempts){if(!pending)await this.repo.finishBatch(batch.id,'Download attempt budget reached');return;}
 if(successes+pending>=config.maxDatasets)return;
 const work=config.work[batch.cursor%config.work.length];const candidate=await this.candidate(work,batch);await this.repo.advanceBatch(batch.id,batch.cursor+1,batch.searches);
 if(candidate){const source=sourceSpec.parse(candidate.source),key=sourceKey(source);if(await this.repo.registry(key))return;const id=crypto.randomUUID(),runId=crypto.randomUUID();const controls={...work.interest.defaults,...config.overrides};await this.repo.importCandidate(batch,id,runId,candidate.name,work.interest,source,controls,key);await this.wake();return;}
 const states=await Promise.all(config.work.map(w=>this.repo.cursor(w.cursorKey)));if(!pending&&states.every(s=>s&&parseJSON<unknown[]>(s.candidates,[]).length===0&&(s.exhausted||batch.searches>=30)))await this.repo.finishBatch(batch.id,batch.searches>=30?'Source-search budget reached':'Selected sources exhausted');
 }
 async preview(rule:RuleConfig){const interest=await this.repo.setting(rule.interestId,'interest');if(!interest)return fail('Interest no longer exists',400);const backlog=await this.repo.backlog(interest.name as string),reserved=await this.repo.reservations(rule.interestId);const outstanding=backlog.count+reserved;
 if(rule.inventory==='usable'){
 const usable=await this.repo.usable(rule.interestId,interest.name as string);
 const reviewing=await this.repo.pendingPublicationCount(interest.name as string);
 const downloads=usable<rule.target&&reviewing===0?Math.min(rule.maxDatasets,rule.maxAnalyses):0;
 return {outstanding,usable,downloads,analysisIds:[] as string[],analyses:0,automaticAnalysesReserved:downloads,reason:usable>=rule.target?`Ready usable count ${usable} meets target ${rule.target}`:reviewing?`Waiting for ${reviewing} publication review(s) before replenishing`:downloads?`Ready usable count ${usable} is below ${rule.target}; request up to ${downloads} new dataset(s)`:'Daily download or analysis capacity is zero'};
 }
 const downloads=Math.min(Math.max(0,rule.target-outstanding),rule.maxDatasets,rule.maxAnalyses);const analysisIds=backlog.available.slice(0,Math.max(0,rule.maxAnalyses-downloads)).map(p=>p.id as string);return {outstanding,downloads,analysisIds,analyses:analysisIds.length,automaticAnalysesReserved:downloads,reason:downloads||analysisIds.length?'Work fits the daily limits':'No eligible work within the thresholds and limits'};}
 async executeRule(id:string,actor:string,now=new Date()){return this.locked('orchestration',async()=>{await this.dispatchPendingExecutions();return this.executeRuleLocked(id,actor,now);});}
 async executeRuleLocked(id:string,actor:string,now:Date){const raw=await this.repo.setting(id,'rule');if(!raw)return fail('Rule not found',404);const {id:_id,...fields}=raw;const rule=ruleConfig.parse(fields),clock=localClock(now,rule.timezone);const prior=await this.repo.ruleExecution(id,clock.date);if(prior)return prior;const plan=await this.preview(rule),execution=crypto.randomUUID();await this.repo.saveExecution(execution,id,clock.date,actor,{...plan,rule});const row=(await this.repo.ruleExecution(id,clock.date))!;await this.dispatchExecution(row);return row;}
 async dispatchPendingExecutions(){for(const execution of await this.repo.pendingExecutions()){try{await this.dispatchExecution(execution);}catch(error){await this.repo.activity(execution.id,'system','automation_dispatch_delayed',{error:error instanceof Error?error.message:'Dispatch unavailable'},'failed',execution.id+'-dispatch-delayed');}}}
 async dispatchExecution(execution:Row){const plan=parseJSON<Row>(execution.plan),rule=plan.rule as RuleConfig;if(plan.downloads)await this.createBatch({interestIds:[rule.interestId],sourceIds:rule.sourceIds,maxDatasets:plan.downloads,maxAttempts:rule.maxAttempts},execution.actor,'batch-'+execution.id,execution.id);for(const id of plan.analysisIds){const runId=execution.id+'-'+id;if(await findRun(this.env,runId))continue;const p=await this.repo.dataset(id);if(p&&p.stage==='fetched'&&!p.archived_at)await this.queue(id,'analysis',execution.actor,runId);}
 await this.repo.completeExecution(execution.id);await this.repo.activity(execution.id,execution.actor,'automation_dispatched',plan,'completed',execution.id+'-dispatched');}
 async shareUpload(runId:string,start=false){const run=await findRun(this.env,runId);if(!run)return fail('Run not found',404);const object=await this.env.ARTIFACTS.head(`runs/${run.id}/dataset.zip`);if(!object)return fail('Upload is not complete',409);
 const interests=run.project_id?[]:await this.repo.settings('interest');
 const title=uploadTitle(run.name)||run.name;
 const metadata=reportDraft(title,interests.map(interest=>String(interest.name)));
 const interest=interests.find(item=>item.name===metadata.domain);
 const p=run.project_id?await this.repo.dataset(run.project_id):await this.repo.insertProject('upload-'+run.id,run.owner,title,metadata.domain||'Uncategorized',{provider:'upload',repository:run.id},{analysisConfig:parseJSON(run.config)},interest?String(interest.id):null);
 if(!p)return fail('Dataset not found',404);
 if(!run.project_id){let linkedRun=run;const result=parseJSON<Row>(run.result);if(result.artifact==='results.json'){const stored=await this.env.ARTIFACTS.get(`runs/${run.id}/results.json`);if(stored&&stored.size<=16*1024*1024)linkedRun={...run,result:await stored.text()};}await this.repo.linkUpload(linkedRun,p,{...object,uploaded:object.uploaded??new Date(run.updated_at)});}
 await this.repo.snapshot((await this.repo.dataset(p.id))!,run,object);
 if(start&&this.env.TRAINING_ENABLED==='true'&&run.status==='uploading'){await this.repo.queueUpload(run,p);await this.wake();}
 return p.id;
 }
 async migrateUploads(){for(const run of await this.repo.unlinked()){const object=await this.env.ARTIFACTS.head(`runs/${run.id}/dataset.zip`);if(!object){await this.repo.activity(run.id,'system','upload_incomplete',{runId:run.id,name:run.name},'failed','incomplete-'+run.id);continue;}await this.shareUpload(run.id);}}

 async migrateSnapshots(){for(const p of await this.repo.missingSnapshots()){const runId=p.dataset_key.split('/')[1];const run=await findRun(this.env,runId),obj=await this.env.ARTIFACTS.head(p.dataset_key);if(run&&obj)await this.repo.snapshot(p,run,obj,parseJSON(run.result));}}
 async reconcile(){try{await this.locked('orchestration',async()=>{await this.repo.syncItems();await this.followups();await this.migrateUploads();await this.migrateSnapshots();await backfillProjectIdeas(this.env);await this.dispatchPendingExecutions();
 // Rotate even when a batch is waiting on its current downloads. Limit remote searches
 // to two per pass to bound discovery time within the orchestration lease.
 for(const b of (await this.repo.runningBatches()).slice(0,2)){
 await this.repo.advanceBatch(b.id,b.cursor,b.searches);
 try{await this.stepBatch(b);}catch(error){await this.repo.activity(b.id,'system','batch_step_delayed',{error:error instanceof Error?error.message:'Batch processing unavailable'},'failed');}
 }});}finally{await this.dispatch();}}
 async scheduled(now=new Date()){
 try{if(this.env.TRAINING_ENABLED==='true')await requeueRecoverableRuns(this.env,false);await this.reconcile();}catch(error){console.error(JSON.stringify({event:'workspace_reconcile_failed',message:error instanceof Error?error.message:'Unknown'}));}
 for(const raw of await this.repo.settings('rule')){const {id,...fields}=raw;const rule=ruleConfig.parse(fields);if(rule.enabled&&(!rule.startsOn||localClock(now,rule.timezone).date>=rule.startsOn)&&localClock(now,rule.timezone).time>=rule.time){try{await this.executeRule(id as string,'automation:'+id,now);}catch(error){await this.repo.activity(id as string,'system','automation_failed',{error:error instanceof Error?error.message:'Unknown'},'failed');}}}
 }
 async seed(){return this.locked('orchestration',async()=>{for(const p of await this.repo.sourceProjects())await this.repo.seedRegistry(sourceKey(parseJSON(p.source_spec)),p.id);await this.migrateUploads();await this.migrateSnapshots();});}
}
