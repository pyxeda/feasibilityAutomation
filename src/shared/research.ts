import {z} from 'zod';
export const researchVersion=2;
export const researchIdea=z.object({
 title:z.string().min(1).max(160),
 gap:z.string().min(1).max(1000),
 evidenceIds:z.array(z.string().max(200)).max(6),
 novelty:z.string().min(1).max(1000),
 experiment:z.string().min(1).max(1500),
 codexPrompt:z.string().min(1).max(2500)
}).strict();
export const researchSynthesis=z.object({
 summary:z.string().min(1).max(1200),
 covered:z.string().min(1).max(1800),
 futureWork:z.string().min(1).max(1800),
 limitations:z.string().min(1).max(1200),
 ideas:z.array(researchIdea).min(2).max(3)
}).strict();
export type ResearchSynthesis=z.infer<typeof researchSynthesis>;
export type ResearchPaper={id:string;title:string;url:string;year:number;abstract:string;venue:string;basis:'source_citation'|'use_evidence'|'mention'|'related';evidence:string;sourceUrl?:string};
export type ResearchReport=ResearchSynthesis&{dataset?:{id:string;name:string;runId:string};papers:ResearchPaper[];queries:string[];provider:string;fromDate:string;throughDate:string;searchedAt:string;model:string;examined:number;totalResults:number};
export function researchBrief(report:ResearchReport,name:string){
 return `# Research brief: ${report.dataset?.name??name}\n\nDataset: ${report.dataset?.id??name}; analysis: ${report.dataset?.runId??'unknown'}. Download the dataset and training code from this dataset’s page. Verify the local kit run identity before editing.\n\n${report.summary}\n\nSearch: ${report.provider}; dataset history + related work ${report.fromDate}–${report.throughDate}. Checked ${report.searchedAt}.\nQueries: ${report.queries.join('; ')}\n\n${report.limitations}\n\n## Covered so far\n${report.covered}\n\n## Reported future work\n${report.futureWork}\n\n`+report.ideas.map((idea,i)=>`## ${i+1}. ${idea.title}\n\nCandidate gap: ${idea.gap}\n\nNovelty to verify: ${idea.novelty}\n\nExperiment: ${idea.experiment}\n\nEvidence: ${idea.evidenceIds.join(', ')||'No direct evidence'}\n\n### Codex brief\n${idea.codexPrompt}`).join('\n\n')+'\n\n## Publications\n'+report.papers.map(p=>`- [${p.id}] ${p.title} (${p.year}; ${p.basis}). ${p.url}`).join('\n');
}
