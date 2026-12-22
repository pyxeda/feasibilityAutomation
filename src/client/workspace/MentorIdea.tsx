import {retryAttempt,retryTiming,RETRY_LIMIT} from '../../shared/run-retry';
import {useRef,useState} from 'react';
import {mentorResult} from '../../shared/mentor-ideas';
import {date,request,title,useData,read,type RecordData} from './api';
import {Notice} from './common';

export function MentorIdea({project,currentRun,history,onChange}:{project:RecordData;currentRun?:RecordData;history:RecordData[];onChange:()=>void}){
 const {data:me}=useData('/me',0,false);
 const [comment,setComment]=useState(''),[show,setShow]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const key=useRef<{body:string;id:string}|null>(null);
 const verdict=mentorResult(project),final=!!project.mentor_accepted_run_id||!!project.catalog_decision;
 const plan=read(currentRun?.config).mentorExperiments;
 const measured=read(currentRun?.result).mentorExperiment;
 const labels:Record<string,string>={'compact-image':'Compact RGB model','grayscale-image':'Grayscale model','low-resolution-image':'Lower-resolution RGB model'};
 const retry=!final&&!project.archived_at&&!project.assigned_to?retryTiming(currentRun??{}):null,attempt=retryAttempt(currentRun?.id);
 const canReview=!retry&&!!verdict&&!final&&!project.archived_at&&me?.email===project.created_by;
 async function send(action:'accept'|'revisit'){
  const body={runId:project.current_run_id,action,...(action==='revisit'?{comment:comment.trim()}:{})};
  const fingerprint=JSON.stringify(body);
  if(key.current?.body!==fingerprint)key.current={body:fingerprint,id:crypto.randomUUID()};
  setBusy(true);setError('');
  try{await request('/datasets/'+encodeURIComponent(project.id)+'/mentor-feedback','POST',body,undefined,key.current.id);setShow(false);setComment('');onChange();}
  catch(e){setError(e instanceof Error?e.message:'Could not save your feedback.');}
  finally{setBusy(false);}
 }
 return <section className="panel" aria-label="Mentor idea">
  <h2>Mentor idea</h2>
  <p>Suggested by <strong>{project.idea_proposer}</strong> · <strong>{retry?'Automatic retry pending':verdict?(final?'Final: ':'Provisional: ')+title(verdict):'In progress'}</strong></p>
  <p style={{whiteSpace:'pre-wrap'}}>{project.mentor_idea}</p>
  {Array.isArray(plan)&&plan.length>0&&<p><strong>Experiment:</strong> {plan.map(x=>labels[x]??x).join(', ')} versus the standard ResNet-18 baseline on the same images.</p>}
  {measured&&Array.isArray(measured.variants)&&<div className="table-wrap"><table><thead><tr><th>Model</th><th>Holdout accuracy</th><th>Median CPU time per image</th><th>Saved model</th></tr></thead><tbody>
  {[{...measured.baseline,id:'Baseline'},...measured.variants].map((v:RecordData)=><tr key={v.id}><th>{labels[v.id]??v.id}</th><td>{(v.accuracy*100).toFixed(1)}%</td><td>{v.timing.medianMs.toFixed(2)} ms</td><td>{(v.modelBytes/1024).toFixed(1)} KiB</td></tr>)}</tbody></table><p className="muted">{measured.measurement} {measured.splitCaveat}</p></div>}
  {project.mentor_measured_reason&&<p>{project.mentor_measured_reason}</p>}
  {retry&&<p>The Automator will retry without your input (attempt {retry.attempt} of {RETRY_LIMIT}).</p>}
  {!retry&&attempt>0&&<p className="muted">Automatic retry {attempt} of {RETRY_LIMIT}{currentRun?.status==='failed'?' ended without a result.':'.'}</p>}
  {verdict&&!final&&!retry&&<p className="muted">Add feedback to run a supported experiment, or accept this verdict. A proposal is not a measured result.</p>}
  {history.length>0&&<details><summary>Revision history ({history.length})</summary>{history.map(round=><div key={round.run_id}><p><strong>{date(round.created_at)}</strong></p><p style={{whiteSpace:'pre-wrap'}}>{round.comment}</p></div>)}</details>}
  <Notice error={error}/>
  {canReview&&<div className="workspace-actions">
   {!show&&<button type="button" className="primary" disabled={busy} onClick={()=>setShow(true)}>Add feedback and revisit</button>}
   <button type="button" className="secondary" disabled={busy} onClick={()=>void send('accept')}>Accept {title(verdict!)} verdict</button>
  </div>}
  {canReview&&show&&<form onSubmit={e=>{e.preventDefault();void send('revisit');}}>
   <label className="field"><span>What should the next round test?</span><textarea value={comment} maxLength={3000} minLength={10} rows={4} placeholder="For example: compare a lower-compute model" required onChange={e=>setComment(e.target.value)}/></label>
   <div className="workspace-actions"><button className="primary" disabled={busy||comment.trim().length<10}>{busy?'Saving…':'Run another round'}</button><button type="button" className="quiet" disabled={busy} onClick={()=>setShow(false)}>Cancel</button></div>
  </form>}
 </section>;
}
