import type {FeasibilityOutcome} from '../../shared/feasibility-library';

export async function updateOutcome(db:D1Database,id:string,outcome:FeasibilityOutcome,revision:number,now:string){
 const result=await db.prepare('UPDATE completed_feasibilities SET outcome=?,updated_at=?,revision=revision+1 WHERE id=? AND revision=?')
  .bind(outcome,now,id,revision).run();
 if(result.meta.changes)return 'saved';
 return await db.prepare('SELECT id FROM completed_feasibilities WHERE id=?').bind(id).first()?'stale':'missing';
}
