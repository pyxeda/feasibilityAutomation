import {FeasibilityPlanning} from './FeasibilityPlanning';
import {useEffect,useState,type FormEvent} from 'react';
import {modalities,outcomes,type FeasibilityOutcome,type CompletedFeasibility,type FeasibilityNotice} from '../../shared/feasibility-library';
const outcomeOptions=Object.entries(outcomes).map(([value,label])=><option key={value} value={value}>{label}</option>);
const root='/api/completed-feasibilities';
async function request<T>(suffix='',init?:RequestInit):Promise<T>{
 const response=await fetch(root+suffix,init);
 if(!response.ok){const body=await response.json<{error?:string}>().catch(()=>null);throw new Error(body?.error??'Could not load the library. Please retry.');}
 return response.json();
}
const json=(method:string,data?:unknown):RequestInit=>({method,...(data===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})});
const message=(e:unknown)=>e instanceof Error?e.message:'Please retry.';
const recipients=(value:string)=>value.split(/[\s,;]+/).filter(Boolean);
const tie=(value:FormDataEntryValue|null)=>value===null||value===''?null:Number(value);
function StudyDetailsFields({study}:{study?:CompletedFeasibility}){
 return <div className="toolbar">
   <label>Feasibility performed by<input name="performedBy" defaultValue={study?.performed_by??''} maxLength={120} placeholder="Name of the person who did the study"/></label>
   <label>TIE estimate (months)<input name="tieMonths" type="number" defaultValue={study?.tie_months??''} min="0.1" max="120" step="any" placeholder="e.g., 6"/></label>
 </div>;
}
const projectCode=()=> 'FEAS-'+crypto.randomUUID().split('-').slice(0,2).join('-').toUpperCase();
export function CompletedFeasibilities(){
 const [items,setItems]=useState<CompletedFeasibility[]>([]),[notices,setNotices]=useState<FeasibilityNotice[]>([]);
 const [q,setQ]=useState(''),[domain,setDomain]=useState(''),[modality,setModality]=useState(''),[status,setStatus]=useState(''),[outcomeFilter,setOutcomeFilter]=useState(''),[page,setPage]=useState(1),[hasNext,setHasNext]=useState(false);
 const [revision,setRevision]=useState(0),[loading,setLoading]=useState(true),[error,setError]=useState(''),[inboxError,setInboxError]=useState(''),[feedback,setFeedback]=useState('');
 const [creating,setCreating]=useState(false),[code,setCode]=useState(projectCode),[busy,setBusy]=useState(false);
 const [editingOutcome,setEditingOutcome]=useState<CompletedFeasibility|null>(null);
 const [details,setDetails]=useState<CompletedFeasibility|null>(null);
 const [planning,setPlanning]=useState<CompletedFeasibility|null>(null);
 const [selected,setSelected]=useState<CompletedFeasibility|null>(null);
 useEffect(()=>{
  const controller=new AbortController();setLoading(true);setError('');
  const sp=new URLSearchParams({q,domain,page:String(page)});if(modality)sp.set('modality',modality);if(status)sp.set('status',status);if(outcomeFilter)sp.set('outcome',outcomeFilter);
  const timer=setTimeout(()=>void request<{items:CompletedFeasibility[];hasNext:boolean}>('?'+sp,{signal:controller.signal})
   .then(data=>{if(!controller.signal.aborted){setItems(data.items);setHasNext(data.hasNext);}})
   .catch(e=>{if(!controller.signal.aborted){setItems([]);setHasNext(false);setError(message(e));}})
   .finally(()=>{if(!controller.signal.aborted)setLoading(false);}),170);
  return()=>{clearTimeout(timer);controller.abort();};
 },[q,domain,modality,status,outcomeFilter,page,revision]);
 useEffect(()=>{
  const controller=new AbortController();
  const refresh=()=>void request<{items:FeasibilityNotice[]}>('/notices',{signal:controller.signal})
   .then(data=>{if(!controller.signal.aborted){setNotices(data.items);setInboxError('');}})
   .catch(()=>{if(!controller.signal.aborted)setInboxError('Could not load notifications.');});
  refresh();const timer=setInterval(refresh,30000);return()=>{controller.abort();clearInterval(timer);};
 },[revision]);
 const resetFilters=()=>{setQ('');setDomain('');setModality('');setStatus('');setOutcomeFilter('');setPage(1);};
 const unread=notices.filter(n=>n.read_at===null).length;
 async function add(event:FormEvent<HTMLFormElement>){
  event.preventDefault();const values=new FormData(event.currentTarget);const val=(key:string)=>String(values.get(key)??'');
  setBusy(true);setError('');setFeedback('');
  try{
   const result=await request<{id:string;projectCode:string;notified:number;emailQueued:number}>('',json('POST',{
    projectCode:val('code'),title:val('title'),modality:val('modality'),domain:val('domain'),reportUrl:val('report'),
    datasetUrl:val('dataset'),outcome:val('outcome'),summary:val('summary'),performedBy:val('performedBy'),tieMonths:tie(values.get('tieMonths')),
    notify:recipients(val('notify')),emailNotify:recipients(val('emailNotify')),
   }));
   setCreating(false);setCode(projectCode());resetFilters();setQ(result.projectCode);
   setFeedback([result.projectCode+' added.',result.notified?result.notified+' in-app notification(s) created.':'',
    result.emailQueued?result.emailQueued+' email notification(s) queued. Check email status on the study.':''].filter(Boolean).join(' '));
   setRevision(x=>x+1);
  }catch(e){setError(message(e));}finally{setBusy(false);}
 }
 async function saveDetails(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(!details)return;
  const form=new FormData(event.currentTarget);
  setBusy(true);setError('');setFeedback('');
  try{
   await request('/'+details.id+'/details',json('PATCH',{revision:details.revision,performedBy:String(form.get('performedBy')??''),tieMonths:tie(form.get('tieMonths'))}));
   setFeedback(details.project_code+' details saved.');setDetails(null);setRevision(x=>x+1);
  }catch(e){setError(message(e));}finally{setBusy(false);}
 }
 async function assign(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(!selected)return;
  const studentName=selected.student_name?null:String(new FormData(event.currentTarget).get('student')??'').trim();
  setBusy(true);setError('');setFeedback('');
  try{
   await request('/'+selected.id+'/assignment',json('PATCH',{studentName,revision:selected.revision}));
   setFeedback(studentName?'Assigned '+selected.project_code+'.':selected.project_code+(selected.outcome==='unsuccessful'?' was released and remains available for reference.':' is available again.'));
   setSelected(null);setRevision(x=>x+1);
  }catch(e){setError(message(e));}finally{setBusy(false);}
 }
 async function saveOutcome(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(!editingOutcome)return;
  const outcome=new FormData(event.currentTarget).get('outcome') as FeasibilityOutcome;
  if(outcome===editingOutcome.outcome){setEditingOutcome(null);return;}
  setBusy(true);setError('');setFeedback('');
  try{
   await request('/'+editingOutcome.id+'/outcome',json('PATCH',{outcome,revision:editingOutcome.revision}));
   setFeedback(editingOutcome.project_code+' marked '+outcomes[outcome]+'.');
   setEditingOutcome(null);setPage(1);setRevision(x=>x+1);
  }catch(e){setError(message(e));}finally{setBusy(false);}
 }
 async function openNotice(n:FeasibilityNotice){
  setInboxError('');resetFilters();setQ(n.project_code);setEditingOutcome(null);setSelected(null);setDetails(null);
  if(n.read_at===null)try{
   await request('/notices/'+n.project_id+'/read',json('POST'));
   setNotices(older=>older.map(x=>x.project_id===n.project_id?{...x,read_at:new Date().toISOString()}:x));
  }catch(e){setInboxError(message(e));}
 }
 return <>
  <header className="page-header"><div><h1>Completed Feasibilities</h1><p>Find finished studies and assign available projects to students.</p></div>
   <button className="primary" disabled={busy} onClick={()=>{setCreating(!creating);setPlanning(null);setSelected(null);setEditingOutcome(null);setDetails(null);setError('');}}>{creating?'Close form':'Add completed study'}</button></header>
  {feedback&&<p className="notice" role="status">{feedback}</p>}
  {error&&<p className="notice error" role="alert">{error} <button type="button" className="quiet" disabled={busy} onClick={()=>{setError('');setSelected(null);setEditingOutcome(null);setDetails(null);setRevision(x=>x+1);}}>Refresh list</button></p>}
  {creating&&<form className="panel" onSubmit={add} aria-label="Add completed study">
   <h2>Add a completed study</h2><p className="muted">Save links to the completed feasibility report and dataset, including studies that did not pan out. This does not start training or change file sharing.</p>
   <div className="toolbar">
    <label>Project ID<input name="code" value={code} onChange={e=>setCode(e.target.value)} required maxLength={64}/></label>
    <label>Project title<input name="title" required maxLength={160}/></label>
    <label>Domain<input name="domain" required maxLength={80} placeholder="e.g., Edge AI"/></label>
    <label>Modality<select name="modality" defaultValue="" required><option value="" disabled>Choose a modality</option>{modalities.map(m=><option key={m}>{m}</option>)}</select></label>
   </div>
   <label>Outcome<select name="outcome" aria-label="Outcome" defaultValue="not_assessed">{outcomeOptions}</select></label>
   <StudyDetailsFields/>
   <label>Feasibility report (Google Doc)<input name="report" type="url" required maxLength={1500}/></label>
   <label>Dataset link<input name="dataset" type="url" required maxLength={1500}/></label>
   <label>Summary (optional)<textarea name="summary" maxLength={1600}/></label>
   <fieldset><legend>Notifications (optional)</legend>
    <label>In-app staff notifications<input name="notify" placeholder="Staff emails, separated by commas" maxLength={3100}/></label>
    <p className="muted">In-app recipients must have signed in before.</p>
    <label>Email staff or a group alias<input name="emailNotify" placeholder="Staff or group addresses, separated by commas" maxLength={3100}/></label>
    <p className="muted">Email recipients do not need a Feasibility account to receive the notice. Use a Pyxeda, Schovia, or AIClub address. The group must accept mail from feasibility@schovia.work. Email contains only a link to the library and does not grant access.</p>
   </fieldset>
   <button className="primary" disabled={busy}>{busy?'Saving…':'Save completed study'}</button>
  </form>}
  <details className="panel"><summary>My notifications{unread?' ('+unread+' unread)':''}</summary>
   {inboxError&&<p className="notice error" role="alert">{inboxError}</p>}
   {notices.length===0?<p className="muted">No notifications yet.</p>:<ul>{notices.map(n=><li key={n.project_id}><button className="quiet" onClick={()=>void openNotice(n)}>{!n.read_at?'New: ':''}{n.title} · {n.project_code}</button></li>)}</ul>}
  </details>
  <section className="panel" aria-label="Filter completed studies"><div className="toolbar">
   <label>Search projects<input type="search" maxLength={120} value={q} onChange={e=>{setQ(e.target.value);setPage(1);}} placeholder="Title, project ID or summary"/></label>
   <label>Modality<select value={modality} onChange={e=>{setModality(e.target.value);setPage(1);}}><option value="">All modalities</option>{modalities.map(m=><option key={m}>{m}</option>)}</select></label>
   <label>Domain<input value={domain} maxLength={80} onChange={e=>{setDomain(e.target.value);setPage(1);}} placeholder="All domains"/></label>
   <label>Status<select aria-label="Assignment status" value={status} onChange={e=>{setStatus(e.target.value);setPage(1);}}><option value="">All statuses</option><option value="available">Ready to assign</option><option value="assigned">Assigned</option></select></label>
   <label>Outcome<select aria-label="Filter by outcome" value={outcomeFilter} onChange={e=>{setOutcomeFilter(e.target.value);setPage(1);}}><option value="">All outcomes</option>{outcomeOptions}</select></label>
   <button type="button" className="quiet" onClick={resetFilters}>Clear filters</button>
  </div></section>
  {details&&<form className="panel" onSubmit={saveDetails} aria-label="Edit study details" key={details.id}>
   <h2>Edit study details</h2><p>{details.title} · {details.project_code}</p>
   <StudyDetailsFields study={details}/>
   <p className="muted">TIE is the estimated window for novelty. The dated novelty review and conference planning stay under Plan TIE &amp; conferences.</p>
   <div className="toolbar"><button className="primary" disabled={busy}>{busy?'Saving…':'Save study details'}</button><button type="button" className="quiet" disabled={busy} onClick={()=>setDetails(null)}>Cancel</button></div>
  </form>}
  {editingOutcome&&<form className="panel" onSubmit={saveOutcome} aria-label="Edit outcome" key={editingOutcome.id}>
   <h2>Edit outcome</h2><p>{editingOutcome.title} · {editingOutcome.project_code}</p>
   <label>Outcome<select name="outcome" aria-label="Outcome" defaultValue={editingOutcome.outcome} disabled={busy}>{outcomeOptions}</select></label>
   <p className="muted">Unsuccessful studies stay searchable for reference and cannot be newly assigned. This does not release existing assignments.</p>
   <div className="toolbar"><button className="primary" disabled={busy}>{busy?'Saving…':'Save outcome'}</button><button type="button" className="quiet" disabled={busy} onClick={()=>setEditingOutcome(null)}>Cancel</button></div>
  </form>}
  {selected&&<form className="panel" onSubmit={assign} aria-label="Student assignment">
   <h2>{selected.student_name?'Release assignment':'Assign to a student'}</h2>
   <p>{selected.title} · {selected.project_code}</p>
   {selected.student_name?<p>Release the assignment for <strong>{selected.student_name}</strong>{selected.outcome==='unsuccessful'?'?':' and make this study available again?'}</p>:<label>Student name<input name="student" required maxLength={120}/></label>}
   <p className="muted">This records the assignment in Feasibility only. It does not contact the student or give them file access.</p>
   <div className="toolbar"><button className="primary" disabled={busy}>{selected.student_name?'Release assignment':'Confirm assignment'}</button><button type="button" className="quiet" disabled={busy} onClick={()=>setSelected(null)}>Cancel</button></div>
  </form>}
  {planning&&<FeasibilityPlanning key={planning.id} project={planning} close={()=>setPlanning(null)} saved={()=>{setPlanning(null);setFeedback(planning.project_code+' planning saved.');setRevision(x=>x+1);}}/>}
  {loading?<p role="status">Loading studies…</p>:!items.length?<p className="panel muted">No completed studies match these filters.</p>:<div className="table-wrap"><table><thead>
   <tr><th>Project</th><th>Domain &amp; modality</th><th>Materials</th><th>Outcome</th><th>Assignment</th><th>Actions</th></tr></thead><tbody>
   {items.map(r=><tr key={r.id}><td><strong>{r.title}</strong><p className="muted">{r.project_code}</p>{r.summary&&<p>{r.summary}</p>}{r.performed_by&&<p>Feasibility by {r.performed_by}</p>}{r.tie_months!==null&&r.tie_months!==undefined&&<p>TIE: {r.tie_months} {r.tie_months===1?'month':'months'}</p>}
    {r.email_total>0&&<div><p className="muted">Email: {r.email_accepted}/{r.email_total} accepted by mail service{r.email_issue>0?' · '+r.email_issue+' need checking':''}.</p>
     {r.email_accepted+r.email_issue<r.email_total&&<button className="quiet" type="button" onClick={()=>setRevision(x=>x+1)}>Refresh email status</button>}</div>}</td><td>{r.domain}<p className="muted">{r.modality}</p></td>
    <td><a href={r.report_url} target="_blank" rel="noopener noreferrer">Report</a>{' · '}<a href={r.dataset_url} target="_blank" rel="noopener noreferrer">Dataset</a></td>
    <td>{outcomes[r.outcome]}</td><td>{r.student_name?'Assigned to '+r.student_name:r.outcome==='unsuccessful'?'Reference only':'Available'}</td>
    <td>{(r.student_name||r.outcome!=='unsuccessful')&&<button className="quiet" type="button" disabled={busy} aria-label={(r.student_name?'Release ':'Assign ')+r.title} onClick={()=>{setSelected(r);setPlanning(null);setEditingOutcome(null);setCreating(false);setDetails(null);setError('');}}>{r.student_name?'Release':'Assign'}</button>}
    <button className="quiet" type="button" disabled={busy} aria-label={'Edit details for '+r.title} onClick={()=>{setDetails(r);setPlanning(null);setSelected(null);setEditingOutcome(null);setCreating(false);setError('');}}>Edit details</button>
    <button className="quiet" type="button" disabled={busy} aria-label={'Edit outcome for '+r.title} onClick={()=>{setEditingOutcome(r);setPlanning(null);setSelected(null);setCreating(false);setDetails(null);setError('');}}>Edit outcome</button>
    {r.outcome==='successful'&&<button className="quiet" type="button" disabled={busy} aria-label={'Plan '+r.title} onClick={()=>{setPlanning(r);setEditingOutcome(null);setSelected(null);setCreating(false);setDetails(null);setError('');}}>Plan TIE &amp; conferences</button>}</td></tr>)}</tbody></table></div>}
  {(page>1||hasNext)&&<nav className="toolbar" aria-label="Completed studies pages"><button type="button" disabled={page===1||loading} onClick={()=>setPage(x=>x-1)}>Previous</button><span>Page {page}</span><button type="button" disabled={!hasNext||loading} onClick={()=>setPage(x=>x+1)}>Next</button></nav>}
 </>;
}
