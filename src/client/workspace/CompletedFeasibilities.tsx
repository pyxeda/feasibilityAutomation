import {TeacherPrep} from './TeacherPrep';
import {PitchStatus} from './PitchStatus';
import {basisLabels} from '../../shared/study-publication';
import {StudyPublication} from './StudyPublication';
import {FeasibilityPlanning} from './FeasibilityPlanning';
import {useEffect,useState,type FormEvent} from 'react';
import {modalities,complexities,outcomes,staffQualities,staffQualitySchema,type StaffQuality,type OutcomeTotals,type FeasibilityOutcome,type CompletedFeasibility,type FeasibilityNotice,type StudyComment,studyEmailText,studyEmailNeedsLinkOnly,linkOnlyStudyEmail} from '../../shared/feasibility-library';
const staffQualityOptions=Object.entries(staffQualities).map(([value,label])=><option key={value} value={value}>{label}</option>);
const rating=(r:CompletedFeasibility):StaffQuality=>r.staff_quality??(r.outcome==='unsuccessful'?'poor':'good');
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
function StudyDetailsFields({study,performedBy}:{study?:CompletedFeasibility;performedBy?:string}){
 return <div className="toolbar">
   <label>Feasibility performed by<input name="performedBy" defaultValue={study?.performed_by??performedBy??''} maxLength={120} placeholder="Name of the person who did the study"/></label>
   <label>Legacy TIE estimate (months)<input name="tieMonths" type="number" defaultValue={study?.tie_months??''} min="0.1" max={Math.max(12,study?.tie_months??0)} step="any" placeholder="e.g., 6"/></label>
 </div>;
}

function ClassificationFields({study,suggested}:{study?:CompletedFeasibility;suggested?:string[]}){
 const selected=study?.modalities??(study?[study.modality]:suggested??[]);
 return <>
  <fieldset><legend>Modalities</legend><p className="muted">Choose all that apply. Use Multimodal only if the individual modalities are unknown.</p>
   <div className="toolbar">{modalities.map(m=><label key={m}><input type="checkbox" name="modalities" value={m} defaultChecked={selected.includes(m)} style={{width:'auto'}}/> {m}</label>)}</div>
  </fieldset>
  <label>Project complexity<select name="complexity" defaultValue={study?.complexity??''}><option value="">Not set</option>{complexities.map(c=><option key={c}>{c}</option>)}</select></label>
 </>;
}

