import {useData} from './api';
import {workshopStatusLabels,publicationStandard} from '../../shared/workshop-publication';
export function WorkshopPublication({id}:{id:string}){
 const {data,error}=useData('/workshop-publication/'+encodeURIComponent(id));
 const r=data?.result,label=data?.status&&workshopStatusLabels[data.status as keyof typeof workshopStatusLabels];
 return <section className="panel" aria-label="Publication case"><h2>Publication case</h2>
 <p><strong>{label??(error?'Review unavailable':data?.enabled===false?'Automated review paused':'Not reviewed yet')}</strong> · {publicationStandard}</p>
 {r?.rationale&&<p>{r.rationale}</p>}
 {r?.pitch&&<p><strong>{data.status==='promising'?'Student pitch':'Candidate pitch · not validated'}</strong><br/>{r.pitch}</p>}
 {r?.experiment&&<p><strong>{r.validation==='tested'?'Experiment evidence':'Next experiment'}</strong><br/>{r.experiment}</p>}
 {r?.papers?.length>0&&<details><summary>Supporting literature</summary><ul>{r.papers.map((p:{id:string;url:string;title:string;year:number;basis:string})=><li key={p.id}><a href={p.url} target="_blank" rel="noreferrer">{p.title}</a> ({p.year}) · {p.basis.replaceAll('_',' ')}</li>)}</ul></details>}
 <small className="muted">Technical performance and workshop suitability are assessed separately. A specific venue or deadline still needs verification.</small>
 </section>;
}
