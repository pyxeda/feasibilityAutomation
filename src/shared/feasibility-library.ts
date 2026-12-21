import {z} from 'zod';
import {tieBasis} from './study-publication';
export const modalities=['Image','Text','Audio','Video','Tabular','Time series','Hardware / edge','Multimodal','Other'] as const;
export const complexities=['Low','Medium','High'] as const;
const modalityList=z.array(z.enum(modalities)).min(1,'Choose at least one modality.').max(modalities.length)
 .transform(values=>[...new Set(values)]);
const classificationFields={modalities:modalityList.optional(),complexity:z.enum(complexities).nullable().optional()};
export type FeasibilityComplexity=(typeof complexities)[number];
export const outcomes={successful:'Successful',unsuccessful:'Unsuccessful',not_assessed:'Not assessed'} as const;
export const staffQualities={good:'Good',poor:'Poor',failed:'Failed',weak:'Weak'} as const;
export const staffQualitySchema=z.enum(['good','poor','failed','weak']);
export type StaffQuality=z.infer<typeof staffQualitySchema>;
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
 const drive=/^\/file\/d\/([a-z0-9_-]{12,})(?:\/.*)?$/i.exec(url.pathname);
 if(url.hostname==='drive.google.com'&&!url.port&&drive){
  const link=new URL('https://drive.google.com/file/d/'+drive[1]+'/view');
  const key=url.searchParams.get('resourcekey');if(key&&/^[\w-]{1,180}$/.test(key))link.searchParams.set('resourcekey',key);
  return link.href;
 }
 const match=/^\/document\/(?:u\/\d+\/)?d\/([a-z0-9_-]{12,})(?:\/.*)?$/i.exec(url.pathname);
 if(url.hostname!=='docs.google.com'||url.port||!match){
  ctx.addIssue({code:'custom',message:'Enter a Google Doc or Google Drive file link.'});return z.NEVER;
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
export const reportIntakeInput=z.object({reportUrl:report,datasetUrl:dataset,excerpt:z.string().trim().max(16000).optional(),title:z.string().trim().max(160).optional(),domain:z.string().trim().max(80).optional()}).strict();

const date=z.iso.date().refine(s=>s>='1900-01-01'&&s<='9999-12-31','Enter a date from 1900 onward.');
export const studyComment=z.string().trim().max(1200).default('');
const reportText=z.string().trim().max(16000).default('');
const resource=z.object({label:text(100),url:dataset}).strict();
const resources=z.array(resource).max(12);
export const completedStudyReserve=z.object({count:z.number().int().min(1).max(50)}).strict();
const attributionFields={
 performedBy:z.string().trim().max(120).default(''),
 tieMonths:z.number().min(0.1).max(120).nullable().default(null),
};
const emailList=z.array(z.email().max(254).transform(s=>s.toLowerCase())).max(12).default([]).transform(items=>[...new Set(items)]);
export const completedFeasibilityAttribution=z.object({revision:z.number().int().nonnegative(),...attributionFields,...classificationFields,title:text(160).optional(),domain:text(80).optional(),reportUrl:report.optional(),comment:studyComment,reportText,resources:resources.optional()}).strict();
export const completedFeasibilityInput=z.object({
 projectCode:z.string().trim().min(3).max(64).regex(/^[a-z0-9][a-z0-9_-]*$/i,'Use letters, numbers, hyphens or underscores.').transform(s=>s.toUpperCase()).optional(),
 title:text(160),modality:z.enum(modalities).optional(),...classificationFields,domain:text(80),reportUrl:report.optional(),datasetUrl:dataset,
 uploadedReport:z.object({filename:text(100).regex(/^[\w .()-]+\.(txt|md)$/i,'Choose a .txt or .md file with a simple name.'),content:z.string().min(1).max(16000).refine(s=>!!s.trim(),'The report must contain text.')}).strict().optional(),
 staffQuality:staffQualitySchema.optional(),outcome:outcomeSchema.default('not_assessed'),summary:z.string().trim().max(1600).default(''),
 ...attributionFields,tieBasis:tieBasis.optional(),tieEvidence:z.string().trim().max(600).default(''),notify:emailList,emailNotify:emailList,comment:studyComment,reportText,resources:resources.default([]),
 emailMode:z.enum(['link','details']).default('link'),emailPreview:z.string().max(6000).optional(),skipEmailPreview:z.boolean().optional(),
}).strict().refine(v=>Boolean(v.modalities||v.modality),'Choose at least one modality.').refine(v=>!(v.reportUrl&&v.uploadedReport),'Enter a Google Doc link or upload a report, not both.').refine(v=>!v.tieBasis||!!v.tieEvidence,'Record the evidence for the selected TIE basis.');
export const completedFeasibilityFilter=z.object({
 projectCode:z.string().trim().min(1).max(64).regex(/^[a-z0-9][a-z0-9_-]*$/i).optional(),q:z.string().trim().max(120).default(''),modality:z.enum(modalities).optional(),complexity:z.enum(complexities).optional(),
 person:z.string().trim().max(120).optional(),domain:z.string().trim().max(80).default(''),status:z.enum(['available','assigned']).optional(),
 staffQuality:staffQualitySchema.optional(),outcome:outcomeSchema.optional(),tieMin:z.coerce.number().min(0.1).max(120).optional(),tieMax:z.coerce.number().min(0.1).max(120).optional(),
 addedFrom:date.optional(),addedTo:date.optional(),conferenceFrom:date.optional(),conferenceTo:date.optional(),expiryFrom:date.optional(),expiryTo:date.optional(),expiringSoon:z.enum(['true']).optional(),targetVenue:z.string().trim().max(120).optional(),page:z.coerce.number().int().min(1).max(10000).default(1),
}).refine(f=>f.tieMin===undefined||f.tieMax===undefined||f.tieMin<=f.tieMax,'Minimum TIE must not exceed maximum TIE.')
.refine(f=>!f.addedFrom||!f.addedTo||f.addedFrom<=f.addedTo,'Date added: From must not be later than Through.')
.refine(f=>!f.conferenceFrom||!f.conferenceTo||f.conferenceFrom<=f.conferenceTo,'Start date must not be after the end date.')
.refine(f=>!f.expiryFrom||!f.expiryTo||f.expiryFrom<=f.expiryTo,'Expiry start must not be after expiry end.');
export const completedFeasibilityAssignment=z.object({
 studentName:text(120).nullable(),revision:z.number().int().nonnegative(),comment:studyComment,
}).strict();
export const completedFeasibilityOutcome=z.object({outcome:outcomeSchema.optional(),staffQuality:staffQualitySchema.optional(),revision:z.number().int().nonnegative(),comment:studyComment}).strict().refine(x=>Boolean(x.outcome)!==Boolean(x.staffQuality));
export type CompletedFeasibility={
 pitch_status?:import('./pitch-status').PitchStatus|null;
 id:string;project_code:string;title:string;modality:string;domain:string;report_url:string;dataset_url:string;
 summary:string;created_at:string;updated_at:string;student_name:string|null;outcome:FeasibilityOutcome;staff_quality?:StaffQuality;revision:number;performed_by:string;tie_months:number|null;
 effective_expiry?:string|null; model_venue?:string|null; staff_venue?:string|null; submitted_at?:string|null;
 modalities?: (typeof modalities)[number][]; complexity?:FeasibilityComplexity|null;
 keywords?:string;resource_links?:string;comment_count?:number;email_total:number;email_accepted:number;email_issue:number;plan?:FeasibilityPlan|null;
};
export type OutcomeTotals=Record<FeasibilityOutcome,number>;
export type FeasibilityNotice={project_id:string;project_code:string;title:string;created_at:string;read_at:string|null};

const timezone=text(80).refine(s=>{
 if(s==='AoE')return true;
 if(!/^(?:UTC|[A-Za-z_+-]+\/[A-Za-z_+\-/0-9]+)$/.test(s))return false;
 try{new Intl.DateTimeFormat('en',{timeZone:s});return true;}catch{return false;}
},'Use UTC, AoE, or a named zone such as America/Los_Angeles.');
const conference=z.object({
 name:text(160),track:text(120),url:dataset,
 deadline:date.nullable(),timezone:timezone.nullable(),verifiedOn:date.nullable(),
}).strict().superRefine((v,ctx)=>{
 if(v.deadline!==null&&v.timezone===null)ctx.addIssue({code:'custom',message:'Enter the organizer’s time zone for the deadline.'});
 if(!v.deadline&&(v.timezone||v.verifiedOn))ctx.addIssue({code:'custom',message:'A time zone or verification date requires a submission deadline.'});
});
export const feasibilityPlan=z.object({
 noveltyBasis:z.enum(['public_basic_ml','custom_data_hardware','other']),
 referenceDate:date.nullable(),reviewDate:date.nullable(),reason:z.string().trim().max(600),
 estimatedFinish:date.nullable(),conferences:z.array(conference).max(8),
}).strict().superRefine((p,ctx)=>{
 if(p.reviewDate&&(!p.referenceDate||p.reviewDate<p.referenceDate))ctx.addIssue({code:'custom',message:'Set a reference date on or before the novelty review date.'});
 if(p.reviewDate&&(p.noveltyBasis!=='public_basic_ml'||p.reviewDate!==addThreeMonths(p.referenceDate!))&&!p.reason)
  ctx.addIssue({code:'custom',message:'Add a reason when choosing a custom novelty review date.'});
 const keys=p.conferences.map(c=>c.name.toLowerCase()+'|'+c.track.toLowerCase());
 if(new Set(keys).size!==keys.length)ctx.addIssue({code:'custom',message:'Each conference and track pair must be unique.'});
});
export const feasibilityPlanUpdate=z.object({revision:z.number().int().nonnegative(),plan:feasibilityPlan,comment:studyComment}).strict();
export type FeasibilityPlan=z.infer<typeof feasibilityPlan>;
export function addThreeMonths(s:string):string{
 if(!date.safeParse(s).success)return '';
 const [y,m,d]=s.split('-').map(Number),month=m+2;
 const last=new Date(Date.UTC(y,month+1,0)).getUTCDate();
 return new Date(Date.UTC(y,month,Math.min(d,last))).toISOString().slice(0,10);
}
export function submissionTiming(finish:string|null,c:FeasibilityPlan['conferences'][number]){
 if(!c.deadline)return 'Deadline not recorded';
 if(!c.verifiedOn)return 'Deadline not verified';
 if(!finish)return 'Finish estimate not set';
 if(finish>c.deadline)return 'Estimated finish is after the deadline';
 if(finish===c.deadline)return 'Same day: check the cutoff time and time zone';
 return 'Estimated finish is before the deadline';
}

export type StudyComment={id:string;author:string;body:string;created_at:string};
export function studyKeywords(...fields:string[]){
 const stop=new Set('about above after again also among been before being both could does done each from have into more most only other over report same should some study such than that their them then there these they this those through under used using very were what when where which while will with would feasibility project results dataset data model https http www com'.split(' '));
 const count=new Map<string,number>();
 for(const part of fields)for(const token of part.normalize('NFKC').replace(/https?:\/\/\S+|[\w.+-]+@[\w.-]+\.[a-z]{2,}|AIza[\w-]{20,}|sk-[\w-]{12,}|gh[pousr]_[\w-]{12,}/gi,' ').toLowerCase().match(/[\p{L}][\p{L}\p{N}-]{2,39}/gu)??[]){
  if(!stop.has(token))count.set(token,(count.get(token)??0)+1);
 }
 return [...count].sort((a,b)=>b[1]-a[1]).slice(0,24).map(([word])=>word).join(' ');
}
export const studyDetailsSubject='New completed study in Feasibility';
export const studyLibraryUrl='https://feasibility.schovia.work/#completed';
export const linkOnlyStudyEmail='A staff member added a completed study. View the library using your existing staff sign-in: https://feasibility.schovia.work/#completed\n\nThis email does not grant access to the app or linked files.';
export function studyEmailNeedsLinkOnly(v:{title:string;domain:string;summary:string;performedBy:string;comment:string}){
 return /https?:\/\/|AIza[\w-]{20}|sk-[\w-]{12,}|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test([v.title,v.domain,v.summary,v.performedBy,v.comment].join(' '));
}
export function studyEmailText(v:{projectCode?:string;title:string;domain:string;summary:string;performedBy:string;comment:string;outcome:FeasibilityOutcome;staffQuality?:StaffQuality}){
 return ['Project ID: '+(v.projectCode||'(assigned on save)'), 'Project title: '+v.title, 'Feasibility outcome: '+(v.staffQuality?staffQualities[v.staffQuality]:outcomes[v.outcome]), 'Domain: '+v.domain,
  'Feasibility performed by: '+(v.performedBy||'Not provided'), 'Summary: '+(v.summary||'Not provided'),
  'Comment: '+(v.comment||'None'), '', 'View the study using your staff sign-in: '+studyLibraryUrl,
  'This email does not grant access to the app or linked files.'].join('\n');
}
