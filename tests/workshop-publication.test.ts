import {describe,expect,it} from 'vitest';
import {groundWorkshopAssessment,incompletePublication,reviewMetrics} from '../src/worker/services/workshop-publication';
import type {WorkshopAssessment} from '../src/shared/workshop-publication';
import type {ResearchPaper} from '../src/shared/research';
const paper:ResearchPaper={id:'P1',title:'Study',year:2026,url:'https://doi.org/10.1000/test',abstract:'Abstract',venue:'Workshop',basis:'use_evidence',evidence:'We report experiments with the exact dataset.'};
const base:WorkshopAssessment={status:'promising',rationale:'Compared to P1',pitch:'Controlled comparison',experiment:'Fixed site holdout',validation:'tested',evidenceIds:['P1'],comparableRunEvidence:'balancedAccuracy":0.9'};
describe('IEEE workshop gate',()=>{
 it('keeps a source-backed tested angle with traceable results',()=>expect(groundWorkshopAssessment(base,[paper],true,'{"balancedAccuracy":0.9}').status).toBe('promising'));
 it('does not treat a proposed experiment as a publishable result',()=>expect(groundWorkshopAssessment({...base,validation:'proposed'},[paper],true,'balancedAccuracy":0.9').status).toBe('needs_review'));
 it('rejects fabricated studies even when they only appear in prose',()=>expect(groundWorkshopAssessment({...base,rationale:'See P40'},[paper],true,'balancedAccuracy":0.9').status).toBe('needs_review'));
 it('does not fail a project on mentions or unavailable literature',()=>{
  expect(groundWorkshopAssessment({...base,status:'poor'},[{...paper,basis:'mention'}],true,'balancedAccuracy":0.9').status).toBe('needs_review');
  expect(groundWorkshopAssessment({...base,status:'poor'},[paper],false,'balancedAccuracy":0.9').status).toBe('needs_review');
 });
 it('demands direct same-dataset evidence and a traceable result for a poor case',()=>{
  expect(groundWorkshopAssessment({...base,status:'poor'},[paper],true,'balancedAccuracy":0.9').status).toBe('poor');
  expect(groundWorkshopAssessment({...base,status:'poor'},[paper],true,'different').status).toBe('needs_review');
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
