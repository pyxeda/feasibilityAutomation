import {decideAssignment,workshopExperimentEvidence,type ReadinessState,type WorkshopEvidence} from '../../shared/assignment-readiness';
import {basisLabels,tieBases} from '../../shared/study-publication';
import type {ReadinessRow} from '../repositories/assignment-readiness';
import type {Env} from '../types';
export function evidenceFor(row:ReadinessRow){
 if(!row.evidence_json)return null;
 try{
  const x=workshopExperimentEvidence.safeParse(JSON.parse(row.evidence_json));
  return x.success&&x.data.projectId===row.id&&x.data.sourceRunId===row.current_run_id&&x.data.snapshotKey===row.dataset_key?x.data:null;
 }catch{return null;}
}
export function assignmentStatus(row:ReadinessRow,asOf?:string):{state:ReadinessState;reason:string;expiry:string|null}{
 const result=(state:ReadinessState,reason:string)=>({state,reason,expiry:null});
 if(row.rejected_origin)return result('failed','The readable source did not contain a qualifying reference. Technical scores are unchanged.');
 if(!row.verified_origin)return result('needs_evidence','The dataset’s attributable source has not been verified.');
 if(row.evidence_state==null)return result('not_screened','No completed alternate experiment is recorded for this technical run.');
 const e=evidenceFor(row);
 if(!e)return result('needs_evidence','The stored experiment does not match the current run and dataset snapshot.');
 const decision=decideAssignment(e,asOf);
 return decision.state==='ready'&&row.evidence_state!=='ready'?result('needs_evidence','The measured result is not verified for this run.'):decision;
}
export async function verifyMetrics(env:Env,e:WorkshopEvidence) {
 // R2 is private, written by the trusted runner, never accepted from a browser assertion.
 const obj=await env.ARTIFACTS.get(e.experiment.metricsArtifact);
 if(!obj||obj.size>2*1024*1024)return false;
 const bytes=await obj.arrayBuffer();
 const digest=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(x=>x.toString(16).padStart(2,'0')).join('');
 if(digest!==e.experiment.metricsSha256)return false;
 try {
  const m=JSON.parse(new TextDecoder().decode(bytes)),x=e.experiment;
  return m.schemaVersion===1&&m.projectId===e.projectId&&m.sourceRunId===e.sourceRunId&&m.snapshotKey===e.snapshotKey
   &&m.snapshotSha256===e.dataset.snapshotSha256&&m.protocol===x.protocol&&m.splitSha256===x.splitSha256
   &&m.holdoutSize===x.holdoutSize&&m.independentUnits===x.independentUnits&&m.metric===x.baseline.name
   &&m.baseline===x.baseline.value&&m.alternative===x.alternative.value&&m.benefitInterval?.[0]===x.benefitInterval[0]&&m.benefitInterval?.[1]===x.benefitInterval[1]
   &&m.samePairs===x.samePairs&&m.groupLeakageChecked===x.groupLeakageChecked;
 }catch{return false;}
}
export function assignmentReport(e:WorkshopEvidence,state:ReturnType<typeof assignmentStatus>){
 const x=e.experiment, v=e.venue, t=e.tie;
 return [
  '# Publication Feasibility\n\n'+e.title+'\n\nDecision: '+state.state+' — '+state.reason+'\n\nPaper pitch: '+e.pitch+'\n\nPrimary publication target: '+(v?v.name+' · '+v.track+' · '+v.cfp+' · official deadline '+v.deadline+'\n\nVenue fit: '+v.fit:'No verified target.'),
  '# Research Question and Methodology\n\n'+e.question+'\n\nHypothesis: '+e.hypothesis+'\n\n'+e.methodology+'\n\nSplit: '+x.split+'\n\nEvaluation unit: '+x.comparisonUnit+'\n\nPre-specified test: '+x.preregisteredGate,
  '# Knowledge Share\n\n'+e.knowledgeShare+'\n\nPrior work and overlap:\n'+e.priorWork.citations.map(c=>'- '+c.title+' ('+c.url+'): '+c.overlap).join('\n')+'\n\nProposed contribution: '+e.priorWork.difference+'\n\n'+e.priorWork.assessment,
  '# Dataset and Completed Work\n\n'+e.dataset.identity+' · '+e.dataset.url+'\n\nOriginal reference: '+e.dataset.reference+'\n\nLicense: '+e.dataset.license+(e.dataset.licenseVerified?' (verified)':' (unverified)')+'\n\nSnapshot SHA-256: '+e.dataset.snapshotSha256+'\n\nProtocol: '+x.protocol+' · '+x.status+'\n\nExploration: '+e.exploration.scope,
  '# Test Results\n\n'+(x.status==='completed'?'Baseline '+x.baseline.name+': '+x.baseline.value+'\n\nAlternate '+x.alternative.name+': '+x.alternative.value+'\n\nBenefit interval: ['+x.benefitInterval.join(', ')+'] · '+x.holdoutSize+' paired examples · '+x.independentUnits+' independent units\n\nPaired split SHA-256: '+x.splitSha256+' · metrics SHA-256: '+x.metricsSha256:'No completed result. No numbers are reported.')+'\n\nLimitations: '+x.limitations,
  '# Application and Submission Readiness\n\n'+e.application+'\n\nNext steps: '+e.nextSteps+'\n\nTIE basis: '+(t.submittedAt?basisLabels[t.basis]+' ('+tieBases[t.basis]+' months)':'Unassessed')+'\n\nFeasibility submitted: '+(t.submittedAt??'Unassessed: no confirmed submission timestamp')+'\n\nCalculated expiry: '+(state.expiry??'Unassessed')
 ].join('\n\n---\n\n')+'\n';
}
