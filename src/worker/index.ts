import {dispatchMentorTabular} from './services/mentor-tabular-persistence';
import {advanceMentorReview} from './services/mentor-ideas';
import {WorkshopPublicationRepository} from './repositories/workshop-publication';
import {dispatchWorkshopExperiment} from './services/workshop-executor';
export {WorkshopExecutor} from './services/workshop-executor';
import {workshopPublication} from './routes/workshop-publication';
import {WorkshopPublicationService} from './services/workshop-publication';
import {sendPendingStudyEmails} from './services/study-email';
import {Hono} from 'hono';
import {ZodError} from 'zod';
import {noteAccountPresence} from './services/account-presence';
import {requireAuth} from './middleware/auth';
import {WorkerEntrypoint} from 'cloudflare:workers';
import {readHiveDataset,listHiveGoodProjects} from './services/hive-dataset';
import {DiscussionService} from './services/discussions';

import {feasibility} from './routes/feasibility';
import {detection} from './routes/detection';
import {tabularRoutes} from './routes/tabular';
import {workspace} from './routes/workspace';
import {feasibilityLibrary} from './routes/feasibility-library';
import {WorkspaceService} from './services/workspace';
import {projects} from './routes/projects';
import {createCatalogRoutes} from './catalog/routes';
import type {AppBindings,Env} from './types';
import {findRun,updateRun} from './repositories/runs';
import {ResearchService} from './services/research';
export {Trainer} from './services/trainer';
export {DetectionHost} from './services/detection-host';
export class HiveDatasetReader extends WorkerEntrypoint<Env> {
  getDatasetRecord(id:string){return readHiveDataset(this.env,id);}
  listGoodProjects(){return listHiveGoodProjects(this.env);}
  askDatasetQuestion(id:string,question:string){return new DiscussionService(this.env).answerForHive(id,question);}
}

