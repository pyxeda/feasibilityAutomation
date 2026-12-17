import {readinessLabels,type ReadinessState} from '../../shared/assignment-readiness';
import {useState} from 'react';
import {request,useData} from './api';
import {workshopStatusLabels,publicationStandard} from '../../shared/workshop-publication';
export function WorkshopPublication({id}:{id:string}){
 const [citation,setCitation]=useState<any>(null),[busy,setBusy]=useState(false);
 async function check(){setBusy(true);try{setCitation(await request('/datasets/'+encodeURIComponent(id)+'/source-citations'));}catch{setCitation({status:'unavailable',papers:[]});}finally{setBusy(false);}}
 const {data,error}=useData('/workshop-publication/'+encodeURIComponent(id));
 const r=data?.result,incomplete=Boolean(r?.failurePhase)||r?.rationale?.startsWith('Publication review could not complete.'),
  corrected=Boolean(data?.assignmentReport&&r?.provenance==='rejected'&&data.assignment?.state!=='failed'),
  label=corrected?'Prior source verdict corrected':r?.provenance==='rejected'?'Not eligible: dataset provenance missing':data?.status==='needs_review'&&incomplete?'Review incomplete':data?.status&&workshopStatusLabels[data.status as keyof typeof workshopStatusLabels];
 return <section className="panel" aria-label="Publication case"><h2>Publication case</h2>
 <p><strong>{label??(error?'Review unavailable':data?.enabled===false?'Automated review paused':'Not reviewed yet')}</strong> · {publicationStandard}</p>
 {data?.assignment&&<div className="notice"><strong>{readinessLabels[data.assignment.state as ReadinessState]}</strong><p>{data.assignment.reason}</p>{data.assignmentReport&&<a href={'/api/workshop-publication/'+encodeURIComponent(id)+'/assignment-report'}>Download the publication feasibility report</a>}</div>}
 {r?.rationale&&<p>{corrected?'Historical review':incomplete?'Latest review attempt':'Saved review'}{data.updatedAt?' ('+String(data.updatedAt).slice(0,10)+')':''}: {r.rationale}</p>}
 {r?.pitch&&<p><strong>{data.status==='promising'?'Student pitch':'Candidate pitch · not validated'}</strong><br/>{r.pitch}</p>}
 {r?.experiment&&<p><strong>{r.validation==='tested'?'Experiment evidence':'Next experiment'}</strong><br/>{r.experiment}</p>}
 {r?.papers?.length>0&&<details><summary>Supporting literature</summary><ul>{r.papers.map((p:{id:string;url:string;title:string;year:number;basis:string})=><li key={p.id}><a href={p.url} target="_blank" rel="noreferrer">{p.title}</a> ({p.year}) · {p.basis.replaceAll('_',' ')}</li>)}</ul></details>}
 <details><summary>Dataset source citation</summary><p>Checks the original public dataset card without rerunning or changing this project’s publication review.</p>
  <button type="button" className="secondary" onClick={()=>void check()} disabled={busy}>{busy?'Checking dataset card…':'Check dataset source'}</button>
  {citation&&<div role="status">{citation.papers.length?<ul>{citation.papers.map((p:any)=><li key={p.url}><a href={p.url} target="_blank" rel="noreferrer">{p.title}</a> ({p.year}) · <a href={p.sourceUrl} target="_blank" rel="noreferrer">Kaggle dataset card</a><p>{p.evidence}</p></li>)}</ul>:<p>{citation.status==='unsupported'?'Source citation lookup currently supports public Kaggle datasets.':citation.status==='unavailable'?'The dataset card or publication registry could not be checked. Try again later.':'No source citation was verified; this does not establish novelty.'}</p>}</div>}
 </details>
 <small className="muted">Technical performance and workshop suitability are assessed separately. A specific venue or deadline still needs verification.</small>
 </section>;
}
