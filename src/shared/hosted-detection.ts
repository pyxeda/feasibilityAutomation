import {z} from 'zod';
import {DATASET_PART_BYTES} from './multipart-upload';
export const HOSTED_ZIP_LIMIT=2*1024**3;
export const hostedZipStart=z.object({size:z.number().int().min(4).max(HOSTED_ZIP_LIMIT)}).strict();
export const hostedZipFinish=z.object({parts:z.array(z.object({partNumber:z.number().int().positive(),etag:z.string().min(1).max(1024)}).strict()).min(1).max(Math.ceil(HOSTED_ZIP_LIMIT/DATASET_PART_BYTES))}).strict();
export const detectionModels=['yolox-nano','yolov8n','yolo26n','yolo26s'] as const;
export const pilotImageChoices=[80,200,500,1000] as const;
export const pilotImageLimit=(model:typeof detectionModels[number])=>model==='yolox-nano'?500:1000;
export const detectionModes=['preflight','pilot','full'] as const;
export const detectionDraft=z.object({
 name:z.string().trim().min(1).max(100),
 model:z.enum(detectionModels),mode:z.enum(detectionModes),
 imageSize:z.union([z.literal(320),z.literal(416),z.literal(640)]),
 epochs:z.number().int().min(1).max(50),
 maxImagesPerSplit:z.number().int().min(0).max(1000),
 reviewedGroups:z.boolean(),removeOverlap:z.boolean(),
 classes:z.array(z.string().trim().min(1).max(100)).min(1).max(100).optional()
}).strict().superRefine((d,ctx)=>{
 if(d.mode==='full'&&d.model==='yolox-nano')ctx.addIssue({code:'custom',path:['model'],message:'YOLOX-Nano scratch supports a bounded pilot only.'});
 if(d.mode==='full'&&!d.reviewedGroups)ctx.addIssue({code:'custom',path:['reviewedGroups'],message:'Full training requires reviewed scene groups.'});
 if(d.mode==='pilot'&&(d.epochs!==1||d.maxImagesPerSplit<1))ctx.addIssue({code:'custom',path:['epochs'],message:'A pilot is limited to one epoch and a bounded image sample.'});
 if(d.mode==='pilot'&&d.maxImagesPerSplit>pilotImageLimit(d.model))ctx.addIssue({code:'custom',path:['maxImagesPerSplit'],message:'YOLOX-Nano scratch supports at most 500 images per split.'});
 if(d.mode==='preflight'&&(d.epochs!==1||d.maxImagesPerSplit!==0))ctx.addIssue({code:'custom',path:['epochs'],message:'Preflight validates the full uploaded manifest without training.'});
 if(d.mode==='full'&&d.maxImagesPerSplit>0)ctx.addIssue({code:'custom',path:['maxImagesPerSplit'],message:'Use a reviewed subset manifest rather than randomly capping a full run.'});
 if(d.classes&&new Set(d.classes).size!==d.classes.length)ctx.addIssue({code:'custom',path:['classes'],message:'Class names must be distinct.'});
});
export type DetectionDraft=z.infer<typeof detectionDraft>;
export const detectionStatus=['draft','ready','queued','starting','running','cancelling','paused','completed','failed','cancelled'] as const;
export type DetectionStatus=(typeof detectionStatus)[number];
export function computePlan(input:DetectionDraft){
 const {name:_,...config}=input;
 return {...config,seed:42,sectionSeconds:input.mode==='full'?3600:0,maxRunSeconds:input.mode==='full'?4500:input.mode==='pilot'?900:600};
}
export function interpretHostedConfig(raw?:string){
 const values=(raw??'').split(',').map(v=>v.trim());
 return detectionModels.filter(model=>values.includes(model));
}
export function detectionStateForAction(status:DetectionStatus, action:'start'|'resume'|'cancel'){
 return action==='start'?status==='ready':action==='resume'?['paused','failed','cancelled'].includes(status):['queued','starting','running','cancelling'].includes(status);
}
