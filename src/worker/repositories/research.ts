import type {Env} from '../types';
import {researchVersion,type ResearchReport} from '../../shared/research';
import {parseJSON} from '../../shared/workspace';
const eligible="p.feasibility='good' AND p.current_run_id=r.id AND r.status='completed' AND r.job_kind='analysis'";
export class ResearchRepository {
 constructor(readonly env:Env){}
 async enqueue(){
  const now=new Date().toISOString();
  await this.env.DB.prepare("UPDATE workspace_activity SET project_id=entity_id WHERE project_id IS NULL AND event_key LIKE 'research-%' AND EXISTS(SELECT 1 FROM dataset_projects p WHERE p.id=workspace_activity.entity_id)").run();
  await this.env.DB.prepare("UPDATE dataset_research SET status='failed',error='Superseded by a newer research version.',updated_at=? WHERE version<? AND status='queued'").bind(now,researchVersion).run();
  await this.env.DB.prepare(`INSERT OR IGNORE INTO dataset_research(run_id,version,project_id,created_at,updated_at) SELECT r.id,?,p.id,?,? FROM dataset_projects p JOIN feasibility_runs r ON r.id=p.current_run_id WHERE ${eligible}`).bind(researchVersion,now,now).run();
 }
 async get(project:string){
  const row=await this.env.DB.prepare(`SELECT j.* FROM dataset_research j JOIN dataset_projects p ON p.id=j.project_id JOIN feasibility_runs r ON r.id=j.run_id WHERE j.project_id=? AND j.version=? AND ${eligible}`).bind(project,researchVersion).first<any>();
  return row?{...row,report:parseJSON(row.report,null),lease_token:undefined}:null;
 }
 async retry(project:string,actor:string){
  const now=new Date().toISOString();
  await this.enqueue();
  await this.env.DB.batch([
   this.env.DB.prepare(`UPDATE dataset_research SET status='queued',attempts=0,error=NULL,retry_at=NULL,updated_at=? WHERE project_id=? AND version=? AND status='failed' AND run_id IN (SELECT r.id FROM dataset_projects p JOIN feasibility_runs r ON r.id=p.current_run_id WHERE ${eligible})`).bind(now,project,researchVersion),
   this.env.DB.prepare("INSERT OR IGNORE INTO workspace_activity(entity_id,project_id,actor,action,status,details,created_at,event_key) SELECT project_id,project_id,?,'research_requested','queued',json_object('runId',run_id),?,?||run_id||updated_at FROM dataset_research WHERE project_id=? AND version=? AND status='queued'").bind(actor,now,'research-request-',project,researchVersion)
  ]);
  return this.get(project);
 }
 async claim(){
  const now=new Date().toISOString(),token=crypto.randomUUID(),until=new Date(Date.now()+5*60000).toISOString();
  // One statement claims the oldest eligible item; token fences completion after lease recovery.
  return this.env.DB.prepare(`UPDATE dataset_research SET status='running',attempts=attempts+1,lease_token=?,lease_until=?,updated_at=? WHERE (run_id,version)=(SELECT j.run_id,j.version FROM dataset_research j JOIN dataset_projects p ON p.id=j.project_id JOIN feasibility_runs r ON r.id=j.run_id WHERE j.version=? AND ${eligible} AND ((j.status='queued' AND (j.retry_at IS NULL OR j.retry_at<=?)) OR (j.status='running' AND j.lease_until<?)) AND j.attempts<3 AND (SELECT COUNT(*) FROM dataset_research active WHERE active.status='running' AND active.lease_until>?)<2 ORDER BY j.created_at LIMIT 1) RETURNING *`).bind(token,until,now,researchVersion,now,now,now).first<any>();
 }
 async expire(){
  await this.env.DB.prepare("UPDATE dataset_research SET status='failed',error='Research worker interrupted. Retry research.',lease_token=NULL,updated_at=? WHERE status='running' AND lease_until<? AND attempts>=3").bind(new Date().toISOString(),new Date().toISOString()).run();
 }
 async finish(job:any,report:ResearchReport|null,error:string|null){
  const now=new Date().toISOString(),status=report?'completed':job.attempts<3?'queued':'failed';
  await this.env.DB.batch([
   this.env.DB.prepare('UPDATE dataset_research SET status=?,report=?,error=?,lease_until=NULL,retry_at=?,updated_at=? WHERE run_id=? AND version=? AND lease_token=? AND status=\'running\'').bind(status,report?JSON.stringify(report):null,error,new Date(Date.now()+job.attempts*60000).toISOString(),now,job.run_id,researchVersion,job.lease_token),
   this.env.DB.prepare("INSERT OR IGNORE INTO workspace_activity(entity_id,project_id,actor,action,status,details,created_at,event_key) SELECT project_id,project_id,'system','research_'||?, ?,json_object('runId',run_id,'error',error),?,? FROM dataset_research WHERE run_id=? AND version=? AND lease_token=? AND updated_at=?").bind(status,status,now,'research-'+job.lease_token,job.run_id,researchVersion,job.lease_token,now)
  ]);
 }
}
