import {retryAttempt,retryTiming,RETRY_LIMIT} from '../../shared/run-retry';
import {useRef,useState} from 'react';
import {mentorDeferredLabels,mentorResult,type MentorDeferred} from '../../shared/mentor-ideas';
import {RequestError,date,request,title,useData,read,type RecordData} from './api';
import {Notice} from './common';
import {mentorModelLabels} from './MentorRounds';

export function MentorIdea({project,currentRun,history,onChange}:{project:RecordData;currentRun?:RecordData;history:RecordData[];onChange:()=>void}){
 const {data:me}=useData('/me',0,false);
 const [comment,setComment]=useState(''),[show,setShow]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[receipt,setReceipt]=useState<RecordData|null>(null);
 const key=useRef<{body:string;id:string}|null>(null);
 const percentage=(value:unknown)=>typeof value==='number'?`${(100*value).toFixed(1)}%`:'Not measured';
 const errorValue=(value:unknown)=>typeof value==='number'?value.toPrecision(4):'Not measured';
 const verdict=mentorResult(project),final=!!project.mentor_accepted_run_id||!!project.catalog_decision;
 const plan=read(currentRun?.config).mentorExperiments;
 const result=read(currentRun?.result),measured=result.mentorExperiment;
 const inspection=result.evidence?.inspection??result.inspection,tableEvidence=result.evidence;
 const labels:Record<string,string>={'compact-image':'Compact RGB model','grayscale-image':'Grayscale model','low-resolution-image':'Lower-resolution RGB model','mobilenet-v2':'MobileNetV2','mobilenet-v3-small':'MobileNetV3 Small','efficientnet-b0':'EfficientNet-B0'};
 const retry=!final&&!project.archived_at&&!project.assigned_to?retryTiming(currentRun??{},Date.now(),true):null,attempt=retryAttempt(currentRun?.id);
 const scope=read(currentRun?.input_spec).mentorScope;
 const oldRevision=history.find(r=>r.run_id===currentRun?.id?.replace(/^auto-retry-[12]-/,''));
 const missingRequested=scope?Boolean(scope.deferred?.length||scope.required?.some((id:string)=>!measured?.variants?.some((v:RecordData)=>v.id===id))):Boolean(oldRevision?.deferred?.length);
 const canReview=!retry&&!!verdict&&!final&&!project.archived_at&&me?.email===project.created_by;
 async function send(action:'accept'|'revisit'){
  const body={runId:project.current_run_id,action,...(action==='revisit'?{comment:comment.trim()}:{})};
  const fingerprint=JSON.stringify(body);
  if(key.current?.body!==fingerprint)key.current={body:fingerprint,id:crypto.randomUUID()};
  setBusy(true);setError('');
  try{const response=await request('/datasets/'+encodeURIComponent(project.id)+'/mentor-feedback','POST',body,undefined,key.current.id);setReceipt(response);setShow(false);setComment('');onChange();}
  catch(e){setError(e instanceof RequestError&&e.code==='mentor_scope_review'?e.message+' If that concern does not apply, clarify what this next round would do and resubmit.':e instanceof Error?e.message:'Could not save your feedback.');}
  finally{setBusy(false);}
 }
 return <section className="panel" aria-label="Mentor idea">
  <h2>Mentor idea</h2>
  <p>Suggested by <strong>{project.idea_proposer}</strong> · <strong>{retry?'Automatic retry pending':missingRequested?'Requested tests not yet complete':verdict?(final?'Final: ':'Provisional: ')+title(verdict):'In progress'}</strong></p>
  <p style={{whiteSpace:'pre-wrap'}}>{project.mentor_idea}</p>
  {Array.isArray(plan)&&plan.length>0&&<p><strong>Experiment:</strong> {plan.map(x=>mentorModelLabels[x]??x).join(', ')} versus the standard ResNet-18 baseline on the same images.</p>}
  {measured&&Array.isArray(measured.variants)&&<div className="table-wrap"><table><thead><tr><th>Model</th><th>Holdout accuracy</th><th>Median CPU time per image</th><th>Saved model</th></tr></thead><tbody>
  {[{...measured.baseline,id:'Baseline'},...measured.variants.filter((v:RecordData)=>typeof v.accuracy==='number')].map((v:RecordData)=><tr key={v.id}><th>{labels[v.id]??v.id}</th><td>{(v.accuracy*100).toFixed(1)}%</td><td>{v.timing.medianMs.toFixed(2)} ms</td><td>{(v.modelBytes/1024).toFixed(1)} KiB</td></tr>)}</tbody></table><p className="muted">{measured.measurement} {measured.splitCaveat}</p></div>}
  {Array.isArray(measured?.unmeasuredVariants)&&measured.unmeasuredVariants.length>0&&<p role="status">Not measured: {measured.unmeasuredVariants.map((v:RecordData)=>[labels[v.id]??v.id,(v.reason==='time_budget'?'time budget reached':v.reason==='model_or_input_unavailable'?'model or input unavailable':v.reason)].filter(Boolean).join(' — ')).join('; ')}. A partial comparison is not a completed test.</p>}
  {inspection&&Number.isInteger(inspection.rows)&&<p><strong>Dataset inspection:</strong> {inspection.rows} rows, {inspection.columns} columns. {inspection.observedClockColumns>0?'Observed time column detected.':''}</p>}
  {tableEvidence?.repair&&<p><strong>Dataset cleanup:</strong> {tableEvidence.repair.removedInvalid??0} incomplete or invalid rows and {tableEvidence.repair.removedConflicting??0} conflicting rows excluded. The original source was not changed.</p>}
  {tableEvidence?.model&&tableEvidence?.majorityBaseline&&<div className="table-wrap"><table><caption>Matched tabular results on held-out rows</caption><thead><tr><th>Model</th><th>Balanced accuracy</th></tr></thead><tbody>
   {[['Majority baseline',tableEvidence.majorityBaseline],['Standard scaling',tableEvidence.model],['Robust scaling',tableEvidence.testedVariant?.model],['Gaussian Naive Bayes',tableEvidence.secondModel?.model]].filter(([,v])=>!!v).map(([name,v])=><tr key={name}><th>{name}</th><td>{percentage(v.balancedAccuracy)}</td></tr>)}
  </tbody></table><p className="muted">{tableEvidence.splitAssumption}</p></div>}
  {tableEvidence?.holdout?.persistenceMAE!=null&&<div className="table-wrap"><table><caption>One-step forecasts on the final chronological holdout</caption><thead><tr><th>Model</th><th>Mean absolute error</th></tr></thead><tbody>
   {[['Last observation',tableEvidence.holdout.persistenceMAE],['Drift',tableEvidence.holdout.driftMAE],['Lag-1 regression',tableEvidence.holdout.autoregressiveMAE]].map(([name,v])=><tr key={name}><th>{name}</th><td>{errorValue(v)}</td></tr>)}
  </tbody></table><p className="muted">{tableEvidence.holdout.testObservations} held-out observations after five chronological validation blocks.</p></div>}
  {project.mentor_measured_reason&&<p>{project.mentor_measured_reason}</p>}
  {retry&&<p>The Automator will retry without your input (attempt {retry.attempt} of {RETRY_LIMIT}){retry.repair==='smaller-snapshot'?' with a smaller balanced sample':''}.</p>}
  {!retry&&attempt>0&&<p className="muted">Automatic retry {attempt} of {RETRY_LIMIT}{currentRun?.status==='failed'?' ended without a result.':'.'}</p>}
  {verdict&&!final&&!retry&&<p className="muted">{missingRequested?'This round is incomplete. Use the original suggestion or specify a narrower test to continue.':'Add feedback to run a supported experiment, or accept this verdict. A proposal is not a measured result.'}</p>}
  {receipt?.status==='queued'&&currentRun?.id!==receipt.runId&&<p role="status"><strong>Round queued, not yet started.</strong>{Array.isArray(receipt.experiments)?' Scheduled: '+receipt.experiments.map((x:string)=>mentorModelLabels[x]??x).join(', ')+'.':''}{Array.isArray(receipt.deferred)&&receipt.deferred.length?' Not scheduled: '+receipt.deferred.map((x:MentorDeferred)=>mentorDeferredLabels[x]).join('; ')+'.':''} See Mentor rounds for live progress.</p>}
  <Notice error={error}/>
  {canReview&&<div className="workspace-actions">
   {!show&&<button type="button" className="primary" disabled={busy} onClick={()=>{if(missingRequested&&oldRevision?.comment)setComment(oldRevision.comment);setShow(true);}}>Add feedback and revisit</button>}
   <button type="button" className="secondary" disabled={busy||missingRequested} onClick={()=>void send('accept')}>Accept {title(verdict!)} verdict</button>
  </div>}
  {canReview&&show&&<form onSubmit={e=>{e.preventDefault();void send('revisit');}}>
   <label className="field"><span>What should the next round test?</span><textarea value={comment} maxLength={3000} minLength={10} rows={4} placeholder="For example: compare a lower-compute model" required onChange={e=>setComment(e.target.value)}/></label>
   <div className="workspace-actions"><button className="primary" disabled={busy||comment.trim().length<10}>{busy?'Saving…':'Run another round'}</button><button type="button" className="quiet" disabled={busy} onClick={()=>setShow(false)}>Cancel</button></div>
  </form>}
 </section>;
}