type Resource={label:string;url:string};
const linked=(raw?:string):Resource[]=>{try{return JSON.parse(raw??'[]');}catch{return [];}};
const parseResources=(value:FormDataEntryValue|null)=>String(value??'').split('\n').filter(s=>s.trim()).map(line=>{
 const split=line.indexOf('|');
 return split<0?{label:'Resource',url:line.trim()}:{label:line.slice(0,split).trim(),url:line.slice(split+1).trim()};
});
const value=(form:FormData,key:string)=>String(form.get(key)??'').trim();
const previewInput=(form:FormData)=>({projectCode:value(form,'code').toUpperCase()||undefined,title:value(form,'title'),domain:value(form,'domain'),summary:value(form,'summary'),performedBy:value(form,'performedBy'),comment:value(form,'comment'),outcome:'not_assessed' as FeasibilityOutcome,staffQuality:staffQualitySchema.safeParse(value(form,'staffQuality')).data});
function SearchMaterials({study}:{study?:CompletedFeasibility}){
 const [reportText,setReportText]=useState(''),[fileError,setFileError]=useState('');
 return <details className="panel"><summary>Search keywords and related resources</summary>
 <p className="muted">Keywords come from the title, domain, summary and any excerpt supplied here. Private links are never fetched. Only generated keywords are saved from the excerpt.</p>
 <label>Report excerpt for search<textarea name="reportText" value={reportText} onChange={e=>setReportText(e.target.value)} maxLength={16000} placeholder="Paste a report excerpt or choose a text file"/></label>
 <label>Read a .txt or .md excerpt<input type="file" accept=".txt,.md,text/plain,text/markdown" onChange={async e=>{
 const file=e.currentTarget.files?.[0];setFileError('');if(!file)return;
 if(!/\.(txt|md)$/i.test(file.name)||file.size>64000){setFileError('Choose a text or Markdown file of 64 KB or less.');return;}
 try{const content=await file.text();setReportText(content.slice(0,16000));if(content.length>16000)setFileError('Used the first 16,000 characters. Review the excerpt before saving.');}catch{setFileError('Could not read the text file.');}
 }}/></label>{fileError&&<p role="status">{fileError}</p>}
 <label>Related resources (one per line: label | HTTPS link)<textarea name="resources" defaultValue={linked(study?.resource_links).map(r=>r.label+' | '+r.url).join('\n')} maxLength={19224} placeholder="Notebook | https://…"/></label>
 </details>;
}
function StudyComments({id}:{id:string}){
 const [page,setPage]=useState(1),[state,setState]=useState<{items:StudyComment[];hasNext:boolean}|null>(null),[error,setError]=useState('');
 useEffect(()=>{const ctl=new AbortController();setError('');setState(null);void request<{items:StudyComment[];hasNext:boolean}>('/'+encodeURIComponent(id)+'/comments?page='+page,{signal:ctl.signal}).then(setState).catch(e=>{if(!ctl.signal.aborted)setError(message(e));});return()=>ctl.abort();},[id,page]);
 return <section aria-label="Comment history"><h3>Comment history</h3>{error?<p role="alert">{error}</p>:!state?<p role="status">Loading comments…</p>:state.items.length?<ol>{state.items.map(x=><li key={x.id}><strong>{x.author}</strong>{' · '}<time dateTime={x.created_at}>{new Date(x.created_at).toLocaleString()}</time><p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{x.body}</p></li>)}</ol>:<p className="muted">No comments yet.</p>}
 <nav><button type="button" className="quiet" disabled={page===1} onClick={()=>setPage(x=>x-1)}>Newer comments</button><button type="button" className="quiet" disabled={!state?.hasNext} onClick={()=>setPage(x=>x+1)}>Older comments</button></nav></section>;
}
export function CompletedFeasibilities(){
 const [nativeReports,setNativeReports]=useState<{code:string;name:string;id:string;can_link:number}[]>([]),[nativeNext,setNativeNext]=useState(false),[nativeError,setNativeError]=useState('');
 const [items,setItems]=useState<CompletedFeasibility[]>([]),[notices,setNotices]=useState<FeasibilityNotice[]>([]);
 const linkedCode=new URLSearchParams(location.hash.split('?')[1]).get('study')??'';
 const [q,setQ]=useState(()=>linkedCode),[domain,setDomain]=useState(''),[modality,setModality]=useState(''),[complexity,setComplexity]=useState(''),[status,setStatus]=useState(''),[outcomeFilter,setOutcomeFilter]=useState(''),[page,setPage]=useState(1),[hasNext,setHasNext]=useState(false);
 const [totals,setTotals]=useState<OutcomeTotals|null>(null);
 const [revision,setRevision]=useState(0),[loading,setLoading]=useState(true),[error,setError]=useState(''),[inboxError,setInboxError]=useState(''),[feedback,setFeedback]=useState('');
 const [manual,setManual]=useState(false),[intake,setIntake]=useState<{title:string;domain:string;domains:string[];modalities:string[];summary:string;performedBy:string;basis:keyof typeof basisLabels|null;basisEvidence:string;review:string[];reportUrl:string;datasetUrl:string;staffQuality?:string}|null>(null),[paste,setPaste]=useState(false);
 const [pdfText,setPdfText]=useState(''),[pdfNote,setPdfNote]=useState(''),[pdfReading,setPdfReading]=useState(false);
 const readPdf=async(file?:File)=>{
  if(!file)return;
  setPdfReading(true);setPdfNote('');setPdfText('');setError('');
  try{
    if(/\.(txt|md)$/i.test(file.name)){
    if(file.size>64000)throw new Error('Choose a report of 64 KB or less.');
    const text=(await file.text()).trim();
    if(!text)throw new Error('The report has no readable text.');
    setPdfText(text.slice(0,16000));setPdfNote(text.length>16000?'The first 16,000 characters are ready.':'Report text ready.');return;
   }
   const {extractReportPdf}=await import('./report-pdf');
   const result=await extractReportPdf(file);
   setPdfText(result.text);
   setPdfNote(result.limited?'Review the excerpt from the first 20 pages or 16,000 characters.':'PDF text ready. Review it before you read the report.');
  }catch(e){setPdfNote(message(e));}finally{setPdfReading(false);}
 };
 const extract=async(event:FormEvent<HTMLFormElement>)=>{
  event.preventDefault();const v=new FormData(event.currentTarget);
  const reportUrl=value(v,'report'),datasetUrl=value(v,'dataset');
  setError('');setBusy(true);
  try{
   if((event.nativeEvent as SubmitEvent).submitter?.getAttribute('value')!=='review'){
    const result=await request<{projectCode:string;emailQueued:number;intakeReview:string[]}>('',json('POST',{quickImport:true,staffQuality:value(v,'staffQuality'),reportUrl,datasetUrl,excerpt:pdfText.trim()||undefined,title:value(v,'title').trim()||undefined,domain:value(v,'domain').trim()||undefined}));
    setCreating(false);setPaste(false);setPdfText('');setPdfNote('');resetFilters();setQ(result.projectCode);setFeedback([result.projectCode+' added.',result.emailQueued?'Email queued. Check email status on the study.':'',...result.intakeReview].filter(Boolean).join(' '));setRevision(x=>x+1);return;
   }
   const draft=await request<NonNullable<typeof intake>>('/report-intake',json('POST',{reportUrl,datasetUrl,excerpt:pdfText.trim()||undefined,title:value(v,'title').trim()||undefined,domain:value(v,'domain').trim()||undefined}));
   setIntake({...draft,reportUrl,datasetUrl,staffQuality:value(v,'staffQuality')});
  }catch(e){setError(message(e));setPaste(true);}finally{setBusy(false);}
 };
 const [addedFrom,setAddedFrom]=useState(''),[addedTo,setAddedTo]=useState('');
 const badAddedDate=[addedFrom,addedTo].some(d=>Boolean(d)&&(!/^\d{4}-\d{2}-\d{2}$/.test(d)||d<'1900-01-01'||d>'9999-12-31'));
 const addedError=badAddedDate?'Enter a date from 1900 through 9999.':addedFrom&&addedTo&&addedFrom>addedTo?'Date added: From must not be later than Through.':'';
 const [person,setPerson]=useState('');
 const [creating,setCreating]=useState(false),[code,setCode]=useState(''),[busy,setBusy]=useState(false);
 const [tieMin,setTieMin]=useState(''),[tieMax,setTieMax]=useState(''),[conferenceFrom,setConferenceFrom]=useState(''),[conferenceTo,setConferenceTo]=useState('');
 const [showReserve,setShowReserve]=useState(false),[reserved,setReserved]=useState<string[]>([]),[reserveError,setReserveError]=useState(''),[reserving,setReserving]=useState(false);
 const [rich,setRich]=useState(false),[preview,setPreview]=useState<{text:string;to:string;linkOnly:boolean}|null>(null);
 async function reserve(event:FormEvent<HTMLFormElement>){
  event.preventDefault();const count=Number(new FormData(event.currentTarget).get('count'));setReserving(true);setReserveError('');
  try{const r=await request<{codes:string[]}>('/project-ids',json('POST',{count}));setReserved(r.codes);}
  catch(e){setReserveError(message(e));}finally{setReserving(false);}
 }
 async function openReservations(){
  setShowReserve(!showReserve);if(showReserve)return;setReserveError('');setReserved([]);
  try{const r=await request<{items:{code:string;linked:number}[]}>('/project-ids');setReserved(r.items.filter(x=>!x.linked).map(x=>x.code));}
  catch(e){setReserveError(message(e));}
 }
 const [editingOutcome,setEditingOutcome]=useState<CompletedFeasibility|null>(null);
 const [details,setDetails]=useState<CompletedFeasibility|null>(null);
 const [publication,setPublication]=useState<CompletedFeasibility|null>(null);
 const [expiringSoon,setExpiringSoon]=useState(false),[expiryFrom,setExpiryFrom]=useState(''),[expiryTo,setExpiryTo]=useState(''),[targetVenue,setTargetVenue]=useState('');
 const [planning,setPlanning]=useState<CompletedFeasibility|null>(null);
 const moreFilters=[modality&&'Modality',complexity&&'Complexity',domain.trim()&&'Domain',status&&'Assignment',(tieMin||tieMax)&&'Legacy TIE',(conferenceFrom||conferenceTo)&&'Conference deadline',(expiryFrom||expiryTo)&&'TIE expiry',targetVenue.trim()&&'Target venue'].filter(Boolean);
 const [selected,setSelected]=useState<CompletedFeasibility|null>(null);
 useEffect(()=>{
  if(addedError){setItems([]);setHasNext(false);setTotals(null);setNativeReports([]);setNativeNext(false);setNativeError('');setLoading(false);return;}
  const controller=new AbortController();setLoading(true);setError('');
  const exactCode=linkedCode&&linkedCode===q&&!addedFrom&&!addedTo&&!expiringSoon;
  const sp=new URLSearchParams({q:exactCode?'':q,domain,page:String(page)});if(exactCode)sp.set('projectCode',linkedCode);if(addedFrom)sp.set('addedFrom',addedFrom);if(addedTo)sp.set('addedTo',addedTo);if(person.trim())sp.set('person',person.trim());if(modality)sp.set('modality',modality);if(complexity)sp.set('complexity',complexity);if(status)sp.set('status',status);if(outcomeFilter)sp.set('staffQuality',outcomeFilter);for(const [key,val] of Object.entries({tieMin,tieMax,conferenceFrom,conferenceTo}))if(val)sp.set(key,val);
  for(const [key,val] of Object.entries({expiryFrom,expiryTo,targetVenue}))if(val)sp.set(key,val);if(expiringSoon)sp.set('expiringSoon','true');
  const timer=setTimeout(()=>{if(exactCode){setNativeReports([]);setNativeNext(false);setNativeError('');}else void request<{items:typeof nativeReports;hasNext:boolean}>('/native-reports?'+sp,{signal:controller.signal}).then(data=>{if(!controller.signal.aborted){setNativeReports(data.items);setNativeNext(data.hasNext);setNativeError('');}}).catch(()=>{if(!controller.signal.aborted){setNativeReports([]);setNativeNext(false);setNativeError('Could not load native reports.');}});
  const load=async()=>{
   try{return await request<{items:CompletedFeasibility[];hasNext:boolean;totals:OutcomeTotals}>('?'+sp,{signal:controller.signal});}
   catch(error){
    if(!exactCode||controller.signal.aborted)throw error;
    await new Promise(resolve=>setTimeout(resolve,650));
    if(controller.signal.aborted)throw error;
    return request<{items:CompletedFeasibility[];hasNext:boolean;totals:OutcomeTotals}>('?'+sp,{signal:controller.signal});
   }
  };
  void load()
   .then(data=>{if(!controller.signal.aborted){setItems(data.items);setHasNext(data.hasNext);setTotals(data.totals);}})
   .catch(e=>{if(!controller.signal.aborted){setItems([]);setHasNext(false);setTotals(null);setError(message(e));}})
   .finally(()=>{if(!controller.signal.aborted)setLoading(false);});},170);
  return()=>{clearTimeout(timer);controller.abort();};
 },[addedFrom,addedTo,addedError,q,linkedCode,person,domain,modality,complexity,status,outcomeFilter,page,revision,tieMin,tieMax,conferenceFrom,conferenceTo,expiryFrom,expiryTo,targetVenue,expiringSoon]);
 useEffect(()=>{
  if(linkedCode&&linkedCode===q)return;
  const controller=new AbortController();
  const refresh=()=>void request<{items:FeasibilityNotice[]}>('/notices',{signal:controller.signal})
   .then(data=>{if(!controller.signal.aborted){setNotices(data.items);setInboxError('');}})
   .catch(()=>{if(!controller.signal.aborted)setInboxError('Could not load notifications.');});
  refresh();const timer=setInterval(refresh,30000);return()=>{controller.abort();clearInterval(timer);};
 },[revision,linkedCode,Boolean(linkedCode&&linkedCode===q)]);
 const resetFilters=()=>{setQ('');setAddedFrom('');setAddedTo('');setPerson('');setDomain('');setModality('');setComplexity('');setStatus('');setOutcomeFilter('');setTieMin('');setTieMax('');setConferenceFrom('');setConferenceTo('');setExpiryFrom('');setExpiryTo('');setTargetVenue('');setExpiringSoon(false);setPage(1);};
 const unread=notices.filter(n=>n.read_at===null).length;
 async function add(event:FormEvent<HTMLFormElement>){
  event.preventDefault();const values=new FormData(event.currentTarget);const val=(key:string)=>String(values.get(key)??'');
  setBusy(true);setError('');setFeedback('');
  try{
   const file=values.get('reportFile');
   let uploadedReport:{filename:string;content:string}|undefined;
   if(file instanceof File&&file.name){
    if(!/\.(txt|md)$/i.test(file.name)||file.size>64000)throw new Error('Upload a .txt or .md report of 64 KB or less, or link a Google Doc.');
    const content=await file.text();if(!content.trim()||content.length>16000)throw new Error('The report must be 1–16,000 characters, or link a Google Doc.');
    uploadedReport={filename:file.name,content};
   }
   const choice=staffQualitySchema.safeParse(val('staffQuality'));
   if(!choice.success)throw new Error('Choose Good, Poor, Failed, or Weak before saving the report.');
   const email=recipients(val('emailNotify')),previewFields=previewInput(values);
   const draft=rich&&email.length&&!studyEmailNeedsLinkOnly(previewFields)?studyEmailText(previewFields):undefined;
   if(draft&&preview&&(preview.text!==draft||preview.to!==email.join(', '))){setError('Review the email preview before saving with details.');return;}
   const result=await request<{id:string;projectCode:string;notified:number;emailQueued:number;detailsReplacedWithLink?:boolean;intakeReview?:string[]}>('',json('POST',{
    projectCode:val('code').trim()||undefined,title:val('title'),modalities:values.getAll('modalities'),complexity:val('complexity')||null,domain:val('domain'),reportUrl:val('report').trim()||undefined,uploadedReport,
    datasetUrl:val('dataset'),staffQuality:choice.data,summary:val('summary'),performedBy:val('performedBy'),tieMonths:tie(values.get('tieMonths')),tieBasis:val('tieBasis')||undefined,tieEvidence:val('tieEvidence'),
    notify:recipients(val('notify')),emailNotify:email,emailMode:rich?'details':'link',emailPreview:preview?draft:undefined,skipEmailPreview:rich&&!preview,
    comment:val('comment'),reportText:val('reportText'),resources:parseResources(values.get('resources')),
   }));
   setCreating(false);setIntake(null);setManual(false);setPaste(false);setPdfText('');setPdfNote('');setCode('');setRich(false);setPreview(null);resetFilters();setQ(result.projectCode);
   setFeedback([result.projectCode+' added.',result.notified?result.notified+' in-app notification(s) created.':'',
    result.detailsReplacedWithLink?'The study was saved in full. Email contains only the sign-in link; study details stayed in the app.':result.emailQueued?result.emailQueued+' email notification(s) queued. Check email status on the study.':'',...(result.intakeReview??[])].filter(Boolean).join(' '));
   setRevision(x=>x+1);
  }catch(e){setError(message(e));}finally{setBusy(false);}
 }
 async function saveDetails(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(!details)return;
  const form=new FormData(event.currentTarget);
  setBusy(true);setError('');setFeedback('');
  try{
   await request('/'+details.id+'/details',json('PATCH',{revision:details.revision,title:value(form,'title'),domain:value(form,'domain'),reportUrl:value(form,'reportUrl')||undefined,modalities:form.getAll('modalities'),complexity:value(form,'complexity')||null,performedBy:String(form.get('performedBy')??''),tieMonths:tie(form.get('tieMonths')),comment:value(form,'comment'),reportText:value(form,'reportText'),resources:parseResources(form.get('resources'))}));
   setFeedback(details.project_code+' details saved.');setDetails(null);setRevision(x=>x+1);
  }catch(e){setError(message(e));}finally{setBusy(false);}
 }
 async function assign(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(!selected)return;
  const form=new FormData(event.currentTarget);const studentName=selected.student_name?null:value(form,'student');
  setBusy(true);setError('');setFeedback('');
  try{
   await request('/'+selected.id+'/assignment',json('PATCH',{studentName,revision:selected.revision,comment:value(form,'comment')}));
   setFeedback(studentName?'Assigned '+selected.project_code+'.':selected.project_code+(rating(selected)!=='good'?' was released and remains available for reference.':' is available again.'));
   setSelected(null);setRevision(x=>x+1);
  }catch(e){setError(message(e));}finally{setBusy(false);}
 }
 async function saveOutcome(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(!editingOutcome)return;
  const form=new FormData(event.currentTarget);const staffQuality=form.get('staffQuality') as StaffQuality;
  if(staffQuality===rating(editingOutcome)&&!value(form,'comment')){setEditingOutcome(null);return;}
  setBusy(true);setError('');setFeedback('');
  try{
   await request('/'+editingOutcome.id+'/outcome',json('PATCH',{staffQuality,revision:editingOutcome.revision,comment:value(form,'comment')}));
   setFeedback(editingOutcome.project_code+' marked '+staffQualities[staffQuality]+'.');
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
   <button className="primary" disabled={busy} onClick={()=>{setCreating(!creating);setIntake(null);setManual(false);setPaste(false);setPdfText('');setPdfNote('');setPlanning(null);setPublication(null);setSelected(null);setEditingOutcome(null);setDetails(null);setError('');}}>{creating?'Close form':'Add completed study'}</button>
   <button className="quiet" type="button" onClick={()=>void openReservations()}>{showReserve?'Close ID reservations':'Reserve project IDs'}</button></header>
  {showReserve&&<section className="panel" aria-label="Project ID reservations"><h2>Reserve project IDs</h2><p className="muted">Reserve up to 50 at a time. An ID can be attached to one study and is never reused.</p>
   <form onSubmit={reserve}><label>How many IDs?<input name="count" type="number" min="1" max="50" defaultValue="1" required/></label><button className="primary" disabled={reserving}>{reserving?'Reserving…':'Reserve IDs'}</button></form>
   {reserveError&&<p role="alert">{reserveError}</p>}
   {reserved.length>0&&<p role="status">Reserved IDs: {reserved.map(c=><button className="quiet" type="button" key={c} onClick={()=>{setCode(c);setManual(true);setIntake(null);setCreating(true);setDetails(null);setPlanning(null);setPublication(null);setEditingOutcome(null);setSelected(null);setPreview(null);setShowReserve(false);}}>{c}</button>)}</p>}</section>}

  {feedback&&<p className="notice" role="status">{feedback}</p>}
  {error&&<p className="notice error" role="alert">{error} <button type="button" className="quiet" disabled={busy} onClick={()=>{setError('');setSelected(null);setEditingOutcome(null);setDetails(null);setRevision(x=>x+1);}}>Refresh list</button></p>}
   {creating&&!manual&&!intake&&<form className="panel" onSubmit={extract} aria-label="Import feasibility report">
    <h2>Import a feasibility report</h2>
    <p className="muted">Add both links and choose a staff rating. The app fills in the title, category, and TIE where it has evidence. If it can’t read the report, it still saves the study. To help it read a private report or PDF, optionally add the file or paste the text below.</p>
    <label>Report URL (Google Doc or Drive file)<input name="report" type="url" required maxLength={1500}/></label>
    <label>Dataset URL<input name="dataset" type="url" required maxLength={1500}/></label>
    <button type="button" className="quiet" onClick={()=>setPaste(!paste)}>{paste?'Hide report excerpt':'Use a private report or PDF'}</button>
    {paste&&<>
     <label>Read a report file<input type="file" accept=".pdf,.txt,.md,application/pdf,text/plain,text/markdown" disabled={busy||pdfReading} onChange={e=>{void readPdf(e.currentTarget.files?.[0]);e.currentTarget.value='';}}/></label>
     <p className="muted">The report file stays on this device. Only its extracted text is sent to Feasibility Automator when you submit or review the report.</p>
     {(pdfReading||pdfNote)&&<p role="status">{pdfReading?'Reading PDF…':pdfNote}</p>}
     <label>Report excerpt<textarea name="excerpt" maxLength={16000} value={pdfText} onChange={e=>setPdfText(e.target.value)}/></label>
    </>}
    <label>Staff rating<select name="staffQuality" required defaultValue=""><option value="" disabled>Choose Good, Poor, Failed, or Weak</option>{staffQualityOptions}</select></label>
    <details><summary>Enter title or category (optional)</summary><label>Project title<input name="title" maxLength={160}/></label><label>Category<input name="domain" maxLength={80}/></label></details>
    <button className="primary" disabled={busy||pdfReading}>{busy?'Working…':'Submit feasibility'}</button>
    <button className="quiet" type="submit" value="review" formNoValidate disabled={busy||pdfReading}>Review before submitting</button>
    <button className="quiet" type="button" disabled={busy} onClick={()=>{setError('');setManual(true);}}>Use manual entry</button>
   </form>}
  {creating&&(manual||intake)&&<form className="panel" onSubmit={add} aria-label="Add completed study">
   <h2>{intake?'Review imported study':'Add a completed study'}</h2>
   {intake&&<div role="status"><ul>{intake.review.map(note=><li key={note}>{note}</li>)}</ul><button type="button" className="quiet" onClick={()=>setIntake(null)}>Start over</button></div>}<p className="muted">Save links to the completed feasibility report and dataset, including studies that did not pan out. This does not start training or change file sharing.</p>
   <div className="toolbar">
    <label>Project ID<input name="code" value={code} onChange={e=>setCode(e.target.value)} placeholder="Assigned on save (or enter a reserved or existing ID)" maxLength={64}/></label>
    <label>Project title<input name="title" defaultValue={intake?.title??''} maxLength={160} placeholder="Filled from the report when available"/></label>
    <label>Domain{intake?<select name="domain" aria-label="Domain" defaultValue={intake.domain}><option value="">Choose a catalog domain</option>{intake.domains.map(d=><option key={d}>{d}</option>)}</select>:<input name="domain" maxLength={80} placeholder="e.g., Edge AI"/>}</label>
   </div>
   <ClassificationFields suggested={intake?.modalities.length?intake.modalities:intake?['Other']:undefined}/>
   <label>Staff rating<select name="staffQuality" required defaultValue={intake?.staffQuality??''} onChange={()=>setPreview(null)}><option value="" disabled>Choose Good, Poor, Failed, or Weak</option>{staffQualityOptions}</select></label>
   <StudyDetailsFields performedBy={intake?.performedBy}/>
   <div className="toolbar">
    <label>Project basis for TIE<select name="tieBasis" defaultValue={intake?.basis??''}><option value="">Needs review</option>{Object.entries(basisLabels).map(([k,l])=><option key={k} value={k}>{l}</option>)}</select></label>
    <label>TIE basis evidence<input name="tieEvidence" defaultValue={intake?.basisEvidence??''} maxLength={600} placeholder="For example: two public datasets merged into one training set"/></label>
   </div>
   <p className="muted">If the basis is known, expiry is computed when the study is submitted. Otherwise, review the evidence after saving.</p>
   <p className="muted">If you enter your own native report’s Project ID, you can leave both report fields blank to use the original report.</p>
   <label>Feasibility report (Google Doc or Drive file link)<input name="report" type="url" defaultValue={intake?.reportUrl??''} required={!!intake} maxLength={1500}/></label>
   <label>Or upload a report (.txt or .md, up to 16,000 characters)<input name="reportFile" type="file" accept=".txt,.md,text/plain,text/markdown"/></label>
   <label>Dataset link<input name="dataset" type="url" required defaultValue={intake?.datasetUrl??''} maxLength={1500}/></label>
   <label>Summary (optional)<textarea name="summary" defaultValue={intake?.summary??''} maxLength={1600}/></label>
   <label>Comment (optional)<textarea name="comment" maxLength={1200}/></label>
   <SearchMaterials/>
   <fieldset><legend>Notifications (optional)</legend>
    <label>In-app staff notifications<input name="notify" placeholder="Staff emails, separated by commas" maxLength={3100}/></label>
    <p className="muted">In-app recipients must have signed in before.</p>
    <label>Email staff or a group alias<input name="emailNotify" placeholder="Staff or group addresses, separated by commas" maxLength={3100}/></label>
    <p className="muted">Email recipients do not need a Feasibility account to receive the notice. Use a Pyxeda, Schovia, or AIClub address. The group must accept mail from feasibility@schovia.work. Email never grants access to the app or files.</p>
    <label><input type="checkbox" checked={rich} onChange={e=>{setRich(e.target.checked);setPreview(null);}}/> Include study details and this comment in the email</label>
    {rich&&<p className="muted">If the details contain a link, email address, or possible key, the study still saves. The notice contains only the sign-in link.</p>}
    {rich&&<><button className="quiet" type="button" onClick={e=>{const form=e.currentTarget.form;if(form?.reportValidity()){const v=new FormData(form);const fields=previewInput(v),linkOnly=studyEmailNeedsLinkOnly(fields);setPreview({text:linkOnly?linkOnlyStudyEmail:studyEmailText(fields),to:recipients(value(v,'emailNotify')).join(', '),linkOnly});}}}>Preview email</button>
    {preview&&<section aria-label="Email preview"><p>To: {preview.to||'No recipients yet'}</p><p>Subject: New completed study in Feasibility</p><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{preview.text}</pre><p className="muted">{preview.linkOnly?'The study will be saved in full. The email only includes the sign-in link because the details contain a link, address, or possible key.':'Saving queues these details for the entered recipients, with the final ID. The automatic group notice stays link-only.'}</p></section>}</>}
   </fieldset>
   <button className="primary" disabled={busy}>{busy?'Saving…':'Save completed study'}</button>
  </form>}
  <details className="panel"><summary>My notifications{unread?' ('+unread+' unread)':''}</summary>
   {inboxError&&<p className="notice error" role="alert">{inboxError}</p>}
   {notices.length===0?<p className="muted">No notifications yet.</p>:<ul>{notices.map(n=><li key={n.project_id}><button className="quiet" onClick={()=>void openNotice(n)}>{!n.read_at?'New: ':''}{n.title} · {n.project_code}</button></li>)}</ul>}
  </details>
  <nav className="toolbar" aria-label="Feasibility library views">
   <button className={expiringSoon?'quiet':'primary'} type="button" aria-pressed={!expiringSoon} onClick={()=>{setExpiringSoon(false);setPage(1);}}>All projects</button>
   <button className={expiringSoon?'primary':'quiet'} type="button" aria-pressed={expiringSoon} onClick={()=>{setPage(1);setExpiringSoon(true);}}>Expiring Soon</button>
   {expiringSoon&&<p className="muted">Projects reaching their effective TIE expiry today or within 30 days (UTC), soonest first.</p>}
  </nav>
  <section className="panel study-filters" aria-label="Filter completed studies"><div className="study-filter-header"><h2>Filter projects</h2><button type="button" className="quiet" onClick={resetFilters}>Clear filters</button></div><div className="study-filter-grid">
   <label>Search projects<input type="search" maxLength={120} value={q} onChange={e=>{setQ(e.target.value);setPage(1);}} placeholder="Keywords, title, or project ID"/></label>
   <label>Feasibility by or added by<input type="search" value={person} maxLength={120} onChange={e=>{setPerson(e.target.value);setPage(1);}} placeholder="Name or uploader email"/></label>
   <label>Outcome<select aria-label="Filter by staff rating" value={outcomeFilter} onChange={e=>{setOutcomeFilter(e.target.value);setPage(1);}}><option value="">All ratings</option>{staffQualityOptions}</select></label>
   <label>Date added from<input type="date" min="1900-01-01" max="9999-12-31" value={addedFrom} aria-invalid={!!addedError} aria-describedby="study-added-help" onChange={e=>{setAddedFrom(e.target.value);setPage(1);}}/></label>
   <label>Date added through<input type="date" min="1900-01-01" max="9999-12-31" value={addedTo} aria-invalid={!!addedError} aria-describedby="study-added-help" onChange={e=>{setAddedTo(e.target.value);setPage(1);}}/></label>
  </div>
  <p id="study-added-help" className="muted">Dates are inclusive and use UTC. Leave either date blank for an open range.</p>
  {addedError&&<p className="notice error" role="alert">{addedError}</p>}
  <details className="study-more-filters"><summary>More filters{moreFilters.length?` (${moreFilters.length} active)`:''}</summary>
   <fieldset><legend>Project and assignment</legend><div className="study-filter-grid">
   <label>Modality<select value={modality} onChange={e=>{setModality(e.target.value);setPage(1);}}><option value="">All modalities</option>{modalities.map(m=><option key={m}>{m}</option>)}</select></label>
   <label>Complexity<select value={complexity} onChange={e=>{setComplexity(e.target.value);setPage(1);}}><option value="">All complexity levels</option>{complexities.map(c=><option key={c}>{c}</option>)}</select></label>
   <label>Domain<input value={domain} maxLength={80} onChange={e=>{setDomain(e.target.value);setPage(1);}} placeholder="All domains"/></label>
   <label>Status<select aria-label="Assignment status" value={status} onChange={e=>{setStatus(e.target.value);setPage(1);}}><option value="">All statuses</option><option value="available">Ready to assign</option><option value="assigned">Assigned</option></select></label>
   </div></fieldset>
   <fieldset><legend>Publication and TIE</legend><div className="study-filter-grid">
   <label>Minimum legacy TIE (months)<input type="number" min="0.1" max="120" step="any" value={tieMin} onChange={e=>{setTieMin(e.target.value);setPage(1);}}/></label>
   <label>Maximum legacy TIE (months)<input type="number" min="0.1" max="120" step="any" value={tieMax} onChange={e=>{setTieMax(e.target.value);setPage(1);}}/></label>
   <label>Conference deadline from<input type="date" value={conferenceFrom} onChange={e=>{setConferenceFrom(e.target.value);setPage(1);}}/></label>
   <label>Conference deadline through<input type="date" value={conferenceTo} onChange={e=>{setConferenceTo(e.target.value);setPage(1);}}/></label>
   <label>TIE expiry from<input type="date" value={expiryFrom} onChange={e=>{setExpiryFrom(e.target.value);setPage(1);}}/></label>
   <label>TIE expiry through<input type="date" value={expiryTo} onChange={e=>{setExpiryTo(e.target.value);setPage(1);}}/></label>
   <label>Target venue<input type="search" maxLength={120} value={targetVenue} onChange={e=>{setTargetVenue(e.target.value);setPage(1);}} placeholder="Search staff and Automator targets"/></label>
   </div></fieldset>
  </details>
  {moreFilters.length>0&&<ul className="study-filter-tags" aria-label="Active additional filters">{moreFilters.map(name=><li key={name}>{name}</li>)}</ul>}
  </section>
  {details&&<form className="panel" onSubmit={saveDetails} aria-label="Edit study details" key={details.id}>
   <h2>Edit study details</h2><p>{details.project_code}</p>
   <label>Project title<input name="title" defaultValue={details.title} maxLength={160} required/></label>
   <label>Category<input name="domain" defaultValue={details.domain} maxLength={80} required/></label>
   <p><a href={details.report_url} target="_blank" rel="noopener noreferrer">Open feasibility report</a> · <a href={details.dataset_url} target="_blank" rel="noopener noreferrer">Open dataset</a></p>
   <label>Replace report link (optional)<input name="reportUrl" type="url" maxLength={1500}/></label>
   <ClassificationFields study={details}/>
   <StudyDetailsFields study={details}/>
   <label>Comment on this update<textarea name="comment" maxLength={1200}/></label><SearchMaterials study={details}/><StudyComments id={details.id}/>
   <p className="muted">TIE is the estimated window for novelty. The dated novelty review and conference planning stay under Plan TIE &amp; conferences.</p>
   <div className="toolbar"><button className="primary" disabled={busy}>{busy?'Saving…':'Save study details'}</button><button type="button" className="quiet" disabled={busy} onClick={()=>setDetails(null)}>Cancel</button></div>
  </form>}
  {editingOutcome&&<form className="panel" onSubmit={saveOutcome} aria-label="Edit outcome" key={editingOutcome.id}>
   <h2>Edit outcome</h2><p>{editingOutcome.title} · {editingOutcome.project_code}</p>
   <label>Staff rating<select name="staffQuality" defaultValue={rating(editingOutcome)} disabled={busy}>{staffQualityOptions}</select></label>
   <label>Comment on this update<textarea name="comment" maxLength={1200}/></label>
   <p className="muted">Poor, Failed, and Weak studies stay searchable for reference and cannot be newly assigned. This does not release existing assignments.</p>
   <div className="toolbar"><button className="primary" disabled={busy}>{busy?'Saving…':'Save outcome'}</button><button type="button" className="quiet" disabled={busy} onClick={()=>setEditingOutcome(null)}>Cancel</button></div>
  </form>}
  {selected&&<form className="panel" onSubmit={assign} aria-label="Student assignment">
   <h2>{selected.student_name?'Release assignment':'Assign to a student'}</h2>
   <p>{selected.title} · {selected.project_code}</p>
   {selected.student_name?<p>Release the assignment for <strong>{selected.student_name}</strong>{rating(selected)!=='good'?'?':' and make this study available again?'}</p>:<label>Student name<input name="student" required maxLength={120}/></label>}
   <label>Comment on this update<textarea name="comment" maxLength={1200}/></label>
   <p className="muted">This records the assignment in Feasibility only. It does not contact the student or give them file access.</p>
   <div className="toolbar"><button className="primary" disabled={busy}>{selected.student_name?'Release assignment':'Confirm assignment'}</button><button type="button" className="quiet" disabled={busy} onClick={()=>setSelected(null)}>Cancel</button></div>
  </form>}
  {publication&&<StudyPublication key={publication.id} project={publication} close={()=>setPublication(null)} changed={()=>setRevision(x=>x+1)}/>}
  {planning&&<FeasibilityPlanning key={planning.id} project={planning} close={()=>setPlanning(null)} saved={()=>{setPlanning(null);setPublication(null);setFeedback(planning.project_code+' planning saved.');setRevision(x=>x+1);}}/>}
  {!loading&&totals&&<section className="panel" aria-label="Completed project totals"><strong>Listed projects matching filters</strong>
   <p className="muted">{totals.successful+totals.unsuccessful+totals.not_assessed} projects</p></section>}
  {addedError?null:loading?<p role="status">Loading studies…</p>:!items.length?<p className="panel muted">No completed studies match these filters.</p>:<div className="table-wrap"><table><thead>
   <tr><th>Project</th><th>Domain &amp; modality</th><th>Materials</th><th>Date added</th><th>Outcome</th><th>Assignment</th><th>Actions</th></tr></thead><tbody>
   {items.map(r=><tr key={r.id}><td><strong>{r.title}</strong><p className="muted">{r.project_code}</p>{r.summary&&<p>{r.summary}</p>}{(r.comment_count??0)>0&&<p className="muted">{r.comment_count} update comment(s)</p>}{r.keywords&&<details><summary>Search keywords</summary><p>{r.keywords.split(' ').join(' · ')}</p></details>}{r.performed_by&&<p>Feasibility by {r.performed_by}</p>}{r.tie_months!==null&&r.tie_months!==undefined&&<p>Legacy estimate: {r.tie_months} {r.tie_months===1?'month':'months'}</p>}
    {r.effective_expiry&&<p><strong>TIE expiry:</strong> <time dateTime={r.effective_expiry}>{r.effective_expiry}</time></p>}{(r.staff_venue||r.model_venue)&&<p>Target venue: {r.staff_venue??r.model_venue}{r.staff_venue&&r.model_venue&&r.staff_venue!==r.model_venue?' · Automator: '+r.model_venue:''}</p>}{r.email_total>0&&<div><p className="muted">Email: {r.email_accepted}/{r.email_total} accepted by mail service{r.email_issue>0?' · '+r.email_issue+' need checking':''}.</p>
     {r.email_accepted+r.email_issue<r.email_total&&<button className="quiet" type="button" onClick={()=>setRevision(x=>x+1)}>Refresh email status</button>}</div>}</td><td>{r.domain}<p className="muted">{(r.modalities??[r.modality]).join(' · ')}</p>{r.complexity&&<p className="muted">Complexity: {r.complexity}</p>}</td>
    <td><a href={r.report_url} target="_blank" rel="noopener noreferrer">Report</a>{' · '}<a href={r.dataset_url} target="_blank" rel="noopener noreferrer">Dataset</a>{linked(r.resource_links).length>0&&<ul>{linked(r.resource_links).map((l,i)=><li key={i}><a href={l.url} target="_blank" rel="noopener noreferrer">{l.label}</a></li>)}</ul>}<TeacherPrep project={r}/></td>
    <td><time dateTime={r.created_at}>{r.created_at.slice(0,10)}</time></td><td>{staffQualities[rating(r)]}</td><td>{r.student_name?'Assigned to '+r.student_name:rating(r)!=='good'?'Reference only':'Available'}{!r.student_name&&rating(r)==='good'&&<PitchStatus id={r.id} source="staff" value={r.pitch_status??null} onSaved={()=>setRevision(x=>x+1)}/>}</td>
    <td>{(r.student_name||rating(r)==='good')&&<button className="quiet" type="button" disabled={busy} aria-label={(r.student_name?'Release ':'Assign ')+r.title} onClick={()=>{setSelected(r);setPlanning(null);setPublication(null);setEditingOutcome(null);setCreating(false);setDetails(null);setError('');}}>{r.student_name?'Release':'Assign'}</button>}
    <button className="quiet" type="button" disabled={busy} aria-label={'Edit details for '+r.title} onClick={()=>{setDetails(r);setPlanning(null);setPublication(null);setSelected(null);setEditingOutcome(null);setCreating(false);setError('');}}>Edit details</button>
    <button className="quiet" type="button" disabled={busy} aria-label={'Edit outcome for '+r.title} onClick={()=>{setEditingOutcome(r);setPlanning(null);setPublication(null);setSelected(null);setCreating(false);setDetails(null);setError('');}}>Edit outcome</button>
    <button className="quiet" type="button" aria-label={'TIE and publication for '+r.title} onClick={()=>{setPlanning(null);setPublication(r);setEditingOutcome(null);setSelected(null);setCreating(false);setDetails(null);setError('');}}>TIE &amp; publication</button>
    {rating(r)==='good'&&<button className="quiet" type="button" disabled={busy} aria-label={'Plan '+r.title} onClick={()=>{setPublication(null);setPlanning(r);setEditingOutcome(null);setSelected(null);setCreating(false);setDetails(null);setError('');}}>Plan TIE &amp; conferences</button>}</td></tr>)}</tbody></table></div>}
  {nativeError&&<p role="status">{nativeError}</p>}
  {!loading&&nativeReports.length>0&&<section className="panel" aria-label="Native feasibility reports"><h2>Successful runs not yet listed</h2><p className="muted">These reports keep their existing access. The owner can add a study to the library using its existing ID.</p>
   <ul>{nativeReports.map(r=><li key={r.id}><strong>{r.code}</strong>{' · '}{r.name}{' · '}<a href={'/api/feasibility/runs/'+encodeURIComponent(r.id)+'/deliverables/feasibility-report.pdf'}>PDF report</a>
    {r.can_link===1&&<button className="quiet" type="button" onClick={()=>{setCode(r.code);setManual(true);setIntake(null);setCreating(true);setDetails(null);setPlanning(null);setPublication(null);setEditingOutcome(null);setSelected(null);setPreview(null);window.scrollTo(0,0);}}>Add to library</button>}</li>)}</ul></section>}
  {(page>1||hasNext||nativeNext)&&<nav className="toolbar" aria-label="Completed studies pages"><button type="button" disabled={page===1||loading} onClick={()=>setPage(x=>x-1)}>Previous</button><span>Page {page}</span><button type="button" disabled={(!hasNext&&!nativeNext)||loading} onClick={()=>setPage(x=>x+1)}>Next</button></nav>}
 </>;
}
