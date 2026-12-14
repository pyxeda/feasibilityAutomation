import type {Env} from '../types';

const domains=new Set(['pyxeda.ai','schovia.work','aiclub.world']);
export function canEmailStudyNotice(email:string){return domains.has(email.split('@').slice(1).join('@'));}

export async function sendPendingStudyEmails(env:Env,now=new Date()){
 if(!env.STUDY_EMAIL||!env.STUDY_EMAIL_FROM)return;
 const at=now.toISOString(),db=env.DB;
 const stale=new Date(now.getTime()-15*60000).toISOString();
 // An interrupted send may already have been accepted. Never send it twice automatically.
 await db.prepare("UPDATE feasibility_email_outbox SET state='uncertain',touched_at=? WHERE state='sending' AND touched_at<?").bind(at,stale).run();
 const {results}=await db.prepare("SELECT project_id,recipient,attempts,approved_text FROM feasibility_email_outbox WHERE state='pending' AND next_attempt_at<=? ORDER BY next_attempt_at,project_id,recipient LIMIT 10")
  .bind(at).all<{project_id:string;recipient:string;attempts:number;approved_text:string|null}>();
 for(const {project_id:id,recipient,attempts,approved_text} of results){
  const key=[id,recipient] as const;
  const claim=await db.prepare("UPDATE feasibility_email_outbox SET state='sending',attempts=attempts+1,touched_at=? WHERE project_id=? AND recipient=? AND state='pending' AND next_attempt_at<=?")
   .bind(at,...key,at).run();
  if(!claim.meta.changes)continue;
  let state='accepted',next=at;
  try{
   if(!canEmailStudyNotice(recipient)){state='failed';}
   else await env.STUDY_EMAIL.send({
    from:env.STUDY_EMAIL_FROM,to:recipient,subject:'New completed study in Feasibility',
    text:approved_text??'A staff member added a completed study. View the library using your existing staff sign-in: https://feasibility.schovia.work/#completed\n\nThis email does not grant access to the app or linked files.',
   });
  }catch(e){
   const code=e&&typeof e==='object'&&'code' in e?e.code:null;
   if(code==='E_RATE_LIMIT_EXCEEDED'&&attempts<3){
    state='pending';next=new Date(now.getTime()+2**(attempts+1)*60000).toISOString();
   }else if(code==='E_RATE_LIMIT_EXCEEDED'||code==='E_SENDER_DOMAIN_NOT_AVAILABLE'||e instanceof TypeError)state='failed';
   else state='uncertain';
  }
  await db.prepare("UPDATE feasibility_email_outbox SET state=?,next_attempt_at=?,touched_at=? WHERE project_id=? AND recipient=? AND state='sending'")
   .bind(state,next,at,...key).run();
 }
}
