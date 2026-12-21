import {effectiveStaffQuality} from '../repositories/staff-quality';
import {staffReportMetadata} from '../services/report-intake';
import {reportIntakeInput,staffQualitySchema} from '../../shared/feasibility-library';
import {expiryDate,tieBases} from '../../shared/study-publication';
import {studyPublication} from './study-publication';
import {Hono} from 'hono';
import type {AppBindings} from '../types';
import {canEmailStudyNotice,sendPendingStudyEmails} from '../services/study-email';
import {listCompletedStudies,changeWithComment,decodePlan,updateOutcome,updatePlan} from '../repositories/feasibility-library';
import {completedFeasibilityInput,completedFeasibilityAttribution,completedFeasibilityFilter,completedFeasibilityAssignment,completedFeasibilityOutcome,feasibilityPlanUpdate,completedStudyReserve,studyKeywords,studyEmailText,studyEmailNeedsLinkOnly,type StudyComment,type FeasibilityNotice} from '../../shared/feasibility-library';
const pageSize=25;
export const feasibilityLibrary=new Hono<AppBindings>();
feasibilityLibrary.use('*',async(c,next)=>{
 const actor=c.get('identity');
 if(!actor?.email||actor.kind==='service')return c.json({error:'Staff sign-in required.'},403);
 await next();
});
feasibilityLibrary.route('/',studyPublication);
feasibilityLibrary.get('/',async c=>{
 const parsed=completedFeasibilityFilter.safeParse(c.req.query());
 if(!parsed.success)return c.json({error:parsed.error.issues[0]?.message??'Check the filters.'},400);
 return c.json(await listCompletedStudies(c.env.DB,c.get('identity').email.toLowerCase(),parsed.data,pageSize));
});
async function reportDomains(db:D1Database){
 const {results}=await db.prepare("SELECT DISTINCT name FROM workspace_settings WHERE kind='interest' AND lower(trim(name))<>'uncategorized' ORDER BY name LIMIT 100").all<{name:string}>();
 return results.map(row=>row.name);
}
feasibilityLibrary.post('/report-intake',async c=>{
 const parsed=reportIntakeInput.safeParse(await c.req.json().catch(()=>null));
 if(!parsed.success)return c.json({error:parsed.error.issues[0]?.message??'Check the links.'},400);
 return c.json(await staffReportMetadata(c.env,await reportDomains(c.env.DB),parsed.data));
});
feasibilityLibrary.post('/',async c=>{
 let submitted=await c.req.json().catch(()=>null);
 let intakeReview:string[]=[];
 const isQuick=submitted?.quickImport===true;
 if(isQuick){
  const {quickImport:_,staffQuality,...links}=submitted;
  const rating=staffQualitySchema.safeParse(staffQuality);
  if(!rating.success)return c.json({error:'Choose Good, Poor, Failed, or Weak before submitting a quick upload.'},400);
  const quick=reportIntakeInput.safeParse(links);
  if(!quick.success)return c.json({error:quick.error.issues[0]?.message??'Check the links.'},400);
  const {reportUrl,datasetUrl}=quick.data;
  // Preserve existing staff edits and return stable duplicate receipts without fetching a report.
  const existing=await c.env.DB.prepare('SELECT id,project_code FROM completed_feasibilities WHERE report_url=? AND dataset_url=? ORDER BY created_at,id LIMIT 1').bind(reportUrl,datasetUrl).first<{id:string;project_code:string}>();
  if(existing)return c.json({id:existing.id,projectCode:existing.project_code,notified:0,emailQueued:0,intakeReview:['These links were already saved; no duplicate study or email was created.']});
  const draft=await staffReportMetadata(c.env,await reportDomains(c.env.DB),quick.data);
  intakeReview=draft.review;
  submitted={reportUrl,datasetUrl,staffQuality:rating.data,title:draft.title,domain:draft.domain,modalities:draft.modalities.length?draft.modalities:['Other'],summary:draft.summary,
   performedBy:draft.performedBy,tieBasis:draft.basis??undefined,tieEvidence:draft.basisEvidence,tieMonths:draft.basis?tieBases[draft.basis]:null};
 }
 if(!isQuick&&submitted&&typeof submitted==='object'){
  const excerpt=typeof submitted.uploadedReport?.content==='string'?submitted.uploadedReport.content:typeof submitted.reportText==='string'?submitted.reportText:'';
  const title=typeof submitted.title==='string'?submitted.title:undefined,domain=typeof submitted.domain==='string'?submitted.domain:undefined;
  const missing=(value:unknown)=>value===undefined||(typeof value==='string'&&!value.trim());
  if((missing(submitted.title)||missing(submitted.domain))&&(submitted.title===undefined||typeof submitted.title==='string')&&(submitted.domain===undefined||typeof submitted.domain==='string')){
   const links=reportIntakeInput.safeParse({reportUrl:submitted.reportUrl,datasetUrl:submitted.datasetUrl});
   // Use only URLs accepted by the existing link schema. Final validation still
   // rejects invalid links and malformed structured fields.
   const metadata=await staffReportMetadata(c.env,await reportDomains(c.env.DB),{...(links.success?links.data:{}),excerpt,title,domain});
   submitted={...submitted,title:metadata.title,domain:metadata.domain};
   intakeReview=metadata.review;
  }
 }
 const parsed=completedFeasibilityInput.safeParse(submitted);
 if(!parsed.success)return c.json({error:parsed.error.issues[0]?.message??'Check the project details.'},400);
 const input=parsed.data;
 if(input.tieMonths!==null&&input.tieMonths>12)return c.json({error:'A new TIE estimate cannot exceed 12 months.'},400);
 const actor=c.get('identity').email.toLowerCase(),db=c.env.DB;
 const id=crypto.randomUUID(), now=new Date().toISOString(), notify=input.notify.filter(email=>email!==actor);
 const native=input.projectCode?.startsWith('PRJ-')?await db.prepare('SELECT run_id,reserved_by,study_id FROM feasibility_project_ids WHERE code=?').bind(input.projectCode).first<{run_id:string|null;reserved_by:string;study_id:string|null}>():null;
 if(native?.run_id&&(native.reserved_by!==actor||native.study_id))return c.json({error:'Only the owner can link an unused native report ID.'},409);
 if(!input.reportUrl&&!input.uploadedReport&&!native?.run_id)return c.json({error:'Provide a Google Doc link or upload a text report.'},400);
 const reportUrl=input.reportUrl??(input.uploadedReport?('/api/completed-feasibilities/'+id+'/report'):('/api/feasibility/runs/'+encodeURIComponent(native!.run_id!)+'/deliverables/feasibility-report.pdf'));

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
 const configuredUploadNotice=native?.run_id?null:c.env.COMPLETED_STUDY_UPLOAD_NOTIFY_TO?.trim().toLowerCase();
 const automaticRecipient=configuredUploadNotice&&c.env.STUDY_EMAIL&&c.env.STUDY_EMAIL_FROM&&canEmailStudyNotice(configuredUploadNotice)?configuredUploadNotice:null;
 const emailRecipients=[...new Set([...input.emailNotify,...(automaticRecipient?[automaticRecipient]:[])])];
 const requestedDetails=input.emailNotify.some(email=>email!==automaticRecipient)&&input.emailMode==='details';
 const detailsReplacedWithLink=Boolean(requestedDetails&&studyEmailNeedsLinkOnly(input));
 const approved=requestedDetails&&!detailsReplacedWithLink?studyEmailText(input):null;
 if(approved!==null&&(input.emailPreview!==undefined?input.emailPreview!==approved:!input.skipEmailPreview))
  return c.json({error:'The detailed email has changed. Refresh the preview or clear it before saving.'},400);
 const statements:D1PreparedStatement[]=[];
 if(!input.projectCode)statements.push(db.prepare('INSERT INTO feasibility_project_ids(allocation,reserved_by,created_at) SELECT ?,?,? WHERE ?=0 OR NOT EXISTS (SELECT 1 FROM completed_feasibilities WHERE report_url=? AND dataset_url=?)').bind(id,actor,now,Number(isQuick),reportUrl,input.datasetUrl));
 const codeExpr=input.projectCode?'?':'(SELECT code FROM feasibility_project_ids WHERE allocation=?)';
 const supplied=input.projectCode??id;
 const reserved=input.projectCode?.startsWith('PRJ-')===true;
 const selected=input.modalities??[input.modality!];
 const primary=selected.length>1?'Multimodal':selected[0];
 const keywords=studyKeywords(input.title,input.domain,selected.join(' '),input.summary,input.reportText,input.uploadedReport?.content??'');
 statements.push(db.prepare('INSERT INTO completed_feasibilities (id,project_code,title,modality,domain,report_url,dataset_url,summary,outcome,owner,created_at,updated_at,performed_by,tie_months,keywords,resource_links,modalities_json,complexity,submitted_at,staff_quality) SELECT ?,'+codeExpr+',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM feasibility_project_ids WHERE code=? AND (study_id IS NOT NULL OR (run_id IS NOT NULL AND reserved_by<>?))) AND (?=0 OR EXISTS (SELECT 1 FROM feasibility_project_ids WHERE code=? AND study_id IS NULL)) AND (?=0 OR EXISTS (SELECT 1 FROM feasibility_project_ids WHERE allocation=?)) ON CONFLICT(project_code) DO NOTHING')
  .bind(id,supplied,input.title,primary,input.domain,reportUrl,input.datasetUrl,input.summary,input.outcome,actor,now,now,input.performedBy,input.tieBasis?tieBases[input.tieBasis]:input.tieMonths,keywords,JSON.stringify(input.resources),JSON.stringify(selected),input.complexity??null,now,input.staffQuality??null,input.projectCode??'',actor,Number(reserved),input.projectCode??'',Number(isQuick),id));
 if(input.tieBasis){
  const day=now.slice(0,10),expiry=expiryDate(day,input.tieBasis);
  statements.push(db.prepare('INSERT INTO feasibility_publication(project_id,submission_date,tie_basis,calculated_expiry,effective_expiry,evidence) SELECT id,?,?,?,?,? FROM completed_feasibilities WHERE id=?')
   .bind(day,input.tieBasis,expiry,expiry,input.tieEvidence,id));
 }
 if(input.uploadedReport)statements.push(db.prepare('INSERT INTO feasibility_uploaded_reports (project_id,filename,content) SELECT id,?,? FROM completed_feasibilities WHERE id=?').bind(input.uploadedReport.filename,input.uploadedReport.content,id));
 if(input.comment)statements.push(db.prepare('INSERT INTO feasibility_study_comments (id,project_id,author,body,created_at) SELECT ?,id,?,?,? FROM completed_feasibilities WHERE id=?').bind(crypto.randomUUID(),actor,input.comment,now,id));
 for(const email of notify)statements.push(db.prepare('INSERT INTO feasibility_library_notices (project_id,recipient,created_at) SELECT id,?,? FROM completed_feasibilities WHERE id=?').bind(email,now,id));
 for(const email of emailRecipients)statements.push(db.prepare("INSERT INTO feasibility_email_outbox (project_id,recipient,next_attempt_at,touched_at,approved_text) SELECT id,?,?,?,CASE WHEN ? IS NULL THEN NULL ELSE 'Project ID: '||project_code||? END FROM completed_feasibilities WHERE id=?").bind(email,now,now,email===automaticRecipient?null:approved,approved?.slice(approved.indexOf('\n'))??null,id));
 statements.push(db.prepare('SELECT project_code FROM completed_feasibilities WHERE id=?').bind(id));
 const result=await db.batch<{project_code:string}>(statements);
 const saved=result.at(-1)?.results?.[0];
 if(!saved&&isQuick){
  const existing=await db.prepare('SELECT id,project_code FROM completed_feasibilities WHERE report_url=? AND dataset_url=? ORDER BY created_at,id LIMIT 1').bind(reportUrl,input.datasetUrl).first<{id:string;project_code:string}>();
  if(existing)return c.json({id:existing.id,projectCode:existing.project_code,notified:0,emailQueued:0,intakeReview:['These links were already saved; no duplicate study or email was created.']});
 }
 if(!saved)return c.json({error:reserved?'This reserved ID is missing or already linked to a study.':'That project ID is already in the library.'},409);
 if(emailRecipients.length){
  let execution:{waitUntil(promise:Promise<unknown>):void}|undefined;
  try{execution=c.executionCtx;}catch{/* Direct router tests may omit a Worker context. */}
  execution?.waitUntil(sendPendingStudyEmails(c.env,new Date(),id).catch(()=>console.error(JSON.stringify({event:'study_email_dispatch_error'}))));
 }
 return c.json({id,projectCode:saved.project_code,notified:notify.length,emailQueued:emailRecipients.length,detailsReplacedWithLink,intakeReview},201);
});
feasibilityLibrary.get('/native-reports',async c=>{
 const parsed=completedFeasibilityFilter.safeParse(c.req.query());
 if(!parsed.success)return c.json({error:'Check the filters.'},400);
 const f=parsed.data;
 // Keep unlisted reports separate: do not imply a private run is assignable.
 if(f.person||f.expiringSoon||f.expiryFrom||f.expiryTo||f.targetVenue||f.complexity||f.status||f.tieMin!==undefined||f.tieMax!==undefined||f.conferenceFrom||f.conferenceTo||
 f.domain||(f.outcome!==undefined&&f.outcome!=='successful')||(f.modality&&f.modality!=='Image'))return c.json({items:[],hasNext:false});
 const addedFilters=(f.addedFrom?' AND substr(f.created_at,1,10)>=?':'')+(f.addedTo?' AND substr(f.created_at,1,10)<=?':'');
 const addedArgs=[f.addedFrom,f.addedTo].filter((value):value is string=>Boolean(value));
 const terms=f.q.normalize('NFKC').split(/\s+/).filter(Boolean);
 const actor=c.get('identity').email.toLowerCase();
 const text="lower(p.code||' '||f.name||' '||COALESCE(json_extract(f.result,'$.architecture'),'')||' '||COALESCE(json_extract(f.result,'$.categories'),'')||' image classification')";
 const {results}=await c.env.DB.prepare("SELECT p.code,f.name,f.id,f.created_at,lower(f.owner)=? AS can_link FROM feasibility_project_ids p JOIN feasibility_runs f ON f.id=p.run_id WHERE p.study_id IS NULL AND (lower(f.owner)=? OR f.project_id IS NOT NULL)"+
 addedFilters+terms.map(()=> " AND instr("+text+",lower(?))>0").join('')+" ORDER BY f.created_at DESC,f.id LIMIT ? OFFSET ?")
 .bind(actor,actor,...addedArgs,...terms,pageSize+1,(f.page-1)*pageSize).all<{code:string;name:string;id:string;created_at:string;can_link:number}>();
 return c.json({items:results.slice(0,pageSize),hasNext:results.length>pageSize});
});
feasibilityLibrary.get('/project-ids',async c=>{
 const {results}=await c.env.DB.prepare('SELECT code,created_at,study_id IS NOT NULL AS linked FROM feasibility_project_ids WHERE reserved_by=? AND allocation IS NOT NULL ORDER BY serial DESC LIMIT 100')
 .bind(c.get('identity').email.toLowerCase()).all<{code:string;created_at:string;linked:number}>();
 return c.json({items:results});
});
feasibilityLibrary.post('/project-ids',async c=>{
 const parsed=completedStudyReserve.safeParse(await c.req.json().catch(()=>null));
 if(!parsed.success)return c.json({error:'Reserve 1–50 IDs per request. You can reserve more in another request.'},400);
 const db=c.env.DB,actor=c.get('identity').email.toLowerCase(),now=new Date().toISOString();
 const keys=Array.from({length:parsed.data.count},()=>crypto.randomUUID());
 const result=await db.batch<{code:string}>([
  ...keys.map(key=>db.prepare('INSERT INTO feasibility_project_ids(allocation,reserved_by,created_at) VALUES(?,?,?)').bind(key,actor,now)),
  db.prepare('SELECT code FROM feasibility_project_ids WHERE allocation IN ('+keys.map(()=>'?').join(',')+') ORDER BY serial').bind(...keys),
 ]);
 return c.json({codes:result.at(-1)?.results.map(x=>x.code)??[]},201);
});
feasibilityLibrary.get('/:id/report',async c=>{
 const row=await c.env.DB.prepare('SELECT filename,content FROM feasibility_uploaded_reports WHERE project_id=?').bind(c.req.param('id')).first<{filename:string;content:string}>();
 if(!row)return c.json({error:'Report not found.'},404);
 return c.text(row.content,200,{'Content-Disposition':'attachment; filename="'+row.filename+'"','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
});
feasibilityLibrary.get('/:id/comments',async c=>{
 const page=Number(c.req.query('page')??1), id=c.req.param('id');
 if(!Number.isInteger(page)||page<1||page>10000)return c.json({error:'Invalid page.'},400);
 const db=c.env.DB;
 if(!await db.prepare('SELECT id FROM completed_feasibilities WHERE id=?').bind(id).first())return c.json({error:'Project not found.'},404);
 const {results}=await db.prepare('SELECT id,author,body,created_at FROM feasibility_study_comments WHERE project_id=? ORDER BY created_at DESC,rowid DESC LIMIT 26 OFFSET ?').bind(id,(page-1)*25).all<StudyComment>();
 return c.json({items:results.slice(0,25),hasNext:results.length>25});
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
 if(!parsed.success)return c.json({error:'Check the selected modalities, complexity, name, and TIE estimate.'},400);
 const {revision,performedBy,tieMonths,comment,reportText,resources,modalities,complexity,title,domain,reportUrl}=parsed.data, db=c.env.DB,id=c.req.param('id'),now=new Date().toISOString();
 const row=await db.prepare('SELECT title,summary,domain,modality,modalities_json,tie_months FROM completed_feasibilities WHERE id=?').bind(id).first<{title:string;summary:string;domain:string;modality:string;modalities_json:string|null;tie_months:number|null}>();
 if(!row)return c.json({error:'Project not found.'},404);
 if(tieMonths!==null&&tieMonths>12&&tieMonths!==row.tie_months)return c.json({error:'An updated TIE estimate cannot exceed 12 months.'},400);
 const keywords=reportText||title||domain?studyKeywords(title??row.title,domain??row.domain,modalities?.join(' ')??row.modalities_json??row.modality,row.summary,reportText):null;
 const statements=[db.prepare(`UPDATE completed_feasibilities SET performed_by=?,tie_months=?,keywords=CASE WHEN ? IS NULL THEN keywords WHEN ? THEN ? ELSE substr(COALESCE(keywords,'')||' '||?,1,4000) END,title=COALESCE(?,title),domain=COALESCE(?,domain),report_url=COALESCE(?,report_url),resource_links=COALESCE(?,resource_links),modality=COALESCE(?,modality),modalities_json=COALESCE(?,modalities_json),complexity=CASE WHEN ? THEN ? ELSE complexity END,updated_at=?,revision=revision+1 WHERE id=? AND revision=?`)
  .bind(performedBy,tieMonths,keywords,Number(!!reportText),keywords,keywords,title??null,domain??null,reportUrl??null,resources?JSON.stringify(resources):null,modalities?(modalities.length>1?'Multimodal':modalities[0]):null,modalities?JSON.stringify(modalities):null,Number(complexity!==undefined),complexity??null,now,id,revision)];
 if(comment)statements.push(db.prepare('INSERT INTO feasibility_study_comments (id,project_id,author,body,created_at) SELECT ?,?,?,?,? WHERE changes()>0')
 .bind(crypto.randomUUID(),id,c.get('identity').email.toLowerCase(),comment,now));
 const [result]=await db.batch(statements);
 if(result.meta.changes)return c.json({ok:true,revision:revision+1});
 const exists=await db.prepare('SELECT id FROM completed_feasibilities WHERE id=?').bind(id).first();
 return exists?c.json({error:'This study changed. Refresh the list before trying again.'},409):c.json({error:'Project not found.'},404);
});
feasibilityLibrary.get('/:id/plan',async c=>{
 const row=await c.env.DB.prepare('SELECT revision,outcome,planning_json FROM completed_feasibilities WHERE id=?')
  .bind(c.req.param('id')).first<{revision:number;outcome:string;planning_json:string|null}>();
 if(!row)return c.json({error:'Project not found.'},404);
 if(row.outcome!=='successful')return c.json({error:'Planning is available for Good projects.'},409);
 return c.json({revision:row.revision,plan:decodePlan(row.planning_json)});
});
feasibilityLibrary.patch('/:id/plan',async c=>{
 const parsed=feasibilityPlanUpdate.safeParse(await c.req.json().catch(()=>null));
 if(!parsed.success)return c.json({error:parsed.error.issues[0]?.message??'Check the planning details.'},400);
 const {plan,revision,comment}=parsed.data;
 const today=new Date().toISOString().slice(0,10);
 if(plan.conferences.some(v=>v.verifiedOn&&v.verifiedOn>today))return c.json({error:'Verification cannot be dated in the future.'},400);
 const state=await updatePlan(c.env.DB,c.req.param('id'),plan,revision,new Date().toISOString(),{body:comment,author:c.get('identity').email});
 if(state==='missing')return c.json({error:'Project not found.'},404);
 if(state==='not_successful')return c.json({error:'Planning is available for Good projects.'},409);
 if(state==='stale')return c.json({error:'This study changed. Close planning, refresh the list, and reopen it.'},409);
 return c.json({ok:true,revision:revision+1});
});
feasibilityLibrary.patch('/:id/outcome',async c=>{
 const parsed=completedFeasibilityOutcome.safeParse(await c.req.json());
 if(!parsed.success)return c.json({error:'Choose a valid outcome.'},400);
 const {outcome,staffQuality,revision,comment}=parsed.data,id=c.req.param('id');
 const state=await updateOutcome(c.env.DB,id,outcome,staffQuality,revision,new Date().toISOString(),{body:comment,author:c.get('identity').email});
 if(state==='stale')return c.json({error:'This study changed. Refresh the list before trying again.'},409);
 if(state==='missing')return c.json({error:'Project not found.'},404);
 return c.json({ok:true,revision:revision+1});
});
feasibilityLibrary.patch('/:id/assignment',async c=>{
 const parsed=completedFeasibilityAssignment.safeParse(await c.req.json());
 if(!parsed.success)return c.json({error:'Provide a student name or release the current assignment.'},400);
 const {studentName,revision,comment}=parsed.data,id=c.req.param('id'),db=c.env.DB,now=new Date().toISOString();
 const nativeAssignee="EXISTS (SELECT 1 FROM dataset_projects p JOIN feasibility_project_ids link ON link.run_id=p.current_run_id WHERE link.study_id=completed_feasibilities.id AND NULLIF(TRIM(p.assigned_to),'') IS NOT NULL)";
 const statement=db.prepare('UPDATE completed_feasibilities SET student_name=?,suggested_to=NULL,assigned_by=?,assigned_at=?,updated_at=?,revision=revision+1 WHERE id=? AND revision=? AND '+(studentName===null?`(student_name IS NOT NULL OR ${nativeAssignee})`:`student_name IS NULL AND NOT ${nativeAssignee} AND ${effectiveStaffQuality('completed_feasibilities')}='good'`))
  .bind(studentName,studentName===null?null:c.get('identity').email,studentName===null?null:now,now,id,revision);
 const statements=[statement];
 if(comment)statements.push(db.prepare('INSERT INTO feasibility_study_comments (id,project_id,author,body,created_at) SELECT ?,?,?,?,? WHERE changes()>0').bind(crypto.randomUUID(),id,c.get('identity').email.toLowerCase(),comment,now));
 statements.push(db.prepare('UPDATE dataset_projects SET assigned_to=NULL,suggested_to=NULL,updated_at=? WHERE (assigned_to IS NOT NULL OR suggested_to IS NOT NULL) AND changes()>0 AND current_run_id IN (SELECT run_id FROM feasibility_project_ids WHERE study_id=?)').bind(now,id));
 const [result]=await db.batch(statements);
 if(!result.meta.changes){
  const exists=await db.prepare('SELECT '+effectiveStaffQuality('completed_feasibilities')+' AS rating FROM completed_feasibilities WHERE id=?').bind(id).first<{rating:string}>();
  if((exists&&exists.rating!=='good')&&studentName!==null)return c.json({error:'Only Good studies can be newly assigned; other ratings stay available for reference.'},409);
  return exists?c.json({error:'The study or assignment changed. Refresh before trying again.'},409):c.json({error:'Project not found.'},404);
 }
 return c.json({ok:true,revision:revision+1});
});
