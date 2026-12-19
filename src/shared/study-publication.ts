import {z} from 'zod';
export const tieBases={public_ml:3,public_ml_hw:6,merged_ml:6,merged_ml_hw:9,custom_data:12} as const;
export const basisLabels={public_ml:'One public dataset + ML',public_ml_hw:'One public dataset + ML + planned hardware',merged_ml:'Two or more merged public datasets + ML',merged_ml_hw:'Two or more merged public datasets + ML + planned hardware',custom_data:'Custom data'};
export const tieBasis=z.enum(['public_ml','public_ml_hw','merged_ml','merged_ml_hw','custom_data']);
const date=z.iso.date().refine(x=>x>='1900-01-01'&&x<'9998-01-01');
const venue=z.object({name:z.string().trim().min(1).max(160),track:z.string().trim().min(1).max(120)}).strict();
const fit=z.enum(['promising','not_ready','poor_fit','needs_review']);
export const fitLabels={promising:'Promising fit, conditional',not_ready:'Not ready',poor_fit:'Poor fit',needs_review:'Needs review'};
export const assessment=z.object({venue:venue.nullable(),fit,pitch:z.string().trim().max(1200),rationale:z.string().trim().max(1200)}).strict();
export const staffUpdate=z.object({revision:z.number().int().nonnegative(),submissionDate:date.nullable(),basis:tieBasis.nullable(),evidence:z.string().trim().max(600),overrideExpiry:date.nullable(),overrideReason:z.string().trim().max(600),staff:assessment.nullable()}).strict();
export const analyzeInput=z.object({revision:z.number().int().nonnegative(),excerpt:z.string().trim().max(6000),venueIndex:z.number().int().min(0).max(7).nullable()}).strict();
export const modelAnswer=z.object({basis:tieBasis.nullable(),quote:z.string().trim().max(600),fit,pitch:z.string().trim().max(1200),rationale:z.string().trim().min(1).max(1200)}).strip();
export type Assessment=z.infer<typeof assessment>;
export type ModelReview=Assessment&{basis:z.infer<typeof tieBasis>|null;quote:string;generatedAt:string;deadline:string|null;timing:string};
export type TIEAudit={actor:string;created_at:string;old_override:string|null;new_override:string|null;calculated_expiry:string|null;reason:string};
export type Publication={revision:number;submittedAt:string|null;submissionDate:string|null;legacyAnchorDate?:string|null;basis:z.infer<typeof tieBasis>|null;evidence:string;calculatedExpiry:string|null;effectiveExpiry:string|null;overrideExpiry:string|null;overrideReason:string;model:ModelReview|null;staff:Assessment|null;history:TIEAudit[];venues:import('./feasibility-library').FeasibilityPlan['conferences'];estimatedFinish:string|null};
export function addCalendarMonths(day:string,months:number){
 const [y,m,d]=day.split('-').map(Number), month=m-1+months;
 return new Date(Date.UTC(y,month,Math.min(d,new Date(Date.UTC(y,month+1,0)).getUTCDate()))).toISOString().slice(0,10);
}
export const daysAfter=(date:string,n:number)=>new Date(Date.parse(date+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
export function expiryDate(day:string|null,b:Publication['basis']){return day&&b?addCalendarMonths(day,tieBases[b]):null;}
export function expiryDays(day:string|null,expiry:string|null){return day&&expiry?Math.round((Date.parse(expiry)-Date.parse(day))/86400000):null;}
