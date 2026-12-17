import {z} from 'zod';
import type {Identity} from '../../shared/contracts';
import {curatorAllowed} from '../repositories/workshop-evidence';
import {publicationFailure,WorkshopPublicationService} from '../services/workshop-publication';
import {workshopCuration} from './workshop-curation';
import {Hono} from 'hono';
import type {AppBindings} from '../types';
import {WorkshopPublicationRepository} from '../repositories/workshop-publication';
import {AssignmentReadinessRepository} from '../repositories/assignment-readiness';
import {assignmentReport,assignmentStatus,evidenceFor,verifyMetrics} from '../services/assignment-readiness';
import {WorkshopJobs} from '../repositories/workshop-experiment-jobs';
import {measuredWorkshopReport} from '../services/workshop-measured-report';
import {WorkshopSourcing} from '../repositories/workshop-sourcing';
const reviewId=z.string().regex(/^[a-zA-Z0-9_-]{1,160}$/);
const reviewPair=z.strictObject({projectId:reviewId,runId:reviewId});
const reviewActor={email:z.email(),expiresAt:z.iso.datetime({offset:true})};
const singleScope=reviewPair.extend(reviewActor);
const batchShard=z.strictObject({...reviewActor,batchId:z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),cases:z.array(reviewPair).min(1).max(96)});
const MAX_SCOPE_BYTES=5*1024;
function decodeScope(config:string|undefined){
 if(!config||new TextEncoder().encode(config).byteLength>MAX_SCOPE_BYTES)throw new Error('Invalid review scope');
 return JSON.parse(config) as unknown;
}
function actorAllowed(identity:Identity,scope:{email:string;expiresAt:string},ceiling:number){
 const remaining=Date.parse(scope.expiresAt)-Date.now();
 return remaining>0&&remaining<=ceiling&&curatorAllowed(identity,[scope.email]);
}
export function targetedReviewAllowed(config:string|undefined,identity:Identity,id:string,runId:string){
 try{
  const scope=singleScope.parse(decodeScope(config));
  return actorAllowed(identity,scope,3600000)&&scope.projectId===id&&scope.runId===runId;
 }catch{return false;}
}
export function readBatchScope(configs:(string|undefined)[],identity:Identity){
 try{
  const parts=configs.filter((part)=>part!=null&&part!=='').map(part=>batchShard.parse(decodeScope(part)));
  const leader=parts[0];
  if(!leader||!actorAllowed(identity,leader,7200000)||parts.length>4||
     parts.some(p=>p.batchId!==leader.batchId||p.email!==leader.email||p.expiresAt!==leader.expiresAt))return null;
  const cases=parts.flatMap(p=>p.cases);
  if(cases.length>96||new Set(cases.map(x=>x.projectId)).size!==cases.length)return null;
  return {batchId:leader.batchId,expiresAt:leader.expiresAt,cases};
 }catch{return null;}
}
const batchFor=(env:AppBindings['Bindings'],identity:Identity)=>readBatchScope([
 env.WORKSHOP_REVIEW_BATCH_SCOPE_1,env.WORKSHOP_REVIEW_BATCH_SCOPE_2,
 env.WORKSHOP_REVIEW_BATCH_SCOPE_3,env.WORKSHOP_REVIEW_BATCH_SCOPE_4,
],identity);
export const workshopPublication=new Hono<AppBindings>();
workshopPublication.route('/',workshopCuration);
workshopPublication.get('/',async c=>c.json({enabled:c.env.WORKSHOP_REVIEW_ENABLED==='true',counts:await new WorkshopPublicationRepository(c.env).counts()}));
workshopPublication.get('/batch-scope',async c=>{
 const origin=c.req.header('Origin'),scope=batchFor(c.env,c.get('identity'));
 c.header('Cache-Control','no-store');
 if(!scope||c.env.ENVIRONMENT!=='production'||c.env.WORKSHOP_REVIEW_ENABLED!=='true'||(origin&&origin!==c.env.APP_URL))
  return c.json({error:'API route not found'},404);
 const repo=new WorkshopPublicationRepository(c.env);
 const [used,display]=await Promise.all([repo.batchUsed(scope.batchId),repo.batchDisplay(scope.cases)]);
 const attempted=new Set(used.map(({projectId,runId})=>JSON.stringify([projectId,runId])));
 const byPair=new Map(display.map(item=>[JSON.stringify([item.projectId,item.runId]),item]));
 return c.json({...scope,cases:scope.cases.map(item=>{
  const key=JSON.stringify([item.projectId,item.runId]),seen=attempted.has(key),current=byPair.get(key);
  return {...item,attempted:seen,name:current?.name??null,status:seen?current?.status??null:null};
 })});
});
workshopPublication.get('/sourcing-targets',async c=>{
 if(c.env.WORKSHOP_SOURCING_UI!=='true')return c.json({error:'Repository sourcing is not enabled.'},404);
 const repo=new WorkshopSourcing(c.env),interest=c.req.query('interest');
 if(interest&&interest.length<=160)return c.json({items:await repo.candidates(interest)});
 const categories=await repo.categories(), bySubject=new Map<string,number>();
 for(const row of await new AssignmentReadinessRepository(c.env).unassigned()){
  if(assignmentStatus(row).state!=='ready')continue;
  const e=evidenceFor(row);
  if(e&&await verifyMetrics(c.env,e))bySubject.set(row.subject_area,(bySubject.get(row.subject_area)??0)+1);
 }
 const execution=c.env.WORKSHOP_EXPERIMENTS_ENABLED==='true'&&!!c.env.WORKSHOP_EXECUTOR&&c.env.ENVIRONMENT==='production';
 const curatorAdmission=execution&&(c.env.WORKSHOP_CURATOR_EMAILS??'').split(',').some(email=>email.trim().length>0);
 return c.json({target:3,execution,curatorAdmission,supportedRecipe:'Paired image classification',items:categories.map(c=>({...c,ready:bySubject.get(c.name)??0}))});
});
workshopPublication.get('/assignment-ready',async c=>{
 const rows=await new AssignmentReadinessRepository(c.env).unassigned(),counts:Record<string,number>={},items:Array<{id:string;name:string;subject:string;title:string;venue?:string;deadline?:string}>=[];
 for(const row of rows){
  const decision=assignmentStatus(row);
  if(decision.state==='ready'){
   const evidence=evidenceFor(row);
   if(evidence&&await verifyMetrics(c.env,evidence)){if(items.length<25)items.push({id:row.id,name:row.name,subject:row.subject_area,title:evidence.title,venue:evidence.venue?.name,deadline:evidence.venue?.deadline});}
   else {counts.needs_evidence=(counts.needs_evidence??0)+1;continue;}
  }
  counts[decision.state]=(counts[decision.state]??0)+1;
 }
 const staffHandoffs=await new AssignmentReadinessRepository(c.env).staffHandoffs(new Date().toISOString().slice(0,10));
 return c.json({counts,items,staffHandoffs});
});
workshopPublication.post('/:id/experiment-request',async c=>{
 if(c.env.WORKSHOP_EXPERIMENT_UI!=='true')return c.json({error:'Research requests are not enabled.'},404);
 if(c.get('identity').kind==='service')return c.json({error:'Staff sign-in required.'},403);
 const item=await new WorkshopJobs(c.env).request(c.req.param('id'),c.get('identity').email);
 return item?c.json({requestedAt:item.requested_at,status:'awaiting_inputs'},202):c.json({error:'This project needs a current Good run, verified dataset provenance and no existing student assignment.'},409);
});
workshopPublication.post('/:id/review-run/:runId',async c=>{
 const identity=c.get('identity'),origin=c.req.header('Origin');
 const {id,runId}=c.req.param();
 const scoped=targetedReviewAllowed(c.env.WORKSHOP_TARGETED_REVIEW_SCOPE,identity,id,runId);
 const requestedBatch=c.req.header('X-Workshop-Review-Batch');
 const batch=requestedBatch?batchFor(c.env,identity):null;
 const batchId=batch&&batch.batchId===requestedBatch&&batch.cases.some(x=>x.projectId===id&&x.runId===runId)?batch.batchId:null;
 const curators=(c.env.WORKSHOP_CURATOR_EMAILS??'').split(',').map(x=>x.trim()).filter(Boolean);
 if(c.env.ENVIRONMENT!=='production'||c.env.WORKSHOP_REVIEW_ENABLED!=='true'||(requestedBatch!==undefined?!batchId:!scoped&&!curatorAllowed(identity,curators))||
   origin&&origin!==c.env.APP_URL)return c.json({error:'API route not found'},404);
 if(!/^[a-zA-Z0-9_-]{1,160}$/.test(id)||!/^[a-zA-Z0-9_-]{1,160}$/.test(runId))return c.json({error:'Invalid project or run ID.'},400);
 const repo=new WorkshopPublicationRepository(c.env);
 const item=await repo.claimCurrent(id,runId,identity.email,scoped,batchId);
 if(!item)return c.json({error:'The requested run is no longer eligible or another review is active.'},409);
 try {await new WorkshopPublicationService(c.env).evaluate(item);}
 catch(error){
  console.warn(JSON.stringify({event:'manual_publication_review_incomplete',requestId:c.get('requestId')}));
  await repo.finish(item,'needs_review',publicationFailure(error));
 }
 c.header('Cache-Control','no-store');
 const current=await repo.forRun(id,runId);
 if(batchId){
  if(!current||current.status==='running')return c.json({error:'Review did not persist a final state.'},503);
  return c.json({batchId,projectId:id,runId,...current});
 }
 return c.json(current);
});
workshopPublication.get('/:id/experiment-report',async c=>{
 if(c.env.WORKSHOP_EXPERIMENT_UI!=='true')return c.json({error:'Hosted research experiments are not enabled.'},404);
 const job=await new WorkshopJobs(c.env).measuredFor(c.req.param('id'));
 const report=job&&await measuredWorkshopReport(c.env,job);
 if(!report)return c.json({error:'A verified measured experiment report is not available.'},404);
 return c.body(report,200,{'Content-Type':'text/markdown; charset=utf-8','Content-Disposition':'attachment; filename="measured-publication-feasibility.md"','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
});
workshopPublication.get('/:id/assignment-report',async c=>{
 const row=await new AssignmentReadinessRepository(c.env).current(c.req.param('id'));
 const evidence=row&&evidenceFor(row);
 if(!row||!evidence||!await verifyMetrics(c.env,evidence))return c.json({error:'Verified experiment evidence is not available.'},404);
 return c.body(assignmentReport(evidence,assignmentStatus(row)),200,{'Content-Type':'text/markdown; charset=utf-8','Content-Disposition':'attachment; filename="publication-feasibility.md"','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
});
workshopPublication.get('/:id',async c=>{
 const data=await new WorkshopPublicationRepository(c.env).get(c.req.param('id'));
 const row=data&&await new AssignmentReadinessRepository(c.env).current(c.req.param('id'));
 const decision=row&&assignmentStatus(row), evidence=row&&evidenceFor(row), verified=!!evidence&&await verifyMetrics(c.env,evidence);
 const safeDecision=decision&&decision.state==='ready'&&!verified?{state:'needs_evidence',reason:'Measured evidence is not accessible.',expiry:null}:decision;
 const workflowEnabled=c.env.WORKSHOP_EXPERIMENT_UI==='true';
 const repo=new WorkshopJobs(c.env),eligible=Boolean(row&&!row.assigned_to&&row.verified_origin&&!row.rejected_origin);
 const saved=data&&workflowEnabled?await repo.statusFor(c.req.param('id')):null;
 const request=data&&workflowEnabled&&eligible?await repo.requestFor(c.req.param('id')):null;
 const experiment=saved??(request?{status:'awaiting_inputs',message:'Request saved. It is waiting for a verified licensed snapshot and a site- or collection-group split.'}:null);
 const curators=(c.env.WORKSHOP_CURATOR_EMAILS??'').split(',').map(x=>x.trim()).filter(Boolean);
 const runId=data?.currentRunId;
 const scoped=!!runId&&targetedReviewAllowed(c.env.WORKSHOP_TARGETED_REVIEW_SCOPE,c.get('identity'),c.req.param('id'),runId);
 const rerunId=runId&&c.env.ENVIRONMENT==='production'&&c.env.WORKSHOP_REVIEW_ENABLED==='true'&&(curatorAllowed(c.get('identity'),curators)||scoped&&!await new WorkshopPublicationRepository(c.env).scopedUsed(c.req.param('id'),runId))?runId:null;
 return data?c.json({...data,currentRunId:undefined,rerunId,experiment,canRequestExperiment:workflowEnabled&&eligible&&!experiment&&safeDecision?.state!=='ready',assignment:safeDecision,assignmentReport:verified,enabled:c.env.WORKSHOP_REVIEW_ENABLED==='true'}):c.json({error:'Project not found.'},404);
});
