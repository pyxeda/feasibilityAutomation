import type {Env} from '../types';
import {ResearchRepository} from '../repositories/research';
import {WorkspaceRepository} from '../repositories/workspace';
import {searchWithDatasetCitation,synthesizeResearch} from '../adapters/research';
import {discussionModel} from '../adapters/project-ai';
import {parseJSON} from '../../shared/workspace';
import {AppError} from '../lib/errors';
import {z} from 'zod';
import {createProjectIdeas} from './project-ideas';
import type {ResearchSynthesis,ResearchPaper} from '../../shared/research';
export function researchName(name:string){return name.replace(/^[\w.-]+\//,'').replace(/\b(dataset|images)\b/gi,' ').replace(/[^\p{L}\p{N}\s-]/gu,' ').replace(/\s+/g,' ').trim().slice(0,160)||name.slice(0,160);}
export function researchTopic(name:string){return researchName(name.replace(/\([^)]*\)/g,'').replace(/^[A-Z]{3,12}\s+(?=[A-Z][a-z])/,'').replace(/\b(digital|for|and|the|vs|classification|segmentation|detection|recognition|extraction)\b/gi,' ')).split(/\s+/).slice(0,3).join(' ');}
export function groundResearch(report:ResearchSynthesis,papers:ResearchPaper[],dataset:{name:string;subject_area:string}){
 const future=papers.filter(p=>/\b(future work|future research|further research|we plan|will investigate|warrants further|further investigation)\b/i.test(p.abstract));
 const futureWork=future.length?future.slice(0,4).map(p=>`[${p.id}] flags further work in its metadata; inspect the linked paper for the exact scope.`).join(' '):'No explicit future-work statement found in the retrieved metadata.';
 const unsupported=/\b(segmentation|object detection|surgery|surgical|clinical trial|laboratory|wet.lab|recruit\w*|experimental and computational|collect(?:ing)? (?:new |blood|tissue|patient))\b/i;
 const ideas=report.ideas.some(i=>unsupported.test(i.experiment+' '+i.codexPrompt)||!/\b(train\w*|model\w*|classif\w*|accuracy|F1|holdout|split|calibrat\w*|ablation)\b/i.test(i.experiment+' '+i.codexPrompt))?createProjectIdeas(dataset).map(i=>({title:i.title,gap:'Whether this controlled comparison has been evaluated on this exact dataset remains unverified.',evidenceIds:[] as string[],novelty:'Candidate contribution: a reproducible, dataset-specific comparison with leakage controls. Verify against related work before claiming novelty.',experiment:i.method,codexPrompt:'Inspect the downloaded Python runner and dataset labels first. Confirm the labels represent the intended research classes; stop if they are folder/source identifiers. Use existing images only, with no new patient/lab/hardware data. '+i.method+' Deliver: '+i.deliverable})):report.ideas;
 return {...report,futureWork,ideas,limitations:report.limitations+' Dataset identity and label meaning require verification; feasibility alone does not establish research merit.'};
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
