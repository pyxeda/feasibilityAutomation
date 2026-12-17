import {reviewedWorkshopIdeas} from '../src/worker/services/workshop-reviewed-seeds';
import {describe,expect,it} from 'vitest';
import {qualifiedWorkshopIdeas,reviewCriterion,groundWorkshopAssessment,checkedWorkshopReceipt,incompletePublication,recordedWorkshopComparison,reviewMetrics,workshopCitationTarget} from '../src/worker/services/workshop-publication';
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
 const descriptor={...paper,basis:'source_citation' as const,sourceUrl:'https://zenodo.org/records/5'};
 expect(assess(base,[descriptor],true,comparison).status).toBe('promising');
 expect(assess({...base,status:'poor'},[descriptor],true,comparison).status).toBe('needs_review');
});

it('requires current authenticated paired receipts and rejects changed or legacy artifacts',async()=>{
 const hash=async(s:string)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),x=>x.toString(16).padStart(2,'0')).join('');
 const h='a'.repeat(64), snapshot='runs/f/dataset.zip', required={schemaVersion:1,projectId:'p1',sourceRunId:'r1',snapshotKey:snapshot};
 const receiptFields={protocol:'paired-image-robustness-v1',splitSha256:h,holdoutSize:100,independentUnits:10,samePairs:true,groupLeakageChecked:true,benefitInterval:[.06,.13]};
 const artifact=JSON.stringify({...required,...receiptFields,snapshotSha256:h,manifestSha256:h,resultSha256:h,planSha256:h,registeredAt:'2026-12-16T04:00:00Z',metric:'macro F1',baseline:.7,alternative:.8});
 const fingerprint=await hash(artifact);
 const evidence=JSON.stringify({...required,title:'Fixture',pitch:'Pitch',question:'Question',hypothesis:'Hypothesis',methodology:'Protocol',knowledgeShare:'Knowledge',
  dataset:{identity:'Synthetic',url:'https://example.com/data',reference:'https://example.com/paper',license:'CC0',snapshotSha256:h,licenseVerified:true},
  priorWork:{citations:[{title:'Prior',url:'https://example.com/paper',overlap:'Same dataset'}],difference:'Distinct scope',review:'distinct',assessment:'Review'},
  experiment:{...receiptFields,status:'completed',split:'Independent sites',comparisonUnit:'site',baseline:{name:'macro F1',value:.7},alternative:{name:'macro F1',value:.8},preregisteredGate:'Five points',gatePassed:true,direction:'higher',minImportantBenefit:.05,metricsArtifact:'workshop/evidence/p1/'+fingerprint+'.json',metricsSha256:fingerprint,limitations:'Fixed condition only'},
  venue:null,exploration:{attempted:1,alternativesExhausted:false,scope:'Single trial'},application:'Application',nextSteps:'Next steps',tie:{basis:'public_ml',submittedAt:null}});
 const scope={projectId:'p1',runId:'r1'};
 const row={state:'ready',snapshot_key:snapshot,archive_sha256:h,manifest_sha256:h,result_sha256:h,plan_sha256:h,registered_at:'2026-12-16T04:00:00Z',evidence_json:evidence,evidence_sha256:await hash(evidence)};
 const trusted=await checkedWorkshopReceipt(row,artifact,scope);
 expect(trusted).toMatchObject({comparison:expect.stringContaining('"baseline":0.7,"alternative":0.8'),mayRecommend:false,mayReject:false});
 expect(await checkedWorkshopReceipt(row,artifact.replace('0.8','0.9'),scope)).toBeNull();
 expect(await checkedWorkshopReceipt({...row,plan_sha256:'b'.repeat(64)},artifact,scope)).toBeNull();
 expect(await checkedWorkshopReceipt({...row,evidence_json:evidence+' '},artifact,scope)).toBeNull();
 expect(await checkedWorkshopReceipt(row,artifact,{...scope,runId:'new-run'})).toBeNull();
 const legacy=evidence.replace('paired-image-robustness-v1','unknown-recipe');
 expect(await checkedWorkshopReceipt({...row,evidence_json:legacy,evidence_sha256:await hash(legacy)},artifact,scope)).toBeNull();
});

it('keeps creative proposals separate from results and only after verified provenance and exact cited evidence',()=>{
 const original={...paper,basis:'source_citation' as const,sourceUrl:'https://zenodo.org/records/100'};
 const idea={title:'Measure the upload tradeoff',contribution:'Unlike P1, quantify whether bandwidth-aware sampling changes the decision.',experiment:'Freeze an error threshold and compare a fixed byte-budget baseline on paired held-out sites.',closestPriorIds:['P1']};
 expect(qualifiedWorkshopIdeas([idea],[original],false)).toEqual([]);
 expect(qualifiedWorkshopIdeas([idea],[{...original,basis:'mention'}],true)).toEqual([]);
 expect(qualifiedWorkshopIdeas([idea,{...idea,title:'Repeated idea!',closestPriorIds:['P9']},{...idea,title:'URL cited here',experiment:'Evaluate every example at https://invalid.example/test.'},{...idea,title:'Invented cited item',experiment:'Test the approach with an invented publication P99.'},idea],[original],true)).toEqual([{...idea,state:'proposed'}]);
});

it('returns a server-authored criterion and concrete evidence request for each review blocker',()=>{
 for(const stage of ['provenance','literature','assessment','worker','experiment','interpretation'] as const){
  const criterion=reviewCriterion(stage);
  expect(criterion.code).toBe(stage);expect(criterion.blocker.length).toBeGreaterThan(20);expect(criterion.nextEvidence.length).toBeGreaterThan(30);
 }
 expect(incompletePublication('assessment').reviewCriterion).toEqual(reviewCriterion('assessment'));
});

it('ties reviewed design ideas to the exact archive and original paper',()=>{
 const url='https://zenodo.org/records/18123918/files/landfills-of-portugal-dataset.zip';
 const paper={id:'P1',title:'Example source',url:'https://doi.org/10.1038/s41597-026-08586-1',year:2026,basis:'source_citation' as const,abstract:'',venue:'Scientific Data',evidence:'The original publication describes the exact dataset version.',sourceUrl:url};
 expect(reviewedWorkshopIdeas(url,[paper])).toHaveLength(2);
 expect(reviewedWorkshopIdeas(url+'?download=1',[paper])).toEqual([]);
 expect(reviewedWorkshopIdeas(url,[{...paper,basis:'use_evidence'}])).toEqual([]);
 expect(reviewedWorkshopIdeas(url,[{...paper,url:'https://doi.org/10.1038/s41597-026-00000-1'}])).toEqual([]);
});

it('rejects the same experiment under different proposal titles',()=>{
 const original={...paper,basis:'source_citation' as const,sourceUrl:'https://zenodo.org/records/100'};
 const idea={title:'Evaluate the fixed byte budget',contribution:'Quantify whether sampling changes the paired decision on existing data.',experiment:'Freeze an error threshold and compare a fixed byte-budget baseline on paired held-out sites.',closestPriorIds:['P1']};
 expect(qualifiedWorkshopIdeas([idea,{...idea,title:'Compare two sampling regimes'}],[original],true)).toEqual([{...idea,state:'proposed'}]);
});
