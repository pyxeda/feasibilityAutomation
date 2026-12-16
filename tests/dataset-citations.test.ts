import {describe,expect,it,vi} from 'vitest';
import {sourceCitations,withSourceCitations} from '../src/worker/adapters/dataset-citations';
const repository='rizwan123456789/potato-disease-leaf-datasetpld';
const description='Potato leaf disease detection in an early stage is challenging because of variations in crop species, crop diseases symptoms and environmental factors. These factors make it difficult to detect potato leaf diseases in the early stage. In this research, a multi-level deep learning model for potato leaf disease recognition has developed.';
const work={DOI:'10.3390/electronics10172064',title:['Multi-Level Deep Learning Model for Potato Leaf Disease Recognition'],published:{'date-parts':[[2021]]},abstract:'<jats:p>'+description+'</jats:p>',type:'journal-article'};
const transport=(desc:string, ref=repository)=>vi.fn(async (url:string)=>{
 const dest=new URL(url);if(dest.hostname==='api.kaggle.com')return Response.json({ref,description:desc,isPrivate:false});
 if(dest.pathname.includes('10.3390'))return Response.json({message:work});
 return Response.json({message:{items:dest.searchParams.get('query.bibliographic')?.startsWith('multi level')?[work,{...work,DOI:'10.1234/unrelated',abstract:'A related potato leaf benchmark.'}]:[]}});
 });
describe('dataset card citations',()=>{
 it('uses a distinctive card phrase to verify an older original reference even when the general search misses it',async()=>{
  const fetcher=transport(description);
  const r=await sourceCitations('kaggle',repository,fetcher as unknown as typeof fetch);
  expect(r).toMatchObject({status:'matched',papers:[{title:work.title[0],year:2021,basis:'source_citation',url:'https://doi.org/10.3390/electronics10172064',sourceUrl:'https://www.kaggle.com/datasets/'+repository,evidence:expect.stringContaining('not verified')}]});
  expect(withSourceCitations({papers:r.papers,provider:'Crossref'},r).papers).toHaveLength(1);
  expect(fetcher.mock.calls.map(([url])=>new URL(url).hostname)).toEqual(['api.kaggle.com','api.crossref.org','api.crossref.org']);
 });
 it('resolves explicit citation DOIs through the fixed scholarly registry and never opens card links',async()=>{
  const fetcher=transport('Citation: https://doi.org/10.3390/electronics10172064\nVisit http://169.254.169.254/secrets');
  const r=await sourceCitations('kaggle',repository,fetcher as unknown as typeof fetch);
  expect(r.papers[0]?.evidence).toContain('cites this DOI');
  expect(fetcher.mock.calls.map(([url])=>new URL(url).hostname)).toEqual(['api.kaggle.com','api.crossref.org']);
 });
 it('reports the pinned exact-source snapshot only if the live provider is unavailable',async()=>{
  const fail=vi.fn(async()=>new Response('temporarily unavailable',{status:503}));
  expect(await sourceCitations('kaggle',repository,fail as unknown as typeof fetch)).toMatchObject({status:'verified_snapshot',papers:[{evidence:expect.stringContaining('could not be rechecked')}]});
  expect(await sourceCitations('kaggle','another/potato-disease-leaf-datasetpld',fail as unknown as typeof fetch)).toMatchObject({status:'unavailable',papers:[]});
 });
 it('rejects untrusted hosts, mismatched cards and vague overlap',async()=>{
  const fetcher=transport(description,'unrelated/project');
  expect((await sourceCitations('kaggle','../../etc',fetcher as unknown as typeof fetch)).status).toBe('unsupported');
  expect(fetcher).not.toHaveBeenCalled();
  expect((await sourceCitations('kaggle','someone/other-dataset',fetcher as unknown as typeof fetch)).status).toBe('unavailable');
  expect(fetcher).toHaveBeenCalledTimes(1);
  const generic=transport('In this research, a multi-level deep learning model for potato leaf disease recognition has developed. '.repeat(5));
  expect((await sourceCitations('kaggle',repository,generic as unknown as typeof fetch)).papers).toEqual([]);
 });
});

it('retains directly verified same-dataset ASL evidence even if the Kaggle API is down',async()=>{
 const offline=async()=>new Response('Unavailable',{status:503});
 const result=await sourceCitations('kaggle','rahulmakwana/american-sign-language-recognition',offline as typeof fetch);
 expect(result).toMatchObject({status:'verified_snapshot',papers:[{
  url:'https://doi.org/10.1038/s41598-025-09643-2',basis:'use_evidence',evidence:expect.stringContaining('comparability with this run are not verified')
 }]});
 expect((await sourceCitations('kaggle','different/american-sign-language-recognition',offline as typeof fetch)).papers).toHaveLength(0);
});
