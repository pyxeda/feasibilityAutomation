import {createExtensionIdeas,extensionIdeasVersion} from '../services/extension-ideas';
import type {Env} from '../types';
import {createProjectIdeas,projectIdeasVersion} from '../services/project-ideas';
// INSERT SELECT and the run primary key make completion/reconciliation retry-safe.
export async function saveProjectIdeas(env:Env,runId:string){
 const p=await env.DB.prepare("SELECT p.* FROM dataset_projects p JOIN feasibility_runs r ON r.project_id=p.id WHERE r.id=? AND r.job_kind='analysis' AND r.status='completed' AND p.current_run_id=r.id AND p.feasibility='good'").bind(runId).first<{id:string;name:string;subject_area:string}>();
 if(!p)return;
 const now=new Date().toISOString();
 await env.DB.batch([
  env.DB.prepare("INSERT OR IGNORE INTO dataset_project_ideas(run_id,project_id,generator_version,ideas,created_at) SELECT r.id,p.id,?,?,? FROM feasibility_runs r JOIN dataset_projects p ON p.id=r.project_id WHERE r.id=? AND r.status='completed' AND r.job_kind='analysis' AND p.current_run_id=r.id AND p.feasibility='good'").bind(projectIdeasVersion,JSON.stringify(createProjectIdeas(p)),now,runId),
  env.DB.prepare("INSERT OR IGNORE INTO workspace_activity(entity_id,actor,action,status,details,created_at,event_key) SELECT project_id,'system','project_ideas_created','completed',?,created_at,? FROM dataset_project_ideas WHERE run_id=?").bind(JSON.stringify({runId,generatorVersion:projectIdeasVersion}), 'ideas-'+runId,runId),
  env.DB.prepare("INSERT OR IGNORE INTO dataset_extension_ideas(run_id,generator_version,project_id,ideas,created_at) SELECT r.id,?,p.id,?,? FROM feasibility_runs r JOIN dataset_projects p ON p.id=r.project_id WHERE r.id=? AND r.status='completed' AND r.job_kind='analysis' AND p.current_run_id=r.id AND p.feasibility='good'").bind(extensionIdeasVersion,JSON.stringify(createExtensionIdeas(p)),now,runId),
  env.DB.prepare("INSERT OR IGNORE INTO workspace_activity(entity_id,project_id,actor,action,status,details,created_at,event_key) SELECT project_id,project_id,'system','extension_ideas_created','completed',?,created_at,? FROM dataset_extension_ideas WHERE run_id=? AND generator_version=?").bind(JSON.stringify({runId,generatorVersion:extensionIdeasVersion}),'extension-ideas-'+extensionIdeasVersion+'-'+runId,runId,extensionIdeasVersion)
 ]);
}
export async function backfillProjectIdeas(env:Env){
 const rows=await env.DB.prepare("SELECT p.current_run_id AS id FROM dataset_projects p JOIN feasibility_runs r ON r.id=p.current_run_id WHERE p.feasibility='good' AND r.status='completed' AND r.job_kind='analysis' AND (NOT EXISTS(SELECT 1 FROM dataset_project_ideas i WHERE i.run_id=r.id) OR NOT EXISTS(SELECT 1 FROM dataset_extension_ideas e WHERE e.run_id=r.id AND e.generator_version=?)) ORDER BY p.id LIMIT 25").bind(extensionIdeasVersion).all<{id:string}>();
 for(const row of rows.results)await saveProjectIdeas(env,row.id);
}
