import {z} from 'zod';
import type {MentorExperimentType} from './contracts';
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


// Convert supported mentor objectives to finite, locally implemented experiments.
export function mentorImageRevision(text:string){
 const s=text.normalize('NFKC').toLowerCase(),variants:MentorExperimentType[]=[];
 const specific=/\b(?:int[ -]?8|quantiz\w*|mobilenet|efficientnet|squeezenet|yolo\w*|esp32|raspberry pi|segmentation|augment\w*|group split|official split|different label)\b/i.test(s);
 const negated=/\b(?:do not|don.t|avoid|no|without)\s+(?:use |test |run |a )?(?:low[ -]?power|gr[ae]yscale|low[ -]?resolution|compact)/i.test(s);
 if(specific||negated)return {kind:'unsupported' as const};
 if(/\b(?:low[ -]?power|low[ -]?compute|lightweight(?: model)?|compact model|edge inference|smaller model|energy[ -]?efficient)\b/i.test(s))variants.push('compact-image');
 if(/\b(?:gr[ae]yscale|monochrome|without colou?r|black and white)\b/i.test(s))variants.push('grayscale-image');
 if(/\b(?:low(?:er)?[ -]resolution|reduced resolution|resize smaller|smaller images)\b/i.test(s))variants.push('low-resolution-image');
 if(variants.length)return {kind:'experiment' as const,variants};
 if(/\b(?:repair|clean|fix|re[ -]?download|refetch|retry the|reimport)\b.{0,65}\b(?:data(?:set)?|labels?|archive|duplicates?|images?|download)\b/i.test(s))return {kind:'repair' as const};
 if(/^(?:please )?(?:retry|rerun|repeat)(?: the)? (?:baseline|same analysis|same experiment)(?: unchanged)?[.!]?$/i.test(s.trim()))return {kind:'baseline' as const};
 return {kind:'unsupported' as const};
}
