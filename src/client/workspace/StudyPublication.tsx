import {useEffect,useState,type FormEvent} from 'react';
import {basisLabels,fitLabels,expiryDate,addCalendarMonths,type Publication} from '../../shared/study-publication';
import type {CompletedFeasibility} from '../../shared/feasibility-library';
const v=(form:FormData,key:string)=>String(form.get(key)??'').trim();
export function StudyPublication({project,close,changed}:{project:CompletedFeasibility;close:()=>void;changed:()=>void}){
 const [data,setData]=useState<Publication|null>(null),[day,setDay]=useState(''),[basis,setBasis]=useState<Publication['basis']>(null),[override,setOverride]=useState(''),[reason,setReason]=useState(''),[target,setTarget]=useState(''),[excerpt,setExcerpt]=useState('');
 const [busy,setBusy]=useState(''),[error,setError]=useState(''),[status,setStatus]=useState(''),[dirty,setDirty]=useState(false);
 const url='/api/completed-feasibilities/'+encodeURIComponent(project.id)+'/publication';
 async function api<T>(suffix:string,method:string,value?:unknown,signal?:AbortSignal):Promise<T>{
  const response=await fetch(url+suffix,{method,signal,...(value===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(value)})});
  const payload=await response.json() as T & {error?:string};
  if(!response.ok)throw new Error(payload.error??'Could not load publication planning.');return payload;
 }
 function load(d:Publication){
  setData(d);setDay(d.submissionDate??'');setBasis(d.basis);setOverride(d.overrideExpiry??'');setReason(d.overrideReason);setDirty(false);
  const previous=d.venues.findIndex(c=>c.name===d.model?.venue?.name&&c.track===d.model?.venue?.track);
  setTarget(previous>=0?String(previous):'');
 }
 useEffect(()=>{
  const ctl=new AbortController();void api<Publication>('','GET',undefined,ctl.signal).then(d=>{if(!ctl.signal.aborted)load(d);}).catch(e=>{if(!ctl.signal.aborted)setError(e.message);});
  return()=>ctl.abort();
 },[url]);
 async function save(e:FormEvent<HTMLFormElement>){
  e.preventDefault();if(!data||busy)return;const f=new FormData(e.currentTarget);
  const venueName=v(f,'venue'),track=v(f,'track'),pitch=v(f,'pitch'),rationale=v(f,'rationale'),fit=v(f,'fit');
  if(!!venueName!==!!track){setError('Enter both the target venue and its track.');return;}
  setBusy('Saving…');setError('');setStatus('');
  try{
   await api('','PATCH',{revision:data.revision,submissionDate:day||null,basis,evidence:v(f,'evidence'),overrideExpiry:override||null,overrideReason:reason,staff:venueName||pitch||rationale||fit!=='needs_review'?{venue:venueName?{name:venueName,track}:null,fit,pitch,rationale}:null});
   load(await api<Publication>('','GET'));changed();setStatus('TIE and staff assessment saved.');
  }catch(e){setError(e instanceof Error?e.message:'Could not save planning.');}finally{setBusy('');}
 }
 async function analyze(){
  if(!data||busy||dirty)return;setBusy('Reviewing evidence…');setError('');setStatus('');
  try{await api('/analyze','POST',{revision:data.revision,excerpt,venueIndex:target===''?null:Number(target)});load(await api<Publication>('','GET'));changed();setStatus('Automator assessment updated. Staff fields were not changed.');}
  catch(e){setError(e instanceof Error?e.message:'Could not review the evidence.');}finally{setBusy('');}
 }
 return <section className="panel" aria-label="TIE and publication">
  <h2>TIE and publication</h2><p>{project.title} · {project.project_code}</p>
  {error&&<p className="notice error" role="alert">{error}</p>}{status&&<p className="notice" role="status">{status}</p>}
  {!data&&!error&&<p role="status">Loading TIE and publication…</p>}
  {data&&<><form key={data.revision} onSubmit={save} onChange={()=>setDirty(true)}>
   <fieldset disabled={!!busy}><legend>Time to expiry</legend>
    <p className="muted">TIE is a novelty review window, not the estimated finish or a submission deadline. Existing studies need a confirmed submission date; creation time is not used.</p>
    {data.submittedAt&&<p>Submitted <time dateTime={data.submittedAt}>{new Date(data.submittedAt).toLocaleString()} ({data.submittedAt.slice(0,10)} UTC)</time></p>}
    <div className="toolbar">
    {data.legacyAnchorDate&&<p className="muted">TIE uses the legacy policy date {data.legacyAnchorDate} until a confirmed submission date is recorded. This is not a historical submission.</p>}
    <label>Submission date (UTC)<input type="date" value={day} disabled={!!data.submittedAt} max={new Date().toISOString().slice(0,10)} onChange={e=>setDay(e.target.value)}/></label>
    <label>Project basis<select value={basis??''} onChange={e=>setBasis((e.target.value||null) as Publication['basis'])}><option value="">Needs evidence</option>{Object.entries(basisLabels).map(([k,l])=><option key={k} value={k}>{l}</option>)}</select></label>
    <p><strong>Calculated expiry:</strong> {expiryDate(day||null,basis)??'Needs submission date and project basis'}<br/><strong>Effective expiry:</strong> {override||expiryDate(day||null,basis)||'Not yet set'}</p>
    </div>
    <label>Evidence for this basis<textarea name="evidence" defaultValue={data.evidence} maxLength={600} required={!!basis}/></label>
    <div className="toolbar">
    <label>Override expiry<input type="date" value={override} min={day||undefined} max={day?addCalendarMonths(day,12):undefined} onChange={e=>setOverride(e.target.value)}/></label>
    <label>Override or reset reason<input value={reason} maxLength={600} onChange={e=>setReason(e.target.value)} placeholder="One sentence explaining the change"/></label>
    {data.overrideExpiry&&<button className="quiet" type="button" onClick={()=>{setOverride('');setReason('');setDirty(true);}}>Use calculated expiry</button>}
    </div>
    {data.history.length>0&&<details><summary>TIE override history</summary><ol>{data.history.map((a,i)=><li key={i}><time dateTime={a.created_at}>{new Date(a.created_at).toLocaleString()}</time> · {a.actor}: {a.old_override??'No override'} → {a.new_override??'Calculated expiry'} (calculated {a.calculated_expiry??'not set'}). {a.reason}</li>)}</ol></details>}
   </fieldset>
   <fieldset disabled={!!busy}><legend>Staff publication assessment</legend>
    <p className="muted">This stays separate from the Automator’s assessment. A target is not an acceptance prediction.</p>
    <div className="toolbar">
    <label>Target venue<input name="venue" defaultValue={data.staff?.venue?.name??''} maxLength={160}/></label>
    <label>Target track<input name="track" defaultValue={data.staff?.venue?.track??''} maxLength={120}/></label>
    <label>Staff assessment<select name="fit" defaultValue={data.staff?.fit??'needs_review'}>{Object.entries(fitLabels).map(([k,l])=><option key={k} value={k}>{l}</option>)}</select></label>
    </div><label>Staff paper pitch<textarea name="pitch" maxLength={1200} defaultValue={data.staff?.pitch??''}/></label>
    <label>Staff rationale<textarea name="rationale" maxLength={1200} defaultValue={data.staff?.rationale??''}/></label>
   </fieldset>
   <button className="primary" disabled={!!busy}>Save TIE and staff assessment</button>
  </form>
  <fieldset disabled={!!busy}><legend>Automator assessment</legend>
   <p className="muted">Uses the study summary, uploaded text or your excerpt, and saved conference evidence. It does not read private Google Docs or invent deadlines. Use the conference planner to add an official source, verify its deadline, and set an estimated finish. Auto-select uses the earliest verified deadline after the finish estimate and within TIE.</p>
   <label>Review a saved venue and track<select value={target} onChange={e=>setTarget(e.target.value)}><option value="">Auto-select a viable verified venue, if available</option>{data.venues.map((c,i)=><option key={i} value={i}>{c.name} · {c.track}{c.verifiedOn&&c.deadline?' · '+c.deadline:' · deadline unverified'}</option>)}</select></label>
   <label>Report excerpt for AI review (optional)<textarea value={excerpt} maxLength={6000} onChange={e=>setExcerpt(e.target.value)} placeholder="Paste only the evidence needed, without personal information or secrets."/></label>
   <button className="quiet" type="button" onClick={()=>void analyze()} disabled={dirty}>Review with Automator</button>
   {dirty&&<p className="muted">Save your changes before running a new review.</p>}
   {data.model&&<section aria-label="Saved model assessment"><h3>{data.model.venue?data.model.venue.name+' · '+data.model.venue.track:'No target venue'}</h3>
    <p><strong>{fitLabels[data.model.fit]}</strong> · {data.model.timing}{data.model.deadline?' · Source deadline at review: '+data.model.deadline:''}</p>
    {data.model.basis&&<p>Suggested basis: {basisLabels[data.model.basis]}. Evidence: “{data.model.quote}”</p>}
    <p>{data.model.rationale}</p>{data.model.pitch&&<p><strong>Paper pitch:</strong> {data.model.pitch}</p>}
    <p className="muted">Snapshot from {new Date(data.model.generatedAt).toLocaleString()}. Rerun if project timing or venue evidence has changed.</p></section>}
  </fieldset></>}
  {busy&&<p role="status">{busy}</p>}<button type="button" className="quiet" onClick={close} disabled={!!busy}>Close publication plan</button>
 </section>;
}
