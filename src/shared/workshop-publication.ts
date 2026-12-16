import {z} from 'zod';
export const publicationStandard='IEEE workshop-grade (workshop track, not main track)';
export const workshopAssessment=z.object({
 status:z.enum(['promising','poor','needs_review']),
 rationale:z.string().trim().min(1).max(1300),
 pitch:z.string().trim().max(620),
 experiment:z.string().trim().max(1000),
 validation:z.enum(['tested','proposed','not_established']),
 evidenceIds:z.array(z.string().regex(/^P[0-9]+$/)).max(8),
 comparableRunEvidence:z.string().trim().max(500)
}).strict();
export type WorkshopAssessment=z.infer<typeof workshopAssessment>;
export const workshopStatusLabels={queued:'Queued for publication review',running:'Reviewing publications',promising:'Workshop candidate',poor:'Completed, weak publication case',needs_review:'Needs publication review'} as const;
