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


export const mentorDeferredLabels={
 cascade:'Confidence-based routing / cascade',
 distillation:'Knowledge distillation',
 power:'Electrical power or energy measurement',
 compute:'CPU/accuracy trade-off analysis',
 spectrum:'The full model spectrum beyond the supported comparison',
 unmapped:'The original mentor hypothesis has no mapped test; any baseline below is exploratory',
} as const;
export type MentorDeferred=keyof typeof mentorDeferredLabels;
export function mentorDeferred(text:string):MentorDeferred[]{
 const ideas:MentorDeferred[]=[];
 if(/\b(?:cascades?|hierarch\w*|rout\w*\s+.{0,35}\b(?:heav|larg)\w*|confidence[- ]based routing)\b/i.test(text))ideas.push('cascade');
 if(/\b(?:distill\w*|teacher[- ]student)\b/i.test(text))ideas.push('distillation');
 if(/\b(?:(?:measure\w*|test\w*)\s+(?:(?:electrical|actual)\s+)?(?:energy|power)|joules?|watts?)\b/i.test(text))ideas.push('power');
 if(/\b(?:power[- ]aware|latency[- ]accuracy|compute frontier|accuracy[- ]latency|compute[- ]aware)\b/i.test(text))ideas.push('compute');
 if(/\b(?:full spectrum|heavy and cheap|heavy and light|heavy models and cheap|heavy models and light)\b/i.test(text))ideas.push('spectrum');
 return ideas;
}

// Convert supported mentor objectives to finite, locally implemented experiments.
export function mentorImageRevision(text:string){
 const s=text.normalize('NFKC').toLowerCase(),variants:MentorExperimentType[]=[];
 const requested:MentorExperimentType[]=[];
 if(/\bmobilenet[ -]?(?:v[ -]?)?2\b/.test(s))requested.push('mobilenet-v2');
 if(/\bmobilenet[ -]?(?:v[ -]?)?3(?:[ -]?small)?\b/.test(s))requested.push('mobilenet-v3-small');
 if(/\befficientnet[ -]?b[ -]?0\b/.test(s))requested.push('efficientnet-b0');
 const specific=/\b(?:int[ -]?8|quantiz\w*|squeezenet|yolo\w*|esp32|raspberry pi|segmentation|augment\w*|group split|official split|different label)\b/i.test(s);
 const negated=/\b(?:do not|don.t|avoid|no|without)\s+(?:use |test |run |a )?(?:low[ -]?power|gr[ae]yscale|low[ -]?resolution|compact)/i.test(s);
 const unspecified=/\b(?:mobilenet|efficientnet)\b/i.test(s)&&!requested.length;
 if(specific||negated||unspecified||/\b(?:do not|don.t|avoid|exclude|without)\s+(?:use |test |run |a )?(?:mobilenet|efficientnet)/.test(s))return {kind:'unsupported' as const};
 if(/\b(?:low[ -]?power|low[ -]?compute|lightweight(?: model)?|compact model|edge inference|smaller model|energy[ -]?efficient)\b/i.test(s))variants.push('compact-image');
 if(/\b(?:gr[ae]yscale|monochrome|without colou?r|black and white)\b/i.test(s))variants.push('grayscale-image');
 if(/\b(?:low(?:er)?[ -]resolution|reduced resolution|resize smaller|smaller images)\b/i.test(s))variants.push('low-resolution-image');
 if(mentorDeferred(s).includes('spectrum'))variants.push('mobilenet-v3-small','mobilenet-v2','efficientnet-b0','compact-image');
 const goals=mentorDeferred(s);
 if(goals.includes('power'))return {kind:'unsupported' as const};
 const composed:MentorExperimentType[]=[];
 if(goals.includes('cascade'))composed.push('confidence-cascade');
 if(goals.includes('distillation'))composed.push('distilled-compact');
 if(/\b(?:power[- ]aware|latency[- ]accuracy|compute frontier|accuracy[- ]latency|compute[- ]aware)\b/i.test(s)){
  variants.push('mobilenet-v3-small','efficientnet-b0','compact-image');
  composed.push('compute-frontier');
 }
 if(!goals.includes('spectrum')&&!composed.includes('compute-frontier')&&composed.length&&!requested.length)
  variants.splice(0,variants.length,...variants.filter(v=>v!=='compact-image'||/\bcompact (?:rgb|model)\b/i.test(s)));
 if(variants.length||requested.length||composed.length){
  const base=[...new Set([...requested,...variants])];
  if(base.length+composed.length>7)return {kind:'unsupported' as const};
  return {kind:'experiment' as const,variants:[...base,...composed]};
 }
 if(/\b(?:repair|clean|fix|re[ -]?download|refetch|retry the|reimport)\b.{0,65}\b(?:data(?:set)?|labels?|archive|duplicates?|images?|download)\b/i.test(s))return {kind:'repair' as const};
 if(/^(?:please )?(?:retry|rerun|repeat)(?: the)? (?:baseline|same analysis|same experiment)(?: unchanged)?[.!]?$/i.test(s.trim()))return {kind:'baseline' as const};
 return {kind:'unsupported' as const};
}


// Called only after the importer verified and normalized labelled images.
// Choose from fixed implementations, never generated code or remote model weights.
export function autoselectMentorImageExperiments(idea:string):MentorExperimentType[]{
 const s=idea.normalize('NFKC').toLowerCase();
 const queue:MentorExperimentType[]= /\b(?:edge|lightweight|low[ -]?(?:compute|power)|latency|mobile)\b/.test(s)
  ? ['mobilenet-v3-small','mobilenet-v2','compact-image']
  : ['mobilenet-v3-small','efficientnet-b0','compact-image'];
 const requested=mentorImageRevision(s);
 if(requested.kind==='experiment')return requested.variants;
 const preferred:MentorExperimentType[]=[];
 const negation=/\b(?:no|do not|don.t|avoid|exclude|without)\s+(?:use |test |run |a )?(.{0,28})/g;
 const forbidden=[...s.matchAll(negation)].map(m=>m[1]);
 const names:Record<MentorExperimentType,RegExp>={
  'mobilenet-v2':/mobilenet|neural|pretrain/,
  'mobilenet-v3-small':/mobilenet|neural|pretrain/,
  'efficientnet-b0':/efficientnet|neural|pretrain/,
  'compact-image':/compact|low[ -]?(?:power|compute)|lightweight/,
  'grayscale-image':/gr[ae]y|mono/,
  'low-resolution-image':/resolution|resiz/,
  'confidence-cascade':/./,
  'distilled-compact':/./,
  'compute-frontier':/./,
 };
 return [...new Set([...preferred,...queue])].filter(v=>!forbidden.some(f=>names[v].test(f))).slice(0,3);
}
