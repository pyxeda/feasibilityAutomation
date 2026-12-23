import {retryTiming,RETRY_WINDOW_MS} from '../../shared/run-retry';
import {fetchLimits} from '../../shared/projects';
import {WorkspaceRepository} from '../repositories/workspace';
import type {Env} from '../types';

export async function requeueRecoverableRuns(env:Env,mentorOnly:boolean,now=Date.now()){
 const repo=new WorkspaceRepository(env),cutoff=new Date(now-RETRY_WINDOW_MS).toISOString();
 const projectGuard=`p.stage='failed' AND p.archived_at IS NULL AND p.assigned_to IS NULL AND p.mentor_accepted_run_id IS NULL
 AND NOT EXISTS(SELECT 1 FROM publication_catalog_decisions d WHERE d.project_id=p.id)`;
 const scope=mentorOnly?"p.idea_proposer IS NOT NULL AND r.execution_mode='dedicated'":"p.idea_proposer IS NULL";
 const eligible=`p.current_run_id=r.id AND r.project_id=p.id AND r.status='failed' AND r.job_kind IN ('fetch','analysis','mentor_tabular')
 AND ${scope} AND ${projectGuard}`;
 const candidates=await repo.all(`SELECT r.* FROM feasibility_runs r JOIN dataset_projects p ON p.current_run_id=r.id
 WHERE ${eligible} AND r.finished_at>=? ORDER BY r.finished_at DESC,r.id`,cutoff);
 let count=0;
 for(const old of candidates){
  if(count>=3)break;
  const retry=retryTiming(old,now,mentorOnly);
  if(!retry||retry.readyAt>now)continue;
  const id='auto-retry-'+retry.attempt+'-'+String(old.id).replace(/^auto-retry-[12]-/,'');
  const at=new Date(now).toISOString(),stage=old.job_kind==='fetch'?'fetch_queued':'analysis_queued';
  let input=old.input_spec;
  if(input){
   const spec=JSON.parse(String(input));delete spec.mentorStartedAt;input=JSON.stringify(spec);
  }
  let recoveryLimits:ReturnType<typeof fetchLimits.parse>|undefined;
  if(retry.repair==='smaller-snapshot'){
   const spec=JSON.parse(String(old.input_spec)),limits=fetchLimits.parse(spec.limits);
   const maxImages=Math.max(20,Math.floor(limits.maxImages*(retry.attempt===1?.60:.70)));
   if(maxImages>=limits.maxImages)continue;
   recoveryLimits={...limits,maxImages};
   input=JSON.stringify({...spec,limits:recoveryLimits});
  }
  const result=await env.DB.batch([
   repo.statement(`INSERT OR IGNORE INTO feasibility_runs(id,owner,name,status,config,created_at,updated_at,project_id,job_kind,input_spec,auto_analyze,parent_run_id,execution_mode)
    SELECT ?,r.owner,r.name,'queued',r.config,?,?,p.id,r.job_kind,?,r.auto_analyze,r.id,r.execution_mode
    FROM dataset_projects p JOIN feasibility_runs r ON p.current_run_id=r.id WHERE p.id=? AND r.id=? AND r.error=? AND ${eligible}`,
    id,at,at,input,old.project_id,old.id,old.error),
   repo.statement(`UPDATE dataset_projects SET stage=?,feasibility='unknown',quality_override=NULL,error=NULL,current_run_id=?,updated_at=?
    WHERE id=? AND current_run_id=? AND stage='failed' AND EXISTS(SELECT 1 FROM feasibility_runs WHERE id=? AND parent_run_id=? AND created_at=?)`,
    stage,id,at,old.project_id,old.id,id,old.id,at),
   repo.statement(`INSERT OR IGNORE INTO project_audit(id,project_id,actor,action,details,created_at)
    SELECT ?,id,'system','automatic_retry_queued',?,? FROM dataset_projects WHERE id=? AND current_run_id=?`,
    id+'-queued',JSON.stringify({runId:id,previousRunId:old.id,attempt:retry.attempt,error:old.error,recovery:retry.repair,adaptedMaxImages:recoveryLimits?.maxImages}),at,old.project_id,id)
  ]);
  if(result[1]?.meta.changes)count++;
 }
 return count;
}
