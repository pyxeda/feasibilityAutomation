import {tieBasis,tieBases} from '../../shared/study-publication';

import type {Env} from '../types';
import {buildFeasibilityNotebook,buildFeasibilityPdf,buildFeasibilityDocx,editableReportContentType,type FeasibilityDeliverableInput} from './feasibility-deliverables';
import {WorkshopPublicationRepository} from '../repositories/workshop-publication';
import {localKit} from './local-kit';

const version='v1';
const reportVersion='v2';
export const deliverableNames=['feasibility-report.pdf','feasibility-report.docx','feasibility-notebook.ipynb','training-kit.zip','evaluation-dataset.zip'] as const;
export type DeliverableName=(typeof deliverableNames)[number];
export type DeliverableRun={id:string;name:string;status:string;job_kind?:string|null;project_id?:string|null;created_at:string;config?:unknown;input_spec?:unknown;result?:unknown};
type Snapshot={id:string;dataset_key:string;checksum:string|null;bytes:number|null;provenance?:string};
type Dict=Record<string,unknown>;
const record=(value:unknown):Dict=>{
 try{if(typeof value==='string')value=JSON.parse(value);return value&&typeof value==='object'&&!Array.isArray(value)?value as Dict:{};}catch{return {};}
};
const fraction=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=1;
const filekey=(id:string,name:DeliverableName)=>'runs/'+id+'/deliverables/'+(name==='feasibility-report.pdf'?reportVersion:version)+'/'+name;
export function eligibility(run:Pick<DeliverableRun,'status'|'job_kind'|'input_spec'>,results:unknown){
 const input=record(run.input_spec),raw=record(results);
 const threshold=input.qualityThreshold===undefined ? .8 :fraction(input.qualityThreshold)?input.qualityThreshold:null;
 const accuracy=record(raw.holdoutMetrics).accuracy;
 const isAnalysis=run.status==='completed'&&run.job_kind!=='fetch'&&raw.kind!=='fetch';
 const measuredAccuracy=isAnalysis&&fraction(accuracy)?accuracy:null;
 return {measuredAccuracy,qualityThreshold:threshold,report:measuredAccuracy!==null&&threshold!==null,
  notebook:measuredAccuracy!==null&&threshold!==null&&measuredAccuracy>=threshold};
}
async function verifiedResults(env:Env,run:DeliverableRun,result?:unknown,includeFull=false){
 const dbResult=record(result??run.result);
 if(run.status!=='completed'||run.job_kind==='fetch'||dbResult.kind==='fetch')return dbResult;
 if(fraction(record(dbResult.holdoutMetrics).accuracy)&&!dbResult.artifact)return dbResult;
 if(includeFull&&dbResult.artifact==='results.json'){
  const stored=await env.ARTIFACTS.get('runs/'+run.id+'/results.json');
  if(stored){
   if(stored.size<=2_000_000){
    const value=record(await stored.text());
    if(fraction(record(value.holdoutMetrics).accuracy))return value;
   }else await stored.body.cancel();
  }
 }
 const holdout=await env.DB.prepare("SELECT payload FROM feasibility_events WHERE run_id=? AND json_extract(payload,'$.event')='holdout_metrics' ORDER BY sequence DESC LIMIT 1")
  .bind(run.id).first<{payload:string}>();
 const event=record(holdout?.payload);
 return {...dbResult,...(fraction(record(event.metrics).accuracy)?{holdoutMetrics:event.metrics,holdoutCount:event.images}: {})};
}
async function snapshotFor(env:Env,run:DeliverableRun){
 const input=record(run.input_spec);
 const own='runs/'+run.id+'/dataset.zip';
 const key=typeof input.datasetKey==='string'?input.datasetKey:own;
 if(key!==own){
  if(!run.project_id)return null;
  const snapshot=await env.DB.prepare('SELECT id,dataset_key,checksum,bytes,provenance FROM dataset_snapshots WHERE project_id=? AND dataset_key=? ORDER BY created_at DESC LIMIT 1')
   .bind(run.project_id,key).first<Snapshot>();
  if(!snapshot)return null;
  return snapshot;
 }
 return {id:run.id,dataset_key:own,checksum:null,bytes:null} satisfies Snapshot;
}
function pinnedDataLimits(run:DeliverableRun){
 const limits=record(record(run.input_spec).limits);
 if(!Object.keys(limits).length)return;
 const bounded=(n:unknown,min:number,max:number):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=min&&n<=max;
 return {maxFiles:Math.max(bounded(limits.maxFiles,20,500000)?limits.maxFiles:100000,(bounded(limits.maxImages,20,100000)?limits.maxImages:10000)+1),
  ...(bounded(limits.maxSnapshotBytes,1024,4294967296)?{maxExtractedBytes:limits.maxSnapshotBytes}:{})};
}
function normalized(run:DeliverableRun,results:unknown,status:ReturnType<typeof eligibility>,snapshot?:Snapshot|null):FeasibilityDeliverableInput{
 return {runId:run.id,datasetName:run.name,createdAt:run.created_at,measuredAccuracy:status.measuredAccuracy,qualityThreshold:status.qualityThreshold??.8,
  results,config:record(run.config),dataLimits:pinnedDataLimits(run),snapshotId:snapshot?.id??null,datasetSha256:typeof snapshot?.checksum==='string'&&/^[a-f0-9]{64}$/i.test(snapshot.checksum)?snapshot.checksum:null};
}
export async function deliverableStatus(env:Env,run:DeliverableRun){
 const results=await verifiedResults(env,run),status=eligibility(run,results);
 if(!status.report)return {...status,snapshotAvailable:false};
 const snapshot=await snapshotFor(env,run);
 const identifier=status.notebook?await env.DB.prepare('SELECT code FROM feasibility_project_ids WHERE run_id=?').bind(run.id).first<{code:string}>():null;
 return {...status,projectId:identifier?.code??null,snapshotAvailable:!!snapshot&&!!(await env.ARTIFACTS.head(snapshot.dataset_key))};
}
export function contentType(name:DeliverableName){return name.endsWith('.docx')?editableReportContentType:name.endsWith('.pdf')?'application/pdf':name.endsWith('.zip')?'application/zip':'application/x-ipynb+json';}
export async function prepareCompletedDeliverables(env:Env,run:DeliverableRun,result:unknown){
 const status=eligibility(run,result);
 if(!status.report)return;
 const snapshot=await snapshotFor(env,run),input=normalized(run,result,status,snapshot);
 await Promise.all([
  env.ARTIFACTS.put(filekey(run.id,'feasibility-report.pdf'),buildFeasibilityPdf(input) as Uint8Array<ArrayBuffer>,{httpMetadata:{contentType:'application/pdf'}}),
  ...(status.notebook?[env.ARTIFACTS.put(filekey(run.id,'feasibility-notebook.ipynb'),buildFeasibilityNotebook(input) as Uint8Array<ArrayBuffer>,{httpMetadata:{contentType:'application/x-ipynb+json'}})]:[]),
 ]);
}
export async function getDeliverable(env:Env,run:DeliverableRun,name:DeliverableName):Promise<BodyInit|null>{
 const results=await verifiedResults(env,run,undefined,true),status=eligibility(run,results);
 if(!status.report||name==='feasibility-notebook.ipynb'&&!status.notebook)return null;
 const snapshot=await snapshotFor(env,run);
 if(name==='evaluation-dataset.zip'||name==='training-kit.zip'){
  if(!snapshot)return null;
  if(name==='evaluation-dataset.zip')return (await env.ARTIFACTS.get(snapshot.dataset_key))?.body??null;
  const obj=await env.ARTIFACTS.head(snapshot.dataset_key);
  if(!obj)return null;
  return localKit({id:run.project_id??run.id,name:run.name}, {...snapshot,bytes:snapshot.bytes??obj.size},env.APP_RELEASE_VERSION,
   JSON.stringify(record(run.config)),status.qualityThreshold??.8,pinnedDataLimits(run)) as Uint8Array<ArrayBuffer>;
 }
 if(name==='feasibility-report.docx'){
  const publication=run.project_id?await new WorkshopPublicationRepository(env).forRun(run.project_id,run.id):undefined;
  const datasetAvailable=!!snapshot&&!!(await env.ARTIFACTS.head(snapshot.dataset_key));
  const stored=await env.DB.prepare('SELECT p.tie_basis,p.evidence FROM feasibility_project_ids i JOIN feasibility_publication p ON p.project_id=i.study_id WHERE i.run_id=?').bind(run.id).first<{tie_basis:string;evidence:string}>();
  const basis=tieBasis.safeParse(stored?.tie_basis);
  const tieMonths=basis.success&&stored?.evidence?.trim()?tieBases[basis.data]:null;
  return buildFeasibilityDocx({...normalized(run,results,status,snapshot),publication},{datasetAvailable,tieMonths}) as Uint8Array<ArrayBuffer>;
 }
 if(name==='feasibility-report.pdf'&&run.project_id){
  const publication=await new WorkshopPublicationRepository(env).forRun(run.project_id,run.id);
  return buildFeasibilityPdf({...normalized(run,results,status,snapshot),publication}) as Uint8Array<ArrayBuffer>;
 }
 const cached=await env.ARTIFACTS.get(filekey(run.id,name));
 if(cached)return cached.body;
 const input=normalized(run,results,status,snapshot);
 // Historical runs and a transient background export failure use the same
 // deterministic generator. The GET does not create or change training state.
 return (name==='feasibility-report.pdf'?buildFeasibilityPdf(input):buildFeasibilityNotebook(input)) as Uint8Array<ArrayBuffer>;
}
