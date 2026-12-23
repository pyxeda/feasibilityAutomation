import {date,read,title,type RecordData} from './api';
import {mentorDeferredLabels,type MentorDeferred} from '../../shared/mentor-ideas';
import {retryTiming} from '../../shared/run-retry';

export const mentorModelLabels:Record<string,string>={'compact-image':'Compact RGB','grayscale-image':'Grayscale','low-resolution-image':'Lower-resolution RGB','mobilenet-v2':'MobileNetV2','mobilenet-v3-small':'MobileNetV3 Small','efficientnet-b0':'EfficientNet-B0','resnet-18':'ResNet-18','confidence-cascade':'Confidence-based cascade','distilled-compact':'Distilled compact model','compute-frontier':'CPU/accuracy trade-off'};
const model=(id:string)=>mentorModelLabels[id]??id;
const p=(n:unknown)=>typeof n==='number'&&Number.isFinite(n)?(n*100).toFixed(1)+'%':'Not measured';
const ms=(x:unknown)=>typeof x==='number'&&Number.isFinite(x)?x.toFixed(1)+' ms':'Not measured';
const ci=(x:number)=>((x>=0?'+':'')+(100*x).toFixed(1));
const stripRetry=(s:string)=>s.replace(/^auto-retry-[12]-/,'');
const statusLabels:Record<string,string>={queued:'Queued',running:'Running',completed:'Finished',failed:'Failed',cancelled:'Cancelled',timed_out:'Timed out'};

export function mentorRounds(timeline:{runs:RecordData[];revisions:RecordData[]}):RecordData[]{
 const byId=new Map(timeline.runs.map(run=>[run.id,run]));
 const revisions=timeline.revisions.slice().reverse();
 const revisionIds=new Set(revisions.map(rev=>rev.run_id));
 const root=(run:RecordData)=>{let row=run;const seen=new Set<string>();
  while(row&&!seen.has(row.id)){seen.add(row.id);const base=stripRetry(row.id);
   if(revisionIds.has(base))return base;
   const parent=byId.get(row.parent_run_id)??(base!==row.id?byId.get(base):undefined);
   if(!parent)return base;
   row=parent;
  }
  return stripRetry(run.id);
 };
 const initial=timeline.runs.find(r=>!r.parent_run_id&&/^import-fetch-|^mentor-tabular-/.test(r.id)&&!revisionIds.has(r.id))
  ??timeline.runs.find(r=>!revisionIds.has(root(r)));
 const list=[...(initial?[{run_id:root(initial),created_at:initial.created_at,initial:true}]:[]),...revisions];
 return list.map((r:RecordData,i)=>({...r,number:initial?i:i+1,runs:timeline.runs.filter(run=>root(run)===r.run_id)
  .sort((a,b)=>String(a.created_at).localeCompare(String(b.created_at))||Number(a.job_kind!=='fetch')-Number(b.job_kind!=='fetch'))}));
}

function Results({run}:{run:RecordData}){
 const data=run.image, variants=Array.isArray(data?.variants)?data.variants:[];
 const unread=Array.isArray(data?.unmeasuredVariants)?data.unmeasuredVariants:[];
 return <>
 {data?.baseline&&<div className="table-wrap"><table><caption>Matched results from this round{Number.isFinite(data.holdoutImages)?' · '+data.holdoutImages+' held-out images':''}</caption><thead><tr><th>Model</th><th>Holdout accuracy</th><th>Difference vs baseline</th><th>Median CPU time / image</th></tr></thead><tbody>
 <tr><th scope="row">ResNet-18 baseline</th><td>{p(data.baseline.accuracy)}</td><td>Reference</td><td>{ms(data.baseline.timing?.medianMs)}</td></tr>
 {variants.filter((v:RecordData)=>typeof v.accuracy==='number').map((v:RecordData)=><tr key={v.id}><th scope="row">{model(v.id)}</th><td>{p(v.accuracy)}</td><td>{Number.isFinite(v.accuracy)&&Number.isFinite(data.baseline.accuracy)?ci(v.accuracy-data.baseline.accuracy)+' pp':'Not measured'}{Array.isArray(v.deltaAccuracyCI95)&&v.deltaAccuracyCI95.length===2? <small>{' · 95% CI '+v.deltaAccuracyCI95.map(ci).join(' to ')+' pp'}</small>:null}</td><td>{ms(v.timing?.medianMs)}</td></tr>)}
 </tbody></table><p className="muted">CPU time is not energy use. Compare timing within this round, not across workers or runs.</p></div>}
 {variants.map((v:RecordData)=>{
 const d=v.experimentDetail;
 if(!d)return null;
 return <div key={v.id} className="notice"><strong>{model(v.id)}</strong>
 {v.id==='confidence-cascade'&&<p>Routed {d.routed} of {d.total} held-out images to ResNet-18. Compact alone scored {p(d.cheapOnlyAccuracy)}.</p>}
 {v.id==='distilled-compact'&&<p>Distilled accuracy: {p(v.accuracy)} · same-size hard-label control: {p(d.hardLabelControlAccuracy)}.</p>}
 {v.id==='compute-frontier'&&d.selected&&<p>Fastest measured within 2.5 percentage points of baseline: {model(d.selected.id)}, {p(d.selected.accuracy)} at {ms(d.selected.ms)} per image.</p>}
 <small>{d.method}</small></div>;
 })}
 {!data?.baseline&&typeof run.holdout_accuracy==='number'&&<p>Holdout accuracy: {p(run.holdout_accuracy)}. No matched image variant result was recorded.</p>}
 {typeof run.table_accuracy==='number'&&<p>Tabular baseline balanced accuracy: {p(run.table_accuracy)}{typeof run.table_variant_accuracy==='number'?' · Requested comparison: '+p(run.table_variant_accuracy):''}.</p>}
 {typeof run.persistence_mae==='number'&&<p>Forecast MAE: persistence {run.persistence_mae.toPrecision(4)}{typeof run.drift_mae==='number'?' · drift '+run.drift_mae.toPrecision(4):''}{typeof run.ar_mae==='number'?' · lag-1 regression '+run.ar_mae.toPrecision(4):''}.</p>}
 {unread.length>0&&<p><strong>Scheduled but not measured:</strong> {unread.map((v:RecordData)=>model(v.id)+' ('+(v.reason==='time_budget'?'time budget reached':'model or input unavailable')+')').join(', ')}.</p>}
 {typeof run.result_reason==='string'&&<p>{run.result_reason}</p>}
 </>;
}

