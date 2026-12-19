import {decodePlan} from './feasibility-library';
import {assessment,expiryDate,type Publication,type TIEAudit,type ModelReview} from '../../shared/study-publication';
type Row={revision:number;submitted_at:string|null;planning_json:string|null;title:string;summary:string;domain:string;report_text:string|null;submission_date:string|null;legacy_anchor_date:string|null;tie_basis:Publication['basis'];calculated_expiry:string|null;effective_expiry:string|null;override_expiry:string|null;override_reason:string|null;evidence:string|null;model_json:string|null;staff_json:string|null};
export async function publicationRow(db:D1Database,id:string){
 return db.prepare('SELECT c.revision,c.submitted_at,c.planning_json,c.title,c.summary,c.domain,r.content AS report_text,legacy.anchor_date AS legacy_anchor_date,p.* FROM completed_feasibilities c LEFT JOIN feasibility_publication p ON p.project_id=c.id LEFT JOIN feasibility_uploaded_reports r ON r.project_id=c.id LEFT JOIN staff_project_legacy_tie legacy ON legacy.project_id=c.id WHERE c.id=?').bind(id).first<Row>();
}
export const stableSubmission=(r:Row)=>r.submitted_at?.slice(0,10)??r.submission_date??null;
export async function publicView(db:D1Database,id:string,r:Row):Promise<Publication>{
 const plan=decodePlan(r.planning_json),calc=r.calculated_expiry??expiryDate(stableSubmission(r)??r.legacy_anchor_date,r.tie_basis);
 const {results}=await db.prepare('SELECT actor,created_at,old_override,new_override,calculated_expiry,reason FROM feasibility_tie_audit WHERE project_id=? ORDER BY id DESC LIMIT 50').bind(id).all<TIEAudit>();
 return {revision:r.revision,submittedAt:r.submitted_at,submissionDate:stableSubmission(r),legacyAnchorDate:stableSubmission(r)?null:r.legacy_anchor_date,basis:r.tie_basis,evidence:r.evidence??'',calculatedExpiry:calc,effectiveExpiry:r.override_expiry??r.effective_expiry??calc,overrideExpiry:r.override_expiry,overrideReason:r.override_reason??'',model:r.model_json?JSON.parse(r.model_json):null,staff:r.staff_json?assessment.parse(JSON.parse(r.staff_json)):null,history:results,venues:plan?.conferences??[],estimatedFinish:plan?.estimatedFinish??null};
}
export async function savePublication(db:D1Database,id:string,input:{revision:number;day:string|null;anchorDay?:string|null;basis:Publication['basis'];evidence:string;override:string|null;reason:string;model:ModelReview|null;staff:Publication['staff'];audit:TIEAudit|null},now:string){
 const calc=expiryDate(input.day??input.anchorDay??null,input.basis),effective=input.override??calc;
 const args=[id,input.day,input.basis,calc,effective,input.override,input.reason,input.evidence,input.model?JSON.stringify(input.model):null,input.staff?JSON.stringify(input.staff):null,input.model?.venue?.name??null,input.staff?.venue?.name??null];
 const statements=[
  db.prepare('UPDATE completed_feasibilities SET updated_at=?,revision=revision+1 WHERE id=? AND revision=?').bind(now,id,input.revision),
  db.prepare('INSERT INTO feasibility_publication(project_id,submission_date,tie_basis,calculated_expiry,effective_expiry,override_expiry,override_reason,evidence,model_json,staff_json,model_venue,staff_venue) SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE changes()>0 ON CONFLICT(project_id) DO UPDATE SET submission_date=excluded.submission_date,tie_basis=excluded.tie_basis,calculated_expiry=excluded.calculated_expiry,effective_expiry=excluded.effective_expiry,override_expiry=excluded.override_expiry,override_reason=excluded.override_reason,evidence=excluded.evidence,model_json=excluded.model_json,staff_json=excluded.staff_json,model_venue=excluded.model_venue,staff_venue=excluded.staff_venue').bind(...args)
 ];
 const a=input.audit;
 if(a)statements.push(db.prepare('INSERT INTO feasibility_tie_audit(project_id,actor,created_at,old_override,new_override,calculated_expiry,reason) SELECT ?,?,?,?,?,?,? WHERE changes()>0').bind(id,a.actor,a.created_at,a.old_override,a.new_override,a.calculated_expiry,a.reason));
 const [result]=await db.batch(statements);
 return Boolean(result.meta.changes);
}
