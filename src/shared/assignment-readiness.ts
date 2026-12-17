import {z} from 'zod';
import {expiryDate,tieBasis} from './study-publication';

const sha256=z.string().regex(/^[a-f0-9]{64}$/);
const short=z.string().trim().min(1).max(600);
const long=z.string().trim().min(1).max(3600);
const https=z.url().refine(x=>{try{const u=new URL(x);return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!u.hash;}catch{return false;}});
const day=z.iso.date().refine(s=>s>='1900-01-01'&&s<'9998-01-01');
const score=z.object({name:short,value:z.number()}).strict();
const interval=z.tuple([z.number(),z.number()]);
export const workshopExperimentEvidence=z.object({
 schemaVersion:z.literal(1),
 projectId:short,sourceRunId:short,snapshotKey:short,
 title:short,pitch:long,question:long,hypothesis:long,methodology:long,knowledgeShare:long,
 dataset:z.object({identity:short,url:https,reference:https,license:short,snapshotSha256:sha256,licenseVerified:z.boolean()}).strict(),
 priorWork:z.object({citations:z.array(z.object({title:short,url:https,overlap:long}).strict()).min(1).max(12),difference:long,review:z.enum(['distinct','overlap','unresolved']),assessment:long}).strict(),
 experiment:z.object({
  status:z.enum(['completed','blocked','failed']),protocol:short,split:long,splitSha256:sha256,
  holdoutSize:z.number().int().min(2),comparisonUnit:short,independentUnits:z.number().int().min(1),samePairs:z.boolean(),groupLeakageChecked:z.boolean(),
  baseline:score,alternative:score,benefitInterval:interval,preregisteredGate:long,gatePassed:z.boolean(),direction:z.enum(['higher','lower']),minImportantBenefit:z.number().nonnegative(),
  metricsArtifact:z.string().regex(/^workshop\/evidence\/[a-zA-Z0-9_-]+\/[a-f0-9]{64}\.json$/),metricsSha256:sha256,limitations:long
 }).strict(),
 venue:z.object({name:short,track:short,cfp:https,deadline:day,verifiedAt:z.iso.datetime(),fit:long}).strict().nullable(),
 exploration:z.object({attempted:z.number().int().positive(),alternativesExhausted:z.boolean(),scope:long}).strict(),
 application:long,nextSteps:long,
 tie:z.object({basis:tieBasis,submittedAt:z.iso.datetime().nullable()}).strict()
}).strict();
export type WorkshopEvidence=z.infer<typeof workshopExperimentEvidence>;
export const readinessLabels={not_screened:'Not screened',needs_evidence:'Needs evidence',inconclusive:'Inconclusive',failed:'Failed publication feasibility',ready:'Ready to assign'} as const;
export type ReadinessState=keyof typeof readinessLabels;
export function decideAssignment(e:WorkshopEvidence, asOf=new Date().toISOString().slice(0,10)):{
 state:'inconclusive'|'failed'|'ready';reason:string;expiry:string|null
}{
 const x=e.experiment;
 const expiry=expiryDate(e.tie.submittedAt?.slice(0,10)??null,e.tie.basis);
 const result=(state:'inconclusive'|'failed'|'ready',reason:string)=>({state,reason,expiry});
 if(!e.dataset.licenseVerified)return result('inconclusive','The dataset license and usage rights are not verified.');
 if(x.status!=='completed')return result('inconclusive','The alternate experiment did not complete; no scientific conclusion was drawn.');
 if(!x.samePairs||!x.groupLeakageChecked||x.independentUnits<5||x.independentUnits>x.holdoutSize||x.baseline.name!==x.alternative.name)
  return result('inconclusive','A fair paired comparison on an independent, leakage-checked holdout is not established.');
 const change=(x.alternative.value-x.baseline.value)*(x.direction==='higher'?1:-1),[lo,hi]=x.benefitInterval;
 if(lo>hi||change<lo-1e-10||change>hi+1e-10)return result('inconclusive','The reported interval does not agree with the measured paired comparison.');
 if(e.priorWork.review==='overlap')return result(e.exploration.alternativesExhausted?'failed':'inconclusive','The tested angle overlaps prior work. '+(e.exploration.alternativesExhausted?'No publishable alternative was found in the completed search.':'The project still needs a distinct alternate angle.'));
 if(hi<x.minImportantBenefit)return result(e.exploration.alternativesExhausted?'failed':'inconclusive','The completed test rules out the pre-specified practically meaningful benefit for this angle.');
 if(e.priorWork.review!=='distinct'||!x.gatePassed||lo<x.minImportantBenefit||change<=0)
  return result('inconclusive','The planned test did not establish both a distinct contribution and a practically meaningful benefit.');
 if(!e.venue||e.venue.deadline<asOf||e.venue.verifiedAt.slice(0,10)>asOf||
   Date.parse(asOf)-Date.parse(e.venue.verifiedAt)>30*86400000||!/IEEE/i.test(e.venue.name)||!/workshop/i.test(e.venue.track))
  return result('inconclusive','A specific open IEEE workshop call and deadline must be verified.');
 if(!e.tie.submittedAt)return result('inconclusive','The actual feasibility submission timestamp is not recorded.');
 if(e.tie.submittedAt&&e.tie.submittedAt.slice(0,10)>asOf)return result('inconclusive','The recorded submission timestamp is in the future.');
 if(expiry&&expiry<asOf)return result('inconclusive','The recorded feasibility has expired.');
 return result('ready','Measured alternate angle, distinct contribution, and an open verified workshop call.');
}
