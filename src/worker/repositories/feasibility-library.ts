import {effectiveStaffQuality} from './staff-quality';
import type {StaffQuality} from '../../shared/feasibility-library';
import {tieExpiry,tieMonths} from './tie-calendar';
import {daysAfter} from '../../shared/study-publication';
import {feasibilityPlan,type FeasibilityPlan,type FeasibilityOutcome} from '../../shared/feasibility-library';

export async function changeWithComment(db:D1Database,statement:D1PreparedStatement,id:string,now:string,note?:{body:string;author:string}){
 if(!note?.body)return statement.run();
 const [result]=await db.batch([statement,db.prepare('INSERT INTO feasibility_study_comments (id,project_id,author,body,created_at) SELECT ?,?,?,?,? WHERE changes()>0')
 .bind(crypto.randomUUID(),id,note.author.toLowerCase(),note.body,now)]);
 return result;
}
export async function updateOutcome(db:D1Database,id:string,outcome:FeasibilityOutcome|undefined,staffQuality:StaffQuality|undefined,revision:number,now:string,note?:{body:string;author:string}){
 const statement=db.prepare('UPDATE completed_feasibilities SET outcome=COALESCE(?,outcome),staff_quality=?,updated_at=?,revision=revision+1 WHERE id=? AND revision=?')
  .bind(outcome??null,staffQuality??null,now,id,revision);
 const result=await changeWithComment(db,statement,id,now,note);
 if(result.meta.changes)return 'saved';
 return await db.prepare('SELECT id FROM completed_feasibilities WHERE id=?').bind(id).first()?'stale':'missing';
}

export function decodePlan(value:string|null):FeasibilityPlan|null{
 if(!value)return null;
 try{const parsed=feasibilityPlan.safeParse(JSON.parse(value));return parsed.success?parsed.data:null;}catch{return null;}
}
export async function updatePlan(db:D1Database,id:string,plan:FeasibilityPlan,revision:number,now:string,note?:{body:string;author:string}){
 const statement=db.prepare("UPDATE completed_feasibilities SET planning_json=?,updated_at=?,revision=revision+1 WHERE id=? AND revision=? AND "+effectiveStaffQuality('completed_feasibilities')+"='good'")
  .bind(JSON.stringify(plan),now,id,revision);
 const result=await changeWithComment(db,statement,id,now,note);
 if(result.meta.changes)return 'saved';
 const row=await db.prepare('SELECT '+effectiveStaffQuality('completed_feasibilities')+' AS rating FROM completed_feasibilities WHERE id=?').bind(id).first<{rating:string}>();
 return !row?'missing':row.rating!=='good'?'not_successful':'stale';
}