export function MentorRounds({id,timeline,currentId,archived,final}:{id:string;timeline:{runs:RecordData[];revisions:RecordData[]};currentId:string;archived:boolean;final:boolean}){
 const rounds=mentorRounds(timeline);
 const knownModels=new Set<string>();
 const seenByRound=new Map<string,Set<string>>();
 for(const round of rounds){seenByRound.set(round.run_id,new Set(knownModels));for(const run of round.runs)for(const v of run.image?.variants??[])knownModels.add(v.id);}
 if(!rounds.length)return null;
 return <section className="panel mentor-rounds" aria-label="Mentor rounds"><h2>Mentor rounds</h2>
 <p className="muted">Each round records what was queued, what ran, and what the experiment measured. Publication review is separate.</p>
 {rounds.slice().reverse().map((round:RecordData)=>{
  const runs=round.runs as RecordData[], latest=runs.at(-1);
  const pending=latest&&latest.id===currentId&&!archived&&!final&&retryTiming(latest,Date.now(),true);
  const earlier=seenByRound.get(round.run_id)??new Set<string>();
  const measured=[...new Set(runs.flatMap(r=>(r.image?.variants??[]).map((v:RecordData)=>String(v.id))))];
  const repeated=measured.filter(m=>earlier.has(m));
  const plan=[...new Set(runs.flatMap(r=>read(r.experiments,[]) as string[]))];
  const saved=runs.find(r=>r.id===round.run_id);const deferred=(read(latest?.deferred??saved?.deferred,round.deferred??[]) as MentorDeferred[]).filter(x=>x in mentorDeferredLabels);
  const required=read(latest?.required,[]) as string[];
  const missing=required.filter(x=>!latest?.image?.variants?.some((v:RecordData)=>v.id===x));
  const partial=(latest?.status==='completed'||latest?.status==='failed')&&(deferred.length>0||missing.length>0);
  const state=pending?'Automatic retry pending':partial?'Incomplete · requested results missing':latest?.status==='queued'&&latest.trainer_claimed_at?'Preparing compute':statusLabels[latest?.status]??'Run record unavailable';
  const awaitingAnalysis=latest?.job_kind==='fetch'&&latest.status==='completed'&&!archived&&!final;
  return <article className="mentor-round" key={round.run_id}>
  <h3>{round.initial?'Initial run':'Round '+round.number} <span className="quality">{awaitingAnalysis?'Download finished · analysis not started':state}</span></h3>
  {round.comment&&<details className="advanced"><summary>Mentor’s suggestion</summary><p style={{whiteSpace:'pre-wrap'}}>{round.comment}</p></details>}
  {plan.length>0&&<p><strong>Scheduled comparison:</strong> {plan.map(model).join(', ')} against ResNet-18.</p>}
  {repeated.length>0&&<p><strong>Previously tested model{repeated.length===1?'':'s'}:</strong> {repeated.map(model).join(', ')}. {repeated.length===measured.length?'No new model was measured in this round.':''}</p>}
  {deferred.length>0&&<p><strong>Not scheduled:</strong> {deferred.map(x=>mentorDeferredLabels[x]).join('; ')}. No result was produced for these requests.</p>}
  {runs.map(run=>{const started=run.recorded_start??(typeof run.observed_start==='number'?new Date(run.observed_start*1000).toISOString():null);
   return <div key={run.id} className="mentor-round-step">
    <p><strong>{run.job_kind==='fetch'?'Dataset preparation':run.job_kind==='mentor_tabular'?'Tabular evaluation':'Model comparison'}</strong> · {statusLabels[run.status]??title(String(run.status??'unknown'))}
    {' · '}<a href={'#datasets/'+encodeURIComponent(id)+'?tab=results&run='+encodeURIComponent(run.id)}>View run log</a></p>
    <p className="muted">{'Queued '+date(run.created_at)}{started?' · Started '+date(started):run.trainer_claimed_at?' · Compute claimed '+date(run.trainer_claimed_at):''}{run.finished_at?' · Ended '+date(run.finished_at):''}</p>
    {run.error&&<p><strong>Run stopped:</strong> {run.error}</p>}
    {(run.status==='completed'||!!run.image)&&run.job_kind!=='fetch'&&<Results run={run}/>}
  </div>;})}
  {missing.length>0&&latest?.status==='failed'&&<p><strong>Still missing:</strong> {missing.map(model).join(', ')}. This round has no final verdict.</p>}
  {!partial&&latest?.job_kind!=='fetch'&&latest?.status==='completed'&&<p className="muted">Publication review: {latest.review_status?title(latest.review_status):'Not recorded'}.</p>}
  </article>;
 })}
 </section>;
}
