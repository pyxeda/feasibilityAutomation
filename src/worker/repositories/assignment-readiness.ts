import type {Env} from '../types';
// Current evidence only. Timestamps are ISO UTC. A new technical run immediately fences old evidence.
const finalNewEvidence=`(e.source_workshop_job_id IS NULL OR EXISTS (
 SELECT 1 FROM workshop_experiment_jobs j JOIN workshop_experiment_plans q ON q.job_id=j.id
 WHERE j.id=e.source_workshop_job_id AND j.status='completed' AND j.project_id=p.id
 AND j.source_run_id=e.run_id AND j.snapshot_key=e.dataset_key AND j.result_sha256=e.source_workshop_result_sha256
 AND q.plan_sha256=e.source_workshop_plan_sha256 AND q.archive_sha256=j.archive_sha256 AND q.manifest_sha256=j.manifest_sha256
 AND q.source_provider=p.source_provider AND q.source_repository=p.source_repository
))`;
export const currentExperiment=`(SELECT e.evidence_json FROM workshop_experiment_evidence e
 WHERE e.project_id=p.id AND e.run_id=p.current_run_id AND e.dataset_key=p.dataset_key AND ${finalNewEvidence}
 ORDER BY e.created_at DESC,e.evidence_sha256 DESC LIMIT 1)`;
const newest=`(SELECT e.state FROM workshop_experiment_evidence e
 WHERE e.project_id=p.id AND e.run_id=p.current_run_id AND e.dataset_key=p.dataset_key AND ${finalNewEvidence}
 ORDER BY e.created_at DESC,e.evidence_sha256 DESC LIMIT 1)`;
export const eligibleTechnical=`p.archived_at IS NULL AND p.stage='completed' AND p.feasibility='good'
 AND p.dataset_key IS NOT NULL AND EXISTS(SELECT 1 FROM feasibility_runs er WHERE er.id=p.current_run_id AND er.project_id=p.id AND er.status='completed' AND er.job_kind='analysis')
 AND LOWER(COALESCE(p.name,'')) NOT LIKE '%release smoke%'
 AND NOT EXISTS(SELECT 1 FROM project_audit q WHERE q.project_id=p.id AND q.action='invalid_result_quarantined' AND json_extract(q.details,'$.runId')=p.current_run_id)`;
export const correctedOrigin=`EXISTS(SELECT 1 FROM workshop_provenance_corrections vc
 WHERE vc.project_id=p.id AND vc.run_id=p.current_run_id AND vc.dataset_key=p.dataset_key
 AND vc.source_provider=p.source_provider AND vc.source_repository=p.source_repository)`;
export const verifiedOrigin=`(${correctedOrigin} OR EXISTS(SELECT 1 FROM workshop_publication_reviews wr
 WHERE wr.project_id=p.id AND wr.run_id=p.current_run_id AND json_extract(wr.result_json,'$.provenance')='verified'))`;
export const rejectedOrigin=`(NOT ${correctedOrigin} AND EXISTS(SELECT 1 FROM workshop_publication_reviews wr
 WHERE wr.project_id=p.id AND wr.run_id=p.current_run_id AND json_extract(wr.result_json,'$.provenance')='rejected'))`;
// The read-side service validates evidence again and recomputes expiring deadlines.
export const readinessBase=`SELECT p.id,p.name,p.subject_area,p.current_run_id,p.dataset_key,
 NULLIF(TRIM(p.assigned_to),'') AS assigned_to, ${verifiedOrigin} AS verified_origin,
 ${rejectedOrigin} AS rejected_origin,${newest} AS evidence_state,${currentExperiment} AS evidence_json
 FROM dataset_projects p WHERE ${eligibleTechnical}`;
export class AssignmentReadinessRepository {
 constructor(readonly env:Env){}
 async current(projectId:string){
  return this.env.DB.prepare(readinessBase+' AND p.id=?').bind(projectId).first<ReadinessRow>();
 }
 async staffHandoffs(today:string){
  return (await this.env.DB.prepare(`SELECT c.project_code code,c.title,h.question,h.first_step firstStep,h.evidence,h.dataset_url datasetUrl,
    h.workshop_name workshop,h.workshop_cfp cfp,h.workshop_deadline deadline,fp.effective_expiry expiry
   FROM workshop_staff_handoffs h JOIN completed_feasibilities c ON c.id=h.study_id AND c.report_url=h.reviewed_report_url AND c.title=h.reviewed_title
   LEFT JOIN feasibility_publication fp ON fp.project_id=c.id
   WHERE c.outcome='successful' AND NULLIF(TRIM(c.student_name),'') IS NULL AND h.workshop_deadline>=? AND (fp.effective_expiry IS NULL OR fp.effective_expiry>=?)
   ORDER BY h.workshop_deadline,c.project_code LIMIT 20`).bind(today,today).all<{code:string;title:string;question:string;firstStep:string;evidence:string;datasetUrl:string;workshop:string;cfp:string;deadline:string;expiry:string|null}>()).results;
 }
 async unassigned(){
  const rows=await this.env.DB.prepare(readinessBase+` AND NULLIF(TRIM(p.assigned_to),'') IS NULL ORDER BY p.subject_area,p.name,p.id`).all<ReadinessRow>();
  return rows.results;
 }
}
export type ReadinessRow={
 id:string;name:string;subject_area:string;current_run_id:string;dataset_key:string;assigned_to:string|null;
 verified_origin:number;rejected_origin:number;evidence_state:'inconclusive'|'failed'|'ready'|null;evidence_json:string|null;
};
