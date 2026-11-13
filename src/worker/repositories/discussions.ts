import {WorkspaceRepository,timestamp} from './workspace';
import type {Env} from '../types';
export class DiscussionRepository extends WorkspaceRepository {
 constructor(env:Env){super(env);}
 async list(project:string,before=Number.MAX_SAFE_INTEGER){
  const rows=await this.all('SELECT * FROM dataset_discussion_turns WHERE project_id=? AND id<? ORDER BY id DESC LIMIT 21',project,before);
  return {turns:rows.slice(0,20).reverse(),hasMore:rows.length>20};
 }
 prior(project:string,actor:string,key:string){return this.first('SELECT * FROM dataset_discussion_turns WHERE project_id=? AND actor=? AND request_key=?',project,actor,key);}
 async save(project:string,actor:string,key:string,question:string,answer:string,model:string,run:string|null){
  await this.env.DB.batch([
   this.statement('INSERT INTO dataset_discussion_turns(project_id,actor,request_key,question,answer,model,context_run_id,created_at) VALUES(?,?,?,?,?,?,?,?)',project,actor,key,question,answer,model,run,timestamp()),
   this.audit(project,actor,'discussion_added',{model,runId:run})
  ]);
  return this.prior(project,actor,key);
 }
}
