import {z} from 'zod';
export const mentorProposal=z.object({
 proposer:z.string().trim().min(2).max(120).refine(v=>!/[\x00-\x1f\x7f]/.test(v),'Enter a single name'),
 description:z.string().trim().min(15).max(3000).refine(v=>!v.includes('\0'),'Enter a text description'),
}).strict();
export type MentorProposal=z.infer<typeof mentorProposal>;
export function mentorResult(row:Record<string,unknown>){
 if(!row.idea_proposer)return null;
 if(row.catalog_decision==='good'||row.catalog_decision==='weak'||row.catalog_decision==='failed')return row.catalog_decision;
 if(row.mentor_measured_verdict==='weak'||row.mentor_measured_verdict==='failed')return row.mentor_measured_verdict;
 if(row.stage==='failed')return 'failed';
 if(row.stage==='completed'&&['needs_review','poor','promising'].includes(String(row.publication_review_status)))return row.publication_review_status==='poor'?'failed':'weak';
 return null;
}

export const mentorFeedback=z.object({
 runId:z.string().min(1).max(200),
 action:z.enum(['revisit','accept']),
 comment:z.string().trim().min(10).max(3000).refine(v=>!v.includes('\0'),'Enter text only').optional(),
}).strict().refine(v=>v.action==='revisit'?!!v.comment:!v.comment,'Add a comment only when requesting another round.');
