import {feasibilityPlan,type FeasibilityPlan,type FeasibilityOutcome} from '../../shared/feasibility-library';

export async function updateOutcome(db:D1Database,id:string,outcome:FeasibilityOutcome,revision:number,now:string){
 const result=await db.prepare('UPDATE completed_feasibilities SET outcome=?,updated_at=?,revision=revision+1 WHERE id=? AND revision=?')
  .bind(outcome,now,id,revision).run();
 if(result.meta.changes)return 'saved';
 return await db.prepare('SELECT id FROM completed_feasibilities WHERE id=?').bind(id).first()?'stale':'missing';
}

export function decodePlan(value:string|null):FeasibilityPlan|null{
 if(!value)return null;
 try{const parsed=feasibilityPlan.safeParse(JSON.parse(value));return parsed.success?parsed.data:null;}catch{return null;}
}
export async function updatePlan(db:D1Database,id:string,plan:FeasibilityPlan,revision:number,now:string){
 const result=await db.prepare("UPDATE completed_feasibilities SET planning_json=?,updated_at=?,revision=revision+1 WHERE id=? AND revision=? AND outcome='successful'")
  .bind(JSON.stringify(plan),now,id,revision).run();
 if(result.meta.changes)return 'saved';
 const row=await db.prepare('SELECT outcome FROM completed_feasibilities WHERE id=?').bind(id).first<{outcome:string}>();
 return !row?'missing':row.outcome!=='successful'?'not_successful':'stale';
}
