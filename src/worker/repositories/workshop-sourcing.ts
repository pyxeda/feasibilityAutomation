import type {Env} from '../types';
import {workshopAdmissionScope,workshopCurrentScope} from './workshop-experiment-jobs';

type Candidate={key:string;interestId:string;title:string;sourceUrl:string;referenceUrl:string;license:string;grouping:string;researchQuestion:string;modality:string;phase:string;note:string;queueState:string};
type Category={id:string;name:string;prospects:number;preflight:number;inputsVerified:number;admitted:number;running:number;recoveryPending:number;measured:number;hostedMeasured:number;blocked:number};
// Candidate phases are preparation notes. A claimed or admitted job must come
// from the exact current linked project and immutable curator-plan path.
const states=`WITH sourcing AS (
 SELECT c.*,
 (SELECT CASE
   WHEN j.status='queued' THEN 'admitted'
   WHEN j.status='running' THEN CASE WHEN j.lease_until>? THEN 'running' ELSE 'recovery_pending' END
   WHEN j.status='completed' THEN CASE WHEN length(j.result_sha256)=64 AND j.result_key GLOB 'workshop/jobs/'||j.id||'/*/results.json' THEN 'hosted_measured' ELSE 'receipt_missing' END
   ELSE 'stopped' END
   FROM workshop_experiment_jobs j
   JOIN dataset_projects p ON p.id=j.project_id
   WHERE j.project_id=c.project_id AND ${workshopCurrentScope} AND ${workshopAdmissionScope}
   ORDER BY CASE WHEN j.status IN ('queued','running') THEN 0 ELSE 1 END,j.updated_at DESC,j.id DESC LIMIT 1
 ) AS queue_state
 FROM workshop_sourcing_candidates c
)`;
export class WorkshopSourcing {
 constructor(readonly env:Env){}
 async categories(){
  return (await this.env.DB.prepare(`${states}
   SELECT w.id,w.name,COUNT(c.canonical_key) prospects,
   COALESCE(SUM(c.phase='dataset_preflight'),0) preflight,
   COALESCE(SUM(c.phase='ready_to_queue' AND c.queue_state IS NULL),0) inputsVerified,
   COALESCE(SUM(c.queue_state='admitted'),0) admitted,
   COALESCE(SUM(c.queue_state='running'),0) running,
   COALESCE(SUM(c.queue_state='recovery_pending'),0) recoveryPending,
   COALESCE(SUM(c.phase='measured' OR c.queue_state='hosted_measured'),0) measured,
   COALESCE(SUM(c.queue_state='hosted_measured'),0) hostedMeasured,
   COALESCE(SUM(CASE WHEN c.queue_state IS NOT NULL THEN c.queue_state IN ('stopped','receipt_missing')
                     ELSE c.phase IN ('source_check','needs_adapter','blocked') END),0) blocked
   FROM workspace_settings w LEFT JOIN sourcing c ON c.interest_id=w.id
   WHERE w.kind='interest' GROUP BY w.id,w.name ORDER BY LOWER(w.name)`).bind(new Date().toISOString()).all<Category>()).results;
 }
 async candidates(interestId:string){
  return (await this.env.DB.prepare(`${states}
   SELECT canonical_key key,interest_id interestId,title,source_url sourceUrl,reference_url referenceUrl,
   license,grouping,research_question researchQuestion,modality,phase,note,COALESCE(queue_state,'not_admitted') queueState
   FROM sourcing WHERE interest_id=? ORDER BY phase,title,canonical_key LIMIT 25`).bind(new Date().toISOString(),interestId).all<Candidate>()).results;
 }
}
