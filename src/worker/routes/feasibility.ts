import {runComparison} from '../services/run-comparison';
import {contentType,deliverableNames,deliverableStatus,getDeliverable,type DeliverableName,type DeliverableRun} from '../services/run-deliverables';
import {WorkspaceService} from '../services/workspace';
import {Hono,type MiddlewareHandler} from 'hono';
import {createRun} from '../../shared/contracts';
import {findRun,updateRun} from '../repositories/runs';
import {WorkspaceRepository} from '../repositories/workspace';
import type {AppBindings,Env} from '../types';
import {MultipartDataset} from '../services/multipart-dataset';
import {startMultipartInput,finishMultipartInput} from '../../shared/multipart-upload';
export const feasibility=new Hono<AppBindings>();
feasibility.get('/runs',async c=>c.json((await c.env.DB.prepare('SELECT * FROM feasibility_runs WHERE (owner=? OR project_id IS NOT NULL) ORDER BY created_at DESC LIMIT 100').bind(c.get('identity').email).all()).results));
feasibility.post('/runs',async c=>{const input=createRun.parse(await c.req.json());const id=crypto.randomUUID(),now=new Date().toISOString();await c.env.DB.prepare('INSERT INTO feasibility_runs(id,owner,name,config,created_at,updated_at) VALUES(?,?,?,?,?,?)').bind(id,c.get('identity').email,input.name,JSON.stringify(input.config),now,now).run();return c.json({id},201);});
feasibility.use('/runs/:id/*',async(c,next)=>{if(!await findRun(c.env,c.req.param('id')!,c.get('identity').email))return c.json({error:'Run not found'},404);await next();});
feasibility.get('/runs/:id',async c=>{const r=await findRun(c.env,c.req.param('id'),c.get('identity').email);return r?c.json(r):c.json({error:'Run not found'},404);});
const privateUpload:MiddlewareHandler<AppBindings>=async(c,next)=>{
 const run=await findRun(c.env,c.req.param('id')!,c.get('identity').email);
 if(!run||run.owner!==c.get('identity').email)return c.json({error:'Run not found'},404);
 await next();
};
feasibility.use('/runs/:id/multipart',privateUpload);
feasibility.use('/runs/:id/multipart/*',privateUpload);
feasibility.post('/runs/:id/multipart',async c=>{const parsed=startMultipartInput.safeParse(await c.req.json().catch(()=>null));if(!parsed.success)return c.json({error:'ZIP must be no larger than 500 MiB.'},413);return c.json(await new MultipartDataset(c.env).begin(c.req.param('id'),c.get('identity').email,parsed.data.size));});
feasibility.put('/runs/:id/multipart/:part',async c=>c.json(await new MultipartDataset(c.env).part(c.req.param('id'),c.get('identity').email,Number(c.req.param('part')),c.req.raw)));
feasibility.post('/runs/:id/multipart/complete',async c=>{const parsed=finishMultipartInput.safeParse(await c.req.json().catch(()=>null));if(!parsed.success)return c.json({error:'Invalid ZIP chunk list.'},400);return c.json(await new MultipartDataset(c.env).complete(c.req.param('id'),c.get('identity').email,parsed.data.parts));});
feasibility.delete('/runs/:id/multipart',async c=>c.json(await new MultipartDataset(c.env).abort(c.req.param('id'),c.get('identity').email)));
feasibility.put('/runs/:id/dataset',async c=>{const id=c.req.param('id');const r=await findRun(c.env,id,c.get('identity').email);if(r?.status!=='uploading')return c.json({error:'Dataset is locked'},409);const length=Number(c.req.header('content-length'));if(!Number.isSafeInteger(length)||length<=0||length>100*1024*1024)return c.json({error:'ZIP must be at most 100 MiB and include Content-Length'},413);if(!c.req.raw.body)return c.json({error:'ZIP required'},400);const lock=await c.env.DB.prepare("UPDATE feasibility_runs SET status='receiving',updated_at=? WHERE id=? AND owner=? AND status='uploading'").bind(new Date().toISOString(),id,c.get('identity').email).run();if(!lock.meta.changes)return c.json({error:'Another upload or start is already in progress'},409);try{await c.env.ARTIFACTS.put(`runs/${id}/dataset.zip`,c.req.raw.body,{httpMetadata:{contentType:'application/zip'}});}finally{await c.env.DB.prepare("UPDATE feasibility_runs SET status='uploading',updated_at=? WHERE id=? AND status='receiving'").bind(new Date().toISOString(),id).run();}await new WorkspaceService(c.env).shareUpload(id,true);return c.json({ok:true});});
feasibility.post('/runs/:id/start',async c=>{if(c.env.TRAINING_ENABLED!=='true')return c.json({error:'Training runtime is not configured yet'},503);const id=c.req.param('id'),run=await findRun(c.env,id,c.get('identity').email);if(run?.status==='receiving')return c.json({error:'Upload is in progress'},409);if(run&&['queued','running','completed'].includes(run.status))return c.json({status:run.status},202);if(run?.status!=='uploading')return c.json({error:'Use the dataset page to retry this analysis'},409);await new WorkspaceService(c.env).shareUpload(id,true);return c.json({status:'queued'},202);});
feasibility.get('/runs/:id/progress',async c=>{
 const {jobs,asOf}=await new WorkspaceRepository(c.env).progressForRuns([c.req.param('id')]);
 const job=jobs[0];if(!job)return c.json({error:'Run not found'},404);
 return c.json({...job,asOf});
});
feasibility.get('/runs/:id/events',async c=>{const after=Number(c.req.query('after')??-1);if(!Number.isSafeInteger(after)||after < -1)return c.json({error:'Event cursor must be an integer at least -1'},400);return c.json((await c.env.DB.prepare('SELECT sequence,payload FROM feasibility_events WHERE run_id=? AND sequence>? ORDER BY sequence LIMIT 500').bind(c.req.param('id'),after).all()).results);});
feasibility.get('/runs/:id/artifacts/:name',async c=>{const name=c.req.param('name');if(!['model.pt','manifest.json','results.json','log.jsonl','dataset.zip','fetch.json'].includes(name))return c.json({error:'Not found'},404);const obj=await c.env.ARTIFACTS.get(`runs/${c.req.param('id')}/${name}`);return obj?new Response(obj.body,{headers:{'content-type':name==='model.pt'?'application/octet-stream':name==='dataset.zip'?'application/zip':'application/json','content-disposition':`attachment; filename="${name}"`,'cache-control':'no-store'}}):c.json({error:'Artifact not available'},404);});

