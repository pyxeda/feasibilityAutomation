import type {RunEta} from '../../shared/pipeline';

type Event={event:string;timestamp:number;phase?:string;stage?:string;epoch?:number;images?:number;trainCount?:number;holdoutCount?:number;screeningTrainImages?:number;expand?:boolean;learningRate?:number;deadline?:number;fold?:number;workers?:number;durationSeconds?:number};
type Run={status:string;job_kind:string;trainer_slot?:string|null;trainer_claimed_at?:string|null;config:Record<string,any>};
const mean=(xs:number[])=>xs.length?xs.reduce((a,b)=>a+b,0)/xs.length:0;
const positive=(n:unknown):n is number=>typeof n==='number'&&Number.isFinite(n)&&n>0;

/** Estimates the current operation, never queue waiting time or a later automatic job. */
export function estimateRunEta(run:Run,input:Event[],now=Date.now()):RunEta{
 const unknown=(basis:string):RunEta=>({state:'estimating',basis});
 if(run.status==='queued')return {state:run.trainer_slot?'estimating':'waiting',basis:run.trainer_slot?'Container startup has no measured rate yet.':'Waiting for capacity; queue time is not estimated.'};
 if(run.status!=='running')return {state:'unavailable',basis:'Operation is no longer running.'};
 const events=input.filter(e=>positive(e.timestamp)&&e.timestamp*1000<=now+1000);
 const last=(kind:string)=>events.filter(e=>e.event===kind).at(-1);
 if(last('holdout_metrics')||last('fetch_completed'))return {state:'finishing',basis:'Computation finished; saving artifacts.'};
 if(run.job_kind==='fetch')return unknown('Download, extraction and upload times cannot yet be estimated from the available events.');
 const config=run.config,downsample=last('downsampled'),sample=last('sampling_started');
 const expanded=last('sampling_decision')?.expand===true;
 const train=expanded?downsample?.trainCount:(sample?.screeningTrainImages??downsample?.trainCount);
 const holdout=downsample?.holdoutCount;
 const legacyMayExpand=config.expandSample!==false&&config.samplingMode==='adaptive'&&!last('sampling_decision')&&positive(train)&&positive(downsample?.trainCount)&&downsample.trainCount>train;
 const estimate=(seconds:number,anchor:number,basis:string,extra=0):RunEta=>{
  const remaining=seconds-(now/1000-anchor);
  if(!Number.isFinite(remaining)||!Number.isFinite(extra))return unknown('Waiting for valid timing data.');
  if(remaining<=0)return {state:'overdue',basis:'Previous estimate elapsed; waiting for the next progress event to recalculate.'};
  const claim=Date.parse(run.trainer_claimed_at??''),baseDeadline=claim+Number(config.maxRunSeconds)*1000;
  const extension=last('time_budget_extended')?.deadline,deadline=positive(extension)?Math.min(extension*1000,baseDeadline+Number(config.maxRunSeconds)*1000):baseDeadline;
  return {state:'estimated',remainingSeconds:Math.ceil(remaining),...(extra>0?{upperSeconds:Math.ceil(remaining+extra)}:{}),finishAt:new Date(now+remaining*1000).toISOString(),budgetRisk:Number.isFinite(deadline)&&now+remaining*1000>deadline,basis};
 };
 if(config.trainingProtocol==='feature-screen-v1'){
  const features=events.filter(e=>e.event==='features_extracted'&&positive(e.images));
  const rates:number[]=[];
  for(let i=1;i<features.length;i++){const a=features[i-1],b=features[i],dt=b.timestamp-a.timestamp,di=b.images!-a.images!;if(dt>0&&di>0)rates.push(dt/di);}
  if(!rates.length||!positive(train)||!positive(holdout))return unknown('Waiting for image counts and two feature-extraction progress events.');
  const latest=features.at(-1)!,secondsPerImage=mean(rates.slice(-8));
  // Include holdout feature extraction, a small classifier allowance and artifact persistence.
  const remainingImages=Math.max(0,train+holdout-latest.images!);
  const extra=legacyMayExpand?(downsample!.trainCount!-train)*secondsPerImage+5:0;
  return estimate(remainingImages*secondsPerImage+20,latest.timestamp,'Recent image-feature throughput; includes final fitting, holdout evaluation and artifact allowance.'+(extra?' Range includes possible legacy sample expansion.':''),extra);
 }
 const epochs=positive(config.epochs)?config.epochs:3;
 const stage=expanded?'expanded':config.samplingMode==='adaptive'?'screening':'full';
 const epochEvents=events.filter(e=>e.event==='epoch'&&positive(e.epoch));
 const durations:number[]=[],refitDurations:number[]=[];
 const epochKey=(e:Event)=>`${e.learningRate??''}:${e.phase??''}`;
 const seenEpochs=new Map<string,Event>();
 for(const e of epochEvents){
  const k=epochKey(e),a=seenEpochs.get(k);
  if(a&&e.epoch===a.epoch!+1&&e.timestamp>a.timestamp){
   if(e.phase==='refit-all-training')refitDurations.push(e.timestamp-a.timestamp);
   else if(e.phase?.startsWith(stage+'-'))durations.push(e.timestamp-a.timestamp);
  }
  seenEpochs.set(k,e);
 }
 const folds=events.filter(e=>e.event==='fold_metrics'&&e.stage===stage);
 const parallel=events.filter(e=>e.event==='fold_parallelism'&&e.stage===stage).at(-1);
 const workers=positive(parallel?.workers)?Math.max(1,Math.min(5,Math.floor(parallel.workers))):1;
 const measuredFolds=folds.map(f=>f.durationSeconds).filter(positive);
 if(!durations.length&&epochs===1&&workers===1&&!measuredFolds.length)
  for(let i=1;i<folds.length;i++){const seconds=folds[i].timestamp-folds[i-1].timestamp;if(seconds>0)durations.push(seconds/1.15);}
 if(!durations.length&&!measuredFolds.length)return unknown('Waiting for consecutive epochs in one fold or a measured fold duration.');
 const foldSeconds=mean(measuredFolds.slice(-8));
 const epochSeconds=mean(durations.slice(-8))||foldSeconds/(epochs+.15);
 const validation=folds.map(f=>{const e=epochEvents.filter(e=>e.timestamp<=f.timestamp&&(positive(f.fold)?e.phase===stage+'-fold-'+f.fold:e.phase?.startsWith(stage+'-'))&&(f.learningRate==null||e.learningRate===f.learningRate)).at(-1);return e?f.timestamp-e.timestamp:0;}).filter(positive);
 const validationSeconds=mean(validation.slice(-8))||epochSeconds*.15;
 const refitEpochSeconds=mean(refitDurations.slice(-4))||epochSeconds*1.25;
 const evaluationSeconds=positive(train)&&positive(holdout)?Math.max(5,epochSeconds*holdout/(train*.8)*.5):epochSeconds*.15;
 const selected=last('model_selected'),refit=epochEvents.filter(e=>e.phase==='refit-all-training').at(-1);
 if(selected){
  const remainingEpochs=Math.max(0,epochs-(refit?.epoch??0));
  return estimate(remainingEpochs*refitEpochSeconds+evaluationSeconds+15,refit?.timestamp??selected.timestamp,'Observed epoch timings, scaled to final training size; includes holdout evaluation and artifact allowance.');
 }
 const rates=[...new Set<number>(config.learningRates??[.001,.0001])];
 const latestEpoch=epochEvents.filter(e=>e.phase?.startsWith(stage+'-')).at(-1),lastFold=folds.at(-1);
 const started=events.filter(e=>e.event==='fold_started'&&e.stage===stage);
 const anchor=Math.max(latestEpoch?.timestamp??0,lastFold?.timestamp??0,started.at(-1)?.timestamp??0);
 const typicalFold=foldSeconds||epochs*epochSeconds+validationSeconds;
 let remainingCV=0;
 if(workers===1){
  const partial=latestEpoch&&latestEpoch.timestamp>(lastFold?.timestamp??0)?latestEpoch.epoch!:0;
  remainingCV=Math.max(0,5*rates.length-folds.length)*typicalFold-partial*epochSeconds;
 }else{
  // Folds overlap only within a learning rate; future rates cannot consume spare
  // workers from the current rate. Do not divide the final refit by concurrency.
  for(const rate of rates){
   const lanes=Array<number>(workers).fill(0),pending:number[]=[];
   for(let fold=1;fold<=5;fold++){
    if(folds.some(f=>f.fold===fold&&f.learningRate===rate))continue;
    const latest=seenEpochs.get(`${rate}:${stage}-fold-${fold}`);
    const begin=started.filter(f=>f.fold===fold&&f.learningRate===rate).at(-1);
    if(latest||begin){
     const checkpoint=latest??begin!;
     // Charge remaining work per active lane at the common anchor to avoid counting
     // concurrent progress twice. Reserve time for validation after the last epoch.
     const duration=latest?Math.max(0,epochs-latest.epoch!)*epochSeconds+validationSeconds:typicalFold;
     const i=lanes.indexOf(Math.min(...lanes));lanes[i]+=Math.max(1,duration-(anchor-checkpoint.timestamp));
    }else pending.push(typicalFold);
   }
   for(const duration of pending){const i=lanes.indexOf(Math.min(...lanes));lanes[i]+=duration;}
   remainingCV+=Math.max(...lanes);
  }
 }
 const remaining=Math.max(0,remainingCV)+epochs*refitEpochSeconds+evaluationSeconds+15;
 const extra=legacyMayExpand?Math.ceil(5/workers)*rates.length*typicalFold*downsample!.trainCount!/train!:0;
 return estimate(remaining,anchor,'Observed training and validation timings'+(workers>1?`; up to ${workers} validation folds at once`:'')+'; includes final refit, holdout evaluation and artifact allowance.'+(extra?' Range includes possible legacy sample expansion.':''),extra);
}
