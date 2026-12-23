import {saveProjectIdeas} from './project-ideas';
import type {Env} from '../types';
export async function claimRun(env:Env,id:string,slot:string){
 const result=await env.DB.prepare("UPDATE feasibility_runs SET trainer_slot=?,trainer_claimed_at=?,config=CASE WHEN job_kind='analysis' THEN json_set(config,'$.expandSample',json('false'),'$.timeExtensionPolicy','promising-v1') ELSE config END WHERE id=? AND status='queued' AND trainer_slot IS NULL").bind(slot,new Date().toISOString(),id).run();
 return !!result.meta.changes;
}
export async function findRun(env:Env,id:string,owner?:string){
 return env.DB.prepare(`SELECT * FROM feasibility_runs WHERE id=?${owner?' AND (owner=? OR project_id IS NOT NULL)':''}`).bind(...(owner?[id,owner]:[id])).first<Record<string,any>>();
}
export function wrapperLabels(result:unknown):string[]{
 if(!result||typeof result!=='object')return [];
 const raw=result as {categories?:unknown;inspection?:{originalCounts?:unknown}};
 const labels=Array.isArray(raw.categories)?raw.categories:Object.keys(raw.inspection?.originalCounts??{});
 const norm=(x:string)=>x.toLowerCase().replace(/[_-]+/g,' ').trim().replace(/\s+/g,' ');
 const aliases=labels.filter((x):x is string=>typeof x==='string').map(norm);
 const splitPair=aliases.some(x=>/^(train|training)$/.test(x))&&aliases.some(x=>/^(test|testing|validation|val)$/.test(x));
 return aliases.filter(x=>/^(?:resized (?:dataset|testing data(?:set)?)|(?:train(?:ing)?|test(?:ing)?|validation|val) (?:set|data|dataset|split))$/.test(x)||splitPair&&/^(train|training|test|testing|validation|val)$/.test(x));
}
export async function updateRun(env:Env,id:string,status:string,error:string|null=null,result:unknown=null){
 if(status==='completed'&&result&&typeof result==='object'){
  const row=await findRun(env,id);
  const spec=JSON.parse(row?.input_spec??'{}');
  const needed=spec?.mentorScope?.required;
  const exp=(result as {mentorExperiment?:{variants?:{id:string}[];unmeasuredVariants?:{id:string;reason:string}[]}}).mentorExperiment;
  if(Array.isArray(needed)&&needed.length&&needed.some(x=>!exp?.variants?.some(v=>v.id===x))){
   status='failed';error=exp?.unmeasuredVariants?.some(v=>v.reason==='time_budget')?'Requested mentor test timed out before all measurements were available. Partial results retained.':'Requested tests are incomplete. Available measurements are retained; the mentor round is not concluded.';
  }
 }
 const labels=status==='completed'?wrapperLabels(result):[];
 let invalid=false;
 if(labels.length){
  const pending=await findRun(env,id);
  if(pending?.job_kind==='analysis'){invalid=true;status='failed';error='Invalid class layout: a train, test or dataset wrapper was interpreted as a class. Fetch the original source with the corrected layout reader.';}
 }
 const json=result?JSON.stringify(result):null;
 if(['completed','failed'].includes(status))await env.DB.prepare('UPDATE feasibility_runs SET finished_at=COALESCE(finished_at,?) WHERE id=?').bind(new Date().toISOString(),id).run();
 await env.DB.prepare(`UPDATE feasibility_runs SET status=?,error=?,result=COALESCE(?,result),updated_at=?,input_spec=CASE WHEN ?='running' AND EXISTS (SELECT 1 FROM dataset_projects p WHERE p.id=feasibility_runs.project_id AND p.idea_proposer IS NOT NULL) AND json_extract(COALESCE(input_spec,'{}'),'$.mentorStartedAt') IS NULL THEN json_set(COALESCE(input_spec,'{}'),'$.mentorStartedAt',?) ELSE input_spec END WHERE id=?`).bind(status,error,json&&json.length>500000?JSON.stringify({artifact:(result as {kind?:string})?.kind==='fetch'?'fetch.json':'results.json',note:'Full details are in the referenced artifact (large result).'}):json,new Date().toISOString(),status,new Date().toISOString(),id).run();
 const run=await findRun(env,id);
 if(!run?.project_id||!['running','completed','failed'].includes(status))return;
 if(invalid)await env.DB.prepare("INSERT OR IGNORE INTO project_audit(id,project_id,actor,action,details,created_at) VALUES(?,?,'system','invalid_result_quarantined',?,?)").bind(id+'-invalid-class-layout',run.project_id,JSON.stringify({runId:id,reason:error,labels}),new Date().toISOString()).run();
 const project=await env.DB.prepare('SELECT quality_threshold FROM dataset_projects WHERE id=? AND current_run_id=?').bind(run.project_id,id).first<{quality_threshold:number}>();
 if(!project)return;
 const fetch=run.job_kind==='fetch',now=new Date().toISOString();
 const stage=status==='running'?(fetch?'fetching':'analyzing'):status==='failed'?'failed':fetch?'fetched':'completed';
 const accuracy=(result as {holdoutMetrics?:{accuracy?:number}}|null)?.holdoutMetrics?.accuracy;
 const quality=!fetch&&status==='completed'&&typeof accuracy==='number'&&Number.isFinite(accuracy)&&accuracy>=0&&accuracy<=1?accuracy>=(JSON.parse(run.input_spec??'{}').qualityThreshold??project.quality_threshold)?'good':'poor':'unknown';
 await env.DB.prepare(`UPDATE dataset_projects SET stage=?,feasibility=CASE WHEN ? AND json_extract(quality_override,'$.runId')=? THEN 'good' ELSE ? END,error=?,updated_at=?,fetched_at=CASE WHEN ? THEN ? ELSE fetched_at END,analyzed_at=CASE WHEN ? THEN ? ELSE analyzed_at END,dataset_key=CASE WHEN ? THEN ? ELSE dataset_key END WHERE id=? AND current_run_id=?`).bind(stage,!fetch&&status==='completed'?1:0,id,quality,error,now,fetch&&status==='completed'?1:0,now,!fetch&&status==='completed'?1:0,now,fetch&&status==='completed'?1:0,`runs/${id}/dataset.zip`,run.project_id,id).run();
 if(!fetch&&status==='completed')await saveProjectIdeas(env,id);
 if(fetch&&status==='completed'){
  const metadata=result as {zipBytes?:number;sha256?:string}|null;
  await env.DB.prepare('INSERT OR IGNORE INTO dataset_snapshots(id,project_id,run_id,dataset_key,created_at,bytes,checksum,provenance) VALUES(?,?,?,?,?,?,?,?)').bind(id,run.project_id,id,`runs/${id}/dataset.zip`,now,metadata?.zipBytes??null,metadata?.sha256??null,JSON.stringify(result??{})).run();
 }
 await env.DB.prepare('INSERT INTO project_audit(id,project_id,actor,action,details,created_at) VALUES(?,?,?,?,?,?)').bind(crypto.randomUUID(),run.project_id,'system',stage,JSON.stringify({runId:id,error,feasibility:quality}),now).run();
}
export async function logEvent(env:Env,id:string,seq:number,payload:unknown){
 const json=JSON.stringify(payload);
 await env.ARTIFACTS.put(`runs/${id}/events/${String(seq).padStart(8,'0')}.json`,json);
 await env.DB.prepare('INSERT OR IGNORE INTO feasibility_events(run_id,sequence,payload) VALUES(?,?,?)').bind(id,seq,json.length>500000?JSON.stringify({event:'large_event',note:'Full event retained in log.jsonl and R2 event storage',sequence:seq}):json).run();
}
