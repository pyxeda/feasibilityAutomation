import {z} from 'zod';
export const modalities=['Image','Text','Audio','Video','Tabular','Time series','Hardware / edge','Multimodal','Other'] as const;
export const outcomes={successful:'Successful',unsuccessful:'Unsuccessful',not_assessed:'Not assessed'} as const;
const outcomeSchema=z.enum(['successful','unsuccessful','not_assessed']);
export type FeasibilityOutcome=z.infer<typeof outcomeSchema>;
const text=(max:number)=>z.string().trim().min(1).max(max);
const https=z.string().trim().max(1500).transform((value,ctx)=>{
 try{
  const url=new URL(value);
  if(url.protocol!=='https:'||url.username||url.password)throw new Error();
  return url;
 }catch{
  ctx.addIssue({code:'custom',message:'Enter an HTTPS link without embedded sign-in details.'});
  return z.NEVER;
 }
});
const report=https.transform((url,ctx)=>{
 const match=/^\/document\/(?:u\/\d+\/)?d\/([a-z0-9_-]{12,})(?:\/.*)?$/i.exec(url.pathname);
 if(url.hostname!=='docs.google.com'||url.port||!match){
  ctx.addIssue({code:'custom',message:'Enter a link to a Google Doc.'});return z.NEVER;
 }
 const canonical=new URL('https://docs.google.com/document/d/'+match[1]+'/edit');
 const key=url.searchParams.get('resourcekey');if(key&&/^[\w-]{1,180}$/.test(key))canonical.searchParams.set('resourcekey',key);
 return canonical.href;
});
const dataset=https.transform((url,ctx)=>{
 if([...url.searchParams.keys()].some(k=>/^(?:token|access_token|api[-_]?key|password|x-amz-.+|x-goog-.+|signature)$/i.test(k))){
  ctx.addIssue({code:'custom',message:'Use a stable dataset link, not a share link with an embedded or expiring credential.'});return z.NEVER;
 }
 return url.href;
});
export const completedFeasibilityInput=z.object({
 projectCode:z.string().trim().min(3).max(64).regex(/^[a-z0-9][a-z0-9_-]*$/i,'Use letters, numbers, hyphens or underscores.').transform(s=>s.toUpperCase()),
 title:text(160),modality:z.enum(modalities),domain:text(80),reportUrl:report,datasetUrl:dataset,
 outcome:outcomeSchema.default('not_assessed'),summary:z.string().trim().max(1600).default(''),
 notify:z.array(z.email().max(254).transform(s=>s.toLowerCase())).max(12).default([]).transform(items=>[...new Set(items)]),
}).strict();
export const completedFeasibilityFilter=z.object({
 q:z.string().trim().max(120).default(''),modality:z.enum(modalities).optional(),
 domain:z.string().trim().max(80).default(''),status:z.enum(['available','assigned']).optional(),
 outcome:outcomeSchema.optional(),page:z.coerce.number().int().min(1).max(10000).default(1),
});
export const completedFeasibilityAssignment=z.object({
 studentName:text(120).nullable(),revision:z.number().int().nonnegative(),
}).strict();
export const completedFeasibilityOutcome=z.object({outcome:outcomeSchema,revision:z.number().int().nonnegative()}).strict();
export type CompletedFeasibility={
 id:string;project_code:string;title:string;modality:string;domain:string;report_url:string;dataset_url:string;
 summary:string;created_at:string;updated_at:string;student_name:string|null;outcome:FeasibilityOutcome;revision:number;
};
export type FeasibilityNotice={project_id:string;project_code:string;title:string;created_at:string;read_at:string|null};
