import {daysAfter} from '../../shared/study-publication';
export type ProjectTIEFields={tie_anchor?:string|null;tie_anchor_kind?:string|null;tie_months?:number|null;tie_expiry?:string|null;tie_evidence?:string|null};
export function projectTIEStatus(expiry:string|null|undefined,today=new Date().toISOString().slice(0,10)){
 return !expiry?'Needs review':expiry<today?'Expired':expiry<=daysAfter(today,30)?'Expiring soon':'Active';
}
export function TIESummary({project}:{project:ProjectTIEFields}){
 const status=projectTIEStatus(project.tie_expiry);
 return <><strong>{status}</strong>{project.tie_months&&<small>{project.tie_months} months</small>}{project.tie_expiry&&<small>Expires {project.tie_expiry}</small>}{project.tie_anchor_kind==='legacy_policy'&&<small>Legacy start {project.tie_anchor} (not a submission)</small>}</>;
}
