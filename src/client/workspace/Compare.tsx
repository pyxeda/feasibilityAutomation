import {useState} from 'react';
import {useData,request,read,type RecordData} from './api';
import {Header,Notice} from './common';
import {DatasetSize} from './DatasetMetadata';
import {percentage} from './selection';
export function Compare({query}:{query:string}){
 const ids=Array.from(new Set((new URLSearchParams(query).get('ids')??'').split(',').filter(Boolean)));
 return <><a className="back-link" href="#datasets">← Datasets</a><Header title="Compare projects"/>{ids.length<1||ids.length>4?<p>Select 1–4 datasets to compare.</p>:<div className="compare-grid">{ids.map(id=><CompareProject key={id} id={id}/>)}</div>}</>;
}
function CompareProject({id}:{id:string}){
 const [revision,setRevision]=useState(0),[name,setName]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const {data,error:loadError}=useData('/datasets/'+encodeURIComponent(id),revision);const p=data?.dataset;
 async function assign(){setBusy(true);setError('');try{await request('/datasets/'+id+'/assignment','POST',{studentName:name.trim()});setRevision(n=>n+1);}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 if(!p)return <section><Notice error={loadError}/>{!loadError&&'Loading…'}</section>;
 const run=data.runs.find((r:RecordData)=>r.id===p.current_run_id),result=read(run?.result);
 return <section className="compare-project"><h2><a href={'#datasets/'+id}>{p.name}</a></h2><p className="muted">{p.subject_area}</p><dl className="compare-facts"><dt>Feasibility</dt><dd>{p.feasibility}</dd><dt>Accuracy</dt><dd>{percentage(result.holdoutMetrics?.accuracy)}</dd><dt>Stored sample</dt><dd><DatasetSize dataset={p}/></dd><dt>Images used</dt><dd>{result.balance?.balancedImageCount?.toLocaleString()??'—'}</dd><dt>Classes</dt><dd>{result.categories?.length??'—'}</dd><dt>Student</dt><dd>{p.assigned_to??'Unassigned'}</dd></dl>
 <h3>Ideas</h3>{data.projectIdeas?.ideas?<ul>{data.projectIdeas.ideas.map((idea:RecordData)=><li key={idea.type}><strong>{idea.type}</strong><p>{idea.question}</p></li>)}</ul>:<p className="muted">No ideas yet.</p>}
 <Notice error={error||loadError}/><form onSubmit={e=>{e.preventDefault();void assign();}}><label className="field"><span>Student</span><input required maxLength={150} placeholder="Name" value={name} onChange={e=>setName(e.target.value)}/></label><button className="primary" disabled={busy||!name.trim()}>{p.assigned_to?'Reassign':'Assign'}</button></form>
 <div className="workspace-actions spaced"><a className="secondary" href={'#datasets/'+id}>Details</a><a href={'#datasets/'+id+'?tab=discuss'}>Discuss ideas</a></div>{p.dataset_key&&<div className="workspace-actions spaced"><a download href={'/api/datasets/'+id+'/download'}>Dataset ↓</a><a download href={'/api/datasets/'+id+'/local-runner'}>Training code ↓</a></div>}</section>;
}
