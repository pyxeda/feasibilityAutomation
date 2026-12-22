import {useRef,useState} from 'react';
import {mentorResult} from '../../shared/mentor-ideas';
import {date,request,title,useData,type RecordData} from './api';
import {Notice} from './common';

export function MentorIdea({project,history,onChange}:{project:RecordData;history:RecordData[];onChange:()=>void}){
 const {data:me}=useData('/me',0,false);
 const [comment,setComment]=useState(''),[show,setShow]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const key=useRef<{body:string;id:string}|null>(null);
 const verdict=mentorResult(project),final=!!project.mentor_accepted_run_id||!!project.catalog_decision;
 const canReview=!!verdict&&!final&&!project.archived_at&&me?.email===project.created_by;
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
  <p>Suggested by <strong>{project.idea_proposer}</strong> · <strong>{verdict?(final?'Final: ':'Provisional: ')+title(verdict):'In progress'}</strong></p>
  <p style={{whiteSpace:'pre-wrap'}}>{project.mentor_idea}</p>
  {project.mentor_measured_reason&&<p>{project.mentor_measured_reason}</p>}
  {verdict&&!final&&<p className="muted">Accept this verdict to classify the project, or add feedback and request another round. Proposed experiments are separate from measured results.</p>}
  {history.length>0&&<details><summary>Revision history ({history.length})</summary>{history.map(round=><div key={round.run_id}><p><strong>{date(round.created_at)}</strong></p><p style={{whiteSpace:'pre-wrap'}}>{round.comment}</p></div>)}</details>}
  <Notice error={error}/>
  {canReview&&<div className="workspace-actions">
   {!show&&<button type="button" className="primary" disabled={busy} onClick={()=>setShow(true)}>Add feedback and revisit</button>}
   <button type="button" className="secondary" disabled={busy} onClick={()=>void send('accept')}>Accept {title(verdict!)} verdict</button>
  </div>}
  {canReview&&show&&<form onSubmit={e=>{e.preventDefault();void send('revisit');}}>
   <label className="field"><span>What should the next round check?</span><textarea value={comment} maxLength={3000} minLength={10} rows={4} required onChange={e=>setComment(e.target.value)}/></label>
   <div className="workspace-actions"><button className="primary" disabled={busy||comment.trim().length<10}>{busy?'Saving…':'Run another round'}</button><button type="button" className="quiet" disabled={busy} onClick={()=>setShow(false)}>Cancel</button></div>
  </form>}
 </section>;
}
