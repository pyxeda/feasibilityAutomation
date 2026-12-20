import {afterEach,describe,expect,it,vi} from 'vitest';
import {fetchReportText,inferReportMetadata,reportDraft,staffReportMetadata} from '../src/worker/services/report-intake';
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
 it('reads only the fixed Google export and refuses foreign redirects',async()=>{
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

it('ignores generic report covers and classifies distinctive dataset titles without guessing among conflicting cues',async()=>{
 const {uploadTitle}=await import('../src/worker/services/report-intake');
 const names=['Agriculture & food security','Astronomy & space science'];
 expect(uploadTitle('Mars_surface_frost-20261216T015519Z-1-001.zip')).toBe('Mars surface frost');
 expect(uploadTitle('dataset.zip')).toBe('');
 expect(reportDraft('Publication Feasibility Study\n\nMars surface frost detection\n\nWe use crop images as an analogy.',names)).toMatchObject({title:'Mars surface frost detection',domain:names[1]});
 expect(reportDraft('Mars surface frost and plant disease images',names).domain).toBe('');
});

it('does not treat case-only category duplicates as competing categories',()=>{
 expect(reportDraft('Classifying lunar craters',['Astronomy & space science','ASTRONOMY & SPACE SCIENCE']).domain.toLowerCase()).toBe('astronomy & space science');
});

it('only follows signed export redirects on the narrowly scoped Google download host',async()=>{
 const f=vi.fn().mockResolvedValueOnce(new Response(null,{status:302,headers:{location:'https://doc-00-test.googleusercontent.com/export/example'}}))
  .mockResolvedValueOnce(new Response('Report Text',{headers:{'content-type':'text/plain'}}));
 vi.stubGlobal('fetch',f);
 expect(await fetchReportText(url)).toBe('Report Text');
 expect(f).toHaveBeenCalledTimes(2);
 const f2=vi.fn().mockResolvedValue(new Response(null,{status:302,headers:{location:'https://accounts.google.com/signin'}}));
 vi.stubGlobal('fetch',f2);
 await expect(fetchReportText(url)).rejects.toThrow(/without sign-in/);
 expect(f2).toHaveBeenCalledTimes(1);
});
it('accepts semantic metadata only with report-derived, verbatim evidence and a catalog category',async()=>{
 const quote='We train classifiers on a single open institutional archive of sound recordings.';
 const report='Feasibility Study\n\n'+quote;
 const model=vi.fn().mockResolvedValue({response:JSON.stringify({title:'Music instrument classification',titleQuote:quote,category:'Arts, music & sports',categoryQuote:quote,basis:'public_ml',basisQuote:quote})});
 const r=await inferReportMetadata({AI:{run:model}} as never,report,['Arts, music & sports']);
 expect(r).toMatchObject({title:'Music instrument classification',domain:'Arts, music & sports',basis:'public_ml',basisEvidence:quote});
 model.mockResolvedValue({response:JSON.stringify({title:'Fake result',titleQuote:'not in this report',category:'New category',categoryQuote:quote,basis:'custom_data',basisQuote:'fabricated evidence'})});
 expect(await inferReportMetadata({AI:{run:model}} as never,report,['Biology & drug discovery'])).toMatchObject({title:'',domain:'',basis:null});
});

it('extracts only title and category for a restricted-topic report, without invoking AI or recording its technical evidence',async()=>{
 const model=vi.fn();
 const report='Project Title: Rocket guidance review\nTIE basis: one public dataset + machine learning + planned hardware\n\nProject report with private details.';
 const r=await inferReportMetadata({AI:{run:model}} as never,report,['Rockets and Parachutes']);
 expect(r).toMatchObject({title:'Rocket guidance review',domain:'Rockets and Parachutes',summary:'',basis:null,basisEvidence:''});
 expect(model).not.toHaveBeenCalled();
});

it.each(['EVOS','KUB-STONEX','HIVERESILIENCE'])('ignores %s staff-template cover labels and joins wrapped headlines',banner=>{
 const source=banner+' / PUBLICATION FEASIBILITY\nREPORT\nRadiograph Stone Detection\vwith a CPU Budget\nCASE FOR PUBLISHABILITY\nThe project investigates screening.';
 expect(reportDraft(source,['Healthcare & medical imaging'])).toMatchObject({title:'Radiograph Stone Detection with a CPU Budget',domain:'Healthcare & medical imaging'});
});

it('uses a recognizable public dataset slug as a provisional title without treating it as report evidence',async()=>{
 const model=vi.fn();
 const result=await staffReportMetadata({AI:{run:model}} as never,['Astronomy & space science'],{datasetUrl:'https://huggingface.co/datasets/example/lunar-crater-images'});
 expect(result).toMatchObject({title:'lunar crater images',domain:'Needs classification',basis:null});
 expect(model).not.toHaveBeenCalled();
});
