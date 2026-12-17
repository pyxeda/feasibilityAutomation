import type {Env} from '../types';

type Candidate={key:string;interestId:string;title:string;sourceUrl:string;referenceUrl:string;license:string;grouping:string;researchQuestion:string;modality:string;phase:string;note:string};
export class WorkshopSourcing {
 constructor(readonly env:Env){}
 async categories(){
  return (await this.env.DB.prepare(`SELECT w.id,w.name,COUNT(c.canonical_key) prospects,
   COALESCE(SUM(c.phase='dataset_preflight'),0) preflight,COALESCE(SUM(c.phase='ready_to_queue'),0) admitted,
   COALESCE(SUM(c.phase='running'),0) running,COALESCE(SUM(c.phase='measured'),0) measured,
   COALESCE(SUM(c.phase IN ('source_check','needs_adapter','blocked')),0) blocked
   FROM workspace_settings w LEFT JOIN workshop_sourcing_candidates c ON c.interest_id=w.id
   WHERE w.kind='interest' GROUP BY w.id,w.name ORDER BY LOWER(w.name)`).all<{id:string;name:string;prospects:number;preflight:number;admitted:number;running:number;measured:number;blocked:number}>()).results;
 }
 async candidates(interestId:string){
  return (await this.env.DB.prepare(`SELECT canonical_key key,interest_id interestId,title,source_url sourceUrl,reference_url referenceUrl,
   license,grouping,research_question researchQuestion,modality,phase,note
   FROM workshop_sourcing_candidates WHERE interest_id=? ORDER BY phase,title,canonical_key LIMIT 25`).bind(interestId).all<Candidate>()).results;
 }
}
