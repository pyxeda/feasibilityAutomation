import type {Env} from '../types';
import {WorkshopEvidenceRepository} from '../repositories/workshop-evidence';
import {InvalidPairedImageEvidence,verifyPairedImageEvidence} from './workshop-paired-verifier';
import {reconcileWorkshopEvidence,type MeasuredReceipt} from './workshop-evidence-reconcile';

export async function reconcileCompletedWorkshopJob(env:Env,jobId:string,receipt:MeasuredReceipt){
 const repo=new WorkshopEvidenceRepository(env);
 return reconcileWorkshopEvidence(jobId,receipt,{
  planForResult:async id=>{
   const plan=await repo.planForResult(id);
   return plan?{id,recipe:plan.recipe,archiveSha256:plan.archive_sha256,manifestSha256:plan.manifest_sha256,
    planSha256:plan.planSha256,primaryCondition:plan.plan.condition,resultKey:plan.resultKey,resultSha256:plan.resultSha256}:null;
  },
  getObject:key=>env.ARTIFACTS.get(key),
  verify:async inputs=>{
   try{
    const x=await verifyPairedImageEvidence(inputs),primary=x.metrics[inputs.primaryCondition];
    if(!primary.deltaMacroF1ClusterCI95)return null;
    return {holdoutSize:x.testCount,independentUnits:x.testGroupCount,trainSize:x.trainCount,trainUnits:x.trainGroupCount,
     baseline:primary.baselineMacroF1,alternative:primary.augmentedMacroF1,benefitInterval:primary.deltaMacroF1ClusterCI95};
   }catch(error){if(error instanceof InvalidPairedImageEvidence)return null;throw error;}
  },
  persist:async (id,write)=>!!await repo.persist(id,write),
 });
}
