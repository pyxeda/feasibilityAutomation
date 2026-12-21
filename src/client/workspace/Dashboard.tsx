import {mentorResult} from '../../shared/mentor-ideas';
import {projectTIEStatus,TIESummary} from './ProjectTIE';
import {DatasetOrigin} from './DatasetOrigin';
import {CatalogLinks,catalogReport} from './CatalogLinks';
import {WorkshopSourcing} from './WorkshopSourcing';
import {PitchStatus} from './PitchStatus';
import {DashboardPlacementEditor,canPlace,canRateStudy} from './DashboardPlacement';
import {useEffect,useRef,useState,type MouseEvent} from 'react';
import {dashboardLabels,dashboardStates,type DashboardData,type DashboardState} from '../../shared/dashboard';
import {useData,title} from './api';
import {etaLabel,lastCompletedStep} from '../../shared/pipeline';
import {FailureRecoveryEditor,recoveryAction} from './FailureRecovery';
import {Header,Notice} from './common';
import {percentage} from './selection';
import {QualityOverride} from './QualityOverride';
import {parseJSON} from '../../shared/workspace';
import {datasetType,PrimaryMetric,DatasetSize} from './DatasetMetadata';

type Selection={subject?:string;state?:DashboardState};
const publicationReviewLabel:Record<string,string>={promising:'Promising workshop target',poor:'No supported workshop angle',needs_review:'Needs evidence',queued:'Review queued',running:'Review in progress'};
const selectionTitle=({subject,state}:Selection)=>[subject??'All categories',state?dashboardLabels[state]:'All states'].join(' · ');

function DatasetList({selection,onClose,onChanged}:{selection:Selection;onClose:()=>void;onChanged:()=>void}){
 const dialog=useRef<HTMLDialogElement>(null),[page,setPage]=useState(1),[revision,setRevision]=useState(0),[message,setMessage]=useState(''),[search,setSearch]=useState(()=>new URLSearchParams(window.location.hash.split('?')[1]??'').get('q')?.trim().slice(0,150)??'');
 const query=new URLSearchParams({...selection,page:String(page),...(search?{q:search}:{})});
 const {data,error}=useData('/dashboard/datasets?'+query,revision,selection.state==='in_progress'?5000:30000);
 useEffect(()=>{const trigger=document.activeElement as HTMLElement|null;dialog.current?.showModal();return()=>{dialog.current?.close();trigger?.focus();};},[]);
 return <dialog ref={dialog} className="dataset-modal" aria-labelledby="dashboard-list-title" onCancel={onClose}>
  <header><h2 id="dashboard-list-title">{selectionTitle(selection)}</h2><button onClick={onClose} aria-label="Close dataset list">Close</button></header>
  <form role="search" onSubmit={e=>{e.preventDefault();setSearch(String(new FormData(e.currentTarget).get('q')??'').trim());setPage(1);}}><label>Find projects <input name="q" type="search" maxLength={150} defaultValue={search} placeholder="Project, mentor name, category or ID"/></label><button>Search</button></form>
  <Notice error={error} message={message}/>
  {!data&&!error?<p role="status">Loading…</p>:data&&<>
   <p>{data.total.toLocaleString()} projects{selection.state?' matching this state':' across all states'}</p>
   <DashboardDatasetTable datasets={data.datasets} state={selection.state} onClose={onClose} onSaved={()=>{setMessage('Updated.');setPage(1);setRevision(n=>n+1);onChanged();dialog.current?.querySelector<HTMLButtonElement>('header button')?.focus();}}/>
   <div className="dashboard-pagination"><button disabled={page===1} onClick={()=>setPage(page-1)}>Previous</button><span>Page {page} of {Math.max(1,Math.ceil(data.total/data.pageSize))}</span><button disabled={page*data.pageSize>=data.total} onClick={()=>setPage(page+1)}>Next</button></div>
  </>}
 </dialog>;
}

