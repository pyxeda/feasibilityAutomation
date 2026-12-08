// Stable names preserve jobs accepted before the download/analysis pool split.
export const trainingSlots=['singleton','pool-2','pool-3','pool-4','pool-5','pool-6'];
export const downloadSlots=['download-1','download-2'];

export type ProgressRun={status:string;job_kind:string;trainer_slot?:string|null;completedFolds:number;totalFolds:number;latestEvent?:{event?:string;phase?:string;epoch?:number;fold?:number;stage?:string;workers?:number;images?:number;timestamp?:number}|null};
export function progressLabel(run:ProgressRun){
 if(run.status==='queued')return run.trainer_slot?'Starting container':'Waiting for '+(run.job_kind==='fetch'?'download':'analysis')+' capacity';
 const event=run.latestEvent;
 if(run.job_kind==='analysis'){
  if(event?.event==='fold_parallelism')return event.workers&&event.workers>1?`Preparing ${event.workers} parallel validation folds`:'Preparing validation folds';
  if(event?.event==='fold_started')return `Validation fold ${event.fold??'—'} started · ${run.completedFolds}/${run.totalFolds} complete`;
  if(event?.event==='dataset_inspected')return 'Images inspected · preparing stratified splits';
  if(event?.event==='downsampled'||event?.event==='sampling_started')return 'Dataset prepared · starting validation';
  if(event?.event==='holdout_metrics')return 'Holdout evaluated · saving results';
  if(event?.event==='features_extracted')return `${event.images??0} image features extracted · ${event.phase??'training'}`;
  const folds=`${run.completedFolds}/${run.totalFolds} validation folds complete`;
  if(event?.phase==='refit-all-training'||event?.event==='model_selected')return folds+' · final training'+(event?.event==='epoch'?` · epoch ${event.epoch}`:'');
  if(!event)return 'Starting analysis · waiting for trainer updates';
  const phase=event?.phase?.replace(/^(screening|expanded|full)-fold-(\d+)$/i,(_,stage,fold)=>stage+' fold '+fold)??'training';
  return folds+(event?.event==='epoch'?` · ${phase}, epoch ${event.epoch}`:'');
 }
 return event?.event?event.event.replaceAll('_',' '):'Downloading / validating';
}

export type RunEta={state:'estimated'|'estimating'|'waiting'|'finishing'|'overdue'|'unavailable';basis:string;remainingSeconds?:number;upperSeconds?:number;finishAt?:string;budgetRisk?:boolean};
export function etaLabel(eta?:RunEta){
 if(!eta)return 'Estimating';
 if(eta.state!=='estimated')return {estimating:'Estimating',waiting:'—',finishing:'Finishing',overdue:'Re-estimating',unavailable:'—'}[eta.state];
 const duration=(seconds:number)=>{const minutes=Math.ceil(seconds/60);return seconds<60?'<1 min':minutes<60?`${minutes} min`:`${Math.floor(minutes/60)} h`+(minutes%60?` ${minutes%60} min`:'');};
 return eta.upperSeconds?`~${duration(eta.remainingSeconds!)}–${duration(eta.upperSeconds)}`:`~${duration(eta.remainingSeconds!)}`;
}

export function lastCompletedStep(event?:Record<string,any>|null){
 if(!event)return 'No completed step yet';
 switch(event.event){
  case 'epoch':return `${event.phase??'Training'} · epoch ${event.epoch} complete`;
  case 'fold_metrics':return `${event.stage??'Validation'} · fold ${event.fold} evaluated`;
  case 'features_extracted':return `${event.images} image features extracted · ${event.phase??'training'}`;
  case 'file_downloaded':return `File ${event.index} downloaded`;
  case 'model_selected':return 'Best model selected';
  case 'holdout_metrics':return 'Holdout evaluated';
  case 'dataset_inspected':return 'Dataset inspected';
  case 'downsampled':return 'Dataset balanced';
  case 'fetch_completed':return 'Download validated';
  case 'source_preflight':return 'Source checked';
  default:return 'No completed step yet';
 }
}
