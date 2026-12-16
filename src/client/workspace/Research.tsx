import {useState} from 'react';
import {type ResearchReport} from '../../shared/research';
import {date,request,useData} from './api';
import {Notice} from './common';
type ResearchProps={id:string}&({view:'publications';onDiscuss?:never}|{view?:'brief';onDiscuss:(message:string)=>void});
export function Research({id,onDiscuss,view='brief'}:ResearchProps){
 const [revision,setRevision]=useState(0),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const {data,error:loadError}=useData('/datasets/'+encodeURIComponent(id)+'/research',revision);
 const job=data?.research,report=job?.report as ResearchReport|undefined;
 async function retry(){setBusy(true);setError('');try{await request('/datasets/'+id+'/research','POST',{});setRevision(n=>n+1);}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 return <section className="research-report" aria-label={view==='publications'?'Dataset publications':'Dataset research'}><div className="section-title"><h2>{view==='publications'?'Publications found':'Research brief'}</h2>{report&&<a className="secondary" download href={'/api/datasets/'+encodeURIComponent(id)+'/research/brief'}>Download Codex brief</a>}</div><Notice error={error||loadError}/>
 {!report&&<p role="status">{!data?'Loading…':!data.eligible?'Available after a Good result.':job?.status==='failed'?'Research failed.':job?.status==='running'?'Reviewing publications…':'Research queued…'}</p>}
 {job?.error&&<p className="muted">{job.error}</p>}{job?.status==='failed'&&<button disabled={busy} onClick={retry}>Retry research</button>}
 {report&&view==='brief'&&<><a href={'#datasets/'+encodeURIComponent(id)+'?tab=publications'}>Publications found ({report.papers.length}) →</a><p>{report.summary}</p><h3>Covered so far</h3><p>{report.covered}</p><h3>Reported future work</h3><p>{report.futureWork}</p>
 <h3>Candidate gaps & novelty</h3>{report.ideas.map((idea,i)=><article className="idea-row" key={i}><div><h4>{idea.title}</h4><p><strong>Gap:</strong> {idea.gap}</p><p><strong>Novelty to verify:</strong> {idea.novelty}</p><p><strong>Experiment:</strong> {idea.experiment}</p><p>{idea.evidenceIds.map(ref=>{const p=report.papers.find(p=>p.id===ref);return p?<a key={ref} href={p.url} target="_blank" rel="noreferrer">[{ref}] </a>:null;})}</p><button className="secondary" onClick={()=>onDiscuss?.(`Develop this research idea into an implementation plan for Codex: ${idea.title}. ${idea.codexPrompt}`.slice(0,3000))}>Discuss experiment</button></div></article>)}
 <p className="muted">{report.limitations}</p></>}
 {report&&view==='publications'&&<><h3>Summary</h3><p>{report.summary}</p><h3>Covered so far</h3><p>{report.covered}</p><h3>Reported future work</h3><p>{report.futureWork}</p><PublicationList report={report}/></>}
 </section>;
}
export function PublicationList({report}:{report:ResearchReport}){
 return <><h3>{report.papers.length} publications</h3><p className="muted">Dataset history + related work since {report.fromDate}. Checked {date(report.searchedAt)} · {report.provider} · {report.examined} search results examined. Summary uses up to 16 records; coverage is not exhaustive.</p>
 {(['source_citation','use_evidence','mention','related'] as const).filter(basis=>report.papers.some(p=>p.basis===basis)).map(basis=><div key={basis}><h4>{{source_citation:'Dataset card citations — benchmark not verified',use_evidence:'Possible dataset use — verify source identity',mention:'Name matches — dataset identity unverified',related:'Related work — dataset use unverified'}[basis]}</h4>{report.papers.filter(p=>p.basis===basis).map(p=><article key={p.id} className="publication"><a href={p.url} target="_blank" rel="noreferrer">[{p.id}] {p.title}</a><small>{p.year} · {p.venue}</small>{p.evidence&&<p>{p.evidence}</p>}{p.sourceUrl&&<a href={p.sourceUrl} target="_blank" rel="noreferrer">Original dataset card</a>}</article>)}{!report.papers.some(p=>p.basis===basis)&&<p className="muted">None found in this search.</p>}</div>)}
 {!report.papers.length&&<p className="muted">No matching publications found in this search.</p>}<p className="muted">{report.limitations}</p><small>Queries: {report.queries.join(' · ')}</small></>;
}
