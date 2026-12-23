import {queueMentorTabular} from '../services/mentor-tabular-persistence';
import {mentorPublicCsv} from '../services/mentor-tabular';
import {assessMentorScope,MentorScopeError} from '../services/mentor-ideas';
import {mentorFeedback,mentorProposal} from '../../shared/mentor-ideas';
import {effectiveStaffQuality} from '../repositories/staff-quality';
import {sourceCitations} from '../adapters/dataset-citations';
import {pitchStatus} from '../../shared/pitch-status';
import {inspectDatasetTask,previewDatasetLiterature} from '../services/dataset-task';
import {dashboardPlacement,dashboardQuery} from '../../shared/dashboard';
import {DiscussionService} from '../services/discussions';
import {ResearchService} from '../services/research';
import {researchBrief} from '../../shared/research';
import {Hono} from 'hono';
import {bodyLimit} from 'hono/body-limit';
import {z} from 'zod';
import {projectAssignment} from '../../shared/projects';
import type {AppBindings} from '../types';
import {WorkspaceService,fail,nextRun} from '../services/workspace';
import {localKit} from '../services/local-kit';
import {listQuery,bulkAction,controls,parseJSON,ruleConfig} from '../../shared/workspace';
export const workspace=new Hono<AppBindings>();
workspace.onError((error,c)=>{if(error instanceof MentorScopeError)return c.json({error:error.message,code:error.code,concern:error.concern,requestId:c.get('requestId')},400);if(error instanceof z.ZodError)return c.json({error:error.issues.map(issue=>(issue.path.length?issue.path.join('.')+': ':'')+issue.message).join('; '),requestId:c.get('requestId')},400);if(error instanceof SyntaxError)return c.json({error:'Invalid JSON request',requestId:c.get('requestId')},400);if('status' in error)return c.json({error:error.message,requestId:c.get('requestId')},(error as {status:400}).status);console.error(JSON.stringify({event:'workspace_failed',requestId:c.get('requestId'),type:error.name,overloaded:/overload|7429/i.test(error.message)}));return c.json({error:'Operation failed. Retry or check Activity.',requestId:c.get('requestId')},500);});
const cursor=z.coerce.number().int().min(0).default(0);
workspace.get('/datasets/:id/source-citations',async c=>{
 if(c.get('identity').kind==='service')return c.json({error:'User sign-in required.'},403);
 const dataset=await new WorkspaceService(c.env).repo.first('SELECT source_provider,source_repository FROM dataset_projects WHERE id=?',c.req.param('id'));
 if(!dataset)return c.json({error:'Dataset not found.'},404);
 return c.json(await sourceCitations(dataset.source_provider,dataset.source_repository));
});
workspace.get('/datasets/:id/research',async c=>c.json(await new ResearchService(c.env).get(c.req.param('id'))));
workspace.get('/datasets/:id/research/brief',async c=>{const id=c.req.param('id'),state=await new ResearchService(c.env).get(id);if(state.research?.status!=='completed'||!state.research.report)return fail('Research brief is not ready',409);return new Response(researchBrief(state.research.report,id),{headers:{'Content-Type':'text/markdown; charset=utf-8','Content-Disposition':'attachment; filename="research-codex-brief.md"','Cache-Control':'no-store'}});});
workspace.post('/datasets/:id/research',async c=>{z.object({}).strict().parse(await c.req.json());return c.json(await new ResearchService(c.env).retry(c.req.param('id'),c.get('identity').email),202);});
workspace.get('/datasets/:id/discussion',async c=>c.json(await new DiscussionService(c.env).list(c.req.param('id'),z.coerce.number().int().positive().optional().parse(c.req.query('before')))));
workspace.post('/datasets/:id/discussion',async c=>c.json(await new DiscussionService(c.env).ask(c.req.param('id'),await c.req.json(),c.get('identity').email)));
workspace.get('/interests/inventory',async c=>c.json({items:await new WorkspaceService(c.env).repo.interestInventory()}));
workspace.get('/failures',async c=>c.json(await new WorkspaceService(c.env).repo.failures(z.coerce.number().int().min(1).default(1).parse(c.req.query('page')),c.req.query('history')==='true')));
workspace.post('/failures/:runId/retry-analysis',async c=>{const service=new WorkspaceService(c.env),input=await c.req.json(),actor=c.get('identity').email,runId=c.req.param('runId');return c.json(await service.idempotent(actor,c.req.header('Idempotency-Key'),'retry-analysis/'+runId,input,id=>service.retryAnalysis(runId,input,actor,id)),202);});
workspace.get('/failed-imports',async c=>c.json(await new WorkspaceService(c.env).repo.failedImports(z.coerce.number().int().min(1).default(1).parse(c.req.query('page')))));
workspace.post('/failed-imports/:runId/retry',async c=>{if(c.get('identity').kind==='service')return fail('User sign-in required.',403);const service=new WorkspaceService(c.env),input=await c.req.json(),actor=c.get('identity').email,runId=c.req.param('runId');return c.json(await service.idempotent(actor,c.req.header('Idempotency-Key'),'retry-import/'+runId,input,id=>service.retryImport(runId,input,actor,id)),202);});
workspace.patch('/pitch-status/:source/:id',async c=>{
 const source=z.enum(['staff','automator']).parse(c.req.param('source'));
 const {status}=z.object({status:pitchStatus.nullable()}).strict().parse(await c.req.json());
 const id=c.req.param('id'),repo=new WorkspaceService(c.env).repo;
 // The source enum selects static SQL; updating provenance never touches assignment, outcome or email.
 const table=source==='staff'?'completed_feasibilities':'dataset_projects';
 const guard=source==='staff'?"student_name IS NULL AND "+effectiveStaffQuality('completed_feasibilities')+"='good'":"NULLIF(TRIM(assigned_to),'') IS NULL AND archived_at IS NULL AND stage='completed' AND feasibility='good'";
 const saved=await repo.run('UPDATE '+table+' SET pitch_status=? WHERE id=? AND '+guard,status,id);
 if(saved.meta.changes)return c.json({id,pitchStatus:status});
 if(await repo.first('SELECT id FROM '+table+' WHERE id=?',id))return fail('Only unassigned successful studies can change pitch status. Refresh and try again.',409);
 return fail('Project not found',404);
});
workspace.get('/dashboard',async c=>c.json(await new WorkspaceService(c.env).repo.dashboard()));
workspace.patch('/dashboard/projects/:source/:id/placement',async c=>{
 const identity=c.get('identity');
 if(identity.kind==='service')return fail('User sign-in required.',403);
 const source=z.enum(['staff','automator']).parse(c.req.param('source'));
 await new WorkspaceService(c.env).repo.dashboardPlacement(source,c.req.param('id'),dashboardPlacement.parse(await c.req.json()),identity.email);
 return c.json({ok:true});
});
workspace.get('/dashboard/datasets',async c=>c.json(await new WorkspaceService(c.env).repo.dashboardDatasets(dashboardQuery.parse(c.req.query()))));
workspace.get('/datasets',async c=>c.json(await new WorkspaceService(c.env).repo.datasets(listQuery.parse(c.req.query()))));
workspace.get('/datasets/:id',async c=>{
 const id=c.req.param('id'),repo=new WorkspaceService(c.env).repo;
 const detail=await repo.detail(id,z.coerce.number().int().min(1).default(1).parse(c.req.query('page')));
 if(!detail)return fail('Dataset not found',404);
 if(!detail.dataset.idea_proposer||detail.dataset.created_by!==c.get('identity').email||c.get('identity').kind==='service')return c.json(detail);
 const mentorHistory=await repo.all('SELECT run_id,previous_run_id,comment,created_at FROM mentor_idea_revisions WHERE project_id=? ORDER BY created_at DESC,run_id DESC LIMIT 25',id);
 return c.json({...detail,mentorHistory});
});
workspace.get('/datasets/:id/download',async c=>{const p=await new WorkspaceService(c.env).repo.dataset(c.req.param('id'));if(!p?.dataset_key)return fail('Dataset not available',404);const object=await c.env.ARTIFACTS.get(p.dataset_key);if(!object)return fail('Stored dataset is missing',404);return new Response(object.body,{headers:{'Content-Type':'application/zip','Content-Disposition':'attachment; filename="dataset.zip"','Cache-Control':'no-store'}});});
workspace.get('/datasets/:id/local-runner',async c=>{const detail=await new WorkspaceService(c.env).repo.detail(c.req.param('id'));if(!detail?.dataset.dataset_key)return fail('Dataset not available',404);const snapshot=detail.snapshots.find(s=>s.dataset_key===detail.dataset.dataset_key);return new Response(localKit(detail.dataset,snapshot,c.env.APP_RELEASE_VERSION,detail.runs.find(r=>r.id===detail.dataset.current_run_id)?.config,parseJSON<any>(detail.runs.find(r=>r.id===detail.dataset.current_run_id)?.input_spec).qualityThreshold??detail.dataset.quality_threshold) as Uint8Array<ArrayBuffer>,{headers:{'Content-Type':'application/zip','Content-Disposition':'attachment; filename="feasibility-local-runner.zip"','Cache-Control':'no-store'}});});
workspace.post('/datasets/:id/mentor-feedback',bodyLimit({maxSize:16*1024,onError:c=>c.json({error:'Feedback is too large.'},413)}),async c=>{
 const identity=c.get('identity');
 if(identity.kind==='service')return fail('User sign-in required.',403);
 const id=c.req.param('id'),body=mentorFeedback.parse(await c.req.json()),service=new WorkspaceService(c.env);
 const result=await service.idempotent(identity.email,c.req.header('Idempotency-Key'),id+'/mentor-feedback',body,op=>service.mentorFeedback(id,body,identity.email,op));
 return c.json(result,body.action==='revisit'?202:200);
});
workspace.post('/datasets/:id/:action',async c=>{const service=new WorkspaceService(c.env),id=c.req.param('id'),action=c.req.param('action'),actor=c.get('identity').email,body=await c.req.json().catch(()=>({}));const result=await service.idempotent(actor,c.req.header('Idempotency-Key'),id+'/'+action,body,async operationId=>{
 if(action==='mark-good'||action==='undo-quality-override')return service.overrideQuality(id,body,actor,operationId,action==='undo-quality-override');
 if(action==='analyze'||action==='fetch'){
  if((await service.repo.dataset(id))?.idea_proposer)return fail('Use the mentor idea panel to start a new round.');
  return service.queue(id,action==='analyze'?'analysis':'fetch',actor,operationId,controls.parse(body));
 }
 if(action==='archive'||action==='restore'){if(!await service.repo.archive(id,actor,action==='archive'))return fail('Dataset not found',404);return {id,status:action==='archive'?'archived':'restored'};}
 if(action==='assignment'){const {studentName}=projectAssignment.parse(body);if(!await service.repo.assign(id,actor,studentName))return fail('Dataset not found',404);return {id,status:'completed'};}return fail('Unknown action',404);
 });return c.json(result,action==='analyze'||action==='fetch'?202:200);});
