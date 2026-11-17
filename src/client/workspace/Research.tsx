import {useState} from 'react';
import {researchBrief,type ResearchReport} from '../../shared/research';
import {date,request,useData} from './api';
import {Notice} from './common';
export function Research({id,onDiscuss}:{id:string;onDiscuss:(message:string)=>void}){
 const [revision,setRevision]=useState(0),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const {data,error:loadError}=useData('/datasets/'+encodeURIComponent(id)+'/research',revision);
 const job=data?.research,report=job?.report as ResearchReport|undefined;
 async function retry(){setBusy(true);setError('');try{await request('/datasets/'+id+'/research','POST',{});setRevision(n=>n+1);}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 function download(){if(!report)return;const url=URL.createObjectURL(new Blob([researchBrief(report,id)],{type:'text/markdown'})),a=document.createElement('a');a.href=url;a.download='research-codex-brief.md';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
 return <section className="research-report" aria-label="Dataset research"><div className="section-title"><h2>Research brief</h2>{report&&<button className="secondary" onClick={download}>Download Codex brief</button>}</div><Notice error={error||loadError}/>
 {!report&&<p role="status">{!data?'Loading…':!data.eligible?'Available after a Good result.':job?.status==='failed'?'Research failed.':job?.status==='running'?'Reviewing publications…':'Research queued…'}</p>}
 {job?.error&&<p className="muted">{job.error}</p>}{job?.status==='failed'&&<button disabled={busy} onClick={retry}>Retry research</button>}
 {report&&<><p>{report.summary}</p><h3>Covered so far</h3><p>{report.covered}</p><h3>Reported future work</h3><p>{report.futureWork}</p>
 <h3>Candidate gaps & novelty</h3>{report.ideas.map((idea,i)=><article className="idea-row" key={i}><div><h4>{idea.title}</h4><p><strong>Gap:</strong> {idea.gap}</p><p><strong>Novelty to verify:</strong> {idea.novelty}</p><p><strong>Experiment:</strong> {idea.experiment}</p><p>{idea.evidenceIds.map(ref=>{const p=report.papers.find(p=>p.id===ref);return p?<a key={ref} href={p.url} target="_blank" rel="noreferrer">[{ref}] </a>:null;})}</p><button className="secondary" onClick={()=>onDiscuss(`Develop this research idea into an implementation plan for Codex: ${idea.title}. ${idea.codexPrompt}`.slice(0,3000))}>Discuss experiment</button></div></article>)}
 <h3>Publications found ({report.papers.length})</h3><p className="muted">Dataset history + related work since {report.fromDate}. Checked {date(report.searchedAt)} · {report.provider} · {report.examined} search results examined. Coverage is not exhaustive.</p>
 {(['use_evidence','mention','related'] as const).map(basis=><div key={basis}><h4>{{use_evidence:'Dataset use evidence — verify in paper',mention:'Dataset mentions — use unverified',related:'Related work — dataset use unverified'}[basis]}</h4>{report.papers.filter(p=>p.basis===basis).map(p=><article key={p.id} className="publication"><a href={p.url} target="_blank" rel="noreferrer">[{p.id}] {p.title}</a><small>{p.year} · {p.venue}</small>{p.evidence&&<p>{p.evidence}</p>}</article>)}{!report.papers.some(p=>p.basis===basis)&&<p className="muted">None found in this search.</p>}</div>)}
 <p className="muted">{report.limitations}</p><small>Queries: {report.queries.join(' · ')}</small></>}
 </section>;
}
