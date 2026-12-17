import {z} from 'zod';
export const publicationStandard='IEEE workshop-grade (workshop track, not main track)';
export const workshopIdea=z.object({
 title:z.string().trim().min(8).max(140),
 contribution:z.string().trim().min(25).max(440),
 experiment:z.string().trim().min(40).max(600),
 closestPriorIds:z.array(z.string().regex(/^P[0-9]+$/)).min(1).max(4),
}).strict();
export type WorkshopIdea=z.infer<typeof workshopIdea>;
export const workshopAssessment=z.object({
 status:z.enum(['promising','poor','needs_review']),
 rationale:z.string().trim().min(1).max(1300),
 pitch:z.string().trim().max(620),
 experiment:z.string().trim().max(1000),
 validation:z.enum(['tested','proposed','not_established']),
 evidenceIds:z.array(z.string().regex(/^P[0-9]+$/)).max(8),
 comparableRunEvidence:z.string().trim().max(500),
 workshopIdeas:z.array(workshopIdea).max(3).optional()
}).strict();
export type WorkshopAssessment=z.infer<typeof workshopAssessment>;
export const workshopStatusLabels={queued:'Queued for publication review',running:'Reviewing publications',promising:'Workshop candidate',poor:'Completed, weak publication case',needs_review:'Needs publication review'} as const;
