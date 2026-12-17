import {it,expect} from 'vitest';
import {measuredWorkshopReport} from '../src/worker/services/workshop-measured-report';
import type {Env} from '../src/worker/types';
const sha='c'.repeat(64), manifest='d'.repeat(64);
const scores={baseline_macro_f1:.6,augmented_macro_f1:.8,n:12};
const raw={version:1,seed:9,archive_sha256:sha,manifest_sha256:manifest,train_n:24,test_n:12,grouped:true,splits_disjoint:true,train_groups:6,test_groups:3,metrics:{clean:scores,jpeg10:scores,jpeg35:scores,half:scores,quarter:scores},artifacts:{'predictions.csv':sha,'split.csv':manifest}};
async function fixture(obj=raw){
 const bytes=new TextEncoder().encode(JSON.stringify(obj));
 const digest=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(n=>n.toString(16).padStart(2,'0')).join('');
 return {env:{ARTIFACTS:{get:async()=>({size:bytes.length,arrayBuffer:async()=>bytes.buffer})}} as unknown as Env,
 job:{id:'abe3',project_id:'p',source_run_id:'r',archive_sha256:sha,manifest_sha256:manifest,result_sha256:digest,result_key:'workshop/jobs/abe3/abba/results.json',status:'completed'}};
}
it('uses six headings and separates measured results from research readiness',async()=>{
 const {env,job}=await fixture(),doc=await measuredWorkshopReport(env,job);
 expect(doc?.match(/^# .+/gm)).toEqual(['# Publication Feasibility','# Research Question and Methodology','# Knowledge Share','# Dataset and Completed Work','# Test Results','# Application and Submission Readiness']);
 expect(doc).toContain('not ready to assign');
 expect(doc).toContain('| jpeg10 | 0.6000 | 0.8000 | 0.2000 |');
 expect(doc).toContain('TIE is unassessed');
});
it('rejects unfinished, tampered, foreign or ungrouped evidence',async()=>{
 const {env,job}=await fixture();
 for(const change of [{status:'running'},{result_sha256:sha},{result_key:'workshop/jobs/aaaa/abba/results.json'},{manifest_sha256:sha}])
  expect(await measuredWorkshopReport(env,{...job,...change})).toBeNull();
 const noGroups=await fixture({...raw,grouped:false});
 expect(await measuredWorkshopReport(noGroups.env,noGroups.job)).toBeNull();
});
