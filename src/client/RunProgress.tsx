import {etaLabel,lastCompletedStep,progressLabel,type ProgressRun,type RunEta} from '../shared/pipeline';
import {useData,date,read,title,type RecordData} from './workspace/api';
import {Notice} from './workspace/common';

type Timing=ProgressRun&{eta?:RunEta;lastCompletedEvent?:RecordData|null;created_at:string;trainer_claimed_at?:string|null;finished_at?:string|null;asOf:string};

export function elapsedLabel(from:string|null|undefined,to:string|null|undefined){
 const seconds=(Date.parse(to??'')-Date.parse(from??''))/1000;
 if(!Number.isFinite(seconds)||seconds<0)return '—';
 const minutes=Math.floor(seconds/60),hours=Math.floor(minutes/60);
 return hours?hours+' h '+minutes%60+' min':minutes?minutes+' min':Math.floor(seconds)+' sec';
}

export function RunProgress({run}:{run:RecordData}){
 const {data,error}=useData('/feasibility/runs/'+encodeURIComponent(run.id)+'/progress',0,['queued','running','uploading','receiving'].includes(run.status));
 const progress=data as Timing|undefined;
 const current=(progress?.status??run.status) as string;
 const active=['queued','running','receiving'].includes(current);
 const config=read(run.config);
 const parameters=run.job_kind==='analysis'&&config.trainingProtocol==='resnet152-v1'&&Number.isInteger(config.epochs)&&Array.isArray(config.learningRates)
  ?`ResNet-152 · ${config.epochs} epochs per fold · ${new Set(config.learningRates).size} learning-rate trials · final refit and holdout evaluation`:null;
 const status=current==='running'?'Running':current==='queued'?'Queued':title(current);
 const received=progress?.latestEvent?.timestamp;
 const previous=Number.isFinite(received)?date(new Date(received!*1000).toISOString()):'No events yet';
 const requested=progress?.trainer_claimed_at??(current==='queued'?progress?.created_at:null);
 return <section className="panel" aria-label="Run progress">
  <h3>{status}</h3>
  <p role="status">{progress&&active?progressLabel(progress):current==='running'?'Waiting for the first progress update.':current==='queued'?'Waiting for analysis capacity.':current==='completed'?'Results are ready.':current==='failed'?'The run ended before all results were ready.':'Preparing the dataset.'}</p>
  {parameters&&<p className="muted">{parameters}</p>}
  {active&&<p className="muted">{progress?.trainer_claimed_at?'Elapsed':'Time in queue'}: <strong>{elapsedLabel(requested,progress?.asOf)}</strong> · ETA: <strong>{etaLabel(progress?.eta)}</strong> · Last event: {previous}</p>}
  {active&&<><p>Last completed step: {lastCompletedStep(progress?.lastCompletedEvent)}</p><p className="muted">{progress?.eta?.basis??'A time estimate is available after the trainer reports progress.'}</p>{progress?.eta?.budgetRisk&&<p className="muted">At the observed pace, the run may exceed its training time limit.</p>}</>}
  <Notice error={error}/>
 </section>;
}
