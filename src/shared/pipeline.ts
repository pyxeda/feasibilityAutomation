// Stable names preserve jobs accepted before the download/analysis pool split.
export const trainingSlots=['singleton','pool-2','pool-3','pool-4','pool-5','pool-6'];
export const downloadSlots=['download-1','download-2'];

export type ProgressRun={status:string;job_kind:string;trainer_slot?:string|null;completedFolds:number;totalFolds:number;latestEvent?:{event?:string;phase?:string;epoch?:number;images?:number;timestamp?:number}|null};
export function progressLabel(run:ProgressRun){
 if(run.status==='queued')return run.trainer_slot?'Starting container':'Waiting for '+(run.job_kind==='fetch'?'download':'analysis')+' capacity';
 const event=run.latestEvent;
 if(run.job_kind==='analysis'){
  if(event?.event==='features_extracted')return `${event.images??0} image features extracted · ${event.phase??'training'}`;
  const folds=`${run.completedFolds}/${run.totalFolds} validation folds complete`;
  if(event?.phase==='refit-all-training'||event?.event==='model_selected')return folds+' · final training';
  return folds+(event?.event==='epoch'?` · ${event.phase}, epoch ${event.epoch}`:'');
 }
 return event?.event?event.event.replaceAll('_',' '):'Downloading / validating';
}
