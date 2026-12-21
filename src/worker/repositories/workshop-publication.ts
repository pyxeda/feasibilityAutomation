import type {Env} from '../types';
import {parseJSON} from '../../shared/workspace';
export type ReviewJob={project_id:string;run_id:string;attempts:number;lease_token:string};
const activeGood=`p.idea_proposer IS NULL AND p.current_run_id=r.id AND p.stage='completed' AND p.feasibility='good' AND r.job_kind='analysis' AND r.status='completed'
 AND p.archived_at IS NULL`;
const batchEligible=`${activeGood} AND LOWER(COALESCE(p.name,'')) NOT LIKE '%release smoke%' AND LOWER(TRIM(COALESCE(p.subject_area,'')))!='release verification'`;
const eligible=`${activeGood} AND NULLIF(TRIM(p.assigned_to),'') IS NULL AND LOWER(COALESCE(p.name,'')) NOT LIKE '%release smoke%' AND LOWER(TRIM(COALESCE(p.subject_area,''))) NOT IN ('release verification','agriculture','animals')`;
export class WorkshopPublicationRepository {
 constructor(readonly env:Env){}
 async enqueue(actor:string,limit=12,after:string|null=null,dailyCap=20){
  const result=await this.env.DB.prepare(`INSERT OR IGNORE INTO workshop_publication_reviews(project_id,run_id,status,requested_by,updated_at)
   SELECT p.id,r.id,'queued',?,? FROM dataset_projects p JOIN feasibility_runs r ON r.id=p.current_run_id
   WHERE ${eligible} AND (? IS NULL OR r.finished_at>=?) AND NOT EXISTS(SELECT 1 FROM workshop_publication_reviews w WHERE w.project_id=p.id AND w.run_id=r.id)
   ORDER BY r.created_at,p.id LIMIT min(?,max(0,?- (SELECT count(*) FROM workshop_publication_reviews WHERE requested_by=?)))`).bind(actor,new Date().toISOString(),after,after,limit,dailyCap,actor).run();
  return result.meta.changes;
 }
 async claim():Promise<ReviewJob|null>{
  const now=new Date().toISOString(),token=crypto.randomUUID(),until=new Date(Date.now()+4*60000).toISOString();
  await this.env.DB.prepare(`UPDATE workshop_publication_reviews SET status='needs_review',lease_token=NULL,lease_until=NULL,
   updated_at=?,result_json=json_object('rationale','Research service timed out repeatedly. No conclusion was drawn.') WHERE requested_by!='mentor-idea' AND status='running' AND lease_until<? AND attempts>=3`).bind(now,now).run();
  // A record can be assigned, archived, or rerun while waiting. Close the old
  // review instead of leaving a bulk job queued forever; never move the source.
  await this.env.DB.prepare(`UPDATE workshop_publication_reviews SET status='needs_review',lease_token=NULL,lease_until=NULL,
   updated_at=?,result_json=json_object('rationale','Not reviewed because the project was archived, no longer technically Good, or superseded after queueing.')
   WHERE requested_by!='mentor-idea' AND (status='queued' OR (status='running' AND lease_until<?)) AND NOT EXISTS(
    SELECT 1 FROM dataset_projects p JOIN feasibility_runs r ON r.id=workshop_publication_reviews.run_id
    WHERE p.id=workshop_publication_reviews.project_id AND (CASE WHEN workshop_publication_reviews.requested_by LIKE 'provenance:%' THEN (${activeGood}) ELSE (${eligible}) END))`).bind(now,now).run();
  return this.env.DB.prepare(`UPDATE workshop_publication_reviews SET status='running',attempts=attempts+1,lease_token=?,lease_until=?,updated_at=? WHERE (project_id,run_id)=(
    SELECT w.project_id,w.run_id FROM workshop_publication_reviews w JOIN dataset_projects p ON p.id=w.project_id JOIN feasibility_runs r ON r.id=w.run_id WHERE (CASE WHEN w.requested_by LIKE 'provenance:%' THEN (${activeGood}) ELSE (${eligible}) END)
    AND w.requested_by NOT LIKE 'manual:%' AND ((w.status='queued' AND (w.next_attempt IS NULL OR w.next_attempt<=?)) OR (w.status='running' AND w.lease_until<?)) AND w.attempts<3
    AND NOT EXISTS(SELECT 1 FROM workshop_publication_reviews active WHERE active.status='running' AND active.lease_until>=?)
    ORDER BY w.updated_at,w.project_id LIMIT 1) RETURNING project_id,run_id,attempts,lease_token`).bind(token,until,now,now,now,now).first<ReviewJob>();
 }
 async claimMentor(runId:string):Promise<ReviewJob|null>{
  const at=new Date().toISOString(),token=crypto.randomUUID(),until=new Date(Date.now()+4*60000).toISOString();
  return this.env.DB.prepare(`INSERT INTO workshop_publication_reviews(project_id,run_id,status,attempts,lease_token,lease_until,requested_by,updated_at)
   SELECT p.id,r.id,'running',1,?,?,'mentor-idea',? FROM dataset_projects p JOIN feasibility_runs r ON r.id=p.current_run_id
   WHERE r.id=? AND NOT EXISTS(SELECT 1 FROM workshop_publication_reviews live WHERE live.requested_by='mentor-idea' AND live.status='running' AND live.lease_until>=?)
   AND p.idea_proposer IS NOT NULL AND p.archived_at IS NULL AND p.stage='completed' AND r.job_kind='analysis' AND r.status='completed'
   ON CONFLICT(project_id,run_id) DO UPDATE SET status='running',attempts=workshop_publication_reviews.attempts+1,
   lease_token=excluded.lease_token,lease_until=excluded.lease_until,updated_at=excluded.updated_at
   WHERE workshop_publication_reviews.requested_by='mentor-idea' AND workshop_publication_reviews.attempts<3
   AND (workshop_publication_reviews.status='queued' OR (workshop_publication_reviews.status='running' AND workshop_publication_reviews.lease_until<?))
   RETURNING project_id,run_id,attempts,lease_token`).bind(token,until,at,runId,at,at).first<ReviewJob>();
 }
 async pendingMentor(){
  const now=new Date().toISOString();
  await this.env.DB.prepare(`UPDATE workshop_publication_reviews SET status='needs_review',lease_token=NULL,lease_until=NULL,
   result_json=json_object('rationale','The review timed out. No conclusion was drawn.'),updated_at=?
   WHERE requested_by='mentor-idea' AND status='running' AND lease_until<? AND attempts>=3`).bind(now,now).run();
  return (await this.env.DB.prepare(`SELECT r.id FROM dataset_projects p JOIN feasibility_runs r ON r.id=p.current_run_id
   LEFT JOIN workshop_publication_reviews w ON w.project_id=p.id AND w.run_id=r.id
   WHERE p.idea_proposer IS NOT NULL AND p.archived_at IS NULL AND p.stage='completed' AND r.job_kind='analysis' AND r.status='completed'
   AND (w.status IS NULL OR (w.requested_by='mentor-idea' AND w.attempts<3 AND ((w.status='queued' AND w.next_attempt<=?) OR (w.status='running' AND w.lease_until<?))))
   ORDER BY r.finished_at,p.id LIMIT 1`).bind(now,now).first<{id:string}>())?.id;
 }
 async claimCurrent(projectId:string,runId:string,actor:string,oneTime=false,batchId:string|null=null):Promise<ReviewJob|null>{
  const at=new Date().toISOString(),token=crypto.randomUUID(),until=new Date(Date.now()+4*60000).toISOString();
  const claim=this.env.DB.prepare(`INSERT INTO workshop_publication_reviews(project_id,run_id,status,attempts,lease_token,lease_until,next_attempt,requested_by,updated_at)
   SELECT p.id,r.id,'running',1,?,?,NULL,?,? FROM dataset_projects p JOIN feasibility_runs r ON r.id=p.current_run_id
   WHERE p.id=? AND r.id=? AND ${batchId?batchEligible:eligible} AND NOT EXISTS(
    SELECT 1 FROM workshop_publication_reviews active WHERE active.status='running' AND active.lease_until>=?)
   AND (?=0 OR NOT EXISTS(SELECT 1 FROM project_audit a WHERE a.project_id=p.id AND a.action='scoped_publication_review_requested' AND json_extract(a.details,'$.runId')=r.id))
   AND (? IS NULL OR NOT EXISTS(SELECT 1 FROM project_audit a WHERE a.project_id=p.id AND a.action='batch_publication_review_requested' AND json_extract(a.details,'$.runId')=r.id AND json_extract(a.details,'$.batchId')=?))
   ON CONFLICT(project_id,run_id) DO UPDATE SET status='running',attempts=1,lease_token=excluded.lease_token,
    lease_until=excluded.lease_until,next_attempt=NULL,requested_by=excluded.requested_by,updated_at=excluded.updated_at
   RETURNING project_id,run_id,attempts,lease_token`).bind(token,until,'manual:'+actor,at,projectId,runId,at,Number(oneTime&&!batchId),batchId,batchId);
  const audit=this.env.DB.prepare(`INSERT INTO project_audit(id,project_id,actor,action,details,created_at)
   SELECT ?,project_id,?,?,json_object('runId',run_id,'batchId',?),? FROM workshop_publication_reviews
   WHERE project_id=? AND run_id=? AND lease_token=? AND status='running'`).bind(crypto.randomUUID(),actor,batchId?'batch_publication_review_requested':oneTime?'scoped_publication_review_requested':'publication_review_requested',batchId,at,projectId,runId,token);
  const [claimed]=await this.env.DB.batch<ReviewJob>([claim,audit]);
  return claimed?.results[0]??null;
 }
 async batchUsed(batchId:string){
  return (await this.env.DB.prepare(`SELECT project_id AS projectId,json_extract(details,'$.runId') AS runId
   FROM project_audit WHERE action='batch_publication_review_requested' AND json_extract(details,'$.batchId')=? LIMIT 96`)
   .bind(batchId).all<{projectId:string;runId:string}>()).results;
 }
 async batchDisplay(cases:{projectId:string;runId:string}[]){
  return (await this.env.DB.prepare(`SELECT p.id AS projectId,r.id AS runId,p.name,w.status
   FROM json_each(?) j JOIN dataset_projects p ON p.id=json_extract(j.value,'$.projectId')
   JOIN feasibility_runs r ON r.id=json_extract(j.value,'$.runId')
   LEFT JOIN workshop_publication_reviews w ON w.project_id=p.id AND w.run_id=r.id WHERE ${batchEligible}`)
   .bind(JSON.stringify(cases)).all<{projectId:string;runId:string;name:string;status:string|null}>()).results;
 }
 async scopedUsed(projectId:string,runId:string){
  return !!await this.env.DB.prepare("SELECT 1 FROM project_audit WHERE project_id=? AND action='scoped_publication_review_requested' AND json_extract(details,'$.runId')=? LIMIT 1").bind(projectId,runId).first();
 }
 async finish(job:ReviewJob,status:'promising'|'poor'|'needs_review'|'queued',result:unknown){
  const at=new Date().toISOString();
  await this.env.DB.prepare(`UPDATE workshop_publication_reviews SET status=?,result_json=?,updated_at=?,lease_token=NULL,lease_until=NULL,next_attempt=?
   WHERE project_id=? AND run_id=? AND lease_token=? AND status='running'
   AND EXISTS(SELECT 1 FROM dataset_projects p WHERE p.id=workshop_publication_reviews.project_id AND p.current_run_id=workshop_publication_reviews.run_id)`)
   .bind(status,JSON.stringify(result),at,status==='queued'?new Date(Date.now()+job.attempts*60000).toISOString():null,job.project_id,job.run_id,job.lease_token).run();
 }
 async forRun(projectId:string,runId:string){
  const row=await this.env.DB.prepare('SELECT status,result_json FROM workshop_publication_reviews WHERE project_id=? AND run_id=?').bind(projectId,runId).first<{status:string;result_json:string|null}>();
  return row?{status:row.status,result:parseJSON(row.result_json,null)}:null;
 }
 async get(projectId:string){
  const row=await this.env.DB.prepare(`SELECT p.id,p.current_run_id,w.status,w.result_json,w.updated_at FROM dataset_projects p
   LEFT JOIN workshop_publication_reviews w ON w.project_id=p.id AND w.run_id=p.current_run_id WHERE p.id=?`).bind(projectId).first<{id:string;current_run_id:string|null;status:string|null;result_json:string|null;updated_at:string|null}>();
  return row?{status:row.status,result:parseJSON(row.result_json,null),updatedAt:row.updated_at,currentRunId:row.current_run_id}:null;
 }
 async counts(){
  const r=await this.env.DB.prepare(`SELECT coalesce(w.status,'not_reviewed') status,count(*) count FROM dataset_projects p JOIN feasibility_runs r ON r.id=p.current_run_id
   LEFT JOIN workshop_publication_reviews w ON w.project_id=p.id AND w.run_id=r.id WHERE ${eligible} GROUP BY 1`).all<{status:string;count:number}>();
  return r.results;
 }
}
