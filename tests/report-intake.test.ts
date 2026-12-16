import {afterEach,describe,expect,it,vi} from 'vitest';
import {fetchReportText,reportDraft} from '../src/worker/services/report-intake';
import {reportIntakeInput} from '../src/shared/feasibility-library';

afterEach(()=>vi.unstubAllGlobals());
const url='https://docs.google.com/document/d/abcdefgh_123456/edit';
const dataset='https://example.com/dataset';
describe('two-link report intake',()=>{
 it('accepts just the two links but rejects credential-bearing dataset URLs and unsupported report hosts',()=>{
  expect(reportIntakeInput.safeParse({reportUrl:url,datasetUrl:dataset}).success).toBe(true);
  expect(reportIntakeInput.safeParse({reportUrl:url,datasetUrl:dataset+'?access_token=abcd'}).success).toBe(false);
  expect(reportIntakeInput.safeParse({reportUrl:'https://docs.google.com.example.com/document/d/abcdefgh_123456/edit',datasetUrl:dataset}).success).toBe(false);
 });
 it('accepts a stable Drive file link without fetching its bytes',async()=>{
  const pdf='https://drive.google.com/file/d/abcdefgh_123456/view?usp=sharing';
  expect(reportIntakeInput.parse({reportUrl:pdf,datasetUrl:dataset,excerpt:'Example'}).reportUrl).toBe('https://drive.google.com/file/d/abcdefgh_123456/view');
  const f=vi.fn();vi.stubGlobal('fetch',f);
  await expect(fetchReportText(pdf)).rejects.toThrow(/local PDF/);
  expect(f).not.toHaveBeenCalled();
 });
 it('extracts title, canonical domain and modality without approving scientific outcome',()=>{
  const result=reportDraft('Missing Band Reconstruction in Hyperspectral Biofilm Images\n\nThis feasibility study tests reconstructed pixel intensities on held-out images.', ['Biology & drug discovery','Astronomy & space science']);
  expect(result).toMatchObject({title:'Missing Band Reconstruction in Hyperspectral Biofilm Images',domain:'Biology & drug discovery',modalities:['Image'],outcome:'not_assessed',performedBy:''});
 });
 it('leaves unsupported domain and modality unsettled',()=>{
  expect(reportDraft('An exploratory study\nDomain: Unlisted team name',['Astronomy & space science'])).toMatchObject({domain:'',modalities:[]});
 });
 it('reads only the fixed Google export and refuses redirects',async()=>{
  const f=vi.fn().mockResolvedValue(new Response('Example report',{headers:{'content-type':'text/plain'}}));vi.stubGlobal('fetch',f);
  expect(await fetchReportText(url)).toBe('Example report');
  expect(String(f.mock.calls[0][0])).toBe('https://docs.google.com/document/d/abcdefgh_123456/export?format=txt');
  expect(f.mock.calls[0][1]).toMatchObject({redirect:'manual'});
  f.mockResolvedValue(new Response(null,{status:302,headers:{Location:'https://example.net/'}}));
  await expect(fetchReportText(url)).rejects.toThrow(/without sign-in/);
  expect(f).toHaveBeenCalledTimes(2);
 });
});

it('uses positive, explicit TIE basis evidence and preserves unknowns',()=>{
 const r=reportDraft('Landfill\nModalities: Image, Text\nTIE basis: two merged public datasets + ML + planned hardware',[]);
 expect(r).toMatchObject({basis:'merged_ml_hw',modalities:['Image','Text']});
 expect(reportDraft('One public dataset may be useful; further work is needed.',[]).basis).toBeNull();
});
