import {z} from 'zod';
import {runConfig} from './contracts';
const columnName=z.string().trim().regex(/^[A-Za-z0-9_.-]{1,100}$/,'Use 1–100 letters, numbers, underscores, dots or hyphens');
export const sourceSpec=z.object({provider:z.enum(['kaggle','huggingface','zip','upload']),repository:z.string().trim().min(1).max(2048),revision:z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/).optional(),subset:columnName.optional(),imageColumn:columnName.optional(),labelColumn:columnName.optional()}).strict().superRefine((value,ctx)=>{
 if(['kaggle','huggingface'].includes(value.provider)&&!(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/).test(value.repository))ctx.addIssue({code:'custom',message:'Use owner/dataset; each part starts with a letter or number and is at most 96 characters'});
 if(value.provider==='zip'){try{const u=new URL(value.repository);if(u.protocol!=='https:'||u.username||u.password||u.hash||u.port&&u.port!=='443')throw Error();}catch{ctx.addIssue({code:'custom',message:'Use a public HTTPS ZIP URL without credentials or a fragment'});}}
});
export const fetchLimits=z.object({maxDownloadBytes:z.number().int().min(1024).max(21474836480).default(21474836480),maxImages:z.number().int().min(20).max(10000).default(10000),maxSeconds:z.number().int().min(60).max(14400).default(1800)}).strict();
export const projectCreate=z.object({catalogDatasetId:z.string().min(1).max(200).optional(),name:z.string().trim().min(1).max(150).optional(),subjectArea:z.string().trim().min(1).max(150).optional(),source:sourceSpec.optional(),fetchLimits:fetchLimits.default({maxDownloadBytes:21474836480,maxImages:10000,maxSeconds:1800}),analysisConfig:runConfig.default({learningRates:[.001,.0001],epochs:3,seed:42,maxRunSeconds:14400}),qualityThreshold:z.number().min(0).max(1).default(.8)}).strict().refine(v=>!!v.catalogDatasetId||!!(v.name&&v.source),{message:'Choose a catalog dataset or supply name and source'});
export const projectPatch=z.object({name:z.string().trim().min(1).max(150).optional(),subjectArea:z.string().trim().min(1).max(150).optional(),source:sourceSpec.optional(),fetchLimits:fetchLimits.optional(),analysisConfig:runConfig.optional(),qualityThreshold:z.number().min(0).max(1).optional()}).strict().refine(v=>Object.keys(v).length>0,{message:'Supply at least one setting'});
export const projectAssignment=z.object({email:z.string().email().transform(v=>v.toLowerCase()).nullable()}).strict();
export const projectStages=['discovered','fetch_queued','fetching','fetched','analysis_queued','analyzing','completed','failed'] as const;
export const ACTIVE_STAGES=['fetch_queued','fetching','analysis_queued','analyzing'];
export type ProjectSource=z.infer<typeof sourceSpec>;
