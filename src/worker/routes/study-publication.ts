import {Hono} from 'hono';
import type {AppBindings} from '../types';
import {addCalendarMonths,analyzeInput,expiryDate,staffUpdate} from '../../shared/study-publication';
import {publicationRow,publicView,savePublication,stableSubmission} from '../repositories/study-publication';
import {decodePlan} from '../repositories/feasibility-library';
import {candidateVenue,runPublicationReview} from '../services/study-publication';

export const studyPublication=new Hono<AppBindings>();
studyPublication.get('/:id/publication',async c=>{
 const id=c.req.param('id'),row=await publicationRow(c.env.DB,id);
 if(!row)return c.json({error:'Project not found.'},404);
 return c.json(await publicView(c.env.DB,id,row));
});
studyPublication.patch('/:id/publication',async c=>{
 const parsed=staffUpdate.safeParse(await c.req.json().catch(()=>null));
 if(!parsed.success)return c.json({error:'Check the submission date, project basis, override and publication fields.'},400);
 const v=parsed.data,id=c.req.param('id'),db=c.env.DB,r=await publicationRow(db,id);
 if(!r)return c.json({error:'Project not found.'},404);
 if(r.revision!==v.revision)return c.json({error:'This study changed. Close and reopen the plan.'},409);
 const now=new Date().toISOString(),day=r.submitted_at?stableSubmission(r):v.submissionDate;
 if(day&&day>now.slice(0,10))return c.json({error:'The submission date cannot be in the future.'},400);
 if(v.basis&&!v.evidence)return c.json({error:'Record the evidence for this project basis.'},400);
 const anchorDay=day??r.legacy_anchor_date;
 const calc=expiryDate(anchorDay,v.basis), changed=r.override_expiry!==v.overrideExpiry||((r.override_reason??'')!==v.overrideReason),recalculated=!!v.overrideExpiry&&r.calculated_expiry!==calc;
 if(v.overrideExpiry&&(!anchorDay||!calc||v.overrideExpiry<anchorDay||v.overrideExpiry>addCalendarMonths(anchorDay,12)))return c.json({error:'An override needs a calculated TIE and must be within 12 calendar months of submission.'},400);
 if((v.overrideExpiry||r.override_expiry)&&(changed||recalculated)&&!v.overrideReason.trim())return c.json({error:'Add a sentence explaining the TIE override or reset.'},400);
 const actor=c.get('identity'), user=(actor.displayName?.trim()||actor.email)+' ('+actor.email.toLowerCase()+')';
 const audit=(r.override_expiry||v.overrideExpiry)&&(changed||recalculated)?{actor:user,created_at:now,old_override:r.override_expiry,new_override:v.overrideExpiry,calculated_expiry:calc,reason:v.overrideReason}:null;
 const ok=await savePublication(db,id,{revision:v.revision,day,anchorDay,basis:v.basis,evidence:v.evidence,override:v.overrideExpiry,reason:v.overrideExpiry?v.overrideReason:'',model:r.model_json?JSON.parse(r.model_json):null,staff:v.staff,audit},now);
 return ok?c.json({ok:true}):c.json({error:'This study changed. Close and reopen the plan.'},409);
});
studyPublication.post('/:id/publication/analyze',async c=>{
 const parsed=analyzeInput.safeParse(await c.req.json().catch(()=>null));
 if(!parsed.success)return c.json({error:'Check the report excerpt and target venue.'},400);
 const v=parsed.data,id=c.req.param('id'),db=c.env.DB,r=await publicationRow(db,id);
 if(!r)return c.json({error:'Project not found.'},404);
 if(r.revision!==v.revision)return c.json({error:'This study changed. Close and reopen the plan.'},409);
 const plan=decodePlan(r.planning_json);
 const venue=v.venueIndex===null?candidateVenue(plan,r.effective_expiry,new Date().toISOString().slice(0,10)):plan?.conferences[v.venueIndex];
 if(v.venueIndex!==null&&!venue)return c.json({error:'Choose a saved conference and track.'},400);
 const content=[r.title,r.domain,r.summary,v.excerpt,r.report_text?.slice(0,4000)].filter(Boolean).join('\n');
 if(!(r.summary||v.excerpt||r.report_text))return c.json({error:'Add a report excerpt so the analysis can cite evidence.'},400);
 const now=new Date().toISOString(),day=stableSubmission(r),anchorDay=day??r.legacy_anchor_date;
 const safe=(r.model_json?JSON.parse(r.model_json):null);
 let model;
 try{model=await runPublicationReview(c.env,content,venue??null,plan?.estimatedFinish??null,r.effective_expiry,anchorDay,now);}
 catch{return c.json({error:'AI review unavailable or incomplete. Your saved data is unchanged; retry or enter a staff assessment.'},503);}
 const canReplace=!r.tie_basis||(!r.override_expiry&&safe?.basis===r.tie_basis&&safe?.quote===r.evidence);
 const basis=(canReplace?model.basis:null)??r.tie_basis;
 const evidence=(canReplace&&model.basis?model.quote:r.evidence)??'';
 const effective=r.override_expiry??expiryDate(anchorDay,basis);
 const finish=plan?.estimatedFinish??null;
 if(effective&&finish&&finish>effective){model.fit='not_ready';model.timing='Estimated finish is after TIE expiry. '+model.timing.replace(/^Estimated finish is after TIE expiry\. /,'');}
 const ok=await savePublication(db,id,{revision:v.revision,day,anchorDay,basis,evidence,override:r.override_expiry,reason:r.override_reason??'',model,staff:r.staff_json?JSON.parse(r.staff_json):null,audit:null},now);
 return ok?c.json({ok:true}):c.json({error:'This study changed during review. Reopen and retry.'},409);
});
