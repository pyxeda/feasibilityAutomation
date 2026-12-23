import {mentorDeferred} from '../../shared/mentor-ideas';
import {effectiveStaffQuality} from './staff-quality';
import {tieExpiry,tieMonths} from './tie-calendar';
import {automatorProjectCode,projectIdFromAutomatorCode} from '../../shared/automator-project-code';
import {AssignmentReadinessRepository,currentExperiment,verifiedOrigin,rejectedOrigin} from './assignment-readiness';
import {assignmentStatus,evidenceFor,verifyMetrics} from '../services/assignment-readiness';
import {extensionIdeasVersion} from '../services/extension-ideas';
import {measuredAccuracy} from './quality';
import {estimateRunEta} from '../services/progress-eta';
import {dashboardStates,goodDashboardStates,type dashboardPlacement,type DashboardCounts,type DashboardData,type dashboardQuery} from '../../shared/dashboard';
import {importFailureReason} from '../../shared/import-failures';
import {AppError} from '../lib/errors';
import type {Env} from '../types';
import type {z} from 'zod';
import type {listQuery,Controls} from '../../shared/workspace';
import {parseJSON} from '../../shared/workspace';
import {fetchLimits} from '../../shared/projects';
import {runConfig} from '../../shared/contracts';
import {trainingSlots,downloadSlots} from '../../shared/pipeline';
export type Row=Record<string,any>;
export const timestamp=()=>new Date().toISOString();
// Current immutable snapshot: bytes are the downloadable ZIP; samples are validated images.
const datasetSizeFields=`(SELECT s.bytes FROM dataset_snapshots s WHERE s.project_id=p.id AND s.dataset_key=p.dataset_key LIMIT 1) AS dataset_bytes,
 COALESCE((SELECT json_extract(s.provenance,'$.imageCount') FROM dataset_snapshots s WHERE s.project_id=p.id AND s.dataset_key=p.dataset_key LIMIT 1),
 (SELECT (SELECT SUM(value) FROM json_each(a.result,'$.inspection.originalCounts')) FROM feasibility_runs a WHERE a.project_id=p.id AND a.job_kind='analysis' AND a.status='completed' AND (json_extract(a.input_spec,'$.datasetKey')=p.dataset_key OR p.dataset_key='runs/'||a.id||'/dataset.zip') AND json_type(a.result,'$.inspection.originalCounts')='object' ORDER BY a.created_at DESC LIMIT 1)) AS sample_count`;
// Dashboard-only scope; datasets and configured interests remain available elsewhere.
const dashboardExcludedSubjects="'release verification'";
const dashboardVisible=`LOWER(COALESCE(p.name,'')) NOT LIKE 'release smoke%' AND LOWER(TRIM(COALESCE(p.subject_area,''))) NOT IN (${dashboardExcludedSubjects})`;
// Used by both matrix and drill-downs: every visible record belongs to exactly one state.
const invalidResult=`EXISTS (SELECT 1 FROM project_audit audit WHERE audit.project_id=p.id AND audit.action='invalid_result_quarantined' AND json_extract(audit.details,'$.runId')=p.current_run_id)`;
const goodState=(assignee:string,suggested:string)=>`CASE WHEN NULLIF(TRIM(${assignee}),'') IS NOT NULL THEN 'assigned_good' WHEN NULLIF(TRIM(${suggested}),'') IS NOT NULL THEN 'suggested_good' ELSE 'unassigned_good' END`;
const staffState=(rating:string,assignee:string,suggested:string)=>`CASE ${rating}
 WHEN 'good' THEN ${goodState(assignee,suggested)}
 ELSE ${rating} END`;
// Standalone file imports have no staff rating; a completed Poor evaluation must
// not be displayed as Good by the legacy staff-upload fallback. Existing placements
// and explicit linked/categorized decisions are handled independently.
const nativeUploadGood=`p.source_provider='upload' AND p.dataset_key IS NOT NULL
 AND NOT (p.stage='completed' AND p.feasibility='poor' AND p.quality_override IS NULL
 AND NULLIF(TRIM(p.assigned_to),'') IS NULL)`;
const dashboardState=`CASE
 WHEN p.archived_at IS NOT NULL THEN 'archived'
 WHEN p.stage IN ('fetch_queued','fetching','analysis_queued','analyzing') THEN 'in_progress'
 WHEN linked_study.id IS NOT NULL THEN ${staffState(effectiveStaffQuality('linked_study'),'coalesce(linked_study.student_name,p.assigned_to)','linked_study.suggested_to')}
 WHEN p.idea_proposer IS NOT NULL AND p.mentor_workflow=1 AND p.mentor_accepted_run_id IS NULL AND ed.decision IS NULL
  THEN CASE WHEN p.stage='fetched' OR (p.stage='completed' AND wr.status IN ('queued','running')) OR (p.stage='completed' AND wr.status IS NULL AND NOT EXISTS(SELECT 1 FROM feasibility_runs mr WHERE mr.id=p.current_run_id AND mr.job_kind='mentor_tabular')) THEN 'in_progress' ELSE 'needs_publication_review' END
 WHEN ed.decision='good' THEN ${goodState('p.assigned_to','p.suggested_to')}
 WHEN ed.decision='weak' THEN 'weak'
 WHEN ed.decision='failed' THEN 'failed'
 WHEN ${nativeUploadGood} THEN ${staffState("'good'",'p.assigned_to','p.suggested_to')}
 WHEN ${invalidResult} THEN 'needs_publication_review'
 WHEN p.stage='failed' THEN 'failed'
 WHEN p.idea_proposer IS NOT NULL AND p.stage='completed' THEN CASE wr.status
  WHEN 'needs_review' THEN 'weak' WHEN 'promising' THEN 'weak' WHEN 'poor' THEN 'failed' ELSE 'in_progress' END
 WHEN p.idea_proposer IS NOT NULL AND p.stage='fetched' THEN 'in_progress'
 WHEN p.stage='completed' AND p.feasibility='good' THEN
  ${goodState('p.assigned_to','p.suggested_to')}
 WHEN p.stage='completed' AND p.feasibility='poor' THEN 'poor'
 ELSE 'unprocessed' END`;
// Use configured interest spelling as the canonical label. Do not infer a category from a title.
const categoryKey=(expr:string)=>`CASE LOWER(TRIM(${expr}))
   WHEN 'agriculture' THEN 'agriculture & food security'
   WHEN 'animals' THEN 'climate, environment & biodiversity'
   WHEN 'biology' THEN 'biology & drug discovery'
   WHEN 'astronomy' THEN 'astronomy & space science'
   WHEN 'cybersecurity' THEN 'cybersecurity & image forensics'
   WHEN 'energy' THEN 'clean energy & sustainable materials'
   WHEN 'environment' THEN 'climate, environment & biodiversity'
   WHEN 'environmental' THEN 'climate, environment & biodiversity'
   WHEN 'health' THEN 'healthcare & medical imaging'
   WHEN 'biomedical imaging' THEN 'healthcare & medical imaging'
   ELSE LOWER(TRIM(${expr})) END`;
const category=(expr:string)=>`COALESCE(
 (SELECT TRIM(w.name) FROM workspace_settings w WHERE w.kind='interest'
  AND LOWER(TRIM(w.name))=${categoryKey(expr)} ORDER BY w.id LIMIT 1),
 NULLIF(TRIM(${expr}),''),'Uncategorized')`;
// Audit-confirmed staff projects with historical generic domains; the stored author
// label is preserved. Do not generalize these exceptions to other projects.
const staffCategory=(table:string)=>`CASE
 WHEN ${table}.id='540a3149-b4f0-4e5a-a8fb-14926154ed54' AND lower(trim(${table}.domain))='image processing' THEN 'Biology & drug discovery'
 WHEN ${table}.project_code='PRJ-000098' AND lower(trim(${table}.domain))='signal processing' THEN 'Education & learning'
 WHEN ${table}.project_code='PRJ-000138' AND lower(trim(${table}.domain))='environmental ai' THEN 'Climate, environment & biodiversity'
 WHEN ${table}.project_code='PRJ-000158' AND lower(trim(${table}.domain))='environmental health ai' THEN 'Climate, environment & biodiversity'
 ELSE ${table}.domain END`;
const staffDashboardState=staffState(effectiveStaffQuality('c'),'c.student_name','c.suggested_to');
const staffProductionVisible=(table:string)=>`LOWER(${table}.title) NOT LIKE 'release smoke%' AND LOWER(TRIM(${table}.domain)) NOT IN (${dashboardExcludedSubjects})`;
const staffDashboardVisible=`${staffProductionVisible('c')}
 AND NOT EXISTS (SELECT 1 FROM feasibility_project_ids linked JOIN dataset_projects p ON p.current_run_id=linked.run_id
 WHERE linked.study_id=c.id AND ${dashboardVisible})`;