function dashboardReport(row:any):string|null {
 if(row.catalog_decision)return catalogReport(row);
 if(row.invalid_result||row.stage!=='completed')return null;
 const report=typeof row.report_url==='string'?row.report_url:'';
 // Keep source permissions intact and permit only known document/artifact forms.
 if(/^https:\/\/(docs\.google\.com\/document\/|drive\.google\.com\/file\/)/i.test(report))return report;
 if(/^\/api\/completed-feasibilities\/[a-z0-9_-]+\/report$/i.test(report))return report;
 if(row.source==='staff'){
  return /^\/api\/feasibility\/runs\/[a-z0-9_-]+\/deliverables\/feasibility-report\.pdf$/i.test(report)?report+'?view=inline':null;
 }
 const input=typeof row.input_spec==='string'?parseJSON<Record<string,unknown>>(row.input_spec):row.input_spec;
 const threshold=input?.qualityThreshold;
 if(row.current_run_status!=='completed'||row.current_run_kind!=='analysis'||!row.current_run_id||
   typeof row.accuracy!=='number'||row.accuracy<0||row.accuracy>1||
   (threshold!==undefined&&(typeof threshold!=='number'||threshold<0||threshold>1)))return null;
 return '/api/feasibility/runs/'+encodeURIComponent(row.current_run_id)+'/deliverables/feasibility-report.pdf?view=inline';
}

