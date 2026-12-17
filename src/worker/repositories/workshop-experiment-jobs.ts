import type {Env} from '../types';
import {eligibleTechnical,rejectedOrigin,verifiedOrigin} from './assignment-readiness';
export type WorkshopExperimentJob={id:string;project_id:string;source_run_id:string;snapshot_key:string;archive_sha256:string;manifest_sha256:string;recipe:string;attempts:number;lease_token:string};
export const workshopCurrentScope=`EXISTS (SELECT 1 FROM dataset_projects p WHERE p.id=j.project_id AND p.current_run_id=j.source_run_id AND p.dataset_key=j.snapshot_key AND ${eligibleTechnical} AND ${verifiedOrigin})`;
// Plan is written by the curator admission transaction before the first attempt.
export const workshopAdmissionScope=`EXISTS (SELECT 1 FROM workshop_experiment_plans q
 JOIN dataset_projects p ON p.id=q.project_id JOIN workshop_experiment_requests w
 ON w.project_id=j.project_id AND w.source_run_id=j.source_run_id AND w.snapshot_key=j.snapshot_key
 WHERE q.job_id=j.id AND q.project_id=j.project_id AND q.source_run_id=j.source_run_id
  AND q.snapshot_key=j.snapshot_key AND q.source_provider=p.source_provider AND q.source_repository=p.source_repository
  AND q.archive_sha256=j.archive_sha256 AND q.manifest_sha256=j.manifest_sha256 AND q.recipe=j.recipe
  AND julianday(q.registered_at)>=julianday(j.created_at)
  AND julianday(q.registered_at)<=julianday(j.updated_at)
  AND NULLIF(TRIM(p.assigned_to),'') IS NULL AND NOT ${rejectedOrigin})`;
