import {useEffect,useState,type FormEvent} from 'react';
import {addThreeMonths,feasibilityPlan,submissionTiming,type CompletedFeasibility,type FeasibilityPlan} from '../../shared/feasibility-library';

const blank:FeasibilityPlan={noveltyBasis:'other',referenceDate:null,reviewDate:null,reason:'',estimatedFinish:null,conferences:[]};
const blankConference:FeasibilityPlan['conferences'][number]={name:'',track:'',url:'',deadline:null,timezone:null,verifiedOn:null};
const today=()=>new Date().toISOString().slice(0,10);
export function FeasibilityPlanning({project,close,saved}:{project:CompletedFeasibility;close:()=>void;saved:()=>void}){
 const [plan,setPlan]=useState(blank),[rev,setRev]=useState<number|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const url='/api/completed-feasibilities/'+encodeURIComponent(project.id)+'/plan';
 async function read<T>(response:Response):Promise<T>{
  const data=await response.json() as T & {error?:string};
  if(!response.ok)throw new Error(data.error||'Could not load planning details.');return data;
 }
 useEffect(()=>{
  const ctl=new AbortController();
  void fetch(url,{signal:ctl.signal}).then(read<{plan:FeasibilityPlan|null;revision:number}>)
   .then(d=>{if(!ctl.signal.aborted){setPlan(d.plan??blank);setRev(d.revision);}})
   .catch(e=>{if(!ctl.signal.aborted)setError(e.message);});
  return()=>ctl.abort();
 },[url]);
 const patch=(changes:Partial<FeasibilityPlan>)=>setPlan(x=>({...x,...changes}));
 const patchConference=(i:number,changes:Partial<typeof blankConference>)=>setPlan(p=>({...p,conferences:p.conferences.map((c,k)=>k===i?{...c,...changes}:c)}));
 async function save(e:FormEvent<HTMLFormElement>){
  e.preventDefault();if(rev===null||busy)return;
  const parsed=feasibilityPlan.safeParse(plan);
  if(!parsed.success){setError(parsed.error.issues[0].message);return;}
  setBusy(true);setError('');
  try{await read(await fetch(url,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:rev,plan:parsed.data,comment:String(new FormData(e.currentTarget).get('comment')??'')})}));saved();}
  catch(e){setError(e instanceof Error?e.message:'Could not save planning details.');}finally{setBusy(false);}
 }
 const warning=plan.reviewDate&&(plan.estimatedFinish&&plan.estimatedFinish>plan.reviewDate?'Estimated finish is after the novelty review date.':plan.reviewDate<today()?'Novelty review is overdue. Recheck what has been published.':'');
 return <form className="panel" onSubmit={save} aria-label="Project planning">
  <h2>Project planning</h2><p>{project.title} · {project.project_code}</p>
  {error&&<p className="notice error" role="alert">{error}</p>}
  {rev===null&&!error&&<p role="status">Loading planning details…</p>}
  {rev!==null&&<fieldset disabled={busy}>
   <legend>Legacy novelty review and estimated finish</legend>
   <p className="muted">Legacy values are preserved. Use TIE &amp; publication for the calculated expiry and audited overrides. The finish estimate assumes one to two sessions a week.</p>
   <div className="toolbar">
    <label>Project basis<select value={plan.noveltyBasis} onChange={e=>{
     const basis=e.target.value as FeasibilityPlan['noveltyBasis'];
     const start=plan.referenceDate||today();
     patch(basis==='public_basic_ml'?{noveltyBasis:basis,referenceDate:start,reviewDate:addThreeMonths(start)||null}:{noveltyBasis:basis,reviewDate:null});
    }}><option value="other">Other or not set</option><option value="public_basic_ml">Basic ML on a public dataset</option><option value="custom_data_hardware">Custom data or hardware</option></select></label>
    <label>Reference date<input type="date" value={plan.referenceDate??''} onChange={e=>{
     const ref=e.target.value||null;
     const wasDefault=plan.noveltyBasis==='public_basic_ml'&&(!plan.reviewDate||plan.reviewDate===addThreeMonths(plan.referenceDate??''));
     patch({referenceDate:ref,...(wasDefault?{reviewDate:ref?addThreeMonths(ref)||null:null}:{})});
    }}/></label>
    <label>Novelty review date<input type="date" value={plan.reviewDate??''} min={plan.referenceDate??'1900-01-01'} max="9999-12-31" onChange={e=>patch({reviewDate:e.target.value||null})}/></label>
    <label>Estimated finish<input type="date" value={plan.estimatedFinish??''} max="9999-12-31" onChange={e=>patch({estimatedFinish:e.target.value||null})}/></label>
   </div>
   <label>Review rationale (required for custom dates)<textarea value={plan.reason} maxLength={600} onChange={e=>patch({reason:e.target.value})}/></label>
   {warning&&<p className="notice">{warning}</p>}
   <h3>Candidate conferences</h3>
   <p className="muted">Use an official call or dates page. Mark a date verified only after checking the correct track. These are submission options, not guarantees of acceptance.</p>
   {plan.conferences.map((c,i)=><fieldset key={i}>
    <legend>Conference {i+1}</legend>
    <div className="toolbar">
     <label>Conference name<input value={c.name} required maxLength={160} onChange={e=>patchConference(i,{name:e.target.value,verifiedOn:null})}/></label>
     <label>Track<input value={c.track} required maxLength={120} placeholder="e.g., Main research papers" onChange={e=>patchConference(i,{track:e.target.value,verifiedOn:null})}/></label>
     <label>Official source URL<input type="url" value={c.url} required maxLength={1500} onChange={e=>patchConference(i,{url:e.target.value,verifiedOn:null})}/></label>
     <label>Submission deadline<input type="date" value={c.deadline??''} max="9999-12-31" onChange={e=>{
      const deadline=e.target.value||null;patchConference(i,{deadline,verifiedOn:null,...(!deadline?{timezone:null}:{})});
     }}/></label>
     <label>Deadline time zone<input value={c.timezone??''} required={!!c.deadline} disabled={!c.deadline} placeholder="e.g., AoE or America/Los_Angeles" maxLength={80} onChange={e=>patchConference(i,{timezone:e.target.value||null,verifiedOn:null})}/></label>
     <label>Verified on<input type="date" disabled={!c.deadline} value={c.verifiedOn??''} max={today()} onChange={e=>patchConference(i,{verifiedOn:e.target.value||null})}/></label>
    </div>
    <p className={c.verifiedOn&&plan.estimatedFinish&&c.deadline&&plan.estimatedFinish>=c.deadline?'notice':'muted'} aria-live="polite">{submissionTiming(plan.estimatedFinish,c)}</p>
    <button type="button" className="quiet" aria-label={'Remove conference '+(i+1)} onClick={()=>patch({conferences:plan.conferences.filter((_,j)=>j!==i)})}>Remove conference</button>
   </fieldset>)}
   <button type="button" className="quiet" disabled={plan.conferences.length>=8} onClick={()=>patch({conferences:[...plan.conferences,{...blankConference}]})}>Add conference</button>
  </fieldset>}
  <label>Comment on this update<textarea name="comment" maxLength={1200}/></label>
  <div className="toolbar"><button className="primary" disabled={rev===null||busy}>{busy?'Saving…':'Save planning'}</button><button type="button" className="quiet" disabled={busy} onClick={close}>Close planning</button></div>
 </form>;
}
