import {Hono} from 'hono';
import type {AppBindings} from '../types';
import {completedFeasibilityInput,completedFeasibilityFilter,completedFeasibilityAssignment,type CompletedFeasibility,type FeasibilityNotice} from '../../shared/feasibility-library';
const columns='id,project_code,title,modality,domain,report_url,dataset_url,summary,created_at,updated_at,student_name,revision';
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
 if(f.status)filters.push(f.status==='assigned'?'student_name IS NOT NULL':'student_name IS NULL');
 const where=filters.length?' WHERE '+filters.join(' AND '):'';
 const db=c.env.DB;
 const result=await db.prepare('SELECT '+columns+' FROM completed_feasibilities'+where+' ORDER BY created_at DESC,id LIMIT ? OFFSET ?')
  .bind(...args,pageSize+1,(f.page-1)*pageSize).all<CompletedFeasibility>();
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
 const statements=[db.prepare('INSERT INTO completed_feasibilities (id,project_code,title,modality,domain,report_url,dataset_url,summary,owner,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(project_code) DO NOTHING')
  .bind(id,input.projectCode,input.title,input.modality,input.domain,input.reportUrl,input.datasetUrl,input.summary,actor,now,now)];
 for(const email of notify)statements.push(db.prepare('INSERT INTO feasibility_library_notices (project_id,recipient,created_at) SELECT id,?,? FROM completed_feasibilities WHERE id=?').bind(email,now,id));
 const result=await db.batch(statements);
 if(!result[0].meta.changes)return c.json({error:'That project ID is already in the library.'},409);
 return c.json({id,projectCode:input.projectCode,notified:notify.length},201);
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
feasibilityLibrary.patch('/:id/assignment',async c=>{
 const parsed=completedFeasibilityAssignment.safeParse(await c.req.json());
 if(!parsed.success)return c.json({error:'Provide a student name or release the current assignment.'},400);
 const {studentName,revision}=parsed.data,id=c.req.param('id'),db=c.env.DB,now=new Date().toISOString();
 const result=await db.prepare('UPDATE completed_feasibilities SET student_name=?,assigned_by=?,assigned_at=?,updated_at=?,revision=revision+1 WHERE id=? AND revision=? AND '+(studentName===null?'student_name IS NOT NULL':'student_name IS NULL'))
  .bind(studentName,studentName===null?null:c.get('identity').email,studentName===null?null:now,now,id,revision).run();
 if(!result.meta.changes){
  const exists=await db.prepare('SELECT id FROM completed_feasibilities WHERE id=?').bind(id).first();
  return exists?c.json({error:'The assignment changed. Refresh before trying again.'},409):c.json({error:'Project not found.'},404);
 }
 return c.json({ok:true,revision:revision+1});
});
