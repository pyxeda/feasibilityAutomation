import {describe,expect,it} from 'vitest';
import {buildFeasibilityPdf,buildFeasibilityNotebook,type FeasibilityDeliverableInput} from '../src/worker/services/feasibility-deliverables';
const decode=(data:Uint8Array)=>new TextDecoder().decode(data);
const base:FeasibilityDeliverableInput={datasetName:'Cats (and dogs)',runId:'run-123',createdAt:'2026-12-01T08:00:00.000Z',measuredAccuracy:1,qualityThreshold:.8,
 results:{holdoutMetrics:{accuracy:1,macro:{precision:.95,recall:.9,f1:.925},confusionMatrix:[[9,0],[0,9]]},sampling:{finalTrainImages:158},
  config:{seed:42,maxRunSeconds:60,learningRates:[.001],trainingProtocol:'resnet152-v1'}}};
describe('feasibility deliverables',()=>{
 it('writes a bounded ASCII PDF with working cross-reference entries and privacy guidance',()=>{
  const pdf=decode(buildFeasibilityPdf({...base,sourceUrl:'https://example.com/path?token=hidden'}));
  expect(pdf).toContain('Cats \\(and dogs\\)');
  expect(pdf).toContain('Holdout: 18 images');
  expect(pdf).toContain('Macro precision: 95.0%');
  expect(pdf).toContain('Fewer than 30 held-out images');
  expect(pdf).toContain('Source site: https://example.com');
  expect(pdf).not.toContain('token=hidden');
  const start=Number(pdf.match(/startxref\n(\d+)/)?.[1]);expect(pdf.slice(start,start+4)).toBe('xref');
  const entries=pdf.slice(start).split('\n').filter(l=>/^\d{10} 00000 n/.test(l));
  entries.forEach((line,i)=>expect(pdf.slice(Number(line.slice(0,10)))).toMatch(new RegExp('^'+(i+1)+' 0 obj')));
  expect(pdf.length).toBeLessThan(20_000);
 });
 it('builds a Jupyter notebook without embedding raw records or letting metadata enter Python source',()=>{
  const input={...base,datasetName:'<script>alert(7)</script>',results:{...base.results as object,rawRecord:'PRIVATE_DATA'},sourceUrl:'https://user:password@example.com/dataset'};
  const nb=JSON.parse(decode(buildFeasibilityNotebook(input)));
  expect(nb.nbformat).toBe(4);
  expect(nb.cells.map((c:{id:string})=>c.id).length).toBe(new Set(nb.cells.map((c:{id:string})=>c.id)).size);
  const code=nb.cells.filter((c:{cell_type:string})=>c.cell_type==='code').map((c:{source:string})=>c.source).join('\n');
  expect(code).not.toMatch(/alert\(7\)|PRIVATE_DATA|password/);
  expect(code).toContain('subprocess.run([sys.executable');
  expect(code).toContain('requirements.txt');
  expect(code).not.toContain('shell=True');
 });
 it('does not make up a configuration or a holdout result for legacy runs',()=>{
  const input={...base,measuredAccuracy:null,results:{},config:{seed:42,trainingProtocol:'unrecognized',maxRunSeconds:60,learningRates:[.01]}};
  const pdf=decode(buildFeasibilityPdf(input));
  expect(pdf).toContain('Insufficient evidence');
  const notebook=decode(buildFeasibilityNotebook(input));
  expect(JSON.parse(notebook).cells[2].source).toContain('\\"config\\":null');
 });
});

it('puts the evidence and student pitch ahead of the technical metrics',()=>{
 const pdf=new TextDecoder().decode(buildFeasibilityPdf({datasetName:'Example dataset',runId:'smoke-report',createdAt:'2026-12-16T00:00:00Z',measuredAccuracy:.9,qualityThreshold:.8,publication:{status:'promising',result:{rationale:'Comparable prior measurements support this narrow angle.',pitch:'Compare on a clean holdout.',papers:[{title:'Benchmark paper',url:'https://doi.org/10.1234/test?key=secret#frag'}]}}}));
 expect(pdf.indexOf('PUBLICATION CASE')).toBeLessThan(pdf.indexOf('TECHNICAL DECISION'));
 expect(pdf).toContain('Compare on a clean holdout.');
 expect(pdf).toContain('https://doi.org/10.1234/test');
 expect(pdf).not.toContain('key=secret');
});

it('includes each required template section in the downloadable PDF',()=>{
 const pdf=decode(buildFeasibilityPdf({...base,sourceUrl:'https://example.com/private-token?key=secret'}));
 for(const label of ['PUBLICATION CASE','RESEARCH QUESTION AND METHODOLOGY','INPUTS FOR THE MODEL','KNOWLEDGE SHARE',
  'DATASET INFORMATION','PROJECT STEPS AND REPRODUCIBILITY','VALIDATION RESULTS','HELD-OUT RESULTS','STUDY LIMITS AND LEAKAGE AUDIT',
  'APPLICATION POSSIBILITY','POSSIBLE EXTENSIONS','VENUE OPTIONS','SOURCES'])expect(pdf).toContain(label);
 expect(pdf).toContain('Specific venue, submission deadline and TIE: Not recorded');
 expect(pdf).not.toContain('private-token');
});