export function workshopConcurrency(value:unknown):1|2{return value==='2'?2:1;}
export class WorkshopJobs {
 constructor(private env:Env){}
 async claim(cap:1|2=1){
  const limit=cap===2?2:1, nowMs=Date.now(),now=new Date(nowMs).toISOString(),until=new Date(nowMs+10*60000).toISOString(),token=crypto.randomUUID();
  await this.env.DB.prepare(`UPDATE workshop_experiment_jobs AS j SET status='superseded',message='Technical run or verified source changed.',updated_at=?,finished_at=?,lease_token=NULL,lease_until=NULL
   WHERE status='queued' AND NOT ${workshopCurrentScope}`).bind(now,now).run();
  // The SQL write is the lock: capacity and candidate selection are checked in
  // one statement. Expired jobs still occupy a slot until their DO confirms teardown.
  return this.env.DB.prepare(`UPDATE workshop_experiment_jobs SET status='running',attempts=attempts+1,lease_token=?,lease_until=?,updated_at=? WHERE id=(
   SELECT j.id FROM workshop_experiment_jobs j WHERE j.status='queued'
   AND j.attempts<2 AND ${workshopCurrentScope} AND ${workshopAdmissionScope}
   AND (SELECT COUNT(*) FROM workshop_experiment_jobs active WHERE active.status='running') < ?
   AND NOT EXISTS(SELECT 1 FROM workshop_experiment_jobs active WHERE active.status='running' AND active.project_id=j.project_id)
   ORDER BY j.created_at,j.id LIMIT 1
  ) RETURNING id,project_id,source_run_id,snapshot_key,archive_sha256,manifest_sha256,recipe,attempts,lease_token`).bind(token,until,now,limit).first<WorkshopExperimentJob>();
 }
 async expired(){
  return (await this.env.DB.prepare(`SELECT id,lease_token FROM workshop_experiment_jobs
   WHERE status='running' AND lease_token IS NOT NULL AND lease_until<=? ORDER BY lease_until,id LIMIT 2`)
   .bind(new Date().toISOString()).all<{id:string;lease_token:string}>()).results;
 }
 async isExpired(id:string,lease:string){
  return !!await this.env.DB.prepare(`SELECT 1 FROM workshop_experiment_jobs WHERE id=? AND status='running' AND lease_token=? AND lease_until<=?`)
   .bind(id,lease,new Date().toISOString()).first();
 }
 async finishExpired(id:string,lease:string){
  const now=new Date().toISOString();
  return this.env.DB.prepare(`UPDATE workshop_experiment_jobs AS j SET status=CASE
   WHEN NOT ${workshopCurrentScope} OR NOT ${workshopAdmissionScope} THEN 'superseded' WHEN attempts>=2 THEN 'failed' ELSE 'queued' END,
   message='Experiment lease expired; isolated capacity was released after confirmed teardown. No research conclusion.',
   updated_at=?,finished_at=CASE WHEN attempts>=2 OR NOT ${workshopCurrentScope} OR NOT ${workshopAdmissionScope} THEN ? ELSE NULL END,
   lease_token=NULL,lease_until=NULL
   WHERE id=? AND status='running' AND lease_token=? AND lease_until<=?`).bind(now,now,id,lease,now).run();
 }
 async current(id:string,lease:string){
  return !!await this.env.DB.prepare(`SELECT 1 FROM workshop_experiment_jobs j WHERE id=? AND j.status='running' AND j.lease_token=? AND j.lease_until>? AND ${workshopCurrentScope} AND ${workshopAdmissionScope}`)
   .bind(id,lease,new Date().toISOString()).first();
 }
 async finish(job:WorkshopExperimentJob,status:'completed'|'blocked'|'failed'|'superseded',message:string|null,sha:string|null=null,resultKey:string|null=null){
  const now=new Date().toISOString(),requeue=status==='failed'&&job.attempts<2;
  return this.env.DB.prepare(`UPDATE workshop_experiment_jobs AS j SET status=${status==='completed'?"CASE WHEN "+workshopCurrentScope+" THEN 'completed' ELSE 'superseded' END":"?"},updated_at=?,finished_at=?,result_sha256=?,result_key=?,message=?,lease_token=NULL,lease_until=NULL
   WHERE j.id=? AND j.status='running' AND j.lease_token=?`).bind(...(status==='completed'?[]:[requeue?'queued':status]),now,requeue?null:now,sha,resultKey,message,job.id,job.lease_token).run();
 }
 async request(projectId:string,actor:string){
  await this.env.DB.prepare(`INSERT OR IGNORE INTO workshop_experiment_requests(project_id,source_run_id,snapshot_key,requested_by,requested_at)
   SELECT p.id,p.current_run_id,p.dataset_key,?,? FROM dataset_projects p WHERE p.id=? AND ${eligibleTechnical} AND ${verifiedOrigin}
   AND NULLIF(TRIM(p.assigned_to),'') IS NULL`).bind(actor,new Date().toISOString(),projectId).run();
  return this.requestFor(projectId);
 }
 async requestFor(projectId:string){
  return this.env.DB.prepare(`SELECT req.requested_at FROM workshop_experiment_requests req JOIN dataset_projects p
   ON p.id=req.project_id AND p.current_run_id=req.source_run_id AND p.dataset_key=req.snapshot_key
   WHERE p.id=? AND ${eligibleTechnical} AND ${verifiedOrigin}`).bind(projectId).first<{requested_at:string}>();
 }
 async measuredFor(projectId:string){
  return this.env.DB.prepare(`SELECT j.id,j.project_id,j.source_run_id,j.archive_sha256,j.manifest_sha256,j.result_sha256,j.result_key,j.status
   FROM workshop_experiment_jobs j WHERE j.project_id=? AND j.status='completed' AND ${workshopCurrentScope}
   ORDER BY j.finished_at DESC,j.id DESC LIMIT 1`).bind(projectId).first<{id:string;project_id:string;source_run_id:string;archive_sha256:string;manifest_sha256:string;result_sha256:string|null;result_key:string|null;status:string}>();
 }
 async statusFor(projectId:string){
  return this.env.DB.prepare(`SELECT j.id,j.recipe,j.status,j.attempts,j.updated_at,j.message,j.result_sha256
   FROM workshop_experiment_jobs j JOIN dataset_projects p ON p.id=j.project_id AND p.current_run_id=j.source_run_id AND p.dataset_key=j.snapshot_key
   WHERE j.project_id=? ORDER BY j.created_at DESC,j.id DESC LIMIT 1`).bind(projectId).first<{id:string;recipe:string;status:string;attempts:number;updated_at:string;message:string|null;result_sha256:string|null}>();
 }
}
