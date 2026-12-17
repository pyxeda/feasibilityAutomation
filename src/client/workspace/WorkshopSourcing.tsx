import {useState} from 'react';
import {useData} from './api';
type Category={id:string;name:string;prospects:number;preflight:number;admitted:number;running:number;measured:number;blocked:number;ready:number};
type Prospect={key:string;title:string;sourceUrl:string;referenceUrl:string;license:string;grouping:string;researchQuestion:string;modality:string;phase:string;note:string};
const phases:Record<string,string>={source_check:'Source checks needed',dataset_preflight:'Ready for input checks',needs_adapter:'Input adapter needed',ready_to_queue:'Inputs verified',running:'Evaluation running',measured:'Measured, publication check pending',blocked:'Blocked'};
export function WorkshopSourcing(){
 const {data:summary}=useData('/workshop-publication/sourcing-targets'),[interest,setInterest]=useState('');
 const {data:detail}=useData(interest?'/workshop-publication/sourcing-targets?interest='+encodeURIComponent(interest):'/workshop-publication/sourcing-targets');
 if(!summary)return null;
 return <section className="panel" aria-label="Automated project sourcing"><h2>Source three usable projects per category</h2>
 <p>Candidates enter input checks first. They do not count as ready until an experiment supports assignment.</p>
 <label>Inspect a category <select value={interest} onChange={e=>setInterest(e.target.value)}><option value="">Choose a category</option>{summary.items.map((c:Category)=><option key={c.id} value={c.id}>{c.name} · {c.ready}/{summary.target} ready · {c.prospects} candidates</option>)}</select></label>
 {interest&&detail?.items.map((p:Prospect)=><article key={p.key} className="notice spaced"><strong>{p.title}</strong> · {phases[p.phase]??p.phase}
 <p>{p.researchQuestion}</p><p>{p.grouping}</p><p>{p.note}</p><small>{p.license} · {p.modality} · <a href={p.sourceUrl} target="_blank" rel="noreferrer">Original data</a> · <a href={p.referenceUrl} target="_blank" rel="noreferrer">Source reference</a></small></article>)}
 {interest&&detail?.items.length===0&&<p>No candidate has passed the sourcing screen for this category yet.</p>}
 </section>;
}
