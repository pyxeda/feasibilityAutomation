import {readinessLabels,type ReadinessState} from '../../shared/assignment-readiness';
import {useState} from 'react';
import {request,useData} from './api';
import {workshopStatusLabels,publicationStandard} from '../../shared/workshop-publication';
export function WorkshopPublication({id,mentor=false}:{id:string;mentor?:boolean}){
 const [citation,setCitation]=useState<any>(null),[busy,setBusy]=useState(false);
 async function check(){setBusy(true);try{setCitation(await request('/datasets/'+encodeURIComponent(id)+'/source-citations'));}catch{setCitation({status:'unavailable',papers:[]});}finally{setBusy(false);}}
 const [revision,setRevision]=useState(0),[asking,setAsking]=useState(false),[requestError,setRequestError]=useState('');
 const {data,error}=useData('/workshop-publication/'+encodeURIComponent(id),revision,true);
 async function requestExperiment(){setAsking(true);setRequestError('');try{await request('/workshop-publication/'+encodeURIComponent(id)+'/experiment-request','POST',{});setRevision(n=>n+1);}catch(e){setRequestError(e instanceof Error?e.message:'Research request could not be saved.');}finally{setAsking(false);}}
 const [reviewBusy,setReviewBusy]=useState(false),[reviewError,setReviewError]=useState('');
 async function rerun(runId:string){setReviewBusy(true);setReviewError('');try {await request('/workshop-publication/'+encodeURIComponent(id)+'/review-run/'+encodeURIComponent(runId),'POST',{});setRevision(n=>n+1);}catch(e){setReviewError(e instanceof Error?e.message:'Publication review could not be rerun.');}finally{setReviewBusy(false);}}
 const r=data?.result,incomplete=Boolean(r?.failurePhase)||r?.rationale?.startsWith('Publication review could not complete.'),
  corrected=Boolean(data?.assignmentReport&&r?.provenance==='rejected'&&data.assignment?.state!=='failed'),
  label=corrected?'Prior source verdict corrected':r?.provenance==='rejected'?'Not eligible: dataset provenance missing':data?.status==='needs_review'&&incomplete?'Review incomplete':data?.status&&workshopStatusLabels[data.status as keyof typeof workshopStatusLabels];
 return <section className="panel" aria-label="Publication case"><h2>Publication case</h2>
 <p><strong>{label??(error?'Review unavailable':data?.enabled===false?'Automated review paused':'Not reviewed yet')}</strong> · {publicationStandard}</p>
 {data?.rerunId&&<button type="button" className="secondary" onClick={()=>void rerun(data.rerunId)} disabled={reviewBusy||data.status==='running'}>{reviewBusy?'Reviewing this run…':'Rerun publication review'}</button>}
 {reviewError&&<p role="alert">{reviewError}</p>}
 {data?.assignment&&<div className="notice"><strong>{readinessLabels[data.assignment.state as ReadinessState]}</strong><p>{data.assignment.reason}</p>{data.assignmentReport&&<a href={'/api/workshop-publication/'+encodeURIComponent(id)+'/assignment-report'}>Download the publication feasibility report</a>}</div>}
 {data?.canRequestExperiment&&<div className="notice"><strong>Try a different research angle</strong>
 <p>Requests are preserved while the dataset rights and evaluation split are checked. This does not change the technical result.</p>
 <button type="button" className="secondary" onClick={()=>void requestExperiment()} disabled={asking}>{asking?'Saving…':'Request an alternate experiment'}</button>
 {requestError&&<p role="alert">{requestError}</p>}</div>}
 {data?.experiment&&<div className="notice"><strong>Alternate experiment: {data.experiment.status==='awaiting_inputs'?'Waiting for dataset and split checks':data.experiment.status}</strong>
 <p>{data.experiment.message??'Publication readiness is assessed separately from this experiment.'}</p>
 {data.experiment.status==='completed'&&<a href={'/api/workshop-publication/'+encodeURIComponent(id)+'/experiment-report'}>Download measured experiment report</a>}</div>}
 {r?.rationale&&<p>{corrected?'Historical review':incomplete?'Latest review attempt':'Saved review'}{data.updatedAt?' ('+String(data.updatedAt).slice(0,10)+')':''}: {r.rationale}</p>}
 {r?.reviewCriterion&&data?.status==='needs_review'&&<div className="notice">
 <strong>What this case needs before it can pass</strong><p>{r.reviewCriterion.blocker}</p>
 <p><strong>What the Automator needs to verify:</strong> {r.reviewCriterion.nextEvidence}</p>
 </div>}
 {r?.provenance==='verified'&&Array.isArray(r?.workshopIdeas)&&(r.workshopIdeas.length>0||r.ideaCoverage)&&<section aria-label="Workshop research ideas">
 <h3>{mentor?'Variants to strengthen the mentor’s idea':'Workshop research ideas'}</h3><p className="muted">Proposed experiments using only this dataset, not results or claims of novelty.</p>
 {r.ideaCoverage?.status==='incomplete'&&<p role="status">{r.workshopIdeas.length} of 3 proposals available. The review did not find enough distinct, evidence-grounded proposals.</p>}
 {r.workshopIdeas.map((idea:{title:string;contribution:string;experiment:string;closestPriorIds:string[]},i:number)=><details key={i}>
 <summary>{idea.title}</summary><p>{idea.contribution}</p><p><strong>How to test it:</strong> {idea.experiment}</p>
 {idea.closestPriorIds?.length>0&&<p><strong>Compare against:</strong> {idea.closestPriorIds.map((paperId:string)=>r.papers?.find((p:{id:string})=>p.id===paperId)?.title??paperId).join('; ')}</p>}
 </details>)}
 </section>}
 {r?.pitch&&<p><strong>{data.status==='promising'?'Student pitch':'Candidate pitch · not validated'}</strong><br/>{r.pitch}</p>}
 {r?.experiment&&<p><strong>{r.validation==='tested'?'Experiment evidence':'Next experiment'}</strong><br/>{r.experiment}</p>}
 {r?.papers?.length>0&&<details><summary>Supporting literature</summary><ul>{r.papers.map((p:{id:string;url:string;title:string;year:number;basis:string})=><li key={p.id}><a href={p.url} target="_blank" rel="noreferrer">{p.title}</a> ({p.year}) · {p.basis.replaceAll('_',' ')}</li>)}</ul></details>}
 <details><summary>Dataset source citation</summary><p>Checks the original public dataset card without rerunning or changing this project’s publication review.</p>
  <button type="button" className="secondary" onClick={()=>void check()} disabled={busy}>{busy?'Checking dataset card…':'Check dataset source'}</button>
  {citation&&<div role="status">{citation.papers.length?<ul>{citation.papers.map((p:any)=><li key={p.url}><a href={p.url} target="_blank" rel="noreferrer">{p.title}</a> ({p.year}) · <a href={p.sourceUrl} target="_blank" rel="noreferrer">Verified dataset source</a><p>{p.evidence}</p></li>)}</ul>:<p>{citation.status==='unsupported'?'This source format is not supported by the automated citation check.':citation.status==='unavailable'?'The dataset card or publication registry could not be checked. Try again later.':'No source citation was verified; this does not establish novelty.'}</p>}</div>}
 </details>
 <small className="muted">Technical performance and workshop suitability are assessed separately. A specific venue or deadline still needs verification.</small>
 </section>;
}
