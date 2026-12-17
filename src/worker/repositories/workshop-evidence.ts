import {z} from 'zod';
import type {Identity} from '../../shared/contracts';
import {decideAssignment,workshopExperimentEvidence} from '../../shared/assignment-readiness';
import {parseTabularCsv} from '../../shared/tabular-feasibility';
import {tieBasis} from '../../shared/study-publication';
import type {Env} from '../types';
import {eligibleTechnical,rejectedOrigin,verifiedOrigin} from './assignment-readiness';

const sha=z.string().regex(/^[a-f0-9]{64}$/);
const short=z.string().trim().min(1).max(600);
const long=z.string().trim().min(1).max(3600);
const condition=z.enum(['clean','jpeg10','jpeg35','half','quarter']);
const score=z.number().min(0).max(1);
const protocol=z.literal('paired-image-robustness-v1');
export const workshopCuratedPlan=workshopExperimentEvidence.omit({
 projectId:true,sourceRunId:true,snapshotKey:true,experiment:true,
}).extend({
 dataset:workshopExperimentEvidence.shape.dataset.extend({licenseVerified:z.literal(true)}),
 priorWork:workshopExperimentEvidence.shape.priorWork.extend({review:z.literal('distinct')}),
 venue:workshopExperimentEvidence.shape.venue.unwrap(),
 protocol,condition,manifestSha256:sha,
 metric:z.literal('macro-F1'),
 split:long,comparisonUnit:short,preregisteredGate:long,
 minImportantBenefit:z.number().positive().max(1),
}).strict();
export type WorkshopCuratedPlan=z.infer<typeof workshopCuratedPlan>;
// Internal only. A job recipe verifier supplies this from authenticated private
// artifacts, never from a form or a network client. The persistence layer does
// not interpret CSV or trust result.json's point estimates as a verdict.
const verifiedMeasurement=z.object({
 resultSha256:sha,planSha256:sha,condition,splitSha256:sha,predictionsSha256:sha,
 holdoutSize:z.number().int().min(8).max(2400),independentUnits:z.number().int().min(5).max(2400),
 baseline:score,alternative:score,benefitInterval:z.tuple([z.number().min(-1).max(1),z.number().min(-1).max(1)]),
}).strict();
export type WorkshopVerifiedMeasurement=z.infer<typeof verifiedMeasurement>;

const eligible=`p.current_run_id=j.source_run_id AND p.dataset_key=j.snapshot_key AND
 ${eligibleTechnical} AND ${verifiedOrigin} AND NOT ${rejectedOrigin} AND NULLIF(TRIM(p.assigned_to),'') IS NULL`;
const planMatch=`q.project_id=j.project_id AND q.source_run_id=j.source_run_id AND q.snapshot_key=j.snapshot_key
 AND q.source_provider=p.source_provider AND q.source_repository=p.source_repository
 AND q.archive_sha256=j.archive_sha256 AND q.manifest_sha256=j.manifest_sha256 AND q.recipe=j.recipe`;
const completion=`j.status='completed' AND j.attempts>0 AND j.finished_at IS NOT NULL AND j.result_key IS NOT NULL
 AND julianday(j.finished_at)>julianday(q.registered_at) AND julianday(j.created_at)<=julianday(q.registered_at)`;
const queryBase=`FROM workshop_experiment_jobs j JOIN dataset_projects p ON p.id=j.project_id
 JOIN workshop_experiment_plans q ON q.job_id=j.id WHERE ${eligible} AND ${planMatch} AND ${completion}`;
