import type {Env} from '../types';
import {ResearchRepository} from '../repositories/research';
import {WorkspaceRepository} from '../repositories/workspace';
import {searchWithDatasetCitation,synthesizeResearch} from '../adapters/research';
import {discussionModel} from '../adapters/project-ai';
import {parseJSON} from '../../shared/workspace';
import {AppError} from '../lib/errors';
import {z} from 'zod';
import type {ResearchSynthesis,ResearchPaper} from '../../shared/research';
export function researchName(name:string){return name.replace(/^[\w.-]+\//,'').replace(/\b(dataset|images)\b/gi,' ').replace(/[^\p{L}\p{N}\s-]/gu,' ').replace(/\s+/g,' ').trim().slice(0,160)||name.slice(0,160);}
export function researchTopic(name:string){return researchName(name.replace(/\([^)]*\)/g,'').replace(/^[A-Z]{3,12}\s+(?=[A-Z][a-z])/,'').replace(/\b(digital|for|and|the|vs|classification|segmentation|detection|recognition|extraction)\b/gi,' ')).split(/\s+/).slice(0,3).join(' ');}
export function groundResearch(report:ResearchSynthesis,papers:ResearchPaper[],dataset:{name:string;subject_area:string}){
 const future=papers.filter(p=>/\b(future work|future research|further research|we plan|will investigate|warrants further|further investigation)\b/i.test(p.abstract));
 const futureWork=future.length?future.slice(0,4).map(p=>`[${p.id}] flags further work in its metadata; inspect the linked paper for the exact scope.`).join(' '):'No explicit future-work statement found in the retrieved metadata.';
 const unsupported=/\b(surgery|surgical|clinical trial|clinical diagnosis|diagnos\w*|patient[- ](?:outcomes?|prediction|inference)|laboratory|wet[- ]?lab|recruit\w*|experimental and computational|hardware|collect(?:ing)? (?:new |blood|tissue|patient)|pathogens?|viral engineering|virulence|gain[- ]of[- ]function|bio(?:weapon|safety bypass)|exploit(?:s|ation|ing)?|intrusion|malware|phishing|offensive (?:security|cyber\w*|workflow))\b/i;
 const measurable=/\b(baselines?|comparison|compare[sd]?|match(?:ed|ing)|rates?|counts?|precision|recall|agreement|disagreement|metrics?|accuracy|F1|holdouts?|splits?|leakage|ablations?|calibration)\b/i;
 const retained=report.ideas.filter(i=>!unsupported.test(Object.values(i).flat().join(' '))&&measurable.test(i.experiment));
 const audits=[
  {title:'Audit split independence',method:'Freeze the existing split, then compare it with a seeded group-disjoint split at matched sample counts. Report shared group IDs, exact duplicate overlap and affected case counts for both; if natural group IDs are missing, report that limitation and do not claim independence.'},
  {title:'Check annotation consistency',method:'If a trusted independent reference already exists, compare original and candidate corrected annotations on the same frozen cases against that reference. Report agreement, denominators and uncertainty by source, and stop if there is no verified reference.'},
  {title:'Quantify metadata exclusions',method:'If stable record IDs exist, match source and imported metadata by those IDs. Compare row counts, missing fields and label or group disagreements before and after import on the same frozen records; report unresolved IDs separately.'},
 ];
 const fillers=audits.filter(a=>!retained.some(i=>i.title.toLowerCase()===a.title.toLowerCase())).map(a=>({title:a.title,gap:'Whether this comparison has been conducted on this exact dataset remains unverified.',evidenceIds:[] as string[],novelty:'Candidate audit only; verify prior work before claiming novelty.',experiment:a.method,codexPrompt:'Verify the exact dataset version, provenance and reuse rights before accessing records. Confirm metadata or annotation meaning; stop if they are folder/source identifiers mislabeled as research classes. Do not collect new data. '+a.method+' Deliver the frozen input hashes, reproduction instructions, measured results and limitations.'}));
 const ideas=retained.length===report.ideas.length?retained:[...retained,...fillers].slice(0,3);
 return {...report,futureWork,ideas,limitations:report.limitations+' Dataset identity, reuse rights and the meaning of labels or metadata require verification; feasibility alone does not establish research merit.'};
}
export class ResearchService {
 readonly repo:ResearchRepository;
 constructor(readonly env:Env){this.repo=new ResearchRepository(env);}
 async get(id:string){const p=await new WorkspaceRepository(this.env).dataset(id);if(!p)throw new AppError(404,'not_found','Dataset not found');return {eligible:p.feasibility==='good'&&p.stage==='completed',research:await this.repo.get(id)};}
 async retry(id:string,actor:string){const state=await this.get(id);if(!state.eligible)throw new AppError(409,'not_good','Research starts after a completed Good result.');const research=await this.repo.retry(id,actor);return {research,statusUrl:'/api/datasets/'+encodeURIComponent(id)+'/research'};}
 async process(){
  await this.repo.enqueue();await this.repo.expire();
  // Separate from trainer admission; globally at most two active research claims.
  const started=Date.now();
  for(let i=0;i<6&&Date.now()-started<45000;i++){
   const job=await this.repo.claim();if(!job)return;
   let phase='dataset context';
   try{
    const detail=await new WorkspaceRepository(this.env).detail(job.project_id);if(!detail)throw new Error('Dataset unavailable.');
    const p=detail.dataset,run=detail.runs.find(r=>r.id===job.run_id),snapshot=detail.snapshots.find(s=>s.dataset_key===p.dataset_key),provenance=parseJSON<any>(snapshot?.provenance);
    let result=parseJSON<any>(run?.result);
    if(result.artifact==='results.json'){const object=await this.env.ARTIFACTS.get(`runs/${job.run_id}/results.json`);if(object&&object.size<=4000000)result=parseJSON(await object.text());}
    const name=researchName(p.name);
    phase='publication search';const search=await searchWithDatasetCitation([name,researchTopic(p.name)],p.source_provider,p.source_repository);
    const context={name:p.name,area:p.subject_area,source:parseJSON(p.source_spec),runId:job.run_id,accuracy:p.accuracy,manuallyAccepted:!!p.quality_override,labels:result.categories??Object.keys(result.inspection?.originalCounts??provenance.originalCounts??provenance.classCounts??{}),config:parseJSON(run?.config),caveats:result.caveats};
    const evidence=[...search.papers].sort((a,b)=>(b.basis==='source_citation'?2:Number(b.basis==='use_evidence'))-(a.basis==='source_citation'?2:Number(a.basis==='use_evidence'))).slice(0,16);
    phase='research synthesis';const synthesis=groundResearch(await synthesizeResearch(this.env,context,evidence),evidence,p as {name:string;subject_area:string});
    await this.repo.finish(job,{...synthesis,...search,dataset:{id:p.id,name:p.name,runId:job.run_id},model:discussionModel},null);
   }catch(error){console.error(JSON.stringify({event:'dataset_research_failed',runId:job.run_id,phase,type:error instanceof Error?error.name:'unknown',fields:error instanceof z.ZodError?error.issues.map(i=>({path:i.path,code:i.code})):undefined}));await this.repo.finish(job,null,phase+' unavailable. Automatic retry up to 3 attempts; then retry from Discuss with AI.');}
  }
 }
}
