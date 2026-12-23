export const RETRY_LIMIT=2;
export const RETRY_WINDOW_MS=2*60*60_000;

export function retryAttempt(id:unknown):number {
 const match=typeof id==='string'&&/^auto-retry-([1-2])-/.exec(id);
 return match?Number(match[1]):0;
}

export function recoverableRunError(error:unknown,experiment=false):boolean {
 if(typeof error!=='string')return false;
 if(experiment&&(error==="No module named 'time_budget'"||error.startsWith('Requested mentor test timed out')))return true;
 return /^(?:Container readiness timeout: |Job container stopped unexpectedly$|Dataset upload failed$|Job start failed \((?:408|429|5\d\d)\):|(?:Mentor job|Trainer) startup was interrupted\.|Could not dispatch (?:the dedicated job|the job) after five attempts\.|Provider returned HTTP (?:408|429|5\d\d)$|The public CSV (?:download timed out|provider is temporarily unavailable)\.$|The queued tabular evaluation could not be executed\.$)/.test(error);
}

export function mentorSnapshotRecovery(error:unknown,kind:unknown):boolean {
 return kind==='fetch'&&typeof error==='string'&&/^Normalized dataset (?:extracted images|ZIP) exceeds configured snapshot byte budget$/.test(error);
}

export function retryTiming(run:{id?:unknown;finished_at?:unknown;status?:unknown;error?:unknown;job_kind?:unknown;config?:unknown},now=Date.now(),mentor=false){
 const n=retryAttempt(run.id),at=typeof run.finished_at==='string'?Date.parse(run.finished_at):NaN;
 let experiment=false;
 try{const c=typeof run.config==='string'?JSON.parse(run.config):run.config;experiment=run.job_kind==='analysis'&&Array.isArray(c?.mentorExperiments)&&c.mentorExperiments.length>0;}catch{}
 const repair=mentor&&mentorSnapshotRecovery(run.error,run.job_kind);
 if(n>=RETRY_LIMIT||run.status!=='failed'||(!repair&&!recoverableRunError(run.error,experiment))||!Number.isFinite(at)||now-at>RETRY_WINDOW_MS)return null;
 return {attempt:n+1,readyAt:at+(n===0?60_000:5*60_000),...(repair?{repair:'smaller-snapshot' as const}:{})};
}
