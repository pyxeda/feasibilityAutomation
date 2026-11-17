import type {Env} from '../types';
import {ResearchRepository} from '../repositories/research';
import {WorkspaceRepository} from '../repositories/workspace';
import {searchPublications,synthesizeResearch} from '../adapters/research';
import {discussionModel} from '../adapters/project-ai';
import {parseJSON} from '../../shared/workspace';
import {AppError} from '../lib/errors';
import {z} from 'zod';
export function researchName(name:string){return name.replace(/^[\w.-]+\//,'').replace(/\b(dataset|images)\b/gi,' ').replace(/[^\p{L}\p{N}\s-]/gu,' ').replace(/\s+/g,' ').trim().slice(0,160)||name.slice(0,160);}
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
    phase='publication search';const search=await searchPublications([name,`${name} image classification machine learning`]);
    const context={name:p.name,area:p.subject_area,source:parseJSON(p.source_spec),runId:job.run_id,accuracy:p.accuracy,manuallyAccepted:!!p.quality_override,labels:result.categories??Object.keys(result.inspection?.originalCounts??provenance.originalCounts??provenance.classCounts??{}),config:parseJSON(run?.config),caveats:result.caveats};
    const evidence=[...search.papers].sort((a,b)=>Number(b.basis==='use_evidence')-Number(a.basis==='use_evidence')).slice(0,16);
    phase='research synthesis';const synthesis=await synthesizeResearch(this.env,context,evidence);
    await this.repo.finish(job,{...synthesis,...search,dataset:{id:p.id,name:p.name,runId:job.run_id},model:discussionModel},null);
   }catch(error){console.error(JSON.stringify({event:'dataset_research_failed',runId:job.run_id,phase,type:error instanceof Error?error.name:'unknown',fields:error instanceof z.ZodError?error.issues.map(i=>({path:i.path,code:i.code})):undefined}));await this.repo.finish(job,null,phase+' unavailable. Automatic retry up to 3 attempts; then retry from Discuss with AI.');}
  }
 }
}