feasibility.get('/runs/:id/comparison',async c=>{
 if(c.get('identity').kind==='service')return c.json({error:'User sign-in required'},403);
 const run=await findRun(c.env,c.req.param('id'),c.get('identity').email);
 if(!run||run.job_kind==='fetch')return c.json({error:'Run not found'},404);
 return c.json(await runComparison(c.env,run as {id:string;result?:unknown;status:string}));
});
async function invalidAnalysisRun(env:Env,id:string){
 return Boolean(await env.DB.prepare("SELECT 1 FROM project_audit WHERE action='invalid_result_quarantined' AND json_extract(details,'$.runId')=? LIMIT 1").bind(id).first());
}
feasibility.get('/runs/:id/deliverables',async c=>{
 if(c.get('identity').kind==='service')return c.json({error:'User sign-in required'},403);
 const run=await findRun(c.env,c.req.param('id'),c.get('identity').email);
 if(!run)return c.json({error:'Run not found'},404);
 if(await invalidAnalysisRun(c.env,run.id))return c.json({report:false,notebook:false,snapshotAvailable:false,invalidReason:'This analysis used the wrong class labels. The original files are retained only for audit.'});
 return c.json(await deliverableStatus(c.env,run as DeliverableRun));
});
feasibility.get('/runs/:id/deliverables/:name',async c=>{
 if(c.get('identity').kind==='service')return c.json({error:'User sign-in required'},403);
 const name=c.req.param('name') as DeliverableName;
 if(!deliverableNames.includes(name))return c.json({error:'Export not found'},404);
 const run=await findRun(c.env,c.req.param('id'),c.get('identity').email);
 if(!run)return c.json({error:'Run not found'},404);
 if(await invalidAnalysisRun(c.env,run.id))return c.json({error:'This analysis used the wrong class labels. Its report, notebook and training kit have been withdrawn.'},409);
 const body=await getDeliverable(c.env,run as DeliverableRun,name);
 return body?new Response(body,{headers:{'Content-Type':contentType(name),'Content-Disposition':(name==='feasibility-report.pdf'&&c.req.query('view')==='inline'?'inline':'attachment')+'; filename="'+name+'"','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}})
  :c.json({error:'Export is not available for this run'},404);
});