export function followDashboardLink(event:Pick<MouseEvent<HTMLAnchorElement>,'defaultPrevented'|'button'|'metaKey'|'ctrlKey'|'shiftKey'|'altKey'|'preventDefault'|'currentTarget'>,close:()=>void,navigate:(hash:string)=>void=hash=>{window.location.hash=hash;}){
 if(event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
 const hash=event.currentTarget.hash;
 if(!hash)return;
 event.preventDefault();
 navigate(hash);
 close();
}

export function DashboardDatasetTable({datasets,state,onClose,onSaved}:{datasets:any[];state?:DashboardState;onClose:()=>void;onSaved:()=>void}){
 const [recovering,setRecovering]=useState<any>(null),[editing,setEditing]=useState<{project:any;mode:'placement'|'rating'}|null>(null);
 const editorTrigger=useRef<HTMLButtonElement|null>(null);
 const openEditor=(project:any,mode:'placement'|'rating',event:MouseEvent<HTMLButtonElement>)=>{editorTrigger.current=event.currentTarget;setEditing({project,mode});};
 const cancelEditor=()=>{setEditing(null);editorTrigger.current?.focus();};
 const failed=state==='failed',running=state==='in_progress';
 const open=(event:MouseEvent<HTMLAnchorElement>)=>followDashboardLink(event,onClose);
 const studyLink=(dataset:any)=>'#completed?study='+encodeURIComponent(dataset.project_code);
 const resultLabel=(p:any)=>p.idea_proposer?'Idea: '+(mentorResult(p)?title(mentorResult(p)!):'In progress'):p.staff_quality?'Staff: '+title(p.staff_quality):p.catalog_decision?'Publication: '+title(p.catalog_decision):title(p.stage);
 const columns=failed?['Dataset','Type','Stored sample','Category','Primary metric','Failure reason','Recovery']:running?['Dataset','Type','Stored sample','Category','Primary metric','Status','ETA remaining','Last step completed']:['Project','Category','Status','TIE','Student','Manage'];
 return <>{editing&&<DashboardPlacementEditor key={editing.project.id+editing.mode} {...editing} onCancel={cancelEditor} onSaved={()=>{setEditing(null);onSaved();}}/>}{recovering&&<FailureRecoveryEditor key={recovering.current_run_id} dataset={recovering} onCancel={()=>setRecovering(null)} onSaved={()=>{setRecovering(null);onSaved();}}/>}<div className="table-wrap"><table><thead><tr>{columns.map((label,i)=><th key={i}>{label}</th>)}</tr></thead><tbody>{datasets.map(p=><tr key={(p.source??'automator')+':'+p.id}>
 <td><a className="dashboard-project-title" onClick={open} href={p.source==='staff'?studyLink(p):'#datasets/'+encodeURIComponent(p.id)}>{p.name}</a>
 {p.idea_proposer&&<small>Suggested by {p.idea_proposer}</small>}{dashboardReport(p)&&<small><a href={dashboardReport(p)!} target="_blank" rel="noopener noreferrer" aria-label={'Open feasibility report for '+p.name}>{p.idea_proposer&&!p.catalog_decision?'Technical baseline report':'Feasibility report'} ↗</a></small>}
 {p.linked_study_title&&<small><a onClick={open} href={studyLink(p)}>Linked staff study: {p.linked_study_title} · {p.project_code}</a></small>}<CatalogLinks row={p} showReport={false}/><DatasetOrigin row={p}/>{p.source==='staff'&&<small>Staff study · {p.project_code}</small>}</td>
 {(failed||running)&&<><td>{datasetType(p)}</td><td><DatasetSize dataset={p}/></td></>}<td>{p.subject_area}</td>{(failed||running)&&<td><PrimaryMetric dataset={p} onClick={open}/></td>}
 {failed?<><td className="failure-reason">{p.source==='staff'||p.staff_quality==='failed'?<strong>Staff: Failed</strong>:p.catalog_decision==='failed'?<><strong>Publication: Failed</strong><div>{p.catalog_reason}</div><small>Technical feasibility: {title(p.feasibility)}</small></>:(p.idea_verdict_reason||p.error||'Failure details unavailable')}</td><td>{p.source==='staff'?<a onClick={open} href={studyLink(p)}>Manage study</a>:p.staff_quality==='failed'&&p.library_study_id?<a onClick={open} href={studyLink(p)}>Manage linked study</a>:p.catalog_decision!=='failed'&&recoveryAction(p)?<button className="secondary" onClick={()=>setRecovering(p)}>{recoveryAction(p)}</button>:<a onClick={open} href={'#datasets/'+encodeURIComponent(p.id)+'?tab=settings'}>Inspect dataset</a>}</td></>:<><td>{resultLabel(p)}{p.idea_proposer&&p.idea_verdict_reason&&<small>{p.idea_verdict_reason}</small>}{!p.staff_quality&&p.catalog_decision==='weak'&&<small>{p.catalog_reason}</small>}{(p.catalog_decision||p.staff_quality)&&p.source!=='staff'&&p.feasibility&&<small>Technical feasibility: {title(p.feasibility)}{p.stage==='failed'?' · execution failed':''}</small>}{!running&&p.source!=='staff'&&typeof p.accuracy==='number'&&<small>Holdout accuracy: {(100*p.accuracy).toFixed(1)}%</small>}{p.staff_quality&&p.catalog_decision&&<small>Automated publication: {title(p.catalog_decision)}</small>}{!p.catalog_decision&&p.publication_review_status&&<small>{publicationReviewLabel[p.publication_review_status]}</small>}{p.source==='automator'&&p.dashboard_state==='unassigned_good'&&!p.publication_review_status&&<small>Workshop review not started</small>}{p.quality_override&&<small>Manual override</small>}</td>{running?<><td title={p.progress?.eta?.basis}>{etaLabel(p.progress?.eta)}</td><td>{lastCompletedStep(p.progress?.lastCompletedEvent)}<small><a onClick={open} href={'#datasets/'+encodeURIComponent(p.id)}>View progress</a></small></td></>:<><td><TIESummary project={p}/></td><td>{p.assigned_to??(p.suggested_to?'Suggested: '+p.suggested_to:'—')}{p.dashboard_state==='unassigned_good'&&<PitchStatus id={p.id} source={p.source==='staff'?'staff':'automator'} value={p.pitch_status??null} onSaved={onSaved}/>}</td><td>{p.source==='staff'?<a onClick={open} href={studyLink(p)}>Manage study</a>:<><a onClick={open} href={'#datasets/'+encodeURIComponent(p.id)}>Manage dataset</a>{p.library_study_id&&<small><a onClick={open} href={studyLink(p)}>Manage linked study</a></small>}<QualityOverride dataset={p} onSaved={onSaved}/></>}{canPlace(p)&&<div><button type="button" className="secondary" onClick={e=>openEditor(p,'placement',e)} aria-label={'Manage student placement for '+p.name}>{p.dashboard_state==='unassigned_good'?'Suggest or assign':'Change student placement'}</button></div>}{canRateStudy(p)&&<div><button type="button" className="quiet" onClick={e=>openEditor(p,'rating',e)} aria-label={'Change staff rating for '+p.name}>Change rating</button></div>}</td></>}</>}
 </tr>)}{!datasets.length&&<tr><td colSpan={columns.length}>No datasets</td></tr>}</tbody></table></div></>;
}

export function dashboardShade(value:number,max:number){
 const grey=255-Math.round(40*Math.sqrt(Math.max(0,Math.min(1,max>0?value/max:0))));
 return `rgb(${grey}, ${grey}, ${grey})`;
}
export function DashboardMatrix({dashboard,onSelect}:{dashboard:DashboardData;onSelect:(selection:Selection)=>void}){
 const maximum=Math.max(0,...dashboard.rows.flatMap(row=>dashboardStates.map(state=>row[state])));
 const count=(value:number,filter:Selection)=>value===0?<span className="dashboard-zero">0</span>:<button className="dashboard-count" aria-label={`${selectionTitle(filter)}: ${value} datasets`} onClick={()=>onSelect(filter)}>{value.toLocaleString()}</button>;
 return <><p><strong>{(dashboard.totals.unassigned_good+dashboard.totals.suggested_good+dashboard.totals.assigned_good).toLocaleString()} Good projects total</strong> ({dashboard.totals.unassigned_good.toLocaleString()} unassigned, {dashboard.totals.suggested_good.toLocaleString()} suggested, {dashboard.totals.assigned_good.toLocaleString()} already assigned).</p>{dashboard.goodBySource&&<p><strong>Good projects by source:</strong> {dashboard.goodBySource.staff} staff-uploaded · {dashboard.goodBySource.automator} Automator-created{!!dashboard.goodBySource.dotReviewed&&<> · {dashboard.goodBySource.dotReviewed} reviewed and added by Dot</>}{!!dashboard.goodBySource.unverified&&<> · {dashboard.goodBySource.unverified} origin not verified</>}</p>}<div className="dashboard-legend"><span aria-hidden="true"/>Darker = more datasets</div><div className="table-wrap dashboard-table" tabIndex={0} role="region" aria-label="Dataset counts, scroll to see all categories and states"><table><caption className="sr-only">Dataset counts by category and state. Shading compares individual cells across the table; totals are separate.</caption><thead><tr><th scope="col">Category</th>{dashboardStates.map(state=><th scope="col" key={state}>{dashboardLabels[state]}</th>)}<th scope="col">Total</th></tr></thead><tbody>
   {dashboard.rows.map(row=><tr key={row.subject}><th scope="row">{row.subject}</th>{dashboardStates.map(state=><td key={state} style={{backgroundColor:dashboardShade(row[state],maximum)}}>{count(row[state],{subject:row.subject,state})}</td>)}<td className="dashboard-total">{count(row.total,{subject:row.subject})}</td></tr>)}
  </tbody><tfoot><tr><th scope="row">Total</th>{dashboardStates.map(state=><td key={state}>{count(dashboard.totals[state],{state})}</td>)}<td>{count(dashboard.totals.total,{})}</td></tr></tfoot></table></div></>;
}
function AssignmentInventory({revision}:{revision:number}){
 const {data,error}=useData('/workshop-publication/assignment-ready',revision,false);
 if(!data)return error?<p className="muted">Assignment readiness is temporarily unavailable; technical results are still shown below.</p>:null;
 const counts=data.counts??{};
 return <section className="panel" aria-label="Assignment-ready projects">
 {Boolean(data.staffHandoffs?.length)&&<div className="spaced"><h2>Staff-validated projects to start · {data.staffHandoffs.length}</h2>
 {data.staffHandoffs.map((x:{code:string;title:string;question:string;firstStep:string;evidence:string;datasetUrl:string;workshop:string;cfp:string;deadline:string;expiry:string|null})=><article className="notice" key={x.code}>
 <strong><a href={'#completed?study='+encodeURIComponent(x.code)}>{x.title}</a></strong><p>{x.question}</p><p>{x.evidence}</p><p><strong>First student task:</strong> {x.firstStep}</p>
 <p><a href={x.datasetUrl} target="_blank" rel="noreferrer">Source dataset</a> · <a href={x.cfp} target="_blank" rel="noreferrer">{x.workshop}</a> (paper deadline {x.deadline})</p>
 <small>Ready to start the research, not ready to submit a paper. {x.expiry?'Internal expiry: '+x.expiry+'.':'No internal expiry recorded.'}</small></article>)}</div>}
 <h2>Automator projects ready to assign · {counts.ready??0}</h2>
 <p>Technically Good is not enough. A project needs a measured alternate angle, a distinct contribution, and a verified open workshop.</p>
 {data.items?.length?<ul>{data.items.map((x:{id:string;title:string;venue:string;deadline:string})=><li key={x.id}><a href={'#datasets/'+encodeURIComponent(x.id)}>{x.title}</a> · {x.venue} · {x.deadline}</li>)}</ul>:<p>No unassigned Automator project has verified evidence that meets this standard yet.</p>}
 <p className="muted">{counts.failed??0} failed publication feasibility · {(counts.inconclusive??0)+(counts.needs_evidence??0)+(counts.not_screened??0)} still need evidence or testing. Staff submissions and existing assignments are unchanged.</p></section>;
}
function TIEDashboard({revision,soon}:{revision:number;soon:boolean}){
 const [page,setPage]=useState(1),[months,setMonths]=useState(''),[status,setStatus]=useState(''),[from,setFrom]=useState(''),[to,setTo]=useState('');
 const query=new URLSearchParams({page:String(page)});
 if(soon)query.set('expiringSoon','true');
 else for(const [key,val] of Object.entries({tieMonths:months,tieStatus:status,expiryFrom:from,expiryTo:to}))if(val)query.set(key,val);
 const {data,error}=useData('/dashboard/datasets?'+query,revision);
 const change=(setter:(v:string)=>void,value:string)=>{setter(value);setPage(1);};
 return <section className="panel" aria-label={soon?'Expiring Soon':'TIE search'}><h2>{soon?'Expiring Soon':'Search by TIE'}</h2>
 <p className="muted">{soon?'Good projects with a recorded expiry from today through the next 30 days (UTC).':'Search all visible projects, from Automator and staff studies alike. A legacy policy date is not a historical submission date.'}</p>
 {!soon&&<div className="toolbar">
  <label>TIE duration<select value={months} onChange={e=>change(setMonths,e.target.value)}><option value="">Any duration</option>{[3,6,9,12].map(n=><option value={n} key={n}>{n} months</option>)}</select></label>
  <label>TIE status<select value={status} onChange={e=>change(setStatus,e.target.value)}><option value="">Any status</option><option value="active">Active</option><option value="expired">Expired</option><option value="needs_review">Needs review</option></select></label>
  <label>Expires from<input type="date" value={from} onChange={e=>change(setFrom,e.target.value)} /></label>
  <label>Expires through<input type="date" value={to} onChange={e=>change(setTo,e.target.value)} /></label>
 </div>}
 <Notice error={error}/>{!data&&!error&&<p role="status">Loading…</p>}
 {data&&<><p>{data.total} projects</p><div className="table-wrap"><table><thead><tr><th scope="col">Project</th><th scope="col">Category</th><th scope="col">TIE start date</th><th scope="col">Duration</th><th scope="col">Effective expiry</th><th scope="col">TIE status</th><th scope="col">Evidence</th></tr></thead><tbody>
 {data.datasets.map((p:any)=><tr key={p.source+':'+p.id}><td><a href={p.source==='staff'?'#completed?study='+encodeURIComponent(p.project_code):'#datasets/'+encodeURIComponent(p.id)}>{p.name}</a></td><td>{p.subject_area}</td>
 <td>{p.tie_anchor??'—'}{p.tie_anchor_kind==='legacy_policy'&&<small>Legacy policy date · not a submission</small>}</td><td>{p.tie_months?p.tie_months+' months':'Needs review'}</td>
 <td>{p.tie_expiry??'—'}</td><td>{projectTIEStatus(p.tie_expiry)}</td><td>{p.tie_evidence??(p.tie_expiry?'—':'A supported TIE basis or expiry is not recorded.')}</td></tr>)}
 {!data.datasets.length&&<tr><td colSpan={7}>{soon?'No Good projects expire in the next 30 days.':'No matching projects.'}</td></tr>}</tbody></table></div>
 <div className="dashboard-pagination"><button disabled={page===1} onClick={()=>setPage(page-1)}>Previous</button><span>Page {page} of {Math.max(1,Math.ceil(data.total/data.pageSize))}</span><button disabled={page*data.pageSize>=data.total} onClick={()=>setPage(page+1)}>Next</button></div></>}
 </section>;
}
export function Dashboard(){
 const [revision,setRevision]=useState(0),[view,setView]=useState<'overview'|'tie'|'soon'>('overview'),[showAssignment,setShowAssignment]=useState(false),[showSourcing,setShowSourcing]=useState(false);
 const {data,error}=useData('/dashboard',revision,30000),[selection,setSelection]=useState<Selection|null>(()=>typeof window!=='undefined'&&new URLSearchParams(window.location.hash.split('?')[1]??'').has('q')?{}:null);
 return <><Header title="Dashboard"><button onClick={()=>setRevision(n=>n+1)}>Refresh</button></Header><nav className="toolbar" aria-label="Dashboard view">
 <button type="button" onClick={()=>{setView('overview');setSelection({});}}>All projects</button>
 <a href="#import">Check a mentor idea</a>
 <button type="button" aria-pressed={view==='overview'} onClick={()=>setView('overview')}>Overview</button>
 <button type="button" aria-pressed={view==='tie'} onClick={()=>setView('tie')}>TIE search</button>
 <button type="button" aria-pressed={view==='soon'} onClick={()=>setView('soon')}>Expiring Soon</button></nav>
 {view!=='overview'?<TIEDashboard key={view} revision={revision} soon={view==='soon'}/>:<>
 <p className="muted">Browse Automator datasets and staff studies together. Click a category’s Total for every project in that category, including projects not marked Good. Staff feasibility reports default to Good unless staff records a different rating. A dataset file without a staff report follows its completed Poor result. Automated publication decisions and technical results are separate. Weak means the study was reviewed and did not make the shortlist. Failed includes studies that did not pass publication review or had an execution problem.</p><Notice error={error}/>
  {!data&&!error?<p role="status">Loading…</p>:data&&<DashboardMatrix dashboard={data} onSelect={setSelection}/>}
  <details onToggle={e=>setShowAssignment(e.currentTarget.open)}><summary>Assignment readiness</summary>{showAssignment&&<AssignmentInventory revision={revision}/>}</details>
  <details onToggle={e=>setShowSourcing(e.currentTarget.open)}><summary>Automated project sourcing</summary>{showSourcing&&<WorkshopSourcing/>}</details>
  {selection&&<DatasetList selection={selection} onClose={()=>setSelection(null)} onChanged={()=>setRevision(n=>n+1)}/>}
 </>}
 </>;
}