workspace.post('/dataset-actions',async c=>{const input=bulkAction.parse(await c.req.json()),service=new WorkspaceService(c.env),actor=c.get('identity').email;const result=await service.idempotent(actor,c.req.header('Idempotency-Key'),'bulk',input,async operationId=>{const results=[];for(const id of input.ids){try{if(input.action==='analyze')await service.queue(id,'analysis',actor,operationId+'-'+id);else if(input.action==='assign'){const name=input.studentName!==undefined?input.studentName:input.email;if(name===undefined)return fail('Enter a student name or explicitly unassign',400);if(!await service.repo.assign(id,actor,name))return fail('Dataset not found',404);}else if(!await service.repo.archive(id,actor,input.action==='archive'))return fail('Dataset not found',404);results.push({id,ok:true});}catch(e){results.push({id,ok:false,error:e instanceof Error?e.message:'Action failed'});}}return {results};});return c.json(result);});
for(const kind of ['source','interest','rule']){
 const path=kind==='rule'?'automation/rules':kind+'s';
 workspace.get('/'+path,async c=>{const rows=await new WorkspaceService(c.env).repo.settings(kind);return c.json({items:kind==='rule'?rows.map(row=>{const {id,...fields}=row;return {...row,nextRun:fields.enabled?nextRun(ruleConfig.parse(fields)):null};}):rows});});
 workspace.post('/'+path,async c=>c.json(await new WorkspaceService(c.env).save(kind,crypto.randomUUID(),await c.req.json(),c.get('identity').email),201));
 workspace.put('/'+path+'/:id',async c=>c.json(await new WorkspaceService(c.env).save(kind,c.req.param('id')!,await c.req.json(),c.get('identity').email)));
}
workspace.post('/dataset-task-preview',async c=>{
 const input=await c.req.json().catch(()=>null);const url=input?.url;
 if(typeof url!=='string'||url.length>2048)return c.json({error:'Enter a public HTTPS dataset URL.'},400);
 const preview=await inspectDatasetTask(url);
 return preview?c.json(preview):c.json({error:'Enter a public HTTPS dataset URL without credentials.'},400);
});
workspace.post('/dataset-literature-preview',async c=>{
 const {url}=z.object({url:z.string().max(2048)}).strict().parse(await c.req.json());
 const svc=new WorkspaceService(c.env);
 return c.json(await svc.locked('dataset-literature:'+c.get('identity').subject,()=>previewDatasetLiterature(url)));
});
workspace.post('/mentor-ideas',bodyLimit({maxSize:16*1024,onError:c=>c.json({error:'Idea submission is too large.',requestId:c.get('requestId')},413)}),async c=>{
 const identity=c.get('identity');
 if(identity.kind==='service')return fail('User sign-in required.',403);
 if(c.env.TRAINING_ENABLED!=='true')return fail('Compute runtime is not configured.',503);
 const body=z.object({url:z.string().trim().url().max(2048),proposal:mentorProposal}).strict().parse(await c.req.json());
 const {proposal,url}=body;
 const options={url,subjectArea:'Needs classification',controls:{fetchLimits:{maxDownloadBytes:2147483648,maxImages:1600,maxSeconds:1800,maxSnapshotBytes:2147483648,maxExtractedBytes:2147483648,maxFiles:100000}}};
 const service=new WorkspaceService(c.env);
 return c.json(await service.idempotent(identity.email,c.req.header('Idempotency-Key'),'mentor-ideas',body,async id=>{
  const existing=await service.repo.dataset('import-'+id);
  if(!existing){
   const source=new URL(options.url);
   if(source.protocol!=='https:'||source.username||source.password||source.hash||source.port)
    return fail('Use a public HTTPS dataset URL without credentials or a fragment.',400);
   const eligible=await assessMentorScope(c.env,proposal.description,source.hostname+source.pathname);
   if(eligible===null)return fail('The idea eligibility check is unavailable. No run was started; please retry.',503);
   if(!eligible.eligible)throw new MentorScopeError(eligible.reason??'unclear');
   options.subjectArea=eligible.category??options.subjectArea;
  }
  if(mentorPublicCsv(url))return queueMentorTabular(c.env,{id,url,actor:identity.email,proposal,subjectArea:options.subjectArea});
  return service.importURL(options,identity.email,id,proposal);
 }),202);
});
workspace.post('/dataset-imports',async c=>{const service=new WorkspaceService(c.env),input=await c.req.json(),actor=c.get('identity').email;return c.json(await service.idempotent(actor,c.req.header('Idempotency-Key'),'dataset-imports',input,id=>service.importURL(input,actor,id)),202);});
workspace.post('/fetch-batches',async c=>{const service=new WorkspaceService(c.env),input=await c.req.json(),actor=c.get('identity').email;return c.json(await service.idempotent(actor,c.req.header('Idempotency-Key'),'fetch-batches',input,async id=>{const batch=await service.createBatch(input,actor,id);return {id:batch!.id,status:batch!.status,statusUrl:'/api/fetch-batches/'+id};}),202);});
workspace.get('/fetch-batches',async c=>c.json({items:await new WorkspaceService(c.env).repo.batches()}));
workspace.get('/fetch-batches/:id',async c=>{const repo=new WorkspaceService(c.env).repo,batch=await repo.batch(c.req.param('id'));if(!batch)return fail('Batch not found',404);return c.json({...batch,config:parseJSON(batch.config),items:await repo.batchItems(batch.id)});});
workspace.get('/activity',async c=>c.json({items:await new WorkspaceService(c.env).repo.activityPage(cursor.parse(c.req.query('before')),c.req.query('dataset'),c.req.query('status'))}));
workspace.get('/activity/summary',async c=>{
 const day=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v=>!Number.isNaN(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v);
 const q=z.object({period:z.enum(['day','month']).default('day'),from:day.optional(),to:day.optional(),subject:z.string().max(150).default('')}).strict().parse(c.req.query());
 if(q.from&&q.to&&q.from>q.to)return fail('Date range is reversed',400);
 return c.json({period:q.period,timezone:'UTC',items:await new WorkspaceService(c.env).repo.activitySummary(q.period,q.from??'',q.to??'',q.subject)});
});
workspace.get('/pipeline',async c=>c.json(await new WorkspaceService(c.env).repo.pipeline()));
workspace.get('/overview',async c=>c.json({groups:await new WorkspaceService(c.env).repo.overview(c.req.query('archived')==='all')}));
workspace.post('/automation/preview',async c=>{const service=new WorkspaceService(c.env),rule=ruleConfig.parse(await c.req.json());return c.json({...await service.preview(rule),nextRun:nextRun(rule)});});
workspace.get('/automation/executions',async c=>c.json({items:await new WorkspaceService(c.env).repo.executions()}));
workspace.get('/automation/executions/:id',async c=>{const execution=await new WorkspaceService(c.env).repo.execution(c.req.param('id'));if(!execution)return fail('Execution not found',404);return c.json(execution);});
workspace.post('/automation/rules/:id/run',async c=>{const execution=await new WorkspaceService(c.env).executeRule(c.req.param('id'),c.get('identity').email);return c.json({...execution,statusUrl:'/api/automation/executions/'+execution.id},202);});
workspace.post('/workspace/initialize',async c=>{await new WorkspaceService(c.env).seed();return c.json({ok:true});});