type StudyFilters=import('zod').output<typeof import('../../shared/feasibility-library').completedFeasibilityFilter>;
type CompletedFeasibility=import('../../shared/feasibility-library').CompletedFeasibility;
type OutcomeTotals=import('../../shared/feasibility-library').OutcomeTotals;
const columns='id,project_code,title,modality,domain,report_url,dataset_url,summary,created_at,updated_at,student_name,outcome,revision,performed_by,tie_months,keywords,resource_links,modalities_json,complexity,submitted_at,pitch_status,'+effectiveStaffQuality('completed_feasibilities')+' AS staff_quality';
const seedAnchor="coalesce(nullif(substr(completed_feasibilities.submitted_at,1,10),''),p.submission_date,legacy.anchor_date)";
const tiedExpiry= "coalesce(p.override_expiry,p.effective_expiry,"+tieExpiry(seedAnchor,'p.tie_basis')+")";
const libraryTIEExpiry="(SELECT "+tiedExpiry+" FROM feasibility_publication p LEFT JOIN staff_project_legacy_tie legacy ON legacy.project_id=p.project_id WHERE p.project_id=completed_feasibilities.id)";
const libraryTIEMonths="coalesce((SELECT "+tieMonths('pub.tie_basis')+" FROM feasibility_publication pub WHERE pub.project_id=completed_feasibilities.id),tie_months)";
export async function listCompletedStudies(db:D1Database,actor:string,f:StudyFilters,pageSize:number){
 if(f.projectCode){
  // Deep links are handoffs to one exact study, not full-library filtered searches.
  const row=await db.prepare('SELECT '+columns+','+libraryTIEExpiry+' AS effective_expiry,p.model_venue,p.staff_venue,'+
    '(SELECT count(*) FROM feasibility_email_outbox e WHERE e.project_id=completed_feasibilities.id AND completed_feasibilities.owner=?) AS email_total,'+
    "(SELECT count(*) FROM feasibility_email_outbox e WHERE e.project_id=completed_feasibilities.id AND completed_feasibilities.owner=? AND e.state='accepted') AS email_accepted,"+
    "(SELECT count(*) FROM feasibility_email_outbox e WHERE e.project_id=completed_feasibilities.id AND completed_feasibilities.owner=? AND e.state IN ('failed','uncertain')) AS email_issue,"+
    '(SELECT count(*) FROM feasibility_study_comments cm WHERE cm.project_id=completed_feasibilities.id) AS comment_count FROM completed_feasibilities '+
    'LEFT JOIN (SELECT project_id,effective_expiry,model_venue,staff_venue FROM feasibility_publication) p ON p.project_id=completed_feasibilities.id WHERE project_code=?')
   .bind(actor,actor,actor,f.projectCode.toUpperCase()).first<CompletedFeasibility&{modalities_json:string|null}>();
  const totals:OutcomeTotals={successful:0,unsuccessful:0,not_assessed:0};
  if(!row)return {items:[],hasNext:false,totals};
  const {modalities_json,...record}=row;
  if(Object.hasOwn(totals,record.outcome))totals[record.outcome]=1;
  return {items:[{...record,modalities:modalities_json===null?[record.modality]:JSON.parse(modalities_json)}],hasNext:false,totals};
 }
 const args:(string|number)[]=[];
 const filters:string[]=[];
 for(const term of f.q.normalize('NFKC').split(/\s+/).filter(Boolean)){
  filters.push("instr(lower(project_code || ' ' || title || ' ' || domain || ' ' || summary || ' ' || keywords || ' ' || resource_links),lower(?))>0");
  args.push(term);
 }
 if(f.addedFrom){filters.push("substr(created_at,1,10)>=?");args.push(f.addedFrom);}
 if(f.addedTo){filters.push("substr(created_at,1,10)<=?");args.push(f.addedTo);}
 if(f.person){for(const token of f.person.normalize('NFKC').split(/\s+/)){filters.push("instr(lower(coalesce(performed_by,'') || ' ' || coalesce(owner,'')),lower(?))>0");args.push(token);}}
 if(f.tieMin!==undefined){filters.push(libraryTIEMonths+'>=?');args.push(f.tieMin);}
 if(f.tieMax!==undefined){filters.push(libraryTIEMonths+'<=?');args.push(f.tieMax);}
 const expiry=libraryTIEExpiry;
 const modelVenue='(SELECT p.model_venue FROM feasibility_publication p WHERE p.project_id=completed_feasibilities.id)';
 const staffVenue='(SELECT p.staff_venue FROM feasibility_publication p WHERE p.project_id=completed_feasibilities.id)';
 if(f.targetVenue){filters.push("(instr(lower(coalesce("+modelVenue+",'')),lower(?))>0 OR instr(lower(coalesce("+staffVenue+",'')),lower(?))>0)");args.push(f.targetVenue,f.targetVenue);}
 if(f.expiringSoon){const today=new Date().toISOString().slice(0,10);filters.push(expiry+' BETWEEN ? AND ?');args.push(today,daysAfter(today,30));}
 if(f.expiryFrom){filters.push(expiry+'>=?');args.push(f.expiryFrom);}
 if(f.expiryTo){filters.push(expiry+'<=?');args.push(f.expiryTo);}
 if(f.conferenceFrom||f.conferenceTo){
  let clause="EXISTS (SELECT 1 FROM json_each(planning_json,'$.conferences') conf WHERE json_extract(conf.value,'$.deadline') IS NOT NULL";
  if(f.conferenceFrom){clause+=" AND json_extract(conf.value,'$.deadline')>=?";args.push(f.conferenceFrom);}
  if(f.conferenceTo){clause+=" AND json_extract(conf.value,'$.deadline')<=?";args.push(f.conferenceTo);}
  filters.push(clause+')');
 }
 if(f.modality){filters.push("(CASE WHEN modalities_json IS NULL THEN modality=? ELSE EXISTS (SELECT 1 FROM json_each(modalities_json) m WHERE m.value=? UNION ALL SELECT 1 WHERE ?='Multimodal' AND json_array_length(modalities_json)>1) END)");args.push(f.modality,f.modality,f.modality);}
 if(f.complexity){filters.push('complexity=?');args.push(f.complexity);}
 if(f.domain){filters.push('instr(lower(domain),lower(?))>0');args.push(f.domain);}
 if(f.status)filters.push(f.status==='assigned'?'student_name IS NOT NULL':"student_name IS NULL AND "+effectiveStaffQuality('completed_feasibilities')+"='good'");
 if(f.staffQuality){filters.push(effectiveStaffQuality('completed_feasibilities')+'=?');args.push(f.staffQuality);}
 if(f.outcome){filters.push('outcome=?');args.push(f.outcome);}
 const where=filters.length?' WHERE '+filters.join(' AND '):'';
 const count=(extra:string)=>"(SELECT count(*) FROM feasibility_email_outbox e WHERE e.project_id=completed_feasibilities.id AND completed_feasibilities.owner=?"+extra+")";
 const page=db.prepare('SELECT '+columns+','+expiry+' AS effective_expiry,'+modelVenue+' AS model_venue,'+staffVenue+' AS staff_venue,'+count('')+' AS email_total,'+count(" AND e.state='accepted'")+' AS email_accepted,'+count(" AND e.state IN ('failed','uncertain')")+' AS email_issue,(SELECT count(*) FROM feasibility_study_comments cm WHERE cm.project_id=completed_feasibilities.id) AS comment_count FROM completed_feasibilities'+where+' ORDER BY '+(f.expiringSoon?'effective_expiry ASC,':'')+'created_at DESC,id LIMIT ? OFFSET ?')
  .bind(actor,actor,actor,...args,pageSize+1,(f.page-1)*pageSize);
 const grouped=db.prepare('SELECT outcome,count(*) AS total FROM completed_feasibilities'+where+' GROUP BY outcome');
 const [result,counts]=await db.batch([page,args.length?grouped.bind(...args):grouped]);
 const totals:OutcomeTotals={successful:0,unsuccessful:0,not_assessed:0};
 for(const row of counts.results as {outcome:FeasibilityOutcome;total:number}[]){
  if(Object.hasOwn(totals,row.outcome))totals[row.outcome]=row.total;
 }
 const items=(result.results as (CompletedFeasibility & {modalities_json:string|null})[]).slice(0,pageSize)
  .map(({modalities_json,...row})=>({...row,modalities:modalities_json===null?[row.modality]:JSON.parse(modalities_json)}));
 return {items,hasNext:result.results.length>pageSize,totals};
}
