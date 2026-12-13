import {useEffect,useRef,useState} from 'react';
import {zipSync} from 'fflate';
import {uploadDataset} from '../dataset-upload';
import {MAX_FOLDER_BYTES} from '../../shared/multipart-upload';
import {HOSTED_ZIP_LIMIT,type DetectionDraft,type DetectionStatus} from '../../shared/hosted-detection'
import {pilotImageChoices,pilotImageLimit} from '../../shared/hosted-detection';

type Mode=DetectionDraft['mode'];type Model=DetectionDraft['model'];
type CloudConfig={enabled:boolean;models:Model[];maximumConcurrentRuns:number};
type Job={id:string;phase:DetectionStatus;input:DetectionDraft;bytes?:number;detail?:string;completedEpochs?:number;runningEpochs?:number;approxSeconds?:number;hasReceipt:boolean;canResume:boolean};
const labels:Record<Model,string>={'yolox-nano':'YOLOX-Nano · scratch baseline','yolov8n':'YOLOv8n','yolo26n':'YOLO26n','yolo26s':'YOLO26s'};
const active=['queued','starting','running','cancelling'];
const root='/api/detection/runs';
const request=(data:unknown):RequestInit=>({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
async function api(path:string,init?:RequestInit):Promise<any>{
 const r=await fetch(path,{...init,credentials:'same-origin'});
 if(!r.ok){const e=await r.json().catch(()=>null) as {error?:string}|null;throw new Error(e?.error??'The cloud detection service could not be reached.');}
 return r.json();
}
function errorText(e:unknown){return e instanceof Error?e.message:'The cloud check could not be prepared.';}
async function makeZip(files:readonly File[]){
 if(!files.length)throw new Error('Choose an annotated dataset.');
 if(files.length===1&&/\.zip$/i.test(files[0].name)){
  if(files[0].size>HOSTED_ZIP_LIMIT)throw new Error('Choose a ZIP within the 2 GiB cloud upload limit.');
  return files[0];
 }
 const total=files.reduce((n,f)=>n+f.size,0);
 if(total>MAX_FOLDER_BYTES||files.length>20000)throw new Error('Choose a ZIP for folders above 100 MiB or 20,000 entries.');
 const map:Record<string,Uint8Array>=Object.create(null);
 for(const file of files){
  const name=file.webkitRelativePath||file.name;
  if(Object.hasOwn(map,name))throw new Error('Two selected files have the same relative name.');
  map[name]=new Uint8Array(await file.arrayBuffer());
 }
 return new Blob([new Uint8Array(zipSync(map,{level:0}))],{type:'application/zip'});
}
export function HostedDetection({files,onReport}:{files:readonly File[];onReport:(report:Record<string,unknown>)=>void}){
 const [cfg,setCfg]=useState<CloudConfig>(),[jobs,setJobs]=useState<Job[]>([]),[id,setId]=useState('');
 const [mode,setMode]=useState<Mode>('preflight'),[model,setModel]=useState<Model>('yolo26n');
 const [size,setSize]=useState<320|416|640>(320),[epochs,setEpochs]=useState(10);
 const [name,setName]=useState(''),[classes,setClasses]=useState(''),[scope,setScope]=useState(200);
 const [groupFile,setGroupFile]=useState<File>(),[manifestFile,setManifestFile]=useState<File>();
 const [reviewed,setReviewed]=useState(false),[removeOverlap,setRemoveOverlap]=useState(false);
 const [busy,setBusy]=useState(''),[error,setError]=useState(''),[confirmed,setConfirmed]=useState(false);
 const mounted=useRef(true);
 useEffect(()=>{
  mounted.current=true;const controller=new AbortController();
  void api('/api/detection/config',{signal:controller.signal}).then((v:CloudConfig)=>{
   if(controller.signal.aborted)return;setCfg(v);if(v.models.length)setModel(v.models.includes('yolo26n')?'yolo26n':v.models[0]);
  }).catch(e=>{if(!controller.signal.aborted)setError(errorText(e));});
  return()=>{mounted.current=false;controller.abort();};
 },[]);
 const refresh=async()=>{if(cfg?.enabled){const r=await api(root) as {runs:Job[]};if(mounted.current)setJobs(r.runs);}};
 const fullModels=cfg?.models.filter(m=>m!=='yolox-nano')??[];
 const effectiveScope=Math.min(scope,pilotImageLimit(model));
 const offered=mode==='full'?fullModels:cfg?.models??[];
 const running=jobs.some(j=>active.includes(j.phase));
 useEffect(()=>{
  if(!cfg?.enabled)return;
  let stop=false;const ctrl=new AbortController();
  const read=async()=>{try{const r=await api(root,{signal:ctrl.signal}) as {runs:Job[]};if(!stop)setJobs(r.runs);}catch{/* A short outage does not erase a durable run. */}};
  void read();const timer=setInterval(read,running?2500:8500);
  return()=>{stop=true;ctrl.abort();clearInterval(timer);};
 },[cfg?.enabled,running]);
 async function submit(){
  setError('');setBusy('Preparing dataset…');
  let created:string|undefined,sealed=false;
  try{
   if(mode!=='preflight'&&!confirmed)throw new Error('Confirm the bounded cloud training request first.');
   if(manifestFile&&groupFile)throw new Error('Choose a reviewed manifest or a reviewed groups CSV, not both.');
   const archive=await makeZip(files);
   const ordered=classes.split(',').map(v=>v.trim()).filter(Boolean);
   const draft:DetectionDraft={name:name.trim()||(files[0]?.name??'Detection').slice(0,100),model,mode,imageSize:size,epochs:mode==='full'?epochs:1,maxImagesPerSplit:mode==='pilot'?effectiveScope:0,reviewedGroups:reviewed,removeOverlap,...(ordered.length?{classes:ordered}:{})};
   const row=await api(root,request(draft));created=String(row.id);setId(created);
   await uploadDataset(api,created,archive,(done,total)=>setBusy(`Uploading ZIP · ${Math.round(done*100/total)}%`),root);
   sealed=true;
   for(const [kind,file] of [['manifest.json',manifestFile],['groups.csv',groupFile]] as const)if(file){
    setBusy('Uploading split metadata…');await api(`${root}/${created}/inputs/${kind}`,{method:'PUT',headers:{'Content-Type':'application/octet-stream'},body:file});
   }
   setBusy('Requesting the cloud slot…');await api(`${root}/${created}/start`,request({}));await refresh();
   setConfirmed(false);
  }catch(e){
   if(created&&!sealed)await api(`${root}/${created}`,{method:'DELETE'}).catch(()=>undefined);
   if(created&&sealed&&((manifestFile||groupFile)))setError(errorText(e)+' If split metadata was not uploaded, delete the draft and try again.');
   else setError(errorText(e));await refresh().catch(()=>undefined);
  }finally{setBusy('');}
 }
 async function action(job:Job,verb:'start'|'resume'|'cancel'|'delete'|'results'){
  setBusy(verb==='results'?'Reading results…':'Updating cloud run…');setError('');
  try{
   if(verb==='results'){onReport(await api(`${root}/${job.id}/results`));return;}
   if(verb==='delete')await api(`${root}/${job.id}`,{method:'DELETE'});
   else await api(`${root}/${job.id}/${verb}`,request({}));
   await refresh();
  }catch(e){setError(errorText(e));}finally{setBusy('');}
 }
 return <section className="panel det-panel" aria-label="Cloud object detection">
  <p className="det-step">Cloud execution</p><h2>Run on Cloudflare</h2>
  {!cfg?.enabled?<p className="notice">{cfg?'The hosted detector is not enabled in this environment. No cloud training job can start yet.':'Checking the cloud runner…'}</p>:<>
  <p>Cloudflare validates and trains on your private upload. The detection queue uses one isolated CPU slot. Nothing runs until you start it.</p>
  <form onSubmit={e=>{e.preventDefault();void submit();}}>
   <div className="det-fields">
    <label>Run name<input maxLength={100} value={name} onChange={e=>setName(e.currentTarget.value)}/></label>
    <label>Cloud run type<select value={mode} onChange={e=>{const next=e.currentTarget.value as Mode;setMode(next);if(next==='full'&&model==='yolox-nano'&&fullModels.length)setModel(fullModels[0]);setConfirmed(false);}}>
     <option value="preflight">Dataset validation only</option><option value="pilot" disabled={!cfg.models.length}>Quick pilot · one epoch</option><option value="full" disabled={!fullModels.length}>Full run · checkpointed sections</option>
    </select></label>
    {mode!=='preflight'&&<><label>Cloud detector<select value={model} onChange={e=>{setModel(e.currentTarget.value as Model);setConfirmed(false);}}>
     {offered.map(model=><option key={model} value={model}>{labels[model]}</option>)}
    </select></label><label>Cloud image size<select value={size} onChange={e=>setSize(Number(e.currentTarget.value) as typeof size)}>{[320,416,640].map(n=><option key={n} value={n}>{n} px</option>)}</select></label></>}
   </div>
   {mode==='pilot'&&<p className="notice">Validation only. Test is reserved and remains unscored. The cap limits training and validation, not ZIP upload or dataset checks. For a faster first pass, use a smaller scene-reviewed ZIP. CPU budget: up to 15 minutes.{model==='yolox-nano'&&' This is a scratch-initialized YOLOX baseline, not YOLO26n or a pretrained quality estimate.'}</p>}
   {!fullModels.length&&<p className="muted">Full training requires a cloud runtime with approved model weights and checkpoint support.</p>}
   {mode==='pilot'&&<label>Cloud pilot image cap per split<select value={effectiveScope} onChange={e=>setScope(Number(e.currentTarget.value))}>{pilotImageChoices.filter(n=>n<=pilotImageLimit(model)).map(n=><option key={n}>{n}</option>)}</select></label>}
   {mode==='full'&&<><p className="notice">A section targets one hour, then stops at a saved epoch. Continue explicitly; test is scored only at the end.</p>
   <label>Cloud full run epochs<select value={epochs} onChange={e=>setEpochs(Number(e.currentTarget.value))}>{[5,10,20,50].map(n=><option key={n}>{n}</option>)}</select></label></>}
   <details open={mode==='full'||undefined}><summary>Label and scene-group options</summary>
    <div className="det-fields"><label>Class names in ID order (optional)<input value={classes} onChange={e=>setClasses(e.currentTarget.value)} placeholder="bottle, straw, polythene"/></label>
    <label>Reviewed groups CSV<input type="file" accept=".csv,text/csv" onChange={e=>setGroupFile(e.currentTarget.files?.[0])} disabled={!!manifestFile}/></label>
    <label>Reviewed manifest JSON<input type="file" accept=".json,application/json" onChange={e=>setManifestFile(e.currentTarget.files?.[0])} disabled={!!groupFile}/></label></div>
    <p className="muted">Class names default to the dataset’s data.yaml. Cloud training ignores executable dataset settings. Full runs require a reviewed group map or manifest.</p>
    <div className="det-options"><label><input type="checkbox" checked={reviewed} onChange={e=>setReviewed(e.currentTarget.checked)}/>I reviewed the scene groups for split overlap.</label>
    <label><input type="checkbox" checked={removeOverlap} onChange={e=>setRemoveOverlap(e.currentTarget.checked)}/>Remove earlier-split items from known overlapping groups without changing the test set.</label></div>
   </details>
   {mode!=='preflight'&&<div className="det-options"><label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.currentTarget.checked)}/>Start one bounded cloud training section.</label></div>}
   <button className="primary" disabled={!!busy||!files.length||(mode!=='preflight'&&!confirmed)||(mode==='full'&&(!reviewed||!(groupFile||manifestFile)))}>{busy|| (mode==='preflight'?'Validate in Cloudflare':'Start cloud training')}</button>
   {!files.length&&<p className="muted">Select a ZIP or folder in the dataset panel above.</p>}
  </form>
  <h3>Your cloud detection runs</h3>
  {!jobs.length?<p className="muted">No cloud detection runs yet.</p>:<div className="table-wrap"><table><thead><tr><th>Run</th><th>Cloud status</th><th>Action</th></tr></thead><tbody>{jobs.map(j=><tr key={j.id} aria-current={j.id===id?'true':undefined}>
   <td><strong>{j.input.name}</strong><br/>{j.input.mode==='preflight'?'Validation only':labels[j.input.model]}</td>
   <td>{j.phase}{(j.runningEpochs??j.completedEpochs??0)>0&&<><br/>{Math.max(j.runningEpochs??0,j.completedEpochs??0)}/{j.input.epochs} epochs</>}{j.detail&&<><br/>{j.detail}</>}</td>
   <td><div className="toolbar">
    {j.hasReceipt&&<button type="button" disabled={!!busy} onClick={()=>void action(j,'results')}>View results</button>}
    {j.canResume&&<button type="button" disabled={!!busy} onClick={()=>void action(j,'resume')}>Run next section</button>}
    {j.phase==='ready'&&<button type="button" disabled={!!busy} onClick={()=>void action(j,'start')}>Start prepared run</button>}
    {active.includes(j.phase)&&j.phase!=='cancelling'&&<button type="button" disabled={!!busy} onClick={()=>void action(j,'cancel')}>Cancel</button>}
    {!active.includes(j.phase)&&<button type="button" disabled={!!busy} onClick={()=>{if(window.confirm('Delete this run and its private dataset and results?'))void action(j,'delete');}}>Delete run</button>}
   </div></td>
  </tr>)}</tbody></table></div>}
  </>}
  {error&&<p role="alert" className="notice error">{error}</p>}
 </section>;
}
