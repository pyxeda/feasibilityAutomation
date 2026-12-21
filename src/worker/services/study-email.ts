import {linkOnlyStudyEmail} from '../../shared/feasibility-library';
import type {Env} from '../types';

const domains=new Set(['pyxeda.ai','schovia.work','aiclub.world']);
export function canEmailStudyNotice(email:string){return domains.has(email.split('@').slice(1).join('@'));}

export async function sendPendingStudyEmails(env:Env,now=new Date(),projectId?:string){
 if(!env.STUDY_EMAIL||!env.STUDY_EMAIL_FROM)return;
 const at=now.toISOString(),db=env.DB;
 const stale=new Date(now.getTime()-15*60000).toISOString();
 // An interrupted send may already have been accepted. Never send it twice automatically.
 if(!projectId)await db.prepare("UPDATE feasibility_email_outbox SET state='uncertain',touched_at=? WHERE state='sending' AND touched_at<?").bind(at,stale).run();
 const {results}=await db.prepare("SELECT project_id,recipient,attempts,approved_text FROM feasibility_email_outbox WHERE state='pending' AND next_attempt_at<=?"+(projectId?" AND project_id=?":"")+" ORDER BY next_attempt_at,project_id,recipient LIMIT "+(projectId?13:10))
  .bind(at,...(projectId?[projectId]:[])).all<{project_id:string;recipient:string;attempts:number;approved_text:string|null}>();
 for(const {project_id:id,recipient,attempts,approved_text} of results){
  const key=[id,recipient] as const;
  const claim=await db.prepare("UPDATE feasibility_email_outbox SET state='sending',attempts=attempts+1,touched_at=? WHERE project_id=? AND recipient=? AND state='pending' AND next_attempt_at<=?")
   .bind(at,...key,at).run();
  if(!claim.meta.changes)continue;
  let state='accepted',next=at;
  try{
   if(!canEmailStudyNotice(recipient)){state='failed';}
   else {
    const email={
    from:env.STUDY_EMAIL_FROM,to:recipient,subject:'New completed study in Feasibility',
    text:approved_text??linkOnlyStudyEmail,
    };
    try{await env.STUDY_EMAIL.send(email);}
    catch(error){
      const rateLimited=error&&typeof error==='object'&&'code' in error&&error.code==='E_RATE_LIMIT_EXCEEDED';
      if(!projectId||!rateLimited)throw error;
      // The binding explicitly rejected the first send, so a bounded retry cannot duplicate it.
      await new Promise(resolve=>setTimeout(resolve,750));
      await env.STUDY_EMAIL.send(email);
    }
   }
  }catch(e){
   const code=e&&typeof e==='object'&&'code' in e?e.code:null;
   if(!projectId&&code==='E_RATE_LIMIT_EXCEEDED'&&attempts<3){
    state='pending';next=new Date(now.getTime()+2**(attempts+1)*60000).toISOString();
   }else if(code==='E_RATE_LIMIT_EXCEEDED'||code==='E_SENDER_DOMAIN_NOT_AVAILABLE'||e instanceof TypeError)state='failed';
   else state='uncertain';
  }
  await db.prepare("UPDATE feasibility_email_outbox SET state=?,next_attempt_at=?,touched_at=? WHERE project_id=? AND recipient=? AND state='sending'")
   .bind(state,next,at,...key).run();
 }
}