// The dashboard matrix and pagination count must never evaluate snapshots, metrics, or run JSON
// to classify the complete inventory. Those fields are projected only for the requested page.
const staffAnchor="coalesce(nullif(substr(c.submitted_at,1,10),''),pub.submission_date,legacy.anchor_date)";
const nativeAnchor="coalesce(nullif(substr(linked_study.submitted_at,1,10),''),lp.submission_date,nt.anchor_date)";
const staffBasis='pub.tie_basis',nativeBasis='coalesce(lp.tie_basis,nt.basis)';
const dashboardInventory=`WITH inventory AS (
 SELECT p.id,p.name,${category(`CASE WHEN LOWER(TRIM(COALESCE(p.subject_area,''))) IN ('','uncategorized','unknown') THEN COALESCE(NULLIF(TRIM(${staffCategory('linked_study')}),''),p.subject_area) ELSE p.subject_area END`)} subject_area,${dashboardState} dashboard_state,
 'automator' AS source,wr.status AS publication_review_status,(p.source_provider='upload' OR linked_study.id IS NOT NULL) AS staff_upload,CASE WHEN linked_study.id IS NOT NULL THEN ${effectiveStaffQuality('linked_study')} WHEN ${nativeUploadGood} AND ed.decision IS NULL THEN 'good' END AS staff_quality,treg.code AS project_code,linked_study.title AS staff_title,p.idea_proposer,
 ${nativeAnchor} AS tie_anchor,CASE WHEN linked_study.submitted_at IS NOT NULL THEN 'submitted' WHEN lp.submission_date IS NOT NULL THEN 'staff_confirmed' ELSE nt.anchor_kind END AS tie_anchor_kind,
 ${tieMonths(nativeBasis)} AS tie_months,coalesce(lp.override_expiry,lp.effective_expiry,${tieExpiry(nativeAnchor,nativeBasis)}) AS tie_expiry,
 coalesce(lp.evidence,nt.evidence) AS tie_evidence
 FROM dataset_projects p LEFT JOIN publication_catalog_decisions ed ON ed.project_id=p.id
 LEFT JOIN workshop_publication_reviews wr ON wr.project_id=p.id AND wr.run_id=p.current_run_id
 LEFT JOIN dataset_project_tie nt ON nt.project_id=p.id
 LEFT JOIN feasibility_project_ids treg ON treg.run_id=p.current_run_id
 LEFT JOIN completed_feasibilities linked_study ON linked_study.id=treg.study_id AND ${staffProductionVisible('linked_study')}
 LEFT JOIN feasibility_publication lp ON lp.project_id=linked_study.id
 WHERE ${dashboardVisible}
 UNION ALL
 SELECT c.id,c.title,${category(staffCategory('c'))},${staffDashboardState},'staff',NULL,1,${effectiveStaffQuality('c')},c.project_code,NULL,NULL,
 ${staffAnchor},CASE WHEN c.submitted_at IS NOT NULL THEN 'submitted' WHEN pub.submission_date IS NOT NULL THEN 'staff_confirmed' WHEN legacy.anchor_date IS NOT NULL THEN 'legacy_policy' END,
 coalesce(${tieMonths(staffBasis)},c.tie_months),coalesce(pub.override_expiry,pub.effective_expiry,${tieExpiry(staffAnchor,staffBasis)}),pub.evidence
 FROM completed_feasibilities c LEFT JOIN feasibility_publication pub ON pub.project_id=c.id LEFT JOIN staff_project_legacy_tie legacy ON legacy.project_id=c.id WHERE ${staffDashboardVisible}
)`;
// A source URL or a completed run alone cannot distinguish staff import from creation by the Automator.
// This review ref was written only after exact non-staff origin reconciliation.
const datasetOrigin=`CASE WHEN p.source_provider='upload' THEN 'staff_upload'
 WHEN p.idea_proposer IS NOT NULL OR ed.review_ref='reconciled-publication-inventory-2026-12-18-v1' OR EXISTS (
  SELECT 1 FROM project_audit origin JOIN batch_items item
   ON item.project_id=p.id AND item.run_id=json_extract(CASE WHEN json_valid(origin.details) THEN origin.details ELSE '{}' END,'$.runId')
   AND item.batch_id=json_extract(CASE WHEN json_valid(origin.details) THEN origin.details ELSE '{}' END,'$.batchId')
  WHERE origin.project_id=p.id AND origin.action='fetch_queued'
 ) THEN 'automator'
 WHEN p.created_by='Dot' AND ed.review_ref GLOB 'nature-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]-*' AND EXISTS (
  SELECT 1 FROM project_audit dot_review WHERE dot_review.project_id=p.id
    AND dot_review.actor='Dot' AND dot_review.action='publication_review_recorded'
    AND json_extract(CASE WHEN json_valid(dot_review.details) THEN dot_review.details ELSE '{}' END,'$.reviewRef')=ed.review_ref
    AND json_extract(CASE WHEN json_valid(dot_review.details) THEN dot_review.details ELSE '{}' END,'$.descriptor') GLOB 'https://doi.org/10.1038/s41597-*'
 ) THEN 'dot_reviewed' ELSE 'unverified' END `;
const identified=(row:Row):Row=>row.dataset_origin==='automator'
 ?{...row,automator_project_code:automatorProjectCode(row.id)}:row;
