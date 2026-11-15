import {progressLabel,etaLabel} from '../../shared/pipeline';
import {useData,date,title,type RecordData} from './api';
import {Notice} from './common';
export function Pipeline({compact=false}:{compact?:boolean}){
 const {data,error}=useData('/pipeline');
 if(!data)return <Notice error={error}/>;
 const count=(kind:string,status:string)=>data.counts.filter((r:RecordData)=>r.job_kind===kind&&r.status===status).reduce((n:number,r:RecordData)=>n+r.count,0);
 const total=data.counts.reduce((n:number,r:RecordData)=>n+r.count,0);
 return <section aria-label="Workspace progress"><Notice error={error}/><div className="status-strip">
 <a href="#datasets"><strong>{data.inventory.good}</strong> Good</a><a href="#datasets?filter=ready"><strong>{data.inventory.usable}</strong> Unassigned Good</a>
 <a href="#activity?tab=pipeline"><strong>{count('fetch','running')+count('analysis','running')}</strong> Running</a><a href="#activity?tab=pipeline"><strong>{count('fetch','queued')+count('analysis','queued')}</strong> Queued</a>
 <a href="#failed-imports"><strong>{data.openFailures}</strong> Issues</a><a href="#activity?tab=recent">Recent activity →</a></div>
 {!compact&&<><div className="section-title"><h2>Running & queued</h2><span className="muted">{data.capacity.fetch} download slots · {data.capacity.analysis} analysis slots</span></div>
 <p className="muted">24 h: {data.recent.downloads} downloaded · {data.recent.analyses} analyzed · {data.recent.failed} failed</p>
 <div className="table-wrap"><table><thead><tr><th>Dataset</th><th>Operation</th><th>Progress</th><th>ETA remaining</th><th>Admitted</th><th>Last event</th></tr></thead><tbody>{data.jobs.map((r:RecordData)=><tr key={r.id}><td><a href={r.project_id?'#datasets/'+r.project_id:'#runs'}>{r.name}</a>{r.archived_at&&<small>Archived</small>}</td><td>{title(r.job_kind)}{r.execution_mode==='dedicated'&&<small>Dedicated</small>}</td><td>{progressLabel(r as any)}</td><td title={(r.eta?.finishAt?'Estimated finish: '+date(r.eta.finishAt)+'. ':'')+(r.eta?.basis??'')}>{etaLabel(r.eta)}{r.timeExtension&&<small>Time limit extended</small>}{r.eta?.budgetRisk&&<small>May exceed time limit</small>}</td><td>{r.trainer_claimed_at?date(r.trainer_claimed_at):'Queued '+date(r.created_at)}</td><td>{typeof r.latestEvent?.timestamp==='number'?date(new Date(r.latestEvent.timestamp*1000).toISOString()):'—'}</td></tr>)}</tbody></table>{!total&&<p className="empty">No active jobs.</p>}</div>
 <div className="pagination"><span>{data.jobs.length} of {total} jobs · {date(data.asOf)}</span><a href="#failed-imports">Resolve issues →</a></div>
 <details className="advanced"><summary>Failure reasons · 24 h</summary>{data.failures.length?<ul>{data.failures.map((r:RecordData,i:number)=><li key={i}>{r.count} × {title(r.job_kind)}: {r.error??'No error recorded'}</li>)}</ul>:<p>None.</p>}<small>Includes retries and archives. Event timestamps are not heartbeats.</small></details></>}
 </section>;
}
