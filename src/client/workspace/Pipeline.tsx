import {progressLabel} from '../../shared/pipeline';
import {useData,date,title,type RecordData} from './api';
import {Notice} from './common';

export function Pipeline({compact=false}:{compact?:boolean}){
 const {data,error}=useData('/pipeline');
 if(!data)return <Notice error={error}/>;
 const count=(kind:string,status:string)=>data.counts.filter((r:RecordData)=>r.job_kind===kind&&r.status===status).reduce((n:number,r:RecordData)=>n+r.count,0);
 const total=data.counts.reduce((n:number,r:RecordData)=>n+r.count,0);
 return <section className="panel" aria-label="Pipeline progress"><h2>Pipeline progress</h2><Notice error={error}/>
 <p><strong>{data.inventory.good} Good</strong> · {data.inventory.usable} ready and unassigned · {data.inventory.poor} Poor</p>
 <p>Downloads: {count('fetch','running')} running, {count('fetch','queued')} queued · Analysis: {count('analysis','running')} running, {count('analysis','queued')} queued</p>
 <p className="muted">Workspace totals, independent of your table filters. Good shows completed results; downloads and ongoing analysis appear here. Inventory excludes archives; already requested archived jobs continue.</p>
 {compact?<a href="#activity?tab=pipeline">See live progress and recent failure reasons →</a>:<>
 <p className="muted">Capacity: {data.capacity.fetch} download slots and {data.capacity.analysis} analysis slots, plus dedicated URL imports/retries. Epochs can take several minutes; the latest logged event is not a heartbeat or an estimate of time remaining.</p>
 <div className="table-wrap"><table><thead><tr><th>Dataset</th><th>Operation</th><th>Progress</th><th>Requested / admitted</th><th>Latest logged event</th></tr></thead><tbody>{data.jobs.map((r:RecordData)=><tr key={r.id}><td><a href={r.project_id?'#datasets/'+r.project_id:'#runs'}>{r.name}</a>{r.archived_at&&<small>Archived</small>}</td><td>{title(r.job_kind)} · {r.execution_mode==='dedicated'?'Dedicated':'Pool'}</td><td>{progressLabel(r as any)}</td><td>{date(r.created_at)}<br/>{r.trainer_claimed_at?'Admitted '+date(r.trainer_claimed_at):'Waiting'}</td><td>{typeof r.latestEvent?.timestamp==='number'?date(new Date(r.latestEvent.timestamp*1000).toISOString()):'No timed event yet'}</td></tr>)}</tbody></table></div>
 <p className="muted">Showing {data.jobs.length} of {total} active operations, running first. Refreshed {date(data.asOf)}.</p>
 <h3>Failure reasons in the last 24 hours</h3><p className="muted">Includes archived operations and separate retry attempts. Download targets count validated downloads, not Good outcomes.</p>
 {data.failures.length?<ul>{data.failures.map((r:RecordData,i:number)=><li key={i}>{r.count} × {title(r.job_kind)}: {r.error??'No error recorded'}</li>)}</ul>:<p>No failed operations.</p>}
 <a href="#failed-imports">Review file and byte limit failures →</a>
 </>}
 </section>;
}
