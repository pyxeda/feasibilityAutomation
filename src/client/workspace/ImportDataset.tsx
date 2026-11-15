import {useState} from 'react';
import {request,useData,title,type RecordData} from './api';
import {Header,Notice,Controls,defaultControls} from './common';
export function ImportDataset(){
 const [url,setURL]=useState(''),[name,setName]=useState(''),[subject,setSubject]=useState('Uncategorized'),[settings,setSettings]=useState<RecordData>(defaultControls),[busy,setBusy]=useState(false),[error,setError]=useState(''),[result,setResult]=useState<RecordData|null>(null);
 const interests=useData('/interests',0,false);
 async function start(){setBusy(true);setError('');try{setResult(await request('/dataset-imports','POST',{url,...(name.trim()?{name:name.trim()}:{}),subjectArea:subject,controls:settings}));}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 return <><Header title="Import dataset URL" description="Download a specific public dataset and run feasibility in a dedicated trainer."/><Notice error={error}/><section className="panel narrow"><form onSubmit={e=>{e.preventDefault();void start();}}><label className="field"><span>Dataset URL</span><input type="url" required maxLength={2048} placeholder="https://…/dataset.zip" value={url} onChange={e=>setURL(e.target.value)}/></label><p className="muted">Kaggle · Hugging Face · HTTPS ZIP (class folders or CSV labels).</p><label className="field"><span>Name (optional)</span><input maxLength={150} value={name} onChange={e=>setName(e.target.value)}/></label><label className="field"><span>Subject area</span><input required maxLength={150} list="import-interests" value={subject} onChange={e=>setSubject(e.target.value)}/><datalist id="import-interests">{interests.data?.items.map((i:RecordData)=><option key={i.id}>{i.name}</option>)}</datalist></label><details className="advanced"><summary>Fetch and analysis limits</summary><Controls value={settings} onChange={setSettings}/></details><p className="notice">Dedicated compute · automatic analysis.</p><button className="primary" disabled={busy}>{busy?'Requesting import…':'Import & analyze'}</button></form></section>{result&&<ImportProgress key={result.runId} id={result.datasetId}/>}</>;
}
function ImportProgress({id}:{id:string}){
 const {data,error}=useData('/datasets/'+encodeURIComponent(id)),dataset=data?.dataset;
 return <section className="panel"><h2>Import progress</h2><Notice error={error}/>{dataset?<><p><a href={'#datasets/'+id}>{dataset.name}</a> · {title(dataset.stage)} · Feasibility: {title(dataset.feasibility)}</p>{dataset.error&&<Notice error={dataset.error}/>}</>:<p>Loading import status…</p>}</section>;
}
