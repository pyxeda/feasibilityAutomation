import {describe,expect,it,vi} from 'vitest';
import {decideAssignment,workshopExperimentEvidence,type WorkshopEvidence} from '../src/shared/assignment-readiness';
import {assignmentReport,assignmentStatus,verifyMetrics} from '../src/worker/services/assignment-readiness';
import {sourceCitations} from '../src/worker/adapters/dataset-citations';
import type {Env} from '../src/worker/types';
const sha='a'.repeat(64);
function evidence():WorkshopEvidence{return workshopExperimentEvidence.parse({
 schemaVersion:1,projectId:'p1',sourceRunId:'r1',snapshotKey:'runs/f1/dataset.zip',title:'Synthetic workshop case',pitch:'Test measurement robustness',question:'Does calibration preserve performance?',hypothesis:'Calibrated measurements improve paired performance',methodology:'Fixed group-disjoint holdout and a matched baseline',knowledgeShare:'Balance group risk and average benefit',
 dataset:{identity:'Synthetic public data',url:'https://example.com/dataset',reference:'https://example.com/source',license:'CC0',snapshotSha256:sha,licenseVerified:true},
 priorWork:{citations:[{title:'Prior prior work',url:'https://example.com/paper',overlap:'Prior work used a different task'}],difference:'Different task and independently verified setting',review:'distinct',assessment:'Grounded qualitative comparison'},
 experiment:{status:'completed',protocol:'fixed-1',split:'Fixed independent groups',splitSha256:sha,holdoutSize:100,comparisonUnit:'group',independentUnits:10,samePairs:true,groupLeakageChecked:true,baseline:{name:'macro F1',value:.7},alternative:{name:'macro F1',value:.8},benefitInterval:[.06,.13],preregisteredGate:'Minimum five absolute points',gatePassed:true,direction:'higher',minImportantBenefit:.05,metricsArtifact:'workshop/evidence/p1/'+sha+'.json',metricsSha256:sha,limitations:'Retrospective simulation only.'},
 venue:{name:'IEEE Synthetic',track:'Robustness Workshop',cfp:'https://example.com/official-cfp',deadline:'2027-01-05',verifiedAt:'2026-12-15T00:00:00Z',fit:'Track description matches robustness study'},
 exploration:{attempted:2,alternativesExhausted:true,scope:'Two pre-specified approaches tested.'},
 application:'Application and delivery',nextSteps:'Document protocol and reproduce externally.',tie:{basis:'public_ml',submittedAt:'2026-12-16T08:00:00Z'}
 });}
const day='2026-12-17';
const row=(e:WorkshopEvidence)=>({id:'p1',name:'Test',subject_area:'Test',current_run_id:'r1',dataset_key:'runs/f1/dataset.zip',assigned_to:null,verified_origin:1,rejected_origin:0,evidence_state:'ready' as const,evidence_json:JSON.stringify(e)});
describe('assignment readiness is evidence gated',()=>{
 it('requires comparable paired measurements, an open workshop, distinct contribution and actual TIE start',()=>{
  expect(decideAssignment(evidence(),day)).toMatchObject({state:'ready',expiry:'2027-03-16'});
  for(const test of [
   (x:WorkshopEvidence)=>{x.experiment.groupLeakageChecked=false;},
   (x:WorkshopEvidence)=>{x.experiment.status='failed';},
   (x:WorkshopEvidence)=>{x.venue=null;},
   (x:WorkshopEvidence)=>{x.venue!.track='Main track';},
   (x:WorkshopEvidence)=>{x.venue!.deadline='2026-12-16';},
   (x:WorkshopEvidence)=>{x.tie.submittedAt=null;},
   (x:WorkshopEvidence)=>{x.priorWork.review='unresolved';},
   (x:WorkshopEvidence)=>{x.experiment.benefitInterval=[.21,.25];},
   (x:WorkshopEvidence)=>{x.experiment.alternative.name='Different metric';},
   (x:WorkshopEvidence)=>{x.dataset.licenseVerified=false;},
  ]){const e=evidence();test(e);expect(decideAssignment(e,day).state).toBe('inconclusive');}
 });
 it('only treats exhausted evaluated exploration as failed, never an interrupted experiment',()=>{
  const e=evidence();e.priorWork.review='overlap';
  expect(decideAssignment(e,day).state).toBe('failed');
  e.exploration.alternativesExhausted=false;expect(decideAssignment(e,day).state).toBe('inconclusive');
  e.exploration.alternativesExhausted=true;e.experiment.status='blocked';expect(decideAssignment(e,day).state).toBe('inconclusive');
 });
 it('fences new runs, hash mismatches and technical-only, high-scoring projects',async()=>{
  const e=evidence(),r=row(e);
  expect(assignmentStatus({...r,current_run_id:'new-run'},day).state).toBe('needs_evidence');
  expect(assignmentStatus({...r,verified_origin:0,rejected_origin:1},day).state).toBe('failed');
  expect(assignmentStatus({...r,evidence_state:null,evidence_json:null},day).state).toBe('not_screened');
  expect(assignmentStatus({...r,evidence_state:'inconclusive'},day).state).toBe('needs_evidence');
  const x=e.experiment, proof={schemaVersion:1,projectId:e.projectId,sourceRunId:e.sourceRunId,snapshotKey:e.snapshotKey,snapshotSha256:e.dataset.snapshotSha256,
   protocol:x.protocol,splitSha256:x.splitSha256,holdoutSize:x.holdoutSize,independentUnits:x.independentUnits,metric:x.baseline.name,baseline:x.baseline.value,alternative:x.alternative.value,benefitInterval:x.benefitInterval,samePairs:x.samePairs,groupLeakageChecked:x.groupLeakageChecked};
  const bytes=new TextEncoder().encode(JSON.stringify(proof));
  const env={ARTIFACTS:{get:vi.fn(async()=>({size:bytes.length,arrayBuffer:async()=>bytes.buffer}))}} as unknown as Env;
  expect(await verifyMetrics(env,e)).toBe(false);
  e.experiment.metricsSha256=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(n=>n.toString(16).padStart(2,'0')).join('');
  expect(await verifyMetrics(env,e)).toBe(true);
  e.experiment.alternative.value=.99;expect(await verifyMetrics(env,e)).toBe(false);
 });
 it('emits only six template sections with honest TIE and evidence state',()=>{
  const e=evidence();e.tie.submittedAt=null;e.experiment.status='failed';
  const text=assignmentReport(e,assignmentStatus(row(e),day));
  expect(text.match(/^# .+/gm)).toEqual(['# Publication Feasibility','# Research Question and Methodology','# Knowledge Share','# Dataset and Completed Work','# Test Results','# Application and Submission Readiness']);
  expect(text).toContain('No completed result. No numbers are reported.');
  expect(text).toContain('Calculated expiry: Unassessed');
 });
 it('recognizes only the verified exact UC Merced mirror',async()=>{
  const f=vi.fn(async()=>new Response('',{status:503}));
  expect(await sourceCitations('huggingface','torchgeo/ucmerced',f)).toMatchObject({status:'verified_snapshot',papers:[{basis:'source_citation',year:2010}]});
  expect(f).not.toHaveBeenCalled();
  expect(await sourceCitations('huggingface','another/ucmerced',f)).toMatchObject({status:'unavailable',papers:[]});
 });
});
