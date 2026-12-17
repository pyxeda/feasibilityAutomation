import {z} from 'zod';
import type {Env} from '../types';
const sha=z.string().regex(/^[a-f0-9]{64}$/), fraction=z.number().min(0).max(1);
const condition=z.object({baseline_macro_f1:fraction,augmented_macro_f1:fraction,n:z.number().int().positive()}).strip();
const evidence=z.object({
 version:z.literal(1),seed:z.number().int(),archive_sha256:sha,manifest_sha256:sha,
 train_n:z.number().int().positive(),test_n:z.number().int().positive(),grouped:z.literal(true),splits_disjoint:z.literal(true),
 train_groups:z.number().int().min(2),test_groups:z.number().int().min(2),
 metrics:z.object({clean:condition,jpeg10:condition,jpeg35:condition,half:condition,quarter:condition}).strict(),
 artifacts:z.object({'predictions.csv':sha,'split.csv':sha}).strict()
}).strip();
type Job={id:string;project_id:string;source_run_id:string;archive_sha256:string;manifest_sha256:string;result_sha256:string|null;result_key:string|null;status:string};
export async function measuredWorkshopReport(env:Env,job:Job){
 if(job.status!=='completed'||!job.result_sha256||!job.result_key||
  !job.result_key.startsWith('workshop/jobs/'+job.id+'/')||!/^workshop\/jobs\/[a-f0-9-]+\/[a-f0-9-]+\/results\.json$/.test(job.result_key))return null;
 const object=await env.ARTIFACTS.get(job.result_key);if(!object||object.size>1_000_000)return null;
 const bytes=await object.arrayBuffer();
 const actual=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(v=>v.toString(16).padStart(2,'0')).join('');
 if(actual!==job.result_sha256)return null;
 try{
  const r=evidence.parse(JSON.parse(new TextDecoder().decode(bytes)));
  if(r.archive_sha256!==job.archive_sha256||r.manifest_sha256!==job.manifest_sha256||r.train_n+r.test_n>2400||
     r.train_groups>r.train_n||r.test_groups>r.test_n||Object.values(r.metrics).some(m=>m.n!==r.test_n))return null;
  const scores=Object.entries(r.metrics).map(([name,m])=>'| '+name+' | '+m.baseline_macro_f1.toFixed(4)+' | '+m.augmented_macro_f1.toFixed(4)+' | '+(m.augmented_macro_f1-m.baseline_macro_f1).toFixed(4)+' |').join('\n');
  return [
   '# Publication Feasibility\n\n**Measured, not ready to assign.** The experiment completed. A distinct contribution, target workshop and current deadline have not been established by this run.',
   '# Research Question and Methodology\n\nTest whether fixed training-only JPEG and resolution augmentations improve a ridge image classifier on the same clean and deliberately degraded holdout images. Seed '+r.seed+'.',
   '# Knowledge Share\n\nMacro-F1 weights classes equally. A paired comparison uses the same examples for both classifiers. The split manifest separates stated groups; this run alone does not establish source identity, licensing, external validity or novelty.',
   '# Dataset and Completed Work\n\nPinned archive SHA-256: '+r.archive_sha256+'\n\nSplit manifest SHA-256: '+r.manifest_sha256+'\n\n'+r.train_n+' training images in '+r.train_groups+' groups and '+r.test_n+' test images in '+r.test_groups+' groups.\n\nPredictions SHA-256: '+r.artifacts['predictions.csv']+'\n\nSplit output SHA-256: '+r.artifacts['split.csv'],
   '# Test Results\n\n| Condition | Baseline macro-F1 | Alternate macro-F1 | Difference |\n|---|---:|---:|---:|\n'+scores+'\n\nThese are point estimates, not group-level confidence intervals.',
   '# Application and Submission Readiness\n\nCompare against the closest prior experiments, test practically meaningful effects and verify an open workshop call before proposing an assignment. TIE is unassessed; no successful feasibility submission timestamp is recorded.'
  ].join('\n\n---\n\n')+'\n';
 }catch{return null;}
}
