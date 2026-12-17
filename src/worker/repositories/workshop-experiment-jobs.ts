import type {Env} from '../types';
import {eligibleTechnical,verifiedOrigin} from './assignment-readiness';
export type WorkshopExperimentJob={id:string;project_id:string;source_run_id:string;snapshot_key:string;archive_sha256:string;manifest_sha256:string;recipe:string;attempts:number;lease_token:string};
const current=`EXISTS (SELECT 1 FROM dataset_projects p WHERE p.id=j.project_id AND p.current_run_id=j.source_run_id AND p.dataset_key=j.snapshot_key AND ${eligibleTechnical} AND ${verifiedOrigin})`;
export class WorkshopJobs {
 constructor(private env:Env){}
 async claim(){
  const now=new Date().toISOString(),until=new Date(Date.now()+10*60000).toISOString(),token=crypto.randomUUID();
  await this.env.DB.prepare(`UPDATE workshop_experiment_jobs AS j SET status='superseded',message='Technical run or verified source changed.',updated_at=?,finished_at=?,lease_token=NULL,lease_until=NULL
   WHERE status='queued' AND NOT ${current}`).bind(now,now).run();
  await this.env.DB.prepare(`UPDATE workshop_experiment_jobs SET status='failed',message='Research execution timed out after two attempts; no scientific verdict.',updated_at=?,finished_at=?,lease_token=NULL,lease_until=NULL
   WHERE status='running' AND lease_until<? AND attempts>=2`).bind(now,now,now).run();
  return this.env.DB.prepare(`UPDATE workshop_experiment_jobs SET status='running',attempts=attempts+1,lease_token=?,lease_until=?,updated_at=? WHERE id=(
   SELECT j.id FROM workshop_experiment_jobs j WHERE (j.status='queued' OR (j.status='running' AND j.lease_until<?))
   AND attempts<2 AND ${current}
   AND NOT EXISTS(SELECT 1 FROM workshop_experiment_jobs active WHERE active.status='running' AND active.lease_until>=?)
   ORDER BY created_at,id LIMIT 1
  ) RETURNING id,project_id,source_run_id,snapshot_key,archive_sha256,manifest_sha256,recipe,attempts,lease_token`).bind(token,until,now,now,now).first<WorkshopExperimentJob>();
 }
 async current(id:string,lease:string){
  return !!await this.env.DB.prepare(`SELECT 1 FROM workshop_experiment_jobs j WHERE id=? AND j.status='running' AND j.lease_token=? AND ${current}`).bind(id,lease).first();
 }
 async finish(job:WorkshopExperimentJob,status:'completed'|'blocked'|'failed'|'superseded',message:string|null,sha:string|null=null,resultKey:string|null=null){
  const now=new Date().toISOString(),requeue=status==='failed'&&job.attempts<2;
  return this.env.DB.prepare(`UPDATE workshop_experiment_jobs AS j SET status=${status==='completed'?"CASE WHEN "+current+" THEN 'completed' ELSE 'superseded' END":"?"},updated_at=?,finished_at=?,result_sha256=?,result_key=?,message=?,lease_token=NULL,lease_until=NULL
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
   FROM workshop_experiment_jobs j WHERE j.project_id=? AND j.status='completed' AND ${current}
   ORDER BY j.finished_at DESC,j.id DESC LIMIT 1`).bind(projectId).first<{id:string;project_id:string;source_run_id:string;archive_sha256:string;manifest_sha256:string;result_sha256:string|null;result_key:string|null;status:string}>();
 }
 async statusFor(projectId:string){
  return this.env.DB.prepare(`SELECT j.id,j.recipe,j.status,j.attempts,j.updated_at,j.message,j.result_sha256
   FROM workshop_experiment_jobs j JOIN dataset_projects p ON p.id=j.project_id AND p.current_run_id=j.source_run_id AND p.dataset_key=j.snapshot_key
   WHERE j.project_id=? ORDER BY j.created_at DESC,j.id DESC LIMIT 1`).bind(projectId).first<{id:string;recipe:string;status:string;attempts:number;updated_at:string;message:string|null;result_sha256:string|null}>();
 }
}
