import {useState,type FormEvent} from 'react';
import {request} from './api';
import {Notice} from './common';
import {staffQualities} from '../../shared/feasibility-library';
import {goodDashboardStates,type DashboardState} from '../../shared/dashboard';

type Placement='unassigned'|'suggested'|'assigned';
type PlacementProject={
 id:string;name:string;source:'staff'|'automator';dashboard_state:DashboardState;
 assigned_to:string|null;suggested_to:string|null;placement_version:string;
 library_study_id:string|null;study_revision:number|null;staff_quality:string|null;
};
export function canPlace(p:PlacementProject){return !!p.placement_version&&goodDashboardStates.some(state=>state===p.dashboard_state);}
export function canRateStudy(p:PlacementProject){return !!p.library_study_id&&typeof p.study_revision==='number'&&p.staff_quality!=null;}
export function DashboardPlacementEditor({project,mode,onCancel,onSaved}:{project:PlacementProject;mode:'placement'|'rating';onCancel:()=>void;onSaved:()=>void}){
 const placement=project.dashboard_state==='assigned_good'?'assigned':project.dashboard_state==='suggested_good'?'suggested':'unassigned';
 const original=placement==='assigned'?project.assigned_to:placement==='suggested'?project.suggested_to:null;
 const [state,setState]=useState<Placement>(placement==='unassigned'?'suggested':placement);
 const [student,setStudent]=useState(original??''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const rating=mode==='rating';
 async function save(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(busy)return;
  const form=new FormData(event.currentTarget);setError('');setBusy(true);
  try{
   if(rating)await request('/completed-feasibilities/'+encodeURIComponent(project.library_study_id!)+'/outcome','PATCH',{staffQuality:form.get('staffQuality'),revision:project.study_revision,comment:form.get('comment')});
   else await request('/dashboard/projects/'+project.source+'/'+encodeURIComponent(project.id)+'/placement','PATCH',{state,student:state==='unassigned'?null:student.trim(),expected:{state:project.dashboard_state,version:project.placement_version,student:original}});
   onSaved();
  }catch(e){setError(e instanceof Error?e.message:'Could not save this change.');}
  finally{setBusy(false);}
 }
 return <form className="panel spaced" onSubmit={save} aria-label={rating?'Change staff rating':'Student placement'}>
  <h3>{rating?'Change staff rating':'Student placement'}: {project.name}</h3>
  <Notice error={error}/>
  {rating?<><label>Staff rating<select autoFocus name="staffQuality" defaultValue={project.staff_quality??''} disabled={busy}>{Object.entries(staffQualities).map(([value,label])=><option value={value} key={value}>{label}</option>)}</select></label>
   <label>Note (optional)<input name="comment" maxLength={500} disabled={busy}/></label>
   <p className="muted">Changing the rating moves the study to that bucket. It does not release an existing placement.</p></>:<>
   <label>Status<select autoFocus value={state} disabled={busy} onChange={e=>setState(e.target.value as Placement)}><option value="suggested">Suggested</option><option value="assigned">Assigned</option><option value="unassigned">Unassigned</option></select></label>
   {state!=='unassigned'&&<label>Student name<input value={student} onChange={e=>setStudent(e.target.value)} maxLength={120} required disabled={busy} autoComplete="off"/></label>}
   <p className="muted">Suggesting records a student under Good · suggested without assigning the project. No messages are sent and no file access changes. {project.source==='automator'&&!project.library_study_id&&'Assigning an Automator project may require verified publication evidence.'}</p>
  </>}
  <div className="toolbar"><button className="primary" disabled={busy||(!rating&&state!=='unassigned'&&!student.trim())}>{busy?'Saving…':rating?'Save rating':'Save placement'}</button><button type="button" className="quiet" disabled={busy} onClick={onCancel}>Cancel</button></div>
 </form>;
}
