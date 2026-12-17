import {describe,it,expect,vi} from 'vitest';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {publicationBasis,searchPublications,synthesizeResearch} from '../src/worker/adapters/research';
import {datasetSource,datasetType,PrimaryMetric} from '../src/client/workspace/DatasetMetadata';
import {DetailedMetrics} from '../src/client/run-summary';
describe('research evidence and metadata',()=>{
 it('distinguishes experimental use, mention and related work conservatively',()=>{
  expect(publicationBasis('Flowers benchmark','We evaluated our model on Flowers images.','Flowers dataset').basis).toBe('use_evidence');
  expect(publicationBasis('Flowers benchmark','We will evaluate Flowers in future work.','Flowers').basis).toBe('mention');
  expect(publicationBasis('Review of Flowers','','Flowers').basis).toBe('mention');
  expect(publicationBasis('Other research','Our approach uses animals.','Flowers').basis).toBe('related');
 });
 it('retains historical dataset evidence, filters broad mismatches, deduplicates DOIs and excludes future publications',async()=>{
  const work=(title:string,year=2026)=>({DOI:'10.1234/'+title,title:[title],published:{'date-parts':[[year]]},type:'journal-article',abstract:'We evaluated Flowers using a model.'});
  const fetcher=vi.fn(async()=>Response.json({message:{items:[work('Flowers',2010),work('Unrelated'),work('Flowers future',2030)],'total-results':200}}));
  const result=await searchPublications(['Flowers','Flowers image classification'],new Date('2026-11-17'),fetcher as any);
  expect(result.papers.some(p=>p.title==='Flowers'&&p.year===2010)).toBe(true);expect(result.papers.some(p=>p.year===2030)).toBe(false);expect(new Set(result.papers.map(p=>p.url)).size).toBe(result.papers.length);
  expect(fetcher.mock.calls[0]).toBeDefined();expect(result.examined).toBe(6);expect(result.totalResults).toBe(400);
 });
 it('rejects fabricated AI publication references and provider errors',async()=>{
  const idea={title:'A',gap:'B',evidenceIds:['P99'],novelty:'C',experiment:'D',codexPrompt:'E'};
  await expect(synthesizeResearch({AI:{run:async()=>({response:JSON.stringify({summary:'A',covered:'B',futureWork:'C',limitations:'D',ideas:[idea,idea]})})}} as any,{},[])).rejects.toThrow('Unverified');
  await expect(searchPublications(['Flowers'],new Date(),async()=>new Response('',{status:429}))).rejects.toThrow('429');
 });
 it('provides safe source links and image modality without inventing a tabular or regression capability',()=>{
  expect(datasetSource({source_provider:'kaggle',source_repository:'owner/data'})).toBe('https://www.kaggle.com/datasets/owner/data');
  expect(datasetSource({source_spec:'{"provider":"zip","repository":"javascript:alert(1)"}'})).toBeNull();
  expect(datasetSource({source_provider:'upload',dataset_key:'snapshot'},[{dataset_key:'snapshot',provenance:'{"sourceUrl":"https://zenodo.org/records/123"}'}])).toBe('https://zenodo.org/records/123');
  expect(datasetType({dataset_key:'snapshot'})).toBe('Images');expect(datasetType({})).toBe('Unverified');
  const html=renderToStaticMarkup(createElement(PrimaryMetric,{dataset:{id:'dataset',accuracy:0}}));expect(html).toContain('?tab=results');expect(html).toContain('Accuracy 0.0%');
 });
 it('renders class metrics and actual/predicted confusion counts accessibly',()=>{
  const html=renderToStaticMarkup(createElement(DetailedMetrics,{metrics:{perClass:[{category:'A',precision:.5,recall:1,f1:.67,support:2},{category:'B',precision:1,recall:.5,f1:.67,support:2}],confusionMatrix:[[2,0],[1,1]]}}));
  expect(html).toContain('Per-class metrics');expect(html).toContain('Rows: actual');expect(html).toContain('50.0%');expect(html).toContain('scope="row"');
 });
});
import {researchName} from '../src/worker/services/research';
it('searches the dataset name without its provider namespace',()=>{expect(researchName('jonathan-roberts1/EuroSAT')).toBe('EuroSAT');expect(researchName('Brain Tumor Images')).toBe('Brain Tumor');});
it('accepts validated structured Workers AI output and requests schema-constrained generation',async()=>{
 const idea={title:'Test',gap:'Unverified gap',evidenceIds:[],novelty:'Candidate',experiment:'Fixed split',codexPrompt:'Inspect code first'};
 const output={summary:'Summary',covered:'No evidence',futureWork:'Not reported',limitations:'Metadata only',ideas:[idea,idea]};const run=vi.fn(async()=>({response:output}));
 expect(await synthesizeResearch({AI:{run}} as any,{},[])).toEqual(output);expect((run.mock.calls[0] as any)[1].response_format.type).toBe('json_schema');
});
import {researchTopic} from '../src/worker/services/research';
it('uses a shorter topic search when a long catalog title has no literal literature match',()=>{expect(researchTopic('DRIVE Digital Retinal Images for Vessel Extraction')).toBe('Retinal Vessel');expect(researchTopic('Brain Tumor Classification (MRI)')).toBe('Brain Tumor');});
it('keeps broader fallback matches related rather than claiming dataset use',async()=>{
 let call=0;const fetcher=vi.fn(async()=>{call++;if(call===1)return new Response('',{status:429});return Response.json({meta:{count:call===2?0:1},results:call===2?[]:[{id:'https://openalex.org/W1',display_name:'Brain Tumor study',publication_year:2026,type:'article',doi:'https://doi.org/10.1234/test'}]});});
 const result=await searchPublications(['Brain Tumor MRI Benchmark','Brain Tumor'],new Date('2026-11-17'),fetcher as any);expect(result.provider).toBe('OpenAlex');expect(result.papers).toHaveLength(1);expect(result.papers[0].basis).toBe('related');expect(result.queries).toHaveLength(2);
});
import {groundResearch} from '../src/worker/services/research';
it('does not report invented future work or suggest laboratory work for image classification',()=>{
 const idea={title:'Astroglia',gap:'Unknown',evidenceIds:['P1'],novelty:'Candidate',experiment:'Design a study using experimental and computational methods',codexPrompt:'Collect new tissue and segment images'};
 const output=groundResearch({summary:'Metadata',covered:'Related work',futureWork:'Authors suggest training CNNs',limitations:'Unverified',ideas:[idea,idea]},[],{name:'Retina',subject_area:'Healthcare'});
 expect(output.futureWork).toContain('No explicit');expect(output.ideas).toHaveLength(3);expect(output.ideas[0].codexPrompt).toContain('stop if they are folder/source identifiers');expect(output.ideas.map(i=>i.experiment).join(' ')).not.toContain('Collect new tissue');expect(output.ideas.every(i=>i.evidenceIds.length===0)).toBe(true);
});
it('keeps a metadata-only split audit and measured label correction without treating either as a classifier',()=>{
 const idea={title:'Paired split audit',gap:'Unknown',evidenceIds:[],novelty:'Candidate',experiment:'Compare duplicate leakage counts for the same frozen observations under the published and grouped splits.',codexPrompt:'Use only released metadata and identifiers; do not train.'};
 const correction={...idea,title:'Annotation correction',experiment:'Compare label agreement before and after correction against the same verified independent reference cases.'};
 const unsafe={...idea,title:'Exploit development'};
 const output=groundResearch({summary:'Metadata',covered:'Related work',futureWork:'Not reported',limitations:'Unverified',ideas:[idea,correction,unsafe]},[],{name:'Source',subject_area:'Research'});
 expect(output.ideas).toHaveLength(3);
 expect(output.ideas.slice(0,2)).toEqual([idea,correction]);
 expect(output.ideas[2].codexPrompt).toContain('reuse rights');
});
