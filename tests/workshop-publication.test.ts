import {describe,expect,it} from 'vitest';
import {groundWorkshopAssessment,incompletePublication,recordedWorkshopComparison,reviewMetrics,workshopCitationTarget} from '../src/worker/services/workshop-publication';
import type {WorkshopAssessment} from '../src/shared/workshop-publication';
import type {ResearchPaper} from '../src/shared/research';
const paper:ResearchPaper={id:'P1',title:'Study',year:2026,url:'https://doi.org/10.1000/test',abstract:'Abstract',venue:'Workshop',basis:'use_evidence',evidence:'We report experiments with the exact dataset.'};
const baseline='"baseline":0.8,"alternative":0.9';
const checked={kind:'split_audit',metric:'accuracy',baseline:.8,alternative:.9,comparisonUnit:'site',independentUnits:6,holdoutSize:100,groupLeakageChecked:true,samePairs:true};
const comparison=recordedWorkshopComparison(checked);
const assess=(answer:WorkshopAssessment,papers:ResearchPaper[],attempted:boolean,context:string)=>groundWorkshopAssessment(answer,papers,attempted,context,comparison);
const base:WorkshopAssessment={status:'promising',rationale:'Compared to P1',pitch:'Controlled comparison',experiment:'Fixed site holdout',validation:'tested',evidenceIds:['P1'],comparableRunEvidence:baseline};
describe('IEEE workshop gate',()=>{
 it('keeps a source-backed tested angle with traceable results',()=>expect(assess(base,[paper],true,comparison).status).toBe('promising'));
 it('does not treat a proposed experiment as a publishable result',()=>expect(assess({...base,validation:'proposed'},[paper],true,comparison).status).toBe('needs_review'));
 it('rejects fabricated studies even when they only appear in prose',()=>expect(assess({...base,rationale:'See P40'},[paper],true,comparison).status).toBe('needs_review'));
 it('does not fail a project on mentions or unavailable literature',()=>{
  expect(assess({...base,status:'poor'},[{...paper,basis:'mention'}],true,comparison).status).toBe('needs_review');
  expect(assess({...base,status:'poor'},[paper],false,comparison).status).toBe('needs_review');
 });
 it('demands direct same-dataset evidence and a traceable result for a poor case',()=>{
  expect(assess({...base,status:'poor'},[paper],true,comparison).status).toBe('poor');
  expect(assess({...base,status:'poor'},[paper],true,'different').status).toBe('needs_review');
 });
 it('strips unbounded and unrelated fields sent to the model',()=>expect(reviewMetrics({accuracy:.9,name:'secret',splitProtocol:'x'.repeat(300),macroF1:.75})).toEqual({accuracy:.9,macroF1:.75}));
});

it('identifies a failed phase without passing partial evidence off as a publication decision',()=>{
 const result=incompletePublication('assessment',{provider:'Crossref',searchedAt:'2026-12-16T18:17:23Z',papers:[paper,{...paper,id:'P2',basis:'related'}]});
 expect(result).toMatchObject({failurePhase:'assessment',papers:[{id:'P1'}]});
 expect(result.rationale).toContain('not a publishability conclusion');
 expect(result).not.toHaveProperty('pitch');
 expect(incompletePublication('literature')).toMatchObject({failurePhase:'literature'});
 expect(incompletePublication('literature')).not.toHaveProperty('searchedAt');
});

it('only routes exact official Zenodo files while allowing established provider identifiers',()=>{
 expect(workshopCitationTarget('zip','https://zenodo.org/records/13147787/files/Multi_Class_Dataset.zip?download=1')?.provider).toBe('zenodo');
 expect(workshopCitationTarget('zip','https://zenodo.org/api/records/13147787/files/Multi_Class_Dataset.zip/content')?.provider).toBe('zenodo');
 for(const value of ['https://example.org/data.zip','https://zenodo.org/records/13147787','https://zenodo.org.evil.net/records/13147787/files/data.zip','https://x@zenodo.org/records/123/files/data.zip'])
  expect(workshopCitationTarget('zip',value)).toBeNull();
 expect(workshopCitationTarget('kaggle','owner/repository')?.provider).toBe('kaggle');
 expect(workshopCitationTarget('huggingface','owner/repository')?.provider).toBe('huggingface');
});
it('accepts non-classifier comparisons but not snapshot scores or ungrouped comparisons',()=>{
 expect(recordedWorkshopComparison({...checked,kind:'dataset_correction'})).toContain('dataset_correction');
 expect(recordedWorkshopComparison({...checked,kind:'alternate_task'})).toContain('alternate_task');
 expect(recordedWorkshopComparison({...checked,independentUnits:4})).toBe('');
 expect(recordedWorkshopComparison({accuracy:.9})).toBe('');
 expect(groundWorkshopAssessment(base,[paper],true,comparison).status).toBe('needs_review');
 expect(assess(base,[{...paper,basis:'source_citation'}],true,comparison).status).toBe('needs_review');
});