const digest=async(bytes:Uint8Array<ArrayBuffer>)=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(n=>n.toString(16).padStart(2,'0')).join('');
const bytes=(s:string)=>new TextEncoder().encode(s);
type PlanRow={
 project_id:string;source_run_id:string;snapshot_key:string;archive_sha256:string;manifest_sha256:string;
 recipe:string;plan_json:string;plan_sha256:string;registered_at:string;result_sha256:string;result_key:string;finished_at:string;
};
function venueOpen(venue:WorkshopCuratedPlan['venue'], day:string){
 return venue.deadline>=day&&venue.verifiedAt.slice(0,10)<=day&&Date.parse(day)-Date.parse(venue.verifiedAt)<=30*86400000&&
  /IEEE/i.test(venue.name)&&/workshop/i.test(venue.track);
}
export const curatorAllowed=(identity:Identity|undefined,emails:readonly string[])=>{
 const actor=identity?.email.trim().toLowerCase();
 return !!actor&&!!identity?.subject.trim()&&!identity.subject.startsWith('dev:')&&identity.kind!=='service'&&
  emails.some(email=>email.trim().toLowerCase()===actor);
};
const scopeId=z.string().regex(/^[a-zA-Z0-9_-]{1,160}$/);
const snapshotKey=z.string().regex(/^runs\/[a-zA-Z0-9_-]{1,160}\/dataset\.zip$/);
export const workshopAdmission= z.strictObject({sourceRunId:scopeId,snapshotKey,plan:workshopCuratedPlan.omit({tie:true})});
type Admission=z.infer<typeof workshopAdmission>;
function auditableManifest(value:ArrayBuffer){
 try{
  const {headers,rows}=parseTabularCsv(new TextDecoder('utf-8',{fatal:true}).decode(value));
  if(headers.join(',')!=='member,label,group,split'||rows.length<16||rows.length>2400)return false;
  const members=new Set<string>(),groups=new Map<string,string>(),labels=new Map<string,Map<string,Set<string>>>(),counts=new Map<string,number>();
  for(const [member,label,group,split] of rows){
   if(!member||member.length>240||member.split('/').some(x=>!x||x==='.'||x==='..')||/[\\:]/.test(member)||
      !label||label.length>80||!group||group.length>120||/[\u0000-\u001f\u007f]/.test(member+label+group)||
      (split!=='train'&&split!=='test')||members.has(member)||(groups.has(group)&&groups.get(group)!==split))return false;
   members.add(member);groups.set(group,split);
   const bySplit=labels.get(label)??new Map<string,Set<string>>();
   const inSplit=bySplit.get(split)??new Set<string>();inSplit.add(group);bySplit.set(split,inSplit);labels.set(label,bySplit);
   const key=JSON.stringify([label,split]);counts.set(key,(counts.get(key)??0)+1);
  }
  return labels.size>=2&&labels.size<=50&&[...groups.values()].filter(x=>x==='test').length>=5&&
   [...labels].every(([label,bySplit])=>['train','test'].every(split=>(bySplit.get(split)?.size??0)>=2&&(counts.get(JSON.stringify([label,split]))??0)>=4));
 }catch{return false;}
}
export class WorkshopEvidenceRepository {
 constructor(private env:Env){}
 async register(jobId:string,input:unknown,identity:Identity,curatorEmails:readonly string[]){
  if(!curatorAllowed(identity,curatorEmails))return false;
  const actor=identity.email.trim().toLowerCase();
  const parsed=workshopCuratedPlan.safeParse(input);if(!parsed.success)return false;
  const plan=parsed.data, now=new Date().toISOString();
  if(!venueOpen(plan.venue,now.slice(0,10))||Date.parse(plan.venue.verifiedAt)>Date.parse(now)||
     (plan.tie.submittedAt&&Date.parse(plan.tie.submittedAt)>Date.parse(now)))return false;
  const json=JSON.stringify(plan), hash=await digest(bytes(json));
  const result=await this.env.DB.prepare(`INSERT OR IGNORE INTO workshop_experiment_plans(
    job_id,project_id,source_run_id,snapshot_key,source_provider,source_repository,archive_sha256,manifest_sha256,recipe,
    plan_json,plan_sha256,curator_email,curator_subject,registered_at)
   SELECT j.id,j.project_id,j.source_run_id,j.snapshot_key,p.source_provider,p.source_repository,j.archive_sha256,j.manifest_sha256,j.recipe,
    ?,?,?,?,? FROM workshop_experiment_jobs j JOIN dataset_projects p ON p.id=j.project_id
   WHERE j.id=? AND j.status='queued' AND j.attempts=0 AND julianday(j.created_at)<=julianday(?)
    AND j.archive_sha256=? AND j.manifest_sha256=? AND j.recipe=? AND ${eligible}`)
   .bind(json,hash,actor,identity.subject,now,jobId,now,plan.dataset.snapshotSha256,plan.manifestSha256,plan.protocol).run();
  if(result.meta.changes===1)return true;
  return !!await this.env.DB.prepare(`SELECT 1 FROM workshop_experiment_plans q JOIN workshop_experiment_jobs j ON j.id=q.job_id
   JOIN dataset_projects p ON p.id=j.project_id WHERE q.job_id=? AND q.plan_sha256=? AND q.curator_subject=?
    AND j.status='queued' AND j.attempts=0 AND ${eligible} AND ${planMatch}`).bind(jobId,hash,identity.subject).first();
 }
 // Atomically create a never-started job and its immutable plan. The scheduler
 // cannot observe the first statement without the second committed. No R2
 // upload or assignment happens here. The curator supplies literature proof,
 // not a result. Private input artifacts must already be staged.
 async admit(projectId:string,input:Admission,identity:Identity,curators:readonly string[]){
  if(!scopeId.safeParse(projectId).success||!curatorAllowed(identity,curators))return null;
  const parsed=workshopAdmission.safeParse(input);if(!parsed.success)return null;
  const {sourceRunId,snapshotKey,plan:requestPlan}=parsed.data;
  const now=new Date().toISOString();
  if(!venueOpen(requestPlan.venue,now.slice(0,10))||Date.parse(requestPlan.venue.verifiedAt)>Date.parse(now))return null;
  const filed=await this.env.DB.prepare(`SELECT s.submitted_at,pub.tie_basis FROM feasibility_project_ids k
   JOIN completed_feasibilities s ON s.id=k.study_id JOIN feasibility_publication pub ON pub.project_id=s.id
   JOIN feasibility_runs r ON r.id=k.run_id WHERE r.id=? AND r.project_id=? AND s.outcome='successful'`)
   .bind(sourceRunId,projectId).first<{submitted_at:string|null;tie_basis:string|null}>();
  const storedBasis=tieBasis.safeParse(filed?.tie_basis),storedTime=z.iso.datetime().safeParse(filed?.submitted_at);
  const plan:WorkshopCuratedPlan={...requestPlan,tie:{basis:storedBasis.success?storedBasis.data:'public_ml',
   submittedAt:storedBasis.success&&storedTime.success&&Date.parse(storedTime.data)<=Date.parse(now)?storedTime.data:null}};
  const json=JSON.stringify(workshopCuratedPlan.parse(plan)),hash=await digest(bytes(json)),actor=identity.email.trim().toLowerCase();
  const existing=()=>this.env.DB.prepare(`SELECT j.id FROM workshop_experiment_jobs j JOIN dataset_projects p ON p.id=j.project_id
   JOIN workshop_experiment_plans q ON q.job_id=j.id WHERE j.project_id=? AND j.source_run_id=? AND j.snapshot_key=?
    AND j.manifest_sha256=? AND j.archive_sha256=? AND j.recipe=? AND q.plan_sha256=? AND q.curator_subject=?
    AND ${eligible} AND ${planMatch}`).bind(projectId,sourceRunId,snapshotKey,plan.manifestSha256,
     plan.dataset.snapshotSha256,plan.protocol,hash,identity.subject).first<{id:string}>();
  const previous=await existing();if(previous)return previous.id;
  const recorded=await this.env.DB.prepare(`SELECT 1 FROM dataset_snapshots s JOIN workshop_experiment_requests r
   ON r.project_id=s.project_id AND r.snapshot_key=s.dataset_key
   WHERE r.project_id=? AND r.source_run_id=? AND r.snapshot_key=? AND s.checksum=? LIMIT 1`)
   .bind(projectId,sourceRunId,snapshotKey,plan.dataset.snapshotSha256).first();
  if(!recorded)return null;
  const [archive,manifest]=await Promise.all([this.env.ARTIFACTS.head(snapshotKey),
   this.env.ARTIFACTS.get('workshop/input/manifests/'+plan.manifestSha256+'.csv')]);
  if(!archive||archive.size<4||archive.size>800*1024*1024||!manifest||manifest.size<=0||manifest.size>512_000){
   await manifest?.body.cancel();return null;
  }
  const manifestBytes=await manifest.arrayBuffer();
  if(manifestBytes.byteLength!==manifest.size||await digest(new Uint8Array(manifestBytes))!==plan.manifestSha256||!auditableManifest(manifestBytes))return null;
  const header=await this.env.ARTIFACTS.get(snapshotKey,{range:{offset:0,length:4}});
  if(!header)return null;
  if(!header.range||!('length' in header.range)||header.range.length!==4){await header.body.cancel();return null;}
  const magic=new Uint8Array(await header.arrayBuffer());
  if(magic.length!==4||magic[0]!==0x50||magic[1]!==0x4b||magic[2]!==3||magic[3]!==4)return null;
  const jobId=crypto.randomUUID(),first=this.env.DB.prepare(`INSERT OR IGNORE INTO workshop_experiment_jobs
   (id,project_id,source_run_id,snapshot_key,archive_sha256,manifest_sha256,recipe,status,created_at,updated_at)
   SELECT ?,p.id,p.current_run_id,p.dataset_key,?,?,?,'queued',?,? FROM dataset_projects p
   WHERE p.id=? AND p.current_run_id=? AND p.dataset_key=? AND ${eligibleTechnical} AND ${verifiedOrigin}
    AND NOT ${rejectedOrigin} AND NULLIF(TRIM(p.assigned_to),'') IS NULL
    AND EXISTS(SELECT 1 FROM workshop_experiment_requests r WHERE r.project_id=p.id AND r.source_run_id=p.current_run_id AND r.snapshot_key=p.dataset_key)
    AND NOT EXISTS(SELECT 1 FROM workshop_experiment_jobs existing WHERE existing.project_id=p.id AND existing.source_run_id=p.current_run_id AND existing.snapshot_key=p.dataset_key)
    AND EXISTS(SELECT 1 FROM dataset_snapshots s WHERE s.project_id=p.id AND s.dataset_key=p.dataset_key AND s.checksum=?)`).bind(jobId,
    plan.dataset.snapshotSha256,plan.manifestSha256,plan.protocol,now,now,projectId,sourceRunId,snapshotKey,plan.dataset.snapshotSha256);
  const second=this.env.DB.prepare(`INSERT INTO workshop_experiment_plans(
    job_id,project_id,source_run_id,snapshot_key,source_provider,source_repository,archive_sha256,manifest_sha256,recipe,
    plan_json,plan_sha256,curator_email,curator_subject,registered_at)
   SELECT j.id,j.project_id,j.source_run_id,j.snapshot_key,p.source_provider,p.source_repository,j.archive_sha256,j.manifest_sha256,j.recipe,
   ?,?,?,?,? FROM workshop_experiment_jobs j JOIN dataset_projects p ON p.id=j.project_id WHERE j.id=?`)
   .bind(json,hash,actor,identity.subject,now,jobId);
  const write=await this.env.DB.batch([first,second]);
  if(write[0].meta.changes===1&&write[1].meta.changes===1)return jobId;
  return (await existing())?.id??null;
 }
 async planForResult(jobId:string){
  const row=await this.env.DB.prepare(`SELECT j.project_id,j.source_run_id,j.snapshot_key,j.archive_sha256,j.manifest_sha256,j.recipe,
   q.plan_json,q.plan_sha256,q.registered_at,j.result_sha256,j.result_key,j.finished_at ${queryBase} AND j.id=?`).bind(jobId).first<PlanRow>();
  if(!row||Date.parse(row.finished_at)>Date.now()||!sha.safeParse(row.result_sha256).success||!(row.result_key.startsWith('workshop/jobs/'+jobId+'/')&&
    /^workshop\/jobs\/[a-f0-9-]+\/[a-f0-9-]+\/results\.json$/.test(row.result_key))||
    await digest(bytes(row.plan_json))!==row.plan_sha256)return null;
  let value:unknown;try{value=JSON.parse(row.plan_json);}catch{return null;}
  const parsed=workshopCuratedPlan.safeParse(value);
  if(!parsed.success||parsed.data.protocol!==row.recipe||parsed.data.dataset.snapshotSha256!==row.archive_sha256||
     parsed.data.manifestSha256!==row.manifest_sha256||
     !venueOpen(parsed.data.venue,row.registered_at.slice(0,10))||
     Date.parse(parsed.data.venue.verifiedAt)>Date.parse(row.registered_at)||
     (parsed.data.tie.submittedAt&&Date.parse(parsed.data.tie.submittedAt)>Date.parse(row.registered_at)))return null;
  const {plan_json,...identity}=row;return {...identity,plan:parsed.data,planSha256:row.plan_sha256,
   registeredAt:row.registered_at,resultKey:row.result_key,resultSha256:row.result_sha256};
 }
 async persist(jobId:string,input:WorkshopVerifiedMeasurement){
  const m=verifiedMeasurement.safeParse(input);if(!m.success)return null;
  const v=m.data,row=await this.planForResult(jobId);
  if(!row||v.resultSha256!==row.resultSha256||v.planSha256!==row.planSha256||v.condition!==row.plan.condition||
     v.independentUnits>v.holdoutSize||!/^[a-zA-Z0-9_-]+$/.test(row.project_id))return null;
  const benefit=v.alternative-v.baseline,[lo,hi]=v.benefitInterval;
  if(lo>hi||benefit<lo-1e-10||benefit>hi+1e-10)return null;
  const {protocol,condition,metric,split,comparisonUnit,preregisteredGate,minImportantBenefit,manifestSha256,...curated}=row.plan;
  const confirmation={
   schemaVersion:1,projectId:row.project_id,sourceRunId:row.source_run_id,snapshotKey:row.snapshot_key,snapshotSha256:row.archive_sha256,
   protocol,condition,manifestSha256,splitSha256:v.splitSha256,predictionsSha256:v.predictionsSha256,holdoutSize:v.holdoutSize,
   independentUnits:v.independentUnits,metric,baseline:v.baseline,alternative:v.alternative,benefitInterval:v.benefitInterval,
   samePairs:true,groupLeakageChecked:true,resultSha256:row.resultSha256,planSha256:row.planSha256,registeredAt:row.registeredAt,
  };
  const metricsBytes=bytes(JSON.stringify(confirmation)),metricsSha256=await digest(metricsBytes);
  const metricsArtifact='workshop/evidence/'+row.project_id+'/'+metricsSha256+'.json';
  const evidence=workshopExperimentEvidence.parse({...curated,projectId:row.project_id,sourceRunId:row.source_run_id,snapshotKey:row.snapshot_key,
   experiment:{status:'completed',protocol,split,splitSha256:v.splitSha256,comparisonUnit,holdoutSize:v.holdoutSize,
    independentUnits:v.independentUnits,samePairs:true,groupLeakageChecked:true,baseline:{name:metric,value:v.baseline},
    alternative:{name:metric,value:v.alternative},benefitInterval:v.benefitInterval,preregisteredGate,
    gatePassed:benefit>0&&lo>=minImportantBenefit,direction:'higher',minImportantBenefit,metricsArtifact,metricsSha256,
    limitations:'Retrospective, fixed-condition paired comparison by verified grouping. No causal or external-validity claim.'}});
  const json=JSON.stringify(evidence), hash=await digest(bytes(json));
  const state=decideAssignment(evidence).state;
  await this.env.ARTIFACTS.put(metricsArtifact,metricsBytes);
  const saved=await this.env.DB.prepare(`INSERT OR IGNORE INTO workshop_experiment_evidence(project_id,run_id,dataset_key,state,evidence_json,evidence_sha256,created_at,
    source_workshop_job_id,source_workshop_result_sha256,source_workshop_plan_sha256)
   SELECT j.project_id,j.source_run_id,j.snapshot_key,?,?,?,j.finished_at,j.id,j.result_sha256,q.plan_sha256 ${queryBase} AND j.id=? AND q.plan_sha256=? AND j.result_sha256=? AND j.result_key=?`)
   .bind(state,json,hash,jobId,row.planSha256,row.resultSha256,row.resultKey).run();
  if(saved.meta.changes===1)return {state,hash};
  const existing=await this.env.DB.prepare(`SELECT e.state FROM workshop_experiment_evidence e
   JOIN workshop_experiment_jobs j ON e.project_id=j.project_id AND e.run_id=j.source_run_id AND e.dataset_key=j.snapshot_key
   JOIN dataset_projects p ON p.id=j.project_id JOIN workshop_experiment_plans q ON q.job_id=j.id
   WHERE ${eligible} AND ${planMatch} AND ${completion} AND j.id=? AND q.plan_sha256=? AND j.result_sha256=? AND j.result_key=?
    AND e.source_workshop_job_id=j.id AND e.source_workshop_result_sha256=j.result_sha256
    AND e.source_workshop_plan_sha256=q.plan_sha256 AND e.evidence_sha256=?`).bind(jobId,row.planSha256,row.resultSha256,row.resultKey,hash).first<{state:typeof state}>();
  return existing?{state:existing.state,hash}:null;
 }
}