const app=new Hono<AppBindings>({strict:false});
app.use('*',async(c,next)=>{const id=crypto.randomUUID();c.set('requestId',id);c.header('X-Request-Id',id);const start=Date.now();await next();if(c.req.path.startsWith('/api')){c.header('Cache-Control','no-store');console.log(JSON.stringify({event:'http_request',requestId:id,method:c.req.method,status:c.res.status,durationMs:Date.now()-start}));}});
app.onError((e,c)=>{const status=(e instanceof ZodError||e instanceof SyntaxError)?400:('status' in e?Number(e.status):500);console.error(JSON.stringify({event:'request_failed',requestId:c.get('requestId'),type:e.name}));return c.json({error:status===500?'Request failed':e.message,requestId:c.get('requestId')},status as 400);});
app.get('/health',c=>c.json({ok:true,release:c.env.APP_RELEASE_VERSION}));
app.use('*',requireAuth);
// Top-level navigation lets Access establish the path-scoped API session cookie.
// Only a fragment is accepted, so the sign-in return can never leave this app.
app.get('/api/auth/complete',c=>{
 const identity=c.get('identity');if(identity.kind==='service')return c.json({error:'User sign-in required'},403);
 const view=c.req.query('view')??'#dashboard';
 const fragment=view.startsWith('#')&&view.length<=2048&&!/[\u0000-\u0020\u007f]/.test(view)?view:'#dashboard';
 return c.redirect('/?api_signin=complete'+fragment,302);
});
app.get('/api/me',async c=>{const identity=c.get('identity');if(identity.kind==='service')return c.json({error:'User sign-in required'},403);await noteAccountPresence(c,identity);return c.json(identity);});
app.get('/api/ops/tests',async c=>c.json((await c.env.DB.prepare('SELECT id,created_at,result FROM production_tests ORDER BY created_at DESC LIMIT 20').all()).results));
app.post('/api/ops/tests',async c=>{const id=crypto.randomUUID();const checks:Record<string,boolean>={access:!!c.get('identity').subject};const key=`synthetics/${id}`;try{await c.env.DB.prepare('SELECT 1').first();checks.database=true;await c.env.ARTIFACTS.put(key,'synthetic-test');checks.storage=(await (await c.env.ARTIFACTS.get(key))?.text())==='synthetic-test';await c.env.ARTIFACTS.delete(key);}catch{checks.storage=false;}const result={ok:Object.values(checks).every(Boolean),checks,scope:'Access, D1, R2. No training or external crawl is executed.'};await c.env.DB.prepare('INSERT INTO production_tests(id,actor,created_at,result) VALUES(?,?,?,?)').bind(id,c.get('identity').email,new Date().toISOString(),JSON.stringify(result)).run();if(!result.ok)console.error(JSON.stringify({event:'production_test_failed',id,checks}));return c.json({id,...result});});
app.route('/api/feasibility',feasibility);
app.route('/api/detection',detection);
app.route('/api/tabular',tabularRoutes);
app.route('/api/completed-feasibilities',feasibilityLibrary);
app.route('/api/projects',projects);
app.route('/api/workshop-publication',workshopPublication);
app.route('/api',workspace);
app.route('/api',createCatalogRoutes());
// API misses must never be answered by the SPA HTML fallback.
app.all('/api/*',c=>c.json({error:'API route not found',requestId:c.get('requestId')},404));
app.get('*',c=>c.env.ASSETS.fetch(c.req.raw));
export default {
 fetch:app.fetch,
 async queue(batch:MessageBatch<{runId:string}>,env:Env){
  // Messages only wake the durable pending list; a busy trainer never consumes a job's retry budget.
  const service=new WorkspaceService(env);
  const mentor=batch.messages.filter(m=>m.body.runId==='mentor-review');
  const normal=batch.messages.filter(m=>m.body.runId!=='mentor-review');
  try{if(normal.length)await service.reconcile();for(const m of normal)m.ack();}
  catch(error){console.error(JSON.stringify({event:'dispatch_reconcile_failed',message:error instanceof Error?error.message:'Unknown'}));for(const m of normal)m.ack();}
  try{
   const repo=new WorkshopPublicationRepository(env);
   const runId=await repo.pendingMentor();
   if(runId)await advanceMentorReview(env,runId);
   const pending=await env.DB.prepare(`SELECT 1 FROM dataset_projects p JOIN feasibility_runs r ON r.id=p.current_run_id
     LEFT JOIN workshop_publication_reviews w ON w.project_id=p.id AND w.run_id=r.id
     WHERE p.idea_proposer IS NOT NULL AND p.archived_at IS NULL AND p.stage='completed' AND r.job_kind='analysis'
     AND (w.status IS NULL OR (w.requested_by='mentor-idea' AND w.status IN ('queued','running'))) LIMIT 1`).first();
   if(pending)await env.JOBS.send({runId:'mentor-review'},{delaySeconds:240});
   for(const m of mentor)m.ack();
  }catch{for(const m of mentor)m.retry({delaySeconds:240});}
 },
 async scheduled(event:ScheduledController,env:Env){
  // The curated mentor submissions must continue while bulk queue delivery is paused.
  if(event.cron==='*/5 * * * *'){
   const steps=await Promise.allSettled([new WorkspaceService(env).processMentorCompute(),dispatchMentorTabular(env),(async()=>{
    const runId=await new WorkshopPublicationRepository(env).pendingMentor();
    if(runId)await advanceMentorReview(env,runId);
   })()]);
   for(const step of steps)if(step.status==='rejected')console.error(JSON.stringify({event:'mentor_tick_failed',type:step.reason?.name??'unknown'}));
   return;
  }
  const results=await Promise.allSettled([new WorkspaceService(env).scheduled(new Date(event.scheduledTime)),new ResearchService(env).process(),sendPendingStudyEmails(env),new WorkshopPublicationService(env).process(),dispatchWorkshopExperiment(env)]);
  for(const result of results)if(result.status==='rejected')console.error(JSON.stringify({event:'scheduled_task_failed',type:result.reason?.name??'unknown'}));
 }
};
