import {targetedReviewAllowed,readBatchScope} from '../src/worker/routes/workshop-publication';

import {expect,it} from 'vitest';
import {DatabaseSync} from 'node:sqlite';
import {WorkshopPublicationRepository} from '../src/worker/repositories/workshop-publication';
import type {Env} from '../src/worker/types';
it('claims and audits only the explicitly selected current run',async()=>{
 const db=new DatabaseSync(':memory:');
 db.exec(`CREATE TABLE dataset_projects(id,current_run_id,stage,feasibility,archived_at,assigned_to,name,subject_area,idea_proposer);
 CREATE TABLE feasibility_runs(id,job_kind,status);
 CREATE TABLE workshop_publication_reviews(project_id,run_id,status,attempts,lease_token,lease_until,next_attempt,requested_by,updated_at,result_json,PRIMARY KEY(project_id,run_id));
 CREATE TABLE project_audit(id,project_id,actor,action,details,created_at);
 INSERT INTO dataset_projects VALUES ('a','r','completed','good',NULL,NULL,'Example','Education',NULL),('b','s','completed','good',NULL,NULL,'Example','Education',NULL),('c','t','completed','good',NULL,'assigned','Field crop','Agriculture',NULL),('d','u','completed','good',NULL,NULL,'Release smoke fake','Agriculture',NULL);
 INSERT INTO feasibility_runs VALUES('r','analysis','completed'),('s','analysis','completed'),('t','analysis','completed'),('u','analysis','completed');
 INSERT INTO workshop_publication_reviews(project_id,run_id,status,requested_by) VALUES('a','r','needs_review','seed'),('b','s','queued','seed');`);
 const env={DB:{prepare(sql:string){let params:string[]=[];return{bind(...args:string[]){params=args;return this;},all:async()=>({results:db.prepare(sql).all(...params)}),execute(){const q=db.prepare(sql);return q.columns().length?{results:q.all(...params)}:{results:[],meta:q.run(...params)};}};},
 batch:async(stmts:{execute():unknown}[])=>stmts.map(x=>x.execute())}} as unknown as Env;
 const r=new WorkshopPublicationRepository(env);
 expect(await r.claimCurrent('a','s','staff@example.com')).toBeNull();
 expect(await r.claimCurrent('a','r','staff@example.com')).toMatchObject({project_id:'a',run_id:'r',attempts:1});
 expect(await r.claimCurrent('a','r','staff@example.com')).toBeNull();
 expect(await r.claimCurrent('b','s','staff@example.com')).toBeNull();
 expect(db.prepare("SELECT status FROM workshop_publication_reviews WHERE project_id='b'").get()).toEqual({status:'queued'});
 expect(db.prepare('SELECT project_id,actor FROM project_audit').all()).toEqual([{project_id:'a',actor:'staff@example.com'}]);
 expect(await r.claimCurrent('c','t','staff@example.com',false,'batch-1')).toBeNull(); // occupied
 db.prepare("UPDATE workshop_publication_reviews SET status='needs_review' WHERE project_id='a'").run();
 expect(await r.claimCurrent('c','t','staff@example.com')).toBeNull(); // ordinary eligibility survives
 expect(await r.claimCurrent('d','u','staff@example.com',false,'batch-1')).toBeNull();
 expect(await r.claimCurrent('c','t','staff@example.com',false,'batch-1')).toMatchObject({project_id:'c',run_id:'t'});
 db.prepare("UPDATE workshop_publication_reviews SET status='needs_review' WHERE project_id='c'").run();
 expect(await r.claimCurrent('c','t','staff@example.com',false,'batch-1')).toBeNull();
 expect(await r.batchUsed('batch-1')).toEqual([{projectId:'c',runId:'t'}]);
 expect(await r.batchUsed('batch-2')).toEqual([]);
 expect(await r.batchDisplay([{projectId:'c',runId:'t'},{projectId:'d',runId:'u'},{projectId:'b',runId:'t'}])).toEqual([{projectId:'c',runId:'t',name:'Field crop',status:'needs_review'}]);
 expect(await r.claimCurrent('c','t','staff@example.com',false,'batch-2')).not.toBeNull();

});
it('temporary scope denies another project, run, email, service and dev identities',()=>{
 const scope=JSON.stringify({projectId:'a',runId:'r',email:'staff@example.com',expiresAt:new Date(Date.now()+60_000).toISOString()});
 const actor={email:'staff@example.com',subject:'verified-access',displayName:'Staff'} as const;
 expect(targetedReviewAllowed(scope,actor,'a','r')).toBe(true);
 expect(targetedReviewAllowed(scope,actor,'b','r')).toBe(false);
 expect(targetedReviewAllowed(scope,actor,'a','s')).toBe(false);
 expect(targetedReviewAllowed(scope,{...actor,email:'else@example.com'},'a','r')).toBe(false);
 expect(targetedReviewAllowed(scope,{...actor,kind:'service'},'a','r')).toBe(false);
 expect(targetedReviewAllowed(scope,{...actor,subject:'dev:staff'},'a','r')).toBe(false);
 expect(targetedReviewAllowed('{"email":"staff@example.com"}',actor,'a','r')).toBe(false);
 for(const offset of [-1000,3_660_000])expect(targetedReviewAllowed(JSON.stringify({...JSON.parse(scope),expiresAt:new Date(Date.now()+offset).toISOString()}),actor,'a','r')).toBe(false);
});
it('authorizes exact independently named cases, with no project/run cross product or role widening',async()=>{
 const identity={email:'staff@example.com',subject:'verified-access',displayName:'Staff'} as const;
 const expiresAt=new Date(Date.now()+60_000).toISOString();
 const cases=[{projectId:'a',runId:'r'},{projectId:'b',runId:'s'}];
 const scope={email:identity.email,expiresAt,cases,batchId:'review-dec17'};
 const check=(override?:object)=>readBatchScope([JSON.stringify({...scope,...override})],identity);
 expect(check()?.cases).toEqual(cases);
 expect(readBatchScope([JSON.stringify({...scope,cases:[cases[0]]}),JSON.stringify({...scope,cases:[cases[1]]})],identity)?.cases).toEqual(cases);
 expect(check({cases:[]})).toBeNull();
 expect(check({cases:[...cases,{projectId:'a',runId:'other'}]})).toBeNull();
 expect(check({cases:[...cases,{projectId:'*',runId:'r'}]})).toBeNull();
 expect(check({cases:Array.from({length:97},(_,i)=>({projectId:`p${i}`,runId:'r'}))})).toBeNull();
 expect(check({email:'other@example.com'})).toBeNull();
 expect(check({expiresAt:new Date(Date.now()-1_000).toISOString()})).toBeNull();
 expect(check({projectId:'a',runId:'r'})).toBeNull();
 const {Hono}=await import('hono');
 const {workshopPublication}=await import('../src/worker/routes/workshop-publication');
 const app=new Hono<import('../src/worker/types').AppBindings>();
 app.use('*',async(c,next)=>{c.set('identity',identity);await next();});
 app.route('/',workshopPublication);
 const getEnv={DB:{prepare:(sql:string)=>({bind:()=>({all:async()=>({results:sql.includes('json_each')?[{projectId:'a',runId:'r',name:'A',status:'needs_review'},{projectId:'b',runId:'s',name:'B',status:'old_result'}]:[{projectId:'a',runId:'r'}]})})})}} as unknown as Env;
 const env={ENVIRONMENT:'production',APP_URL:'https://feasibility.example',WORKSHOP_REVIEW_ENABLED:'true',
 WORKSHOP_REVIEW_BATCH_SCOPE_1:JSON.stringify(scope),WORKSHOP_AUTO_ENQUEUE:'false',WORKSHOP_EXPERIMENTS_ENABLED:'false',
 DB:{prepare(){throw new Error('unauthorized route must not reach DB');}}} as unknown as Env;
 const recovered=await app.request('/batch-scope',undefined,{...env,...getEnv});
 expect(recovered.status).toBe(200);
 expect(recovered.headers.get('Cache-Control')).toBe('no-store');
 expect(await recovered.json()).toEqual({batchId:scope.batchId,expiresAt,cases:[{...cases[0],attempted:true,name:'A',status:'needs_review'},{...cases[1],attempted:false,name:'B',status:null}]});
 expect((await app.request('/a/review-run/s',{method:'POST',headers:{'X-Workshop-Review-Batch':scope.batchId}},env)).status).toBe(404);
 expect((await app.request('/a/review-run/r',{method:'POST',headers:{Origin:'https://other.example','X-Workshop-Review-Batch':scope.batchId}},env)).status).toBe(404);
 expect((await app.request('/a/review-run/r',{method:'POST'},{...env,WORKSHOP_REVIEW_ENABLED:'false'})).status).toBe(404);
});
