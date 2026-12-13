import {useEffect,useRef,useState} from 'react';
import {strToU8,zipSync} from 'fflate';
import {inspectDatasetProfile,type DatasetProfileRecommendation} from '../dataset-profile';
import './DetectionPilot.css';
import {HostedDetection} from './HostedDetection';

const models = [
 {id:'yolo26n',label:'YOLO26n',detail:'Lightweight first pass'},
 {id:'yolov8n',label:'YOLOv8n',detail:'Earlier lightweight baseline'},
 {id:'yolo26s',label:'YOLO26s',detail:'Larger comparison model'},
] as const;
const profileLabels:Record<DatasetProfileRecommendation['profile'],string>={
 'object-detection':'Object detection','image-segmentation':'Image segmentation','image-classification':'Image classification',
 tabular:'Tabular feasibility',unknown:'Needs review'
};
export function ProfileResult({result}:{result:DatasetProfileRecommendation}){
 return <section className="det-result" aria-label="Suggested feasibility profile">
  <p className="det-step">Suggested profile</p><h3>{profileLabels[result.profile]}</h3>
  {!!result.evidence.length&&<ul>{result.evidence.map((v,i)=><li key={i}>{v}</li>)}</ul>}
  {!!result.warnings.length&&<ul className="det-warnings">{result.warnings.map((v,i)=><li key={i}>{v}</li>)}</ul>}
 </section>;
}
export function useDatasetProfile(files:readonly File[]){
 const [checked,setChecked]=useState<{files:readonly File[];result:DatasetProfileRecommendation|null;error:string}>();
 useEffect(()=>{
  if(!files.length)return;
  let current=true;
  void inspectDatasetProfile(files.length===1?files[0]:files).then(result=>{
   if(current)setChecked({files,result,error:''});
  },()=>{if(current)setChecked({files,result:null,error:'Could not read the selected files. Check the ZIP or select its extracted folder.'});});
  return ()=>{current=false;};
 },[files]);
 return {result:checked?.files===files?checked.result:null,error:checked?.files===files?checked.error:'',
  inspecting:files.length>0&&checked?.files!==files};
}
const download=(name:string,bytes:Uint8Array)=>{
 const link=document.createElement('a');const url=URL.createObjectURL(new Blob([new Uint8Array(bytes)],{type:'application/zip'}));
 link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),5000);
};
const textZip=(files:Record<string,string>)=>zipSync(Object.fromEntries(Object.entries(files).map(([k,v])=>[k,strToU8(v)])));
async function trainingKit(model:string,mode:'pilot'|'full',imageSize:number,epochs:number,cap:number){
 const [manifestBuilder,runner,readme]=await Promise.all([
  import('../../../training/detection_manifest.py?raw').then(m=>m.default),
  import('../../../training/object_detection.py?raw').then(m=>m.default),
  import('../../../training/DETECTION.md?raw').then(m=>m.default)
 ]);
 const plan={schema:'schovia-detection-plan-v1',model,mode,imageSize,epochs,seed:42,sectionSeconds:mode==='full'?3600:0,maxImagesPerSplit:mode==='pilot'?cap:0};
 const preflight='python -m training.object_detection --dataset-dir ./dataset --manifest ./manifest.json --output-dir ./preflight --model '+model+' --mode preflight';
 const run='python -m training.object_detection --dataset-dir ./dataset --manifest ./manifest.json --output-dir ./result --model '+model+' --mode '+mode+' --image-size '+imageSize+' --epochs '+epochs+' --model-registry ./registry.json'+(mode==='full'?' --section-seconds 3600':' --max-images-per-split '+cap);
 return textZip({'START-HERE.md':readme+'\n\n## Your selected run\n\n```sh\n'+preflight+'\n'+run+(mode==='full'?'\n# After a paused receipt, resume the same run manually:\n'+run+' --resume':'')+'\n```\n',
   'plan.json':JSON.stringify(plan,null,2)+'\n','training/object_detection.py':runner,
   'training/detection_manifest.py':manifestBuilder,
   'classes.example.json':'["replace-with-class-0","replace-with-class-1"]\n',
   'registry.example.json':JSON.stringify({license:'replace-with-operator-approved-ultralytics-enterprise-or-agpl-compliant',ultralyticsVersion:'replace-with-installed-version',models:{[model]:{path:'replace-with-approved-local-checkpoint',sha256:'replace-with-checkpoint-sha256'}}},null,2)+'\n','edge-measurements.csv':'model,checkpoint_sha256,board,runtime,precision,resolution,batch_size,measurement_boundary,idle_watts,n_images,p50_latency_ms,p95_latency_ms,mean_watts,joules_per_image,duration_seconds,notes\n'});
}
type Data=Record<string,unknown>;
const obj=(x:unknown):Data=>x&&typeof x==='object'&&!Array.isArray(x)?x as Data:{};
const fmt=(x:unknown)=>typeof x==='number'&&Number.isFinite(x)?String(Number(x.toFixed(4))):'Not reported';
function DetectionReceipt({report}:{report:Data}){
 const config=obj(report.config), mode=config.mode;
 const holdout=obj(report.holdout),validation=obj(report.validation);
 const counts=obj(report.evaluatedSplitCounts), full=obj(report.fullSplitCounts);
 const metrics=Object.keys(holdout).length?holdout:validation;
 const rows=Array.isArray(metrics.perClass)?metrics.perClass.map(obj):[];
 return <section className="panel det-panel" aria-label="Local detection report">
  <p className="det-step">Detection run receipt</p>
  <h2>{report.status==='paused'?'Training paused':mode==='pilot'?'Pilot results':mode==='full'&&report.status==='completed'?'Full run results':'Dataset preflight'}</h2>
  <p>{typeof config.model==='string'?config.model+' · ':''}{mode==='pilot'?'Screening evidence only. Test was reserved, not scored.':mode==='full'&&report.status==='completed'?'Compare validation and test separately. Review class support and scene grouping before interpreting the scores.':'No new test result is implied by this receipt.'}</p>
  {report.status==='paused'&&<p><strong>{fmt(obj(report.section).completedEpochs)} of {fmt(obj(report.section).targetEpochs)} epochs</strong> completed. Continue manually with the same dataset, settings and run folder.</p>}
  {!!Object.keys(counts).length&&<div className="table-wrap"><table><caption>Data in each split</caption><thead><tr><th>Split</th><th>Selected images</th><th>Source images</th><th>Selected boxes</th><th>Selected groups</th></tr></thead><tbody>{['train','val','test'].map(k=><tr key={k}><td>{k==='val'?'Validation':k==='train'?'Train':'Test'}</td><td>{fmt(obj(counts[k]).images)}</td><td>{fmt(obj(full[k]).images)}</td><td>{fmt(obj(counts[k]).boxes)}</td><td>{fmt(obj(counts[k]).groups)}</td></tr>)}</tbody></table></div>}
  {!!Object.keys(metrics).length&&<div className="table-wrap"><table><caption>Detection scores (0–1)</caption><thead><tr><th>Split scored</th><th>mAP50–95</th><th>mAP50</th><th>Precision</th><th>Recall</th></tr></thead><tbody>{[['Validation',validation],['Test',holdout]].map(([label,raw])=>{const m=obj(raw);return <tr key={String(label)}><td>{String(label)}</td><td>{fmt(m.mAP50_95)}</td><td>{fmt(m.mAP50)}</td><td>{fmt(m.precision)}</td><td>{fmt(m.recall)}</td></tr>;})}</tbody></table></div>}
  {!!rows.length&&<div className="table-wrap"><table><caption>Per-class scores · {Object.keys(holdout).length?'test':'validation'}</caption><thead><tr><th>Class</th><th>Boxes</th><th>AP50–95</th><th>Recall</th></tr></thead><tbody>{rows.slice(0,100).map((v,i)=><tr key={i}><td>{String(v.name??i)}</td><td>{fmt(v.boxes)}</td><td>{fmt(v.mAP50_95)}</td><td>{fmt(v.recall)}</td></tr>)}</tbody></table></div>}
  {Array.isArray(report.caveats)&&report.caveats.length>0&&<ul className="det-warnings">{report.caveats.filter(v=>typeof v==='string').slice(0,20).map((v,i)=><li key={i}>{v}</li>)}</ul>}
  <details><summary>Inspect the complete receipt</summary><pre className="det-json">{JSON.stringify(report,null,2)}</pre></details>
 </section>;
}
export function detectionComparisonScope(a:Data,b:Data):'holdout'|'validation'|null{
 if(a.status!=='completed'||b.status!=='completed'||typeof a.selectedDigest!=='string'||!(/^[a-f0-9]{64}$/.test(a.selectedDigest))||a.selectedDigest!==b.selectedDigest)return null;
 const mode=obj(a.config).mode;
 if(mode!==obj(b.config).mode)return null;
 if(mode==='full'&&typeof obj(a.holdout).mAP50_95==='number'&&typeof obj(b.holdout).mAP50_95==='number')return 'holdout';
 if(mode==='pilot'&&typeof obj(a.validation).mAP50_95==='number'&&typeof obj(b.validation).mAP50_95==='number')return 'validation';
 return null;
}
function DetectionComparison({primary,second}:{primary:Data;second:Data}){
 const scope=detectionComparisonScope(primary,second);
 return <section className="panel det-panel" aria-label="Compare detection runs">
  <p className="det-step">Same-data comparison</p><h2>{scope?'Compare scored runs':'These receipts aren’t directly comparable'}</h2>
  {scope?<><p>Both receipts record the same input snapshot and split assignments. This comparison uses {scope==='holdout'?'the independent test set':'pilot validation only'}. Keep training choices in view; the score alone does not isolate their effects.</p>
   <div className="table-wrap"><table><thead><tr><th>Run</th><th>Detector</th><th>Input size</th><th>Epochs</th><th>Seed</th><th>mAP50–95</th><th>mAP50</th></tr></thead><tbody>{[primary,second].map((r,i)=>{const c=obj(r.config),m=obj(r[scope]);return <tr key={i}><td>{i===0?'First':'Second'}</td><td>{String(c.model??'Unknown')}</td><td>{fmt(c.image_size)}</td><td>{fmt(c.epochs)}</td><td>{fmt(c.seed)}</td><td>{fmt(m.mAP50_95)}</td><td>{fmt(m.mAP50)}</td></tr>;})}</tbody></table></div></>:<p>Use two completed receipts from the same run type and the same data snapshot. Matching image counts alone are not enough.</p>}
 </section>;
}
export function DetectionPilot({initialFiles,onFilesSelected}:{initialFiles:readonly File[];onFilesSelected:(files:readonly File[])=>void}){
 const [files,setFiles]=useState(initialFiles);
 function selectFiles(next:File[]){setFiles(next);onFilesSelected(next);}
 const {result,error,inspecting}=useDatasetProfile(files);
 const [model,setModel]=useState<(typeof models)[number]['id']>('yolo26n');
 const [mode,setMode]=useState<'pilot'|'full'>('pilot');
 const [imageSize,setImageSize]=useState(320),[epochs,setEpochs]=useState(10),[cap,setCap]=useState(200);
 const [report,setReport]=useState<Data|null>(null),[reportError,setReportError]=useState('');
 const [compare,setCompare]=useState<Data|null>(null),[compareError,setCompareError]=useState('');
 const [kitPending,setKitPending]=useState(false),[kitError,setKitError]=useState('');
 const fileTokens=useRef({primary:0,comparison:0});
 async function getKit(){
  setKitPending(true);setKitError('');
  try{download('schovia-yolo-feasibility.zip',await trainingKit(model,mode,imageSize,mode==='pilot'?1:epochs,cap));}
  catch{setKitError('Could not prepare the run kit. Reload the page and try again.');}
  finally{setKitPending(false);}
 }
 async function openReceipt(target:'primary'|'comparison',file?:File){
  const update=target==='primary'?setReport:setCompare;
  const setError=target==='primary'?setReportError:setCompareError;
  const request=++fileTokens.current[target];update(null);setError('');if(!file)return;
  try{
   if(file.size>2*1024*1024)throw new Error('Choose the small results or preflight JSON, up to 2 MiB.');
   const d=obj(JSON.parse(await file.text()));
   if (d.schemaVersion!==1||d.task!=='object-detection'||!['preflight','pilot','full'].includes(String(obj(d.config).mode))||!d.evaluatedSplitCounts)throw new Error('This is not a detection run receipt from the kit.');
   if(request===fileTokens.current[target])update(d);
  }catch(e){if(request===fileTokens.current[target])setError(e instanceof Error?e.message:'Could not open the receipt.');}
 }
 return <div className="det-workspace">
  <header className="page-header"><div><p className="det-step">Feasibility workspace</p><h1>Object detection</h1><p>Validate bounding-box datasets, run bounded detection experiments in the cloud, and inspect the evidence.</p></div></header>

   <section className="panel det-panel">
    <p className="det-step">01 · Inspect the dataset</p><h2>Find the right profile</h2>
    <p>Choose a ZIP or an extracted dataset folder. This check reads a bounded sample in your browser; it never uploads your files or starts training.</p>
    <div className="det-fields"><label>Dataset ZIP or CSV<input type="file" accept=".zip,.csv" onChange={e=>selectFiles(Array.from(e.currentTarget.files??[]))}/></label>
    <label>Dataset folder<input type="file" multiple {...{webkitdirectory:''}} onChange={e=>selectFiles(Array.from(e.currentTarget.files??[]))}/></label></div>
    {inspecting&&<p className="notice" role="status">Inspecting labels and dataset layout…</p>}
    {error&&<p role="alert" className="notice error">{error}</p>}
    {result&&<ProfileResult result={result}/>}
    {result?.profile==='image-classification'&&<p><a href="#upload">Open the image classification check</a></p>}
    {result?.profile==='tabular'&&<p><a href="#tabular">Open the tabular feasibility pilot</a></p>}
    {result?.profile==='image-segmentation'&&<p>The detection runner won’t convert masks to boxes. Use a segmentation workflow for pixel-level evaluation.</p>}
    {result?.format==='coco-boxes'&&<p>Export the original boxes to YOLO format while preserving train, validation, and test. The kit expects YOLO text labels.</p>}
   </section>
  <HostedDetection files={files} onReport={setReport}/>
  {report&&<DetectionReceipt report={report}/>}
   <details className="panel det-panel"><summary>Optional local reproducibility export</summary>
    <h2>Download a reproducibility kit</h2>
    <p>Run on your own approved machine. The kit does not bundle weights or start a Cloudflare job.</p>
    <fieldset className="det-options"><legend>Run type</legend>
     <label><input type="radio" name="detection-mode" checked={mode==='pilot'} onChange={()=>{setMode('pilot');setImageSize(320);}}/><span><strong>Quick pilot</strong><small>One epoch. Start here to check the pipeline and spot problems.</small></span></label>
     <label><input type="radio" name="detection-mode" checked={mode==='full'} onChange={()=>setMode('full')}/><span><strong>Full evaluation</strong><small>Use reviewed scene groups and a frozen test set. Pauses at an epoch boundary after roughly an hour.</small></span></label>
    </fieldset>
    <div className="det-fields"><label>Detector<select value={model} onChange={e=>setModel(e.target.value as typeof model)}>{models.map(m=><option key={m.id} value={m.id}>{m.label} · {m.detail}</option>)}</select></label>
     <label>Input size<select value={imageSize} onChange={e=>setImageSize(Number(e.target.value))}>{[320,416,640].map(n=><option key={n} value={n}>{n} px</option>)}</select></label>
     {mode==='pilot'&&<label>Image cap per split<select value={cap} onChange={e=>setCap(Number(e.target.value))}>{[80,200,500,1000].map(n=><option key={n}>{n}</option>)}</select></label>}
     {mode==='full'&&<label>Epochs<select value={epochs} onChange={e=>setEpochs(Number(e.target.value))}>{[5,10,20,50].map(n=><option key={n}>{n}</option>)}</select></label>}
    </div>
    <p className="notice">The kit separates validation from test, checks exact duplicates and group overlap, and reports detection metrics rather than classification accuracy.</p>
    <button className="primary" type="button" disabled={kitPending} onClick={()=>void getKit()}>{kitPending?'Preparing kit…':'Download YOLO run kit'}</button>
    {kitError&&<p className="notice error" role="alert">{kitError}</p>}
   </details>
  <section className="panel det-panel"><p className="det-step">03 · Read the evidence</p><h2>Open a run receipt</h2>
   <p>Choose the JSON receipt generated by the kit. It stays on this device. Model quality does not establish Raspberry Pi latency or energy use.</p>
   <label>Detection receipt (.json)<input type="file" accept=".json,application/json" onChange={e=>void openReceipt('primary',e.currentTarget.files?.[0])}/></label>
   {reportError&&<p className="notice error" role="alert">{reportError}</p>}
   {report&&<label>Compare another receipt (optional)<input type="file" accept=".json,application/json" onChange={e=>void openReceipt('comparison',e.currentTarget.files?.[0])}/></label>}
   {compareError&&<p className="notice error" role="alert">{compareError}</p>}
  </section>
  {report&&compare&&<DetectionComparison primary={report} second={compare}/>}
 </div>;
}
