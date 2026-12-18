import {useState} from 'react';
import {useData} from './api';
type Category={id:string;name:string;prospects:number;preflight:number;inputsVerified:number;admitted:number;running:number;recoveryPending:number;measured:number;hostedMeasured:number;blocked:number;ready:number};
type Prospect={key:string;title:string;sourceUrl:string;referenceUrl:string;license:string;grouping:string;researchQuestion:string;modality:string;phase:string;note:string;queueState:string};
const phases:Record<string,string>={source_check:'Source checks needed',dataset_preflight:'Ready for input checks',needs_adapter:'Input adapter needed',ready_to_queue:'Inputs checked; not admitted',running:'Run not confirmed by the hosted queue',measured:'Exploratory measurement recorded',blocked:'Blocked'};
const hosted:Record<string,string>={admitted:'Curator-admitted; waiting for a slot',running:'Hosted experiment running',recovery_pending:'Lease expired; waiting for safe recovery',hosted_measured:'Hosted measurement recorded',receipt_missing:'Completion proof missing',stopped:'Hosted experiment stopped'};
function Prospects({interest}:{interest:string}){
 const {data:detail}=useData('/workshop-publication/sourcing-targets?interest='+encodeURIComponent(interest),0,false);
 return <>{detail?.items.map((p:Prospect)=><article key={p.key} className="notice spaced"><strong>{p.title}</strong> · {hosted[p.queueState]??phases[p.phase]??p.phase}
 <p>{p.researchQuestion}</p><p>{p.grouping}</p><p>{p.note}</p><small>{p.license} · {p.modality} · <a href={p.sourceUrl} target="_blank" rel="noreferrer">Original data</a> · <a href={p.referenceUrl} target="_blank" rel="noreferrer">Source reference</a></small></article>)}
 {detail?.items.length===0&&<p>No candidate has passed the sourcing screen for this category yet.</p>}</>;
}
export function WorkshopSourcing(){
 const {data:summary}=useData('/workshop-publication/sourcing-targets',0,false),[interest,setInterest]=useState('');
 if(!summary)return null;
 const selected=(summary.items as Category[]).find(c=>c.id===interest);
 return <section className="panel" aria-label="Automated project sourcing"><h2>Source three usable projects per category</h2>
 <p>A candidate can have checked inputs or an exploratory result without being admitted to hosted compute or ready to assign.</p>
 <p>{!summary.execution?'Hosted workshop execution is off.':summary.curatorAdmission?'Curator admission is available for approved plans.':'Hosted execution is available, but curator admission is not configured.'} Supported hosted recipe: {summary.supportedRecipe}.</p>
 <label>Inspect a category <select value={interest} onChange={e=>setInterest(e.target.value)}><option value="">Choose a category</option>{summary.items.map((c:Category)=><option key={c.id} value={c.id}>{c.name} · {c.ready}/{summary.target} ready · {c.prospects} candidates</option>)}</select></label>
 {selected&&<p>{selected.admitted} queued, {selected.running} running, {selected.recoveryPending} awaiting recovery, {selected.hostedMeasured} hosted measurements.{selected.inputsVerified>0?` ${selected.inputsVerified} with checked inputs but not admitted.`:''}</p>}
 {interest&&<Prospects key={interest} interest={interest}/>}
 </section>;
}
