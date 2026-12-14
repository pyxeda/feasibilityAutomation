import {Hono} from 'hono';
import type {AppBindings} from '../types';
import {canEmailStudyNotice} from '../services/study-email';
import {decodePlan,updateOutcome,updatePlan} from '../repositories/feasibility-library';
import {completedFeasibilityInput,completedFeasibilityAttribution,completedFeasibilityFilter,completedFeasibilityAssignment,completedFeasibilityOutcome,feasibilityPlanUpdate,type CompletedFeasibility,type FeasibilityNotice} from '../../shared/feasibility-library';
const columns='id,project_code,title,modality,domain,report_url,dataset_url,summary,created_at,updated_at,student_name,outcome,revision,performed_by,tie_months';
const pageSize=25;
export const feasibilityLibrary=new Hono<AppBindings>();
feasibilityLibrary.use('*',async(c,next)=>{
 const actor=c.get('identity');
 if(!actor?.email||actor.kind==='service')return c.json({error:'Staff sign-in required.'},403);
 await next();
});
feasibilityLibrary.get('/',async c=>{
 const f=completedFeasibilityFilter.parse(c.req.query());
 const args:(string|number)[]=[];
 const filters:string[]=[];
 if(f.q){
  filters.push("instr(lower(project_code || ' ' || title || ' ' || summary),lower(?))>0");
  args.push(f.q);
 }
 if(f.modality){filters.push('modality=?');args.push(f.modality);}
 if(f.domain){filters.push('instr(lower(domain),lower(?))>0');args.push(f.domain);}
 if(f.status)filters.push(f.status==='assigned'?'student_name IS NOT NULL':"student_name IS NULL AND outcome!='unsuccessful'");
 if(f.outcome){filters.push('outcome=?');args.push(f.outcome);}
 const where=filters.length?' WHERE '+filters.join(' AND '):'';
 const db=c.env.DB;
 const actor=c.get('identity').email.toLowerCase();
 const count=(extra:string)=>"(SELECT count(*) FROM feasibility_email_outbox e WHERE e.project_id=completed_feasibilities.id AND completed_feasibilities.owner=?"+extra+")";
 const result=await db.prepare('SELECT '+columns+','+count('')+' AS email_total,'+count(" AND e.state='accepted'")+' AS email_accepted,'+count(" AND e.state IN ('failed','uncertain')")+' AS email_issue FROM completed_feasibilities'+where+' ORDER BY created_at DESC,id LIMIT ? OFFSET ?')
  .bind(actor,actor,actor,...args,pageSize+1,(f.page-1)*pageSize).all<CompletedFeasibility>();
 return c.json({items:result.results.slice(0,pageSize),hasNext:result.results.length>pageSize});
});
feasibilityLibrary.post('/',async c=>{
 const parsed=completedFeasibilityInput.safeParse(await c.req.json());
 if(!parsed.success)return c.json({error:parsed.error.issues[0]?.message??'Check the project details.'},400);
 const input=parsed.data,actor=c.get('identity').email.toLowerCase(),db=c.env.DB;
 const id=crypto.randomUUID(), now=new Date().toISOString(), notify=input.notify.filter(email=>email!==actor);
 if(notify.length){
  const people=await db.prepare('SELECT lower(email) AS email FROM app_users WHERE lower(email) IN ('+notify.map(()=>'?').join(',')+')')
   .bind(...notify).all<{email:string}>();
  const missing=notify.filter(email=>!people.results.some(p=>p.email===email));
  if(missing.length)return c.json({error:'Each recipient must have signed into this workspace. Check the addresses, or save without notifying them.'},400);
 }
 if(input.emailNotify.length&&(!c.env.STUDY_EMAIL||!c.env.STUDY_EMAIL_FROM))
  return c.json({error:'Email is not configured. You can still save without email recipients.'},503);
 if(input.emailNotify.some(email=>!canEmailStudyNotice(email)))
  return c.json({error:'Use a Pyxeda, Schovia, or AIClub staff address or group alias for email.'},400);
 const statements=[db.prepare('INSERT INTO completed_feasibilities (id,project_code,title,modality,domain,report_url,dataset_url,summary,outcome,owner,created_at,updated_at,performed_by,tie_months) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(project_code) DO NOTHING')
  .bind(id,input.projectCode,input.title,input.modality,input.domain,input.reportUrl,input.datasetUrl,input.summary,input.outcome,actor,now,now,input.performedBy,input.tieMonths)];
 for(const email of notify)statements.push(db.prepare('INSERT INTO feasibility_library_notices (project_id,recipient,created_at) SELECT id,?,? FROM completed_feasibilities WHERE id=?').bind(email,now,id));
 for(const email of input.emailNotify)statements.push(db.prepare('INSERT INTO feasibility_email_outbox (project_id,recipient,next_attempt_at,touched_at) SELECT id,?,?,? FROM completed_feasibilities WHERE id=?').bind(email,now,now,id));
 const result=await db.batch(statements);
 if(!result[0].meta.changes)return c.json({error:'That project ID is already in the library.'},409);
 return c.json({id,projectCode:input.projectCode,notified:notify.length,emailQueued:input.emailNotify.length},201);
});
feasibilityLibrary.get('/notices',async c=>{
 const actor=c.get('identity').email.toLowerCase();
 const {results}=await c.env.DB.prepare('SELECT n.project_id,f.project_code,f.title,n.created_at,n.read_at FROM feasibility_library_notices n JOIN completed_feasibilities f ON f.id=n.project_id WHERE n.recipient=? ORDER BY n.read_at IS NOT NULL,n.created_at DESC LIMIT 100').bind(actor).all<FeasibilityNotice>();
 return c.json({items:results});
});
feasibilityLibrary.post('/notices/:id/read',async c=>{
 const done=await c.env.DB.prepare('UPDATE feasibility_library_notices SET read_at=COALESCE(read_at,?) WHERE project_id=? AND recipient=?')
  .bind(new Date().toISOString(),c.req.param('id'),c.get('identity').email.toLowerCase()).run();
 return done.meta.changes?c.json({ok:true}):c.json({error:'Notification not found.'},404);
});
feasibilityLibrary.patch('/:id/details', async c=>{
 const parsed=completedFeasibilityAttribution.safeParse(await c.req.json().catch(()=>null));
 if(!parsed.success)return c.json({error:'Enter a name up to 120 characters and a TIE from 0.1 to 120 months, or leave them blank.'},400);
 const {revision,performedBy,tieMonths}=parsed.data, db=c.env.DB,id=c.req.param('id');
 const result=await db.prepare('UPDATE completed_feasibilities SET performed_by=?,tie_months=?,updated_at=?,revision=revision+1 WHERE id=? AND revision=?')
  .bind(performedBy,tieMonths,new Date().toISOString(),id,revision).run();
 if(result.meta.changes)return c.json({ok:true,revision:revision+1});
 const exists=await db.prepare('SELECT id FROM completed_feasibilities WHERE id=?').bind(id).first();
 return exists?c.json({error:'This study changed. Refresh the list before trying again.'},409):c.json({error:'Project not found.'},404);
});
feasibilityLibrary.get('/:id/plan',async c=>{
 const row=await c.env.DB.prepare('SELECT revision,outcome,planning_json FROM completed_feasibilities WHERE id=?')
  .bind(c.req.param('id')).first<{revision:number;outcome:string;planning_json:string|null}>();
 if(!row)return c.json({error:'Project not found.'},404);
 if(row.outcome!=='successful')return c.json({error:'Planning is available for Successful projects.'},409);
 return c.json({revision:row.revision,plan:decodePlan(row.planning_json)});
});
feasibilityLibrary.patch('/:id/plan',async c=>{
 const parsed=feasibilityPlanUpdate.safeParse(await c.req.json().catch(()=>null));
 if(!parsed.success)return c.json({error:parsed.error.issues[0]?.message??'Check the planning details.'},400);
 const {plan,revision}=parsed.data;
 const today=new Date().toISOString().slice(0,10);
 if(plan.conferences.some(v=>v.verifiedOn&&v.verifiedOn>today))return c.json({error:'Verification cannot be dated in the future.'},400);
 const state=await updatePlan(c.env.DB,c.req.param('id'),plan,revision,new Date().toISOString());
 if(state==='missing')return c.json({error:'Project not found.'},404);
 if(state==='not_successful')return c.json({error:'Planning is available for Successful projects.'},409);
 if(state==='stale')return c.json({error:'This study changed. Close planning, refresh the list, and reopen it.'},409);
 return c.json({ok:true,revision:revision+1});
});
feasibilityLibrary.patch('/:id/outcome',async c=>{
 const parsed=completedFeasibilityOutcome.safeParse(await c.req.json());
 if(!parsed.success)return c.json({error:'Choose a valid outcome.'},400);
 const {outcome,revision}=parsed.data,id=c.req.param('id');
 const state=await updateOutcome(c.env.DB,id,outcome,revision,new Date().toISOString());
 if(state==='stale')return c.json({error:'This study changed. Refresh the list before trying again.'},409);
 if(state==='missing')return c.json({error:'Project not found.'},404);
 return c.json({ok:true,revision:revision+1});
});
feasibilityLibrary.patch('/:id/assignment',async c=>{
 const parsed=completedFeasibilityAssignment.safeParse(await c.req.json());
 if(!parsed.success)return c.json({error:'Provide a student name or release the current assignment.'},400);
 const {studentName,revision}=parsed.data,id=c.req.param('id'),db=c.env.DB,now=new Date().toISOString();
 const result=await db.prepare('UPDATE completed_feasibilities SET student_name=?,assigned_by=?,assigned_at=?,updated_at=?,revision=revision+1 WHERE id=? AND revision=? AND '+(studentName===null?'student_name IS NOT NULL':"student_name IS NULL AND outcome!='unsuccessful'"))
  .bind(studentName,studentName===null?null:c.get('identity').email,studentName===null?null:now,now,id,revision).run();
 if(!result.meta.changes){
  const exists=await db.prepare('SELECT outcome FROM completed_feasibilities WHERE id=?').bind(id).first<{outcome:string}>();
  if(exists?.outcome==='unsuccessful'&&studentName!==null)return c.json({error:'Unsuccessful studies are retained for reference and cannot be assigned.'},409);
  return exists?c.json({error:'The study or assignment changed. Refresh before trying again.'},409):c.json({error:'Project not found.'},404);
 }
 return c.json({ok:true,revision:revision+1});
});