const dashboardEnrichment=`, enriched AS (
 SELECT ${datasetSizeFields},page.id,page.name,page.subject_area,p.stage,p.feasibility,COALESCE(linked_study.student_name,p.assigned_to) AS assigned_to,
 COALESCE(p.error,r.error) AS error,p.archived_at,p.current_run_id,p.dataset_key,p.quality_override,
 r.job_kind AS current_run_kind,r.status AS current_run_status,r.input_spec,r.config,${measuredAccuracy} AS accuracy,
 page.dashboard_state,page.source,reg.code AS project_code,linked_study.id AS library_study_id,linked_study.report_url,linked_study.title AS linked_study_title,${invalidResult} AS invalid_result,page.publication_review_status,p.pitch_status,
 ed.decision AS catalog_decision,ed.reason AS catalog_reason,ed.report_url AS catalog_report_url,ed.dataset_url AS catalog_dataset_url,ed.target_name AS catalog_target_name,ed.target_url AS catalog_target_url,page.staff_upload,page.staff_quality, ${datasetOrigin} AS dataset_origin,page.tie_anchor,page.tie_anchor_kind,page.tie_months,page.tie_expiry,page.tie_evidence,
 CASE WHEN linked_study.id IS NOT NULL THEN linked_study.suggested_to ELSE p.suggested_to END AS suggested_to,
 p.updated_at||':'||coalesce(linked_study.revision,'') AS placement_version,linked_study.revision AS study_revision,page.idea_proposer, CASE WHEN page.idea_proposer IS NOT NULL AND json_valid(wr.result_json) THEN json_extract(wr.result_json,'$.rationale') WHEN r.job_kind='mentor_tabular' AND json_valid(r.result) THEN json_extract(r.result,'$.reason') END AS idea_verdict_reason
 FROM page JOIN dataset_projects p ON page.source='automator' AND page.id=p.id LEFT JOIN feasibility_runs r ON r.id=p.current_run_id
 LEFT JOIN workshop_publication_reviews wr ON wr.project_id=p.id AND wr.run_id=p.current_run_id
 LEFT JOIN publication_catalog_decisions ed ON ed.project_id=p.id LEFT JOIN feasibility_project_ids reg ON reg.run_id=r.id
 LEFT JOIN completed_feasibilities linked_study ON linked_study.id=reg.study_id AND ${staffProductionVisible('linked_study')}
 UNION ALL
 SELECT NULL,NULL,page.id,page.name,page.subject_area,'completed',c.outcome,c.student_name,
 NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,
 page.dashboard_state,page.source,c.project_code,c.id,c.report_url,NULL,0,NULL,c.pitch_status,NULL,NULL,NULL,NULL,NULL,NULL,page.staff_upload,page.staff_quality,NULL,page.tie_anchor,page.tie_anchor_kind,page.tie_months,page.tie_expiry,page.tie_evidence,c.suggested_to,CAST(c.revision AS TEXT) AS placement_version,c.revision AS study_revision,NULL,NULL
 FROM page JOIN completed_feasibilities c ON page.source='staff' AND page.id=c.id
)`;
const emptyCounts=():DashboardCounts=>({unassigned_good:0,suggested_good:0,needs_publication_review:0,in_progress:0,unprocessed:0,failed:0,weak:0,poor:0,assigned_good:0,archived:0,total:0});
export class WorkspaceRepository {
 constructor(readonly env:Env){}
 get workshopReviewEnabled(){return this.env.ENVIRONMENT!=='production'||this.env.WORKSHOP_REVIEW_ENABLED==='true';}
 get dashboardInventory(){return dashboardInventory;}
 statement(sql:string,...args:unknown[]){return this.env.DB.prepare(sql).bind(...args);}
 async all(sql:string,...args:unknown[]):Promise<Row[]>{return (await this.statement(sql,...args).all<Row>()).results;}
 first(sql:string,...args:unknown[]){return this.statement(sql,...args).first<Row>();}
 run(sql:string,...args:unknown[]){return this.statement(sql,...args).run();}
 async lock(id:string,token:string){return !!(await this.run('INSERT INTO workspace_locks(id,token,expires_at) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET token=excluded.token,expires_at=excluded.expires_at WHERE workspace_locks.expires_at<?',id,token,Date.now()+60000,Date.now())).meta.changes;}
 unlock(id:string,token:string){return this.run('DELETE FROM workspace_locks WHERE id=? AND token=?',id,token);}
 async activity(entity:string,actor:string,action:string,details:unknown,status='completed',key?:string){await this.run('INSERT OR IGNORE INTO workspace_activity(entity_id,actor,action,status,details,created_at,event_key) VALUES(?,?,?,?,?,?,?)',entity,actor,action,status,JSON.stringify(details),timestamp(),key??null);}
 audit(id:string,actor:string,action:string,details:unknown,key:string=crypto.randomUUID()){return this.statement('INSERT OR IGNORE INTO project_audit(id,project_id,actor,action,details,created_at) VALUES(?,?,?,?,?,?)',key,id,actor,action,JSON.stringify(details),timestamp());}
 async settings(kind:string):Promise<Row[]>{return (await this.all('SELECT * FROM workspace_settings WHERE kind=? ORDER BY name,id',kind)).map(r=>({...parseJSON<Row>(r.config),id:r.id,name:r.name}));}
 async setting(id:string,kind:string):Promise<Row|null>{const r=await this.first('SELECT * FROM workspace_settings WHERE id=? AND kind=?',id,kind);return r?{...parseJSON<Row>(r.config),id:r.id,name:r.name}:null;}
 async saveSetting(id:string,kind:string,config:Row,actor:string){const existing=await this.first('SELECT kind FROM workspace_settings WHERE id=?',id);if(existing&&existing.kind!==kind)throw new AppError(409,'conflict','This identifier is already used by another setting');const now=timestamp();await this.env.DB.batch([this.statement('INSERT INTO workspace_settings(id,kind,name,config,created_at,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,config=excluded.config,updated_at=excluded.updated_at WHERE kind=excluded.kind',id,kind,config.name,JSON.stringify(config),now,now),this.statement('INSERT INTO workspace_activity(entity_id,actor,action,status,details,created_at) VALUES(?,?,?,\'completed\',?,?)',id,actor,kind+'_saved',JSON.stringify(config),now)]);return {id,...config};}
 async dataset(id:string){const row=await this.first(`SELECT p.*,${invalidResult} AS invalid_result,${datasetSizeFields},${measuredAccuracy} AS accuracy,r.status AS current_run_status,r.job_kind AS current_run_kind,CASE WHEN r.job_kind='mentor_tabular' AND r.status IN ('completed','failed') AND json_valid(r.result) THEN json_extract(r.result,'$.verdict') END AS mentor_measured_verdict,CASE WHEN r.job_kind='mentor_tabular' AND r.status IN ('completed','failed') AND json_valid(r.result) THEN json_extract(r.result,'$.reason') END AS mentor_measured_reason,(SELECT status FROM workshop_publication_reviews WHERE project_id=p.id AND run_id=r.id) AS publication_review_status,COALESCE(json_extract(r.input_spec,'$.qualityThreshold'),p.quality_threshold) AS measured_threshold,
 ed.decision AS catalog_decision,ed.reason AS catalog_reason,ed.report_url AS catalog_report_url,ed.dataset_url AS catalog_dataset_url,ed.target_name AS catalog_target_name,ed.target_url AS catalog_target_url, ${datasetOrigin} AS dataset_origin
 ,
 ${nativeAnchor} AS tie_anchor,CASE WHEN linked_study.submitted_at IS NOT NULL THEN 'submitted' WHEN lp.submission_date IS NOT NULL THEN 'staff_confirmed' ELSE nt.anchor_kind END AS tie_anchor_kind,
 ${tieMonths(nativeBasis)} AS tie_months,coalesce(lp.override_expiry,lp.effective_expiry,${tieExpiry(nativeAnchor,nativeBasis)}) AS tie_expiry,
 coalesce(lp.evidence,nt.evidence) AS tie_evidence
 FROM dataset_projects p LEFT JOIN feasibility_runs r ON r.id=p.current_run_id
 LEFT JOIN dataset_project_tie nt ON nt.project_id=p.id LEFT JOIN feasibility_project_ids treg ON treg.run_id=p.current_run_id
 LEFT JOIN completed_feasibilities linked_study ON linked_study.id=treg.study_id LEFT JOIN feasibility_publication lp ON lp.project_id=linked_study.id LEFT JOIN publication_catalog_decisions ed ON ed.project_id=p.id WHERE p.id=?`,id);return row?identified(row):null;}
 async dashboard():Promise<DashboardData>{
  const [groupResult,interestResult]=await this.env.DB.batch<Row>([
   this.statement(`${this.dashboardInventory} SELECT i.subject_area subject,i.dashboard_state state,CASE WHEN i.staff_upload THEN 'staff' WHEN p.id IS NOT NULL THEN ${datasetOrigin} END AS origin,COUNT(*) count FROM inventory i LEFT JOIN dataset_projects p ON i.source='automator' AND i.staff_upload=0 AND i.dashboard_state IN ('assigned_good','unassigned_good','suggested_good') AND p.id=i.id LEFT JOIN publication_catalog_decisions ed ON ed.project_id=p.id GROUP BY subject,state,origin`),
   this.statement(`SELECT DISTINCT ${category('outer_interest.name')} name FROM workspace_settings outer_interest WHERE kind='interest' AND LOWER(TRIM(outer_interest.name)) NOT IN (${dashboardExcludedSubjects})`)
  ]);const groups=groupResult.results,interests=interestResult.results;
  const rows=new Map<string,DashboardCounts>();for(const interest of interests)rows.set(interest.name,emptyCounts());
  const totals=emptyCounts(),goodBySource={staff:0,automator:0,dotReviewed:0,unverified:0};
  for(const group of groups){const state=dashboardStates.find(s=>s===group.state)!;const row=rows.get(group.subject)??emptyCounts();row[state]+=group.count;row.total+=group.count;rows.set(group.subject,row);totals[state]+=group.count;totals.total+=group.count;if(goodDashboardStates.some(good=>good===state))goodBySource[group.origin==='staff'?'staff':group.origin==='automator'?'automator':group.origin==='dot_reviewed'?'dotReviewed':'unverified']+=group.count;}
  return {rows:Array.from(rows,([subject,counts])=>({subject,...counts})).sort((a,b)=>a.subject.localeCompare(b.subject)),totals,goodBySource};
 }
 async dashboardDatasets(q:z.infer<typeof dashboardQuery>){
  const conditions:string[]=[],args:unknown[]=[];
  if(q.subject){conditions.push(`LOWER(TRIM(subject_area))=LOWER(TRIM(${category('?1')}))`);args.push(q.subject);}
  if(q.state){conditions.push('dashboard_state=?');args.push(q.state);}
  if(q.q){
   const auto=projectIdFromAutomatorCode(q.q);
   if(auto){conditions.push(`inventory.source='automator' AND inventory.id=? AND EXISTS (SELECT 1 FROM dataset_projects p LEFT JOIN publication_catalog_decisions ed ON ed.project_id=p.id WHERE p.id=inventory.id AND (${datasetOrigin})='automator')`);args.push(auto);}
   else{conditions.push("instr(lower(name||' '||subject_area||' '||coalesce(project_code,'')||' '||coalesce(staff_title,'')||' '||coalesce(idea_proposer,'')),lower(?))>0");args.push(q.q);}
  }
  const today=new Date().toISOString().slice(0,10);
  if(q.tieMonths!==undefined){conditions.push('tie_months=?');args.push(q.tieMonths);}
  if(q.tieStatus==='needs_review')conditions.push('tie_expiry IS NULL');
  if(q.tieStatus==='active'){conditions.push('tie_expiry>=?');args.push(today);}
  if(q.tieStatus==='expired'){conditions.push('tie_expiry<?');args.push(today);}
  if(q.expiryFrom){conditions.push('tie_expiry>=?');args.push(q.expiryFrom);}
  if(q.expiryTo){conditions.push('tie_expiry<=?');args.push(q.expiryTo);}
  if(q.expiringSoon){
   const end=new Date(Date.parse(today+'T00:00:00Z')+30*86400000).toISOString().slice(0,10);
   conditions.push("dashboard_state IN ('unassigned_good','assigned_good','suggested_good')",'tie_expiry BETWEEN ? AND ?');args.push(today,end);
  }
  const where=conditions.length?' WHERE '+conditions.join(' AND '):'';
  const order=' ORDER BY '+(q.expiringSoon?'tie_expiry,':'')+'name COLLATE NOCASE,source,id';
  const [countResult,pageResult]=await this.env.DB.batch<Row>([
   this.statement(this.dashboardInventory+' SELECT COUNT(*) total FROM inventory'+where,...args),
   this.statement(this.dashboardInventory+', page AS MATERIALIZED (SELECT * FROM inventory'+where+order+' LIMIT ? OFFSET ?)'+dashboardEnrichment+' SELECT * FROM enriched'+order,...args,q.pageSize,(q.page-1)*q.pageSize)
  ]);const count=countResult.results[0],datasets=pageResult.results;
  const progress=await this.progressForRuns(datasets.filter(p=>p.dashboard_state==='in_progress'&&p.current_run_id).map(p=>p.current_run_id));
  return {datasets:datasets.map(p=>({...identified(p),progress:progress.jobs.find((r:Row)=>r.id===p.current_run_id)??null})),total:count?.total??0,page:q.page,pageSize:q.pageSize};
 }
 async datasets(q:z.infer<typeof listQuery>){
 const conditions=['(p.dataset_key IS NOT NULL OR ed.decision IS NOT NULL)'],args:unknown[]=[];
 const from=' FROM dataset_projects p LEFT JOIN publication_catalog_decisions ed ON ed.project_id=p.id';
 if(q.archived!=='all')conditions.push(q.archived==='yes'?'p.archived_at IS NOT NULL':'p.archived_at IS NULL');
 const autoId=projectIdFromAutomatorCode(q.search);
 if(autoId){conditions.push(`p.id=? AND (${datasetOrigin})='automator'`);args.push(autoId);}
 else if(q.search){conditions.push('(p.name LIKE ? ESCAPE \'\\\' OR p.source_repository LIKE ? ESCAPE \'\\\')');const s='%'+q.search.replace(/[\\%_]/g,'\\$&')+'%';args.push(s,s);}
 if(q.subject){conditions.push('p.subject_area=?');args.push(q.subject);}
 const filters:Record<string,string>={ready:"(ed.decision='good' OR (ed.decision IS NULL AND p.idea_proposer IS NULL AND p.stage='completed' AND p.feasibility='good')) AND p.assigned_to IS NULL",needs:"ed.decision IS NULL AND p.stage='fetched' AND NOT EXISTS(SELECT 1 FROM feasibility_runs x WHERE x.project_id=p.id AND x.job_kind='analysis' AND x.status IN ('queued','running','completed','failed'))",running:"p.stage IN ('fetch_queued','fetching','analysis_queued','analyzing')",good:"ed.decision='good' OR (ed.decision IS NULL AND p.idea_proposer IS NULL AND p.feasibility='good')",weak:"ed.decision='weak' OR (ed.decision IS NULL AND p.idea_proposer IS NOT NULL AND p.stage='completed' AND EXISTS(SELECT 1 FROM workshop_publication_reviews w WHERE w.project_id=p.id AND w.run_id=p.current_run_id AND w.status IN ('needs_review','promising')))",poor:"ed.decision IS NULL AND p.feasibility='poor'",failed:"ed.decision='failed' OR (ed.decision IS NULL AND p.stage='failed')",unassigned:"p.stage='completed' AND p.assigned_to IS NULL"};
 if(q.filter)conditions.push('('+filters[q.filter]+')');const where=conditions.join(' AND ');
 const count=await this.first('SELECT COUNT(*) AS n'+from+' WHERE '+where,...args);
 const rows=await this.all(`SELECT p.*,${datasetSizeFields},u.display_name AS assigned_name,r.status AS run_status,r.job_kind,r.error AS run_error,${measuredAccuracy} AS accuracy,ed.decision AS catalog_decision,ed.reason AS catalog_reason,ed.report_url AS catalog_report_url,ed.dataset_url AS catalog_dataset_url,ed.target_name AS catalog_target_name,ed.target_url AS catalog_target_url,${datasetOrigin} AS dataset_origin${from} LEFT JOIN app_users u ON u.email=p.assigned_to LEFT JOIN feasibility_runs r ON r.id=p.current_run_id WHERE ${where} ORDER BY p.${q.sort} ${q.direction},p.id ${q.direction} LIMIT ? OFFSET ?`,...args,q.pageSize,(q.page-1)*q.pageSize);
 return {datasets:rows.map(identified),total:count?.n??0,page:q.page,pageSize:q.pageSize};
 }
 async detail(id:string,page=1){const p=await this.dataset(id);if(!p)return null;const [ideas,extensions,snapshots,runs,count]=await this.env.DB.batch<Row>([
 this.statement('SELECT * FROM dataset_project_ideas WHERE project_id=? AND run_id=?',id,p.current_run_id),
 this.statement('SELECT ideas FROM dataset_extension_ideas WHERE project_id=? AND run_id=? AND generator_version=?',id,p.current_run_id,extensionIdeasVersion),
 this.statement('SELECT * FROM dataset_snapshots WHERE project_id=? ORDER BY created_at DESC',id),
 this.statement('SELECT * FROM feasibility_runs WHERE project_id=? ORDER BY created_at DESC,id LIMIT 25 OFFSET ?',id,(page-1)*25),
 this.statement('SELECT COUNT(*) n FROM feasibility_runs WHERE project_id=?',id)
 ]);const x=extensions.results[0],idea=ideas.results[0];return {dataset:p,extensionIdeas:x?parseJSON(x.ideas):null,projectIdeas:idea?{...idea,ideas:parseJSON(idea.ideas,[])}:null,snapshots:snapshots.results,runs:runs.results,runCount:count.results[0]?.n??0};}
 async mentorTimeline(id:string,privateNotes:boolean){
  const runs=await this.all(`SELECT r.id,r.parent_run_id,r.status,r.job_kind,r.created_at,r.trainer_claimed_at,r.finished_at,substr(r.error,1,1000) AS error,
   json_extract(r.config,'$.mentorExperiments') AS experiments,
   json_extract(r.input_spec,'$.mentorScope.deferred') AS deferred,
   json_extract(r.input_spec,'$.mentorScope.required') AS required,
   json_extract(r.input_spec,'$.mentorStartedAt') AS recorded_start,
   (SELECT min(json_extract(e.payload,'$.timestamp')) FROM feasibility_events e WHERE e.run_id=r.id AND
    json_extract(e.payload,'$.event') IN ('sampling_started','fetch_started','dataset_inspected','features_extracted')) AS observed_start,
   json_extract(r.result,'$.mentorExperiment') AS image_results,
   json_extract(r.result,'$.holdoutMetrics.accuracy') AS holdout_accuracy,
   json_extract(r.result,'$.evidence.model.balancedAccuracy') AS table_accuracy,
   json_extract(r.result,'$.evidence.holdout.mae') AS forecast_mae,
   json_extract(r.result,'$.evidence.holdout.persistenceMAE') AS persistence_mae,
   json_extract(r.result,'$.evidence.holdout.driftMAE') AS drift_mae,
   json_extract(r.result,'$.evidence.holdout.autoregressiveMAE') AS ar_mae,
   json_extract(r.result,'$.evidence.testedVariant.model.balancedAccuracy') AS table_variant_accuracy,
   json_extract(r.result,'$.reason') AS result_reason,w.status AS review_status
   FROM feasibility_runs r LEFT JOIN workshop_publication_reviews w ON w.project_id=r.project_id AND w.run_id=r.id
   WHERE r.project_id=? ORDER BY r.created_at DESC,r.id DESC LIMIT 125`,id);
  const saved=await this.all('SELECT run_id,previous_run_id,created_at,comment FROM mentor_idea_revisions WHERE project_id=? ORDER BY created_at DESC,run_id DESC LIMIT 25',id);
  const revisions=saved.map(({comment,...revision})=>({...revision,deferred:mentorDeferred(String(comment??'')),...(privateNotes?{comment}:{})}));
  return {runs:runs.map(({image_results,...r})=>{
   const image=parseJSON<Row|null>(image_results,null);
   return {...r, image:image?{
    baseline:image.baseline,
    variants:Array.isArray(image.variants)?image.variants.map(({id,accuracy,timing,modelBytes,deltaAccuracyCI95,experimentDetail}:Row)=>({id,accuracy,timing,modelBytes,deltaAccuracyCI95,experimentDetail})):[],
    unmeasuredVariants:image.unmeasuredVariants,holdoutImages:image.holdoutImages,
   }:null};
  }),revisions};
 }
 async archive(id:string,actor:string,archived:boolean){const p=await this.dataset(id);if(!p)return false;if(!!p.archived_at===archived)return true;await this.env.DB.batch([this.statement('UPDATE dataset_projects SET archived_at=?,archived_by=?,updated_at=? WHERE id=?',archived?timestamp():null,archived?actor:null,timestamp(),id),this.audit(id,actor,archived?'archived':'restored',{})]);return true;}
 async setQualityOverride(p:Row,override:Row|null,actor:string,operationId:string){
 const now=timestamp(),guard="id=? AND current_run_id=? AND updated_at=? AND stage='completed' AND feasibility=? AND archived_at IS NULL AND dataset_key IS NOT NULL AND EXISTS(SELECT 1 FROM feasibility_runs reviewed WHERE reviewed.id=dataset_projects.current_run_id AND reviewed.status='completed' AND reviewed.job_kind='analysis') AND NOT EXISTS(SELECT 1 FROM feasibility_runs active WHERE active.project_id=dataset_projects.id AND active.status IN ('queued','running'))";
 const args=[p.id,p.current_run_id,p.updated_at,p.feasibility];
 const details={runId:p.current_run_id,accuracy:p.accuracy,threshold:p.measured_threshold,previousFeasibility:p.feasibility,feasibility:override?'good':'poor',override:override??parseJSON(p.quality_override)};
 const results=await this.env.DB.batch([
  this.statement(`INSERT OR IGNORE INTO project_audit(id,project_id,actor,action,details,created_at) SELECT ?,id,?,?,?,? FROM dataset_projects WHERE ${guard}`,operationId+'-quality',actor,override?'quality_overridden':'quality_override_removed',JSON.stringify(details),now,...args),
  this.statement(`UPDATE dataset_projects SET feasibility=?,quality_override=?,updated_at=? WHERE ${guard}`,override?'good':'poor',override?JSON.stringify(override):null,now,...args)
 ]);
 if(!results[1].meta.changes)throw new AppError(409,'conflict','Dataset changed. Refresh before marking it Good.');
 return {id:p.id,status:'completed',feasibility:override?'good':'poor',accuracy:p.accuracy,qualityOverride:override};
 }
 async dashboardPlacement(source:'staff'|'automator',id:string,input:z.infer<typeof dashboardPlacement>,actor:string){
  const filter=`${this.dashboardInventory} SELECT dashboard_state FROM inventory WHERE source=? AND id=?`;
  const visible=await this.first(filter,source,id);
  if(!visible)throw new AppError(404,'not_found','Project not found.');
  if(!goodDashboardStates.some(state=>state===visible.dashboard_state))
   throw new AppError(409,'conflict','Only Good projects can be suggested or assigned from the dashboard.');
  const native=source==='automator'?await this.dataset(id):null;
  const staff=source==='staff'
   ?await this.first('SELECT id,student_name,suggested_to,revision FROM completed_feasibilities WHERE id=?',id)
   :native?await this.first(`SELECT c.id,c.student_name,c.suggested_to,c.revision FROM feasibility_project_ids reg JOIN completed_feasibilities c ON c.id=reg.study_id WHERE reg.run_id=? AND ${staffProductionVisible('c')}`,native.current_run_id):null;
  const version=native?native.updated_at+':'+(staff?.revision??''):String(staff?.revision);
  const assigned=staff?.student_name??native?.assigned_to??null;
  const suggested=(staff?staff.suggested_to:native?.suggested_to)??null;
  const {state,student,expected}=input;
  const active=visible.dashboard_state==='assigned_good'?assigned:visible.dashboard_state==='suggested_good'?suggested:null;
  const conflict=()=>new AppError(409,'conflict','The project or its placement changed. Refresh before trying again.');
  if((!native&&!staff)||expected.state!==visible.dashboard_state||expected.version!==version||expected.student!==active)throw conflict();
  if(state+'_good'===visible.dashboard_state&&student===active)return;
  const assignee=state==='assigned'?student:null,nextSuggestion=state==='suggested'?student:null;
  let evidenceGuard='', evidenceArgs:unknown[]=[], evidenceSha256:string|undefined;
  if(!staff&&native&&assignee!==null&&assignee!==assigned&&this.env.ASSIGNMENT_EVIDENCE_REQUIRED==='true'){
   const row=await new AssignmentReadinessRepository(this.env).current(id);
   const evidence=row&&evidenceFor(row);
   if(!row||!evidence||assignmentStatus(row).state!=='ready'||!await verifyMetrics(this.env,evidence))
    throw new AppError(409,'conflict','Not ready to assign. Verified publication evidence is required for the current run.');
   evidenceGuard=` AND current_run_id=? AND dataset_key=? AND stage='completed' AND feasibility='good'
    AND EXISTS (SELECT 1 FROM dataset_projects p WHERE p.id=dataset_projects.id AND ${verifiedOrigin} AND NOT ${rejectedOrigin} AND ${currentExperiment}=?)`;
   evidenceArgs=[row.current_run_id,row.dataset_key,row.evidence_json];evidenceSha256=evidence.experiment.metricsSha256;
  }
  const now=timestamp(), auditId=crypto.randomUUID();
  const details=JSON.stringify({previousState:visible.dashboard_state,state,previousStudent:active,student,evidenceSha256});
  const guard=`EXISTS (${filter} AND dashboard_state=?)`,guardArgs=[source,id,visible.dashboard_state];
  const batch:D1PreparedStatement[]=[];
  if(staff){
   const linked=native?` AND EXISTS(SELECT 1 FROM dataset_projects p JOIN feasibility_project_ids link ON link.run_id=p.current_run_id WHERE p.id=? AND p.updated_at=? AND link.study_id=completed_feasibilities.id)`:'';
   batch.push(this.statement(`UPDATE completed_feasibilities SET student_name=?,suggested_to=?,assigned_by=?,assigned_at=?,updated_at=?,revision=revision+1
    WHERE id=? AND revision=? AND ${guard}${linked}`,assignee,nextSuggestion,assignee?actor:null,assignee?now:null,now,staff.id,staff.revision,...guardArgs,...(native?[id,native.updated_at]:[])));
   if(native)batch.push(this.statement('UPDATE dataset_projects SET assigned_to=NULL,suggested_to=NULL,updated_at=? WHERE id=? AND changes()>0',now,id));
  }else if(native){
   batch.push(this.statement(`UPDATE dataset_projects SET assigned_to=?,suggested_to=?,updated_at=?
    WHERE id=? AND updated_at=? AND assigned_to IS ? AND suggested_to IS ? AND ${guard}${evidenceGuard}
    AND NOT EXISTS(SELECT 1 FROM feasibility_project_ids link JOIN completed_feasibilities c ON c.id=link.study_id WHERE link.run_id=dataset_projects.current_run_id AND ${staffProductionVisible('c')})`,assignee,nextSuggestion,now,id,native.updated_at,native.assigned_to??null,native.suggested_to??null,...guardArgs,...evidenceArgs));
  }
  if(native)batch.push(this.statement("INSERT INTO project_audit(id,project_id,actor,action,details,created_at) SELECT ?,?,?,'assignment_changed',?,? WHERE changes()>0",auditId,id,actor,details,now));
  else batch.push(this.statement("INSERT INTO workspace_activity(entity_id,actor,action,status,details,created_at,event_key) SELECT ?,?,'student_placement_changed','completed',?,?,? WHERE changes()>0",id,actor,details,now,auditId));
  const result=await this.env.DB.batch(batch);
  if(!result[0].meta.changes)throw conflict();
 }
 async assign(id:string,actor:string,email:string|null){
  const p=await this.dataset(id);if(!p)return false;
  const staff=await this.first(`SELECT c.id,c.student_name,c.suggested_to,c.revision,${effectiveStaffQuality('c')} AS staff_quality
   FROM feasibility_project_ids link JOIN completed_feasibilities c ON c.id=link.study_id WHERE link.run_id=? AND ${staffProductionVisible('c')}`,p.current_run_id);
  if(staff){
   const assigned=staff.student_name??p.assigned_to;
   if(email===assigned)return true;
   if(email!==null&&staff.staff_quality!=='good')throw new AppError(409,'conflict','Only Good studies can be newly assigned.');
   const now=timestamp();
   const results=await this.env.DB.batch([
    this.statement(`UPDATE completed_feasibilities SET student_name=?,suggested_to=NULL,assigned_by=?,assigned_at=?,updated_at=?,revision=revision+1
     WHERE id=? AND revision=? AND EXISTS(SELECT 1 FROM dataset_projects p JOIN feasibility_project_ids link ON link.run_id=p.current_run_id
     WHERE p.id=? AND p.updated_at=? AND link.study_id=completed_feasibilities.id)`,email,email?actor:null,email?now:null,now,staff.id,staff.revision,id,p.updated_at),
    this.statement('UPDATE dataset_projects SET assigned_to=NULL,suggested_to=NULL,updated_at=? WHERE id=? AND changes()>0',now,id),
    this.statement("INSERT INTO project_audit(id,project_id,actor,action,details,created_at) SELECT ?,?,?,'assignment_changed',?,? WHERE changes()>0",crypto.randomUUID(),id,actor,JSON.stringify({studentName:email}),now),
   ]);
   if(!results[0].meta.changes)throw new AppError(409,'conflict','The study or assignment changed. Refresh before trying again.');
   return true;
  }
  if(email!==null&&p.idea_proposer&&p.catalog_decision!=='good')throw new AppError(409,'conflict','This mentor idea is not Good and cannot be assigned.');
  if(email!==null&&this.env.ASSIGNMENT_EVIDENCE_REQUIRED==='true'&&email!==p.assigned_to){
   const row=await new AssignmentReadinessRepository(this.env).current(id);
   const evidence=row&&evidenceFor(row);
   if(!row||!evidence||assignmentStatus(row).state!=='ready'||!await verifyMetrics(this.env,evidence))
    throw new AppError(409,'conflict','Not ready to assign. A technically Good result must also have verified publication evidence for its current run. See Publication case.');
   const now=timestamp(),guard=`id=? AND current_run_id=? AND dataset_key=? AND updated_at=? AND stage='completed' AND feasibility='good' AND archived_at IS NULL
    AND EXISTS(SELECT 1 FROM dataset_projects p WHERE p.id=dataset_projects.id AND ${verifiedOrigin} AND NOT ${rejectedOrigin} AND ${currentExperiment}=?)`;
   const args=[id,row.current_run_id,row.dataset_key,p.updated_at,row.evidence_json];
   const result=await this.env.DB.batch([
    this.statement(`INSERT OR IGNORE INTO project_audit(id,project_id,actor,action,details,created_at) SELECT ?,id,?,'assignment_changed',?,? FROM dataset_projects WHERE ${guard}`,crypto.randomUUID(),actor,JSON.stringify({studentName:email,evidenceSha256:evidence.experiment.metricsSha256}),now,...args),
    this.statement(`UPDATE dataset_projects SET assigned_to=?,suggested_to=NULL,updated_at=? WHERE ${guard}`,email,now,...args)
   ]);
   if(!result[1].meta.changes)throw new AppError(409,'conflict','This project or its evidence changed. Refresh before assigning.');
   return true;
  }
  if(email===p.assigned_to)return true;
  await this.env.DB.batch([this.statement('UPDATE dataset_projects SET assigned_to=?,suggested_to=NULL,updated_at=? WHERE id=?',email,timestamp(),id),this.audit(id,actor,'assignment_changed',{studentName:email})]);return true;
 }
 async interestInventory(){return this.all(`SELECT s.id,s.name,
 COUNT(CASE WHEN p.stage='completed' AND p.feasibility='good' AND p.assigned_to IS NULL AND p.dataset_key IS NOT NULL THEN 1 END) AS ready,
 COUNT(CASE WHEN p.stage IN ('fetch_queued','fetching','analysis_queued','analyzing') THEN 1 END) AS pending
 FROM workspace_settings s LEFT JOIN dataset_projects p ON (p.interest_id=s.id OR p.subject_area=s.name) AND p.archived_at IS NULL
 WHERE s.kind='interest' GROUP BY s.id,s.name ORDER BY s.name`);}
 async failures(page=1,history=false){
 const where="r.status='failed' AND p.id IS NOT NULL"+(history?'':" AND p.current_run_id=r.id AND p.archived_at IS NULL");
 const items=await this.all(`SELECT r.*,p.name AS dataset_name,p.subject_area,p.source_provider,p.current_run_id,p.archived_at FROM feasibility_runs r JOIN dataset_projects p ON p.id=r.project_id WHERE ${where} ORDER BY COALESCE(r.finished_at,r.updated_at) DESC,r.id LIMIT 25 OFFSET ?`,(page-1)*25);
 return {items:items.map(r=>({...r,reason:importFailureReason(r.error),retryAvailable:r.id===r.current_run_id&&!r.archived_at})),total:(await this.first(`SELECT COUNT(*) n FROM feasibility_runs r JOIN dataset_projects p ON p.id=r.project_id WHERE ${where}`))?.n??0,pageSize:25};
 }
 async failedImports(page=1){
 const where="r.status='failed' AND r.job_kind='fetch' AND p.id IS NOT NULL AND (lower(r.error) LIKE '%too many files%' OR lower(r.error) LIKE '%too many images%' OR lower(r.error) LIKE '%too many parquet shards%' OR lower(r.error) LIKE '%byte budget%' OR lower(r.error) LIKE '%file budget%' OR lower(r.error) LIKE '%extraction limit%' OR lower(r.error) LIKE '%extracted image%' OR lower(r.error) LIKE '%normalized dataset%' OR lower(r.error) LIKE '%listing exceeds%' OR lower(r.error) LIKE '%image limit%' OR lower(r.error) LIKE '%parquet expansion%' OR lower(r.error) LIKE '%row count%')";
 const rows=await this.all(`SELECT r.*,p.name AS dataset_name,p.subject_area,p.source_provider,p.current_run_id,p.stage,p.archived_at FROM feasibility_runs r JOIN dataset_projects p ON p.id=r.project_id WHERE ${where} ORDER BY r.created_at DESC,r.id LIMIT 25 OFFSET ?`,(page-1)*25);
 return {items:rows.map(r=>({...r,reason:importFailureReason(r.error),retryAvailable:r.current_run_id===r.id&&r.stage==='failed'&&!r.archived_at})),total:(await this.first(`SELECT COUNT(*) n FROM feasibility_runs r JOIN dataset_projects p ON p.id=r.project_id WHERE ${where}`))?.n??0,pageSize:25};
 }
 async pending(kind?:'fetch'|'analysis'){return this.first("SELECT id FROM feasibility_runs WHERE status='queued' AND execution_mode='pool' AND trainer_slot IS NULL"+(kind?" AND job_kind=?":"")+" ORDER BY created_at,id LIMIT 1",...(kind?[kind]:[]));}
 async pendingMentorCompute(){
 return this.first(`SELECT r.id FROM feasibility_runs r JOIN dataset_projects p ON p.current_run_id=r.id
 WHERE r.status='queued' AND r.execution_mode='dedicated' AND r.trainer_slot IS NULL AND r.job_kind IN ('fetch','analysis')
 AND p.idea_proposer IS NOT NULL AND p.archived_at IS NULL AND p.stage IN ('fetch_queued','analysis_queued')
 ORDER BY r.created_at,r.id LIMIT 1`);
 }
 async abandonedMentorClaims(){return this.all(`SELECT r.id FROM feasibility_runs r JOIN dataset_projects p ON p.current_run_id=r.id
 WHERE r.status='queued' AND r.execution_mode='dedicated' AND r.trainer_slot IS NOT NULL AND r.trainer_claimed_at<?
 AND p.idea_proposer IS NOT NULL AND p.archived_at IS NULL LIMIT 10`,new Date(Date.now()-10*60*1000).toISOString());}
 async abandonedClaims(){return this.all("SELECT id FROM feasibility_runs WHERE status='queued' AND trainer_slot IS NOT NULL AND trainer_claimed_at<?",new Date(Date.now()-10*60*1000).toISOString());}
 async dispatchFailed(id:string){await this.run('UPDATE feasibility_runs SET dispatch_attempts=dispatch_attempts+1 WHERE id=? AND status=\'queued\'',id);return this.first('SELECT * FROM feasibility_runs WHERE id=?',id);}
 async enqueue(p:Row,kind:'fetch'|'analysis',actor:string,id:string,controls:Controls={},parent:string|null=null,mode:'pool'|'dedicated'='pool',revision?:{comment:string;previousRunId:string;deferred?:string[];required?:string[]},initialMentorScope?:{deferred:string[];required:string[]}){
 const prior=await this.first('SELECT * FROM feasibility_runs WHERE id=?',id);if(prior)return prior;
 const time=timestamp(),config=runConfig.parse(controls.analysisConfig??parseJSON(p.analysis_config)),limits=controls.fetchLimits??parseJSON(p.fetch_limits);
 const input=kind==='fetch'?{source:parseJSON(p.source_spec),limits,qualityThreshold:controls.qualityThreshold??p.quality_threshold}:{datasetKey:p.dataset_key,limits,qualityThreshold:controls.qualityThreshold??p.quality_threshold};
 const revisionGuard=revision?" AND created_by=? AND current_run_id=? AND archived_at IS NULL AND mentor_accepted_run_id IS NULL AND NOT EXISTS(SELECT 1 FROM publication_catalog_decisions ed WHERE ed.project_id=dataset_projects.id)":"";
 const statements=[this.statement("UPDATE dataset_projects SET stage=?,feasibility='unknown',quality_override=NULL,current_run_id=?,error=NULL,updated_at=?"+(revision?",mentor_workflow=1":"")+" WHERE id=? AND updated_at=? AND stage NOT IN ('fetch_queued','fetching','analysis_queued','analyzing')"+revisionGuard,kind==='fetch'?'fetch_queued':'analysis_queued',id,time,p.id,p.updated_at,...(revision?[actor,revision.previousRunId]:[])),this.statement("INSERT OR IGNORE INTO feasibility_runs(id,owner,name,status,config,created_at,updated_at,project_id,job_kind,input_spec,auto_analyze,parent_run_id,execution_mode) SELECT ?,?,name,'queued',?,?,?,id,?,?,?,?,? FROM dataset_projects WHERE id=? AND current_run_id=?",id,actor,JSON.stringify(config),time,time,kind,JSON.stringify(revision||initialMentorScope?{...input,mentorScope:{deferred:revision?.deferred??initialMentorScope?.deferred??[],required:revision?.required??initialMentorScope?.required??[]}}:input),kind==='fetch'?1:0,parent,mode,p.id,id),this.statement('INSERT OR IGNORE INTO project_audit(id,project_id,actor,action,details,created_at) SELECT ?,?,?,?,?,? FROM dataset_projects WHERE id=? AND current_run_id=?',id+'-queued',p.id,actor,kind+'_queued',JSON.stringify({runId:id}),time,p.id,id)];
 if(revision)statements.push(this.statement("INSERT INTO mentor_idea_revisions(run_id,project_id,previous_run_id,comment,actor,created_at) SELECT ?,id,?,?,?,? FROM dataset_projects WHERE id=? AND current_run_id=?",
  id,revision.previousRunId,revision.comment,actor,time,p.id,id));
 const results=await this.env.DB.batch(statements);if(!results[0].meta.changes)throw new AppError(409,'conflict','The dataset changed or already has active work. Refresh and retry.');return this.first('SELECT * FROM feasibility_runs WHERE id=?',id);
 }
 async snapshot(p:Row,run:Row,obj:{size:number;uploaded?:Date;checksums?:{sha256?:ArrayBuffer}},provenance:unknown={}){
 const checksum=(provenance as {sha256?:string})?.sha256??(obj.checksums?.sha256?Array.from(new Uint8Array(obj.checksums.sha256)).map(n=>n.toString(16).padStart(2,'0')).join(''):null);
 await this.run('INSERT OR IGNORE INTO dataset_snapshots(id,project_id,run_id,dataset_key,created_at,bytes,checksum,provenance) VALUES(?,?,?,?,?,?,?,?)',run.id,p.id,run.id,p.dataset_key,p.fetched_at??obj.uploaded?.toISOString()??run.created_at,obj.size,checksum,JSON.stringify(provenance));
 }
 async followups(mentorOnly=false){return this.all(`SELECT r.* FROM feasibility_runs r JOIN dataset_projects p ON p.current_run_id=r.id AND p.stage='fetched' WHERE r.job_kind='fetch' AND r.status='completed' AND r.auto_analyze=1 AND NOT EXISTS(SELECT 1 FROM feasibility_runs child WHERE child.parent_run_id=r.id) ${mentorOnly?"AND p.idea_proposer IS NOT NULL AND p.archived_at IS NULL AND r.execution_mode='dedicated'":""} ORDER BY r.created_at LIMIT 20`);}
 async insertProject(id:string,actor:string,name:string,subject:string,source:Row,controls:Controls,interestId:string|null=null,key?:string,proposal?:{proposer:string;description:string}){
 const now=timestamp(),values=[id,name.slice(0,150),subject,source.provider,source.repository,JSON.stringify(source),JSON.stringify(fetchLimits.parse(controls.fetchLimits??{})),JSON.stringify(runConfig.parse(controls.analysisConfig??{})),controls.qualityThreshold??.8,actor,now,now,interestId,proposal?.proposer??null,proposal?.description??null];
 const statements=[this.statement('INSERT OR IGNORE INTO dataset_projects(id,name,subject_area,source_provider,source_repository,source_spec,fetch_limits,analysis_config,quality_threshold,created_by,created_at,updated_at,interest_id,idea_proposer,mentor_idea,mentor_workflow) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',...values,proposal?1:0),this.audit(id,actor,'created',{source},id+'-created')];
 if(key)statements.push(this.statement('INSERT INTO source_registry(source_key,project_id) VALUES(?,?)',key,id));await this.env.DB.batch(statements);return (await this.dataset(id))!;
 }
 registry(key:string){return this.first('SELECT * FROM source_registry WHERE source_key=?',key);}
 async seedRegistry(key:string,id:string){await this.run('INSERT OR IGNORE INTO source_registry(source_key,project_id) VALUES(?,?)',key,id);}
 async sourceProjects(){return this.all('SELECT id,source_spec FROM dataset_projects WHERE idea_proposer IS NULL ORDER BY created_at,id');}
 async activityPage(after:number,project?:string,status?:string){const clauses=['a.id<?'],args:unknown[]=[after||Number.MAX_SAFE_INTEGER];if(project){clauses.push('a.project_id=?');args.push(project);}if(status){clauses.push('a.status=?');args.push(status);}return this.all('SELECT a.*,p.name AS dataset_name FROM workspace_activity a LEFT JOIN dataset_projects p ON p.id=a.project_id WHERE '+clauses.join(' AND ')+' ORDER BY a.id DESC LIMIT 50',...args);}
 async pipeline(){
 const inventory=await this.first(`SELECT COUNT(*) AS total,
 COALESCE(SUM(feasibility='good' AND dataset_key IS NOT NULL),0) AS good,
 COALESCE(SUM(feasibility='good' AND stage='completed' AND assigned_to IS NULL AND dataset_key IS NOT NULL),0) AS usable,
 COALESCE(SUM(feasibility='poor'),0) AS poor FROM dataset_projects WHERE archived_at IS NULL`);
 const counts=await this.all("SELECT job_kind,status,execution_mode,COUNT(*) AS count FROM feasibility_runs WHERE status IN ('queued','running') GROUP BY job_kind,status,execution_mode");
 const jobs=await this.all(`SELECT r.id,r.project_id,r.name,r.status,r.job_kind,r.execution_mode,r.trainer_slot,r.trainer_claimed_at,r.created_at,r.finished_at,r.config,p.archived_at,
 (SELECT payload FROM feasibility_events e WHERE e.run_id=r.id ORDER BY sequence DESC LIMIT 1) AS latest_event,
 (SELECT json_object('event',json_extract(e.payload,'$.event'),'phase',json_extract(e.payload,'$.phase'),'epoch',json_extract(e.payload,'$.epoch'),'fold',json_extract(e.payload,'$.fold'),'stage',json_extract(e.payload,'$.stage'),'images',json_extract(e.payload,'$.images'),'index',json_extract(e.payload,'$.index'),'timestamp',json_extract(e.payload,'$.timestamp')) FROM feasibility_events e WHERE e.run_id=r.id AND json_extract(e.payload,'$.event') IN ('epoch','fold_metrics','features_extracted','model_selected','holdout_metrics','dataset_inspected','downsampled','file_downloaded','fetch_completed','source_preflight') ORDER BY sequence DESC LIMIT 1) AS last_completed_event,
 (SELECT COUNT(*) FROM feasibility_events e WHERE e.run_id=r.id AND json_extract(e.payload,'$.event')='fold_metrics') AS completedFolds,
 (SELECT COUNT(*) FROM feasibility_events e WHERE e.run_id=r.id AND json_extract(e.payload,'$.event')='sampling_decision' AND json_extract(e.payload,'$.expand')=1) AS expandedSample
 FROM feasibility_runs r LEFT JOIN dataset_projects p ON p.id=r.project_id WHERE r.status IN ('queued','running') ORDER BY CASE r.status WHEN 'running' THEN 0 ELSE 1 END,r.created_at,r.id LIMIT 25`);
 const progress=await this.progressDetails(jobs);
 const failures=await this.all("SELECT job_kind,error,COUNT(*) AS count FROM feasibility_runs WHERE status='failed' AND COALESCE(finished_at,updated_at)>=? GROUP BY job_kind,error ORDER BY count DESC LIMIT 10",new Date(Date.now()-86400000).toISOString());
 const recent=await this.first("SELECT COALESCE(SUM(job_kind='fetch' AND status='completed'),0) downloads,COALESCE(SUM(job_kind='analysis' AND status='completed'),0) analyses,COALESCE(SUM(status='failed'),0) failed FROM feasibility_runs WHERE status IN ('completed','failed') AND COALESCE(finished_at,updated_at)>=?",new Date(Date.now()-86400000).toISOString());
 const openFailures=(await this.first("SELECT COUNT(*) n FROM dataset_projects WHERE stage='failed' AND archived_at IS NULL"))?.n??0;
 return {inventory,counts,recent,openFailures,capacity:{analysis:trainingSlots.length,fetch:downloadSlots.length},...progress,failures};
 }
 async progressForRuns(ids:string[]){
 if(!ids.length)return {jobs:[],asOf:timestamp()};
 const jobs=await this.all(`SELECT r.id,r.project_id,r.name,r.status,r.job_kind,r.execution_mode,r.trainer_slot,r.trainer_claimed_at,r.created_at,r.finished_at,r.config,p.archived_at,
 (SELECT payload FROM feasibility_events e WHERE e.run_id=r.id ORDER BY sequence DESC LIMIT 1) AS latest_event,
 (SELECT json_object('event',json_extract(e.payload,'$.event'),'phase',json_extract(e.payload,'$.phase'),'epoch',json_extract(e.payload,'$.epoch'),'fold',json_extract(e.payload,'$.fold'),'stage',json_extract(e.payload,'$.stage'),'images',json_extract(e.payload,'$.images'),'index',json_extract(e.payload,'$.index'),'timestamp',json_extract(e.payload,'$.timestamp')) FROM feasibility_events e WHERE e.run_id=r.id AND json_extract(e.payload,'$.event') IN ('epoch','fold_metrics','features_extracted','model_selected','holdout_metrics','dataset_inspected','downsampled','file_downloaded','fetch_completed','source_preflight') ORDER BY sequence DESC LIMIT 1) AS last_completed_event,
 (SELECT COUNT(*) FROM feasibility_events e WHERE e.run_id=r.id AND json_extract(e.payload,'$.event')='fold_metrics') AS completedFolds,
 (SELECT COUNT(*) FROM feasibility_events e WHERE e.run_id=r.id AND json_extract(e.payload,'$.event')='sampling_decision' AND json_extract(e.payload,'$.expand')=1) AS expandedSample
 FROM feasibility_runs r LEFT JOIN dataset_projects p ON p.id=r.project_id WHERE r.id IN (${ids.map(()=>'?').join(',')})`,...ids);
 return this.progressDetails(jobs);
 }
 async progressDetails(jobs:Row[]){
 const timingIds=jobs.filter(r=>r.status==='running').map(r=>r.id);
 // Bound both the selected runs and events per kind; do not return metric payloads to the client.
 const timings=timingIds.length?await this.all(`SELECT run_id,json_object(
 'event',json_extract(payload,'$.event'),'timestamp',json_extract(payload,'$.timestamp'),
 'phase',json_extract(payload,'$.phase'),'stage',json_extract(payload,'$.stage'),
 'epoch',json_extract(payload,'$.epoch'),'learningRate',json_extract(payload,'$.learningRate'),
 'fold',json_extract(payload,'$.fold'),'workers',json_extract(payload,'$.workers'),'durationSeconds',json_extract(payload,'$.durationSeconds'),
 'images',json_extract(payload,'$.images'),'trainCount',json_extract(payload,'$.trainCount'),
 'holdoutCount',json_extract(payload,'$.holdoutCount'),'screeningTrainImages',json_extract(payload,'$.screeningTrainImages'),
 'deadline',json_extract(payload,'$.deadline'),'expand',json_extract(payload,'$.expand')) timing FROM (
 SELECT run_id,sequence,payload,ROW_NUMBER() OVER(PARTITION BY run_id,json_extract(payload,'$.event') ORDER BY sequence DESC) rank
 FROM feasibility_events WHERE run_id IN (${timingIds.map(()=>'?').join(',')})
 AND json_extract(payload,'$.event') IN ('epoch','fold_metrics','fold_parallelism','fold_started','downsampled','sampling_started','sampling_decision','features_extracted','model_selected','holdout_metrics','fetch_completed','time_budget_extended')
 ) WHERE rank<=64 ORDER BY run_id,sequence`,...timingIds):[];
 const asOf=timestamp(),byRun=new Map<string,any[]>();
 for(const row of timings){const list=byRun.get(row.run_id)??[],event=parseJSON<Row>(row.timing);if(event.expand!==null)event.expand=!!event.expand;list.push(event);byRun.set(row.run_id,list);}
 return {jobs:jobs.map(({config,latest_event,last_completed_event,...r})=>({...r,lastCompletedEvent:parseJSON(last_completed_event,null),timeExtension:(byRun.get(r.id)??[]).find(e=>e.event==='time_budget_extended')??null,eta:estimateRunEta({...r,status:r.status,job_kind:r.job_kind,config:parseJSON<Row>(config)},byRun.get(r.id)??[],Date.parse(asOf)),totalFolds:5*(parseJSON<Row>(config).trainingProtocol==='feature-screen-v1'?3:new Set(parseJSON<Row>(config).learningRates??[.001,.0001]).size)*(r.expandedSample?2:1),latestEvent:parseJSON(latest_event,null)})),asOf};
 }
 async overview(archived=false){return this.all('SELECT subject_area,stage,feasibility,source_provider,substr(fetched_at,1,10) AS fetched_date,COUNT(*) AS count FROM dataset_projects'+(archived?'':' WHERE archived_at IS NULL')+' GROUP BY subject_area,stage,feasibility,source_provider,substr(fetched_at,1,10) ORDER BY subject_area,fetched_date DESC');}
 async activitySummary(period:'day'|'month',from:string,to:string,subject:string){
 const conditions=["r.status IN ('completed','failed')"],args:unknown[]=[];
 if(from){conditions.push('substr(COALESCE(r.finished_at,r.updated_at),1,10)>=?');args.push(from);}
 if(to){conditions.push('substr(COALESCE(r.finished_at,r.updated_at),1,10)<=?');args.push(to);}
 if(subject){conditions.push('p.subject_area=?');args.push(subject);}
 return this.all(`SELECT substr(COALESCE(r.finished_at,r.updated_at),1,${period==='day'?10:7}) AS period,
 SUM(r.status='completed') AS completed,SUM(r.status='failed') AS failed,
 SUM(r.job_kind='fetch' AND r.status='completed') AS fetch_completed,SUM(r.job_kind='fetch' AND r.status='failed') AS fetch_failed,
 SUM(r.job_kind='analysis' AND r.status='completed') AS analysis_completed,SUM(r.job_kind='analysis' AND r.status='failed') AS analysis_failed
 FROM feasibility_runs r LEFT JOIN dataset_projects p ON p.id=r.project_id WHERE ${conditions.join(' AND ')} GROUP BY period ORDER BY period DESC`,...args);
 }
 async createBatch(id:string,actor:string,config:unknown,execution:string|null=null){const now=timestamp();await this.run('INSERT OR IGNORE INTO fetch_batches(id,actor,config,created_at,updated_at,rule_execution_id) VALUES(?,?,?,?,?,?)',id,actor,JSON.stringify(config),now,now,execution);return this.batch(id);}
 batch(id:string){return this.first('SELECT * FROM fetch_batches WHERE id=?',id);}
 batches(){return this.all('SELECT b.*, (SELECT COUNT(*) FROM batch_items i WHERE i.batch_id=b.id AND i.status=\'completed\') AS successes,(SELECT COUNT(*) FROM batch_items i WHERE i.batch_id=b.id) AS attempts FROM fetch_batches b ORDER BY created_at DESC LIMIT 50');}
 runningBatches(){return this.all("SELECT * FROM fetch_batches WHERE status='running' ORDER BY updated_at,id");}
 async batchItems(id:string){return this.all('SELECT i.*,p.name,r.error FROM batch_items i JOIN dataset_projects p ON p.id=i.project_id JOIN feasibility_runs r ON r.id=i.run_id WHERE batch_id=? ORDER BY i.created_at',id);}
 async syncItems(){await this.run("UPDATE batch_items SET status=(SELECT status FROM feasibility_runs WHERE id=batch_items.run_id) WHERE status NOT IN ('completed','failed')");}
 async importCandidate(batch:Row,id:string,runId:string,name:string,interest:Row,source:Row,controls:Controls,key:string){
 const now=timestamp(),limits=fetchLimits.parse(controls.fetchLimits??{}),config=runConfig.parse(controls.analysisConfig??{});
 await this.env.DB.batch([
 this.statement("INSERT INTO dataset_projects(id,name,subject_area,source_provider,source_repository,source_spec,fetch_limits,analysis_config,quality_threshold,created_by,created_at,updated_at,interest_id,stage,current_run_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'fetch_queued',?)",id,name.slice(0,150),interest.name,source.provider,source.repository,JSON.stringify(source),JSON.stringify(limits),JSON.stringify(config),controls.qualityThreshold??.8,batch.actor,now,now,interest.id,runId),
 this.statement('INSERT INTO source_registry(source_key,project_id) VALUES(?,?)',key,id),
 this.statement("INSERT INTO feasibility_runs(id,owner,name,status,config,created_at,updated_at,project_id,job_kind,input_spec,auto_analyze) VALUES(?,?,?,'queued',?,?,?,?,'fetch',?,1)",runId,batch.actor,name.slice(0,150),JSON.stringify(config),now,now,id,JSON.stringify({source,limits,qualityThreshold:controls.qualityThreshold??.8})),
 this.statement('INSERT INTO batch_items(id,batch_id,project_id,run_id,created_at) VALUES(?,?,?,?,?)',runId,batch.id,id,runId,now),
 this.audit(id,batch.actor,'fetch_queued',{runId,batchId:batch.id},runId+'-queued')]);
 }
 async addItem(batch:string,p:string,run:string){await this.run('INSERT OR IGNORE INTO batch_items(id,batch_id,project_id,run_id,created_at) VALUES(?,?,?,?,?)',run,batch,p,run,timestamp());}
 async advanceBatch(id:string,cursor:number,searches:number){await this.run('UPDATE fetch_batches SET cursor=?,searches=?,updated_at=? WHERE id=?',cursor,searches,timestamp(),id);}
 async finishBatch(id:string,reason:string){await this.run("UPDATE fetch_batches SET status='completed',reason=?,updated_at=? WHERE id=?",reason,timestamp(),id);await this.activity(id,'system','batch_finished',{reason});}
 cursor(id:string){return this.first('SELECT * FROM discovery_cursors WHERE id=?',id);}
 saveCursor(id:string,cursor:string|null,exhausted:boolean,candidates:unknown[]){return this.run('INSERT INTO discovery_cursors(id,cursor,exhausted,candidates,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET cursor=excluded.cursor,exhausted=excluded.exhausted,candidates=excluded.candidates,updated_at=excluded.updated_at',id,cursor,exhausted?1:0,JSON.stringify(candidates),timestamp());}
 async missingSnapshots(){return this.all('SELECT p.* FROM dataset_projects p WHERE dataset_key IS NOT NULL AND NOT EXISTS(SELECT 1 FROM dataset_snapshots s WHERE s.dataset_key=p.dataset_key) LIMIT 10');}
 async unlinked(){return this.all("SELECT * FROM feasibility_runs WHERE project_id IS NULL AND status!='receiving' AND NOT EXISTS(SELECT 1 FROM workspace_activity a WHERE a.event_key='incomplete-'||feasibility_runs.id) ORDER BY created_at LIMIT 10");}
 async linkUpload(run:Row,p:Row,obj:{uploaded:Date;size:number}){const stage=run.status==='completed'?'completed':run.status==='running'?'analyzing':run.status==='queued'?'analysis_queued':run.status==='failed'?'failed':'fetched';let result=parseJSON<Row>(run.result),quality='unknown';if(stage==='completed'&&typeof result.holdoutMetrics?.accuracy==='number')quality=result.holdoutMetrics.accuracy>=p.quality_threshold?'good':'poor';await this.env.DB.batch([this.statement('UPDATE feasibility_runs SET project_id=? WHERE id=? AND project_id IS NULL',p.id,run.id),this.statement('UPDATE dataset_projects SET dataset_key=?,fetched_at=?,stage=?,feasibility=?,analyzed_at=?,current_run_id=?,error=? WHERE id=?',`runs/${run.id}/dataset.zip`,obj.uploaded.toISOString(),stage,quality,stage==='completed'?run.updated_at:null,run.id,run.error,p.id),this.audit(p.id,'system','upload_shared',{runId:run.id},run.id+'-shared')]);}
 async queueUpload(run:Row,p:Row){const now=timestamp();await this.env.DB.batch([this.statement("UPDATE feasibility_runs SET status='queued',updated_at=? WHERE id=? AND status='uploading'",now,run.id),this.statement("UPDATE dataset_projects SET stage='analysis_queued',updated_at=? WHERE id=? AND current_run_id=? AND EXISTS(SELECT 1 FROM feasibility_runs WHERE id=? AND status='queued')",now,p.id,run.id,run.id),this.audit(p.id,run.owner,'analysis_queued',{runId:run.id},run.id+'-queued')]);}
 async ruleExecution(rule:string,date:string){return this.first('SELECT * FROM automation_executions WHERE rule_id=? AND local_date=?',rule,date);}
 executions(){return this.all('SELECT * FROM automation_executions ORDER BY created_at DESC LIMIT 50');}
 execution(id:string){return this.first('SELECT * FROM automation_executions WHERE id=?',id);}
 async saveExecution(id:string,rule:string,date:string,actor:string,plan:unknown){await this.run("INSERT INTO automation_executions(id,rule_id,local_date,actor,plan,status,created_at) VALUES(?,?,?,?,?,'pending',?)",id,rule,date,actor,JSON.stringify(plan),timestamp());}
 pendingExecutions(){return this.all("SELECT * FROM automation_executions WHERE status='pending' ORDER BY created_at LIMIT 10");}
 completeExecution(id:string){return this.run("UPDATE automation_executions SET status='dispatched' WHERE id=?",id);}
 async usable(interestId:string,subject:string){
 const r=await this.first(this.dashboardInventory+` SELECT COUNT(*) AS n FROM inventory WHERE dashboard_state='unassigned_good' AND (?=0 OR source='staff' OR publication_review_status='promising') AND (LOWER(TRIM(subject_area))=LOWER(TRIM(?)) OR (source='automator' AND EXISTS (SELECT 1 FROM dataset_projects p WHERE p.id=inventory.id AND p.interest_id=?)))`,Number(this.workshopReviewEnabled),subject,interestId);
 return r?.n??0;
 }
 async pendingPublicationCount(subject:string){
 if(!this.workshopReviewEnabled)return 0;
 const r=await this.first(this.dashboardInventory+` SELECT COUNT(*) AS n FROM inventory WHERE LOWER(TRIM(subject_area))=LOWER(TRIM(?)) AND dashboard_state='unassigned_good' AND source='automator' AND (publication_review_status IS NULL OR publication_review_status IN ('queued','running'))`,subject);
 return r?.n??0;
 }
 async backlog(subject:string){const datasets=await this.all("SELECT p.* FROM dataset_projects p WHERE subject_area=? AND archived_at IS NULL AND (stage IN ('fetch_queued','fetching') OR (dataset_key IS NOT NULL AND stage IN ('fetched','analysis_queued','analyzing') AND NOT EXISTS(SELECT 1 FROM feasibility_runs r WHERE r.project_id=p.id AND r.job_kind='analysis' AND r.status IN ('completed','failed')))) ORDER BY fetched_at,created_at,id",subject);
 const reserved=new Set((await this.all("SELECT item.value AS id FROM automation_executions e,json_each(e.plan,'$.analysisIds') item WHERE e.status='pending'")).map(row=>row.id));
 const available=datasets.filter(p=>p.stage==='fetched'&&!reserved.has(p.id));return {count:datasets.length,available};}
 async reservations(interestId:string){const batches=await this.runningBatches();let count=0;for(const b of batches){const c=parseJSON<Row>(b.config);if(c.interestIds?.includes(interestId)){const items=await this.batchItems(b.id);count+=Math.max(0,c.maxDatasets-items.filter(i=>i.status!=='failed').length);}}
 // A saved daily decision reserves work even if dispatch stopped before batch creation.
 const pending=await this.first("SELECT COALESCE(SUM(json_extract(e.plan,'$.downloads')),0) AS n FROM automation_executions e WHERE e.status='pending' AND json_extract(e.plan,'$.rule.interestId')=? AND NOT EXISTS(SELECT 1 FROM fetch_batches b WHERE b.id='batch-'||e.id)",interestId);
 return count+(pending?.n??0);}
 async request(id:string){return this.first('SELECT * FROM api_requests WHERE id=?',id);}
 saveRequest(id:string,fingerprint:string,result:unknown){return this.run('INSERT INTO api_requests(id,fingerprint,result,created_at) VALUES(?,?,?,?)',id,fingerprint,JSON.stringify(result),timestamp());}
}
