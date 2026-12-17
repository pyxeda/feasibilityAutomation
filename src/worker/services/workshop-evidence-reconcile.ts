import {z} from 'zod';

const sha=z.string().regex(/^[a-f0-9]{64}$/);
const jobIdPattern=/^(?:[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/;
const resultSchema=z.object({
 version:z.literal(1),archive_sha256:sha,manifest_sha256:sha,grouped:z.literal(true),splits_disjoint:z.literal(true),
 train_n:z.number().int().min(8).max(2400),test_n:z.number().int().min(8).max(2400),
 train_groups:z.number().int().min(2),test_groups:z.number().int().min(5),
 artifacts:z.object({'predictions.csv':sha,'split.csv':sha}).strict(),
}).strip();
export type Condition='clean'|'jpeg10'|'jpeg35'|'half'|'quarter';
export type FrozenReceipt={id:string;recipe:string;archiveSha256:string;manifestSha256:string;resultKey:string;resultSha256:string;planSha256:string;primaryCondition:Condition};
export type MeasuredReceipt={resultKey:string;resultSha256:string};
export type PairedMeasurement={holdoutSize:number;independentUnits:number;baseline:number;alternative:number;benefitInterval:[number,number]};
export type BoundedArtifact={bytes:Uint8Array<ArrayBuffer>;sha256:string};
type Inputs={split:BoundedArtifact;predictions:BoundedArtifact;frozenManifest:BoundedArtifact;primaryCondition:Condition};
type Write=PairedMeasurement&{resultSha256:string;planSha256:string;condition:Condition;splitSha256:string;predictionsSha256:string};
type VerifiedMeasurement=PairedMeasurement&{trainSize:number;trainUnits:number};
type Options={
 planForResult:(jobId:string)=>Promise<FrozenReceipt|null|undefined>;
 getObject:(key:string)=>Promise<Pick<R2ObjectBody,'body'|'size'>|null>;
 verify:(inputs:Inputs)=>Promise<VerifiedMeasurement|null>;
 persist:(jobId:string,measurement:Write)=>Promise<boolean>;
};
type Outcome='no_plan'|'invalid'|'recorded'|'stale';

const digest=async (bytes:Uint8Array<ArrayBuffer>)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
async function checkedObject(get:Options['getObject'],key:string,expected:string,cap:number):Promise<BoundedArtifact|null>{
 const obj=await get(key);
 if(!obj)return null;
 if(!Number.isSafeInteger(obj.size)||obj.size<1||obj.size>cap){await obj.body.cancel().catch(()=>{});return null;}
 const bytes=new Uint8Array(obj.size);
 const reader=obj.body.getReader();
 let offset=0;
 try{
  while(true){
   const chunk=await reader.read();
   if(chunk.done)break;
   if(offset+chunk.value.byteLength>obj.size)return null;
   bytes.set(chunk.value,offset);offset+=chunk.value.byteLength;
  }
 }finally{await reader.cancel().catch(()=>{});}
 return offset===obj.size&&await digest(bytes)===expected?{bytes,sha256:expected}:null;
}

/** Reconcile only the saved completed receipt. Missing plan/artifacts and rejected science are not timeouts or training failures. */
export async function reconcileWorkshopEvidence(jobId:string,receipt:MeasuredReceipt,options:Options):Promise<Outcome>{
 if(!jobIdPattern.test(jobId)||!sha.safeParse(receipt.resultSha256).success)return 'invalid';
 const prefix='workshop/jobs/'+jobId+'/';
 if(!receipt.resultKey.startsWith(prefix)||!/^workshop\/jobs\/[a-f0-9-]+\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\/results\.json$/.test(receipt.resultKey))return 'invalid';
 const plan=await options.planForResult(jobId);
 if(!plan)return 'no_plan';
 if(plan.id!==jobId||plan.recipe!=='paired-image-robustness-v1'||plan.resultKey!==receipt.resultKey||plan.resultSha256!==receipt.resultSha256||
    ![plan.planSha256,plan.archiveSha256,plan.manifestSha256].every(s=>sha.safeParse(s).success))return 'stale';
 const results=await checkedObject(options.getObject,receipt.resultKey,receipt.resultSha256,1_000_000);
 if(!results)return 'invalid';
 let raw:unknown;
 try{raw=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(results.bytes));}catch{return 'invalid';}
 const parsed=resultSchema.safeParse(raw);
 if(!parsed.success)return 'invalid';
 const r=parsed.data;
 if(r.archive_sha256!==plan.archiveSha256||r.manifest_sha256!==plan.manifestSha256||r.train_n+r.test_n>2400||
    r.train_groups>r.train_n||r.test_groups>r.test_n)return 'invalid';
 const artifactsPrefix=receipt.resultKey.slice(0,-'results.json'.length);
 const [split,predictions,frozenManifest]=await Promise.all([
  checkedObject(options.getObject,artifactsPrefix+'split.csv',r.artifacts['split.csv'],2_000_000),
  checkedObject(options.getObject,artifactsPrefix+'predictions.csv',r.artifacts['predictions.csv'],2_000_000),
  checkedObject(options.getObject,'workshop/input/manifests/'+plan.manifestSha256+'.csv',plan.manifestSha256,512_000),
 ]);
 if(!split||!predictions||!frozenManifest)return 'invalid';
 const measurement=await options.verify({split,predictions,frozenManifest,primaryCondition:plan.primaryCondition});
 if(!measurement||measurement.holdoutSize!==r.test_n||measurement.independentUnits!==r.test_groups||
    measurement.trainSize!==r.train_n||measurement.trainUnits!==r.train_groups)return 'invalid';
 const {trainSize:_train,trainUnits:_trainUnits,...paired}=measurement;
 return await options.persist(jobId,{...paired,resultSha256:receipt.resultSha256,planSha256:plan.planSha256,
  condition:plan.primaryCondition,splitSha256:split.sha256,predictionsSha256:predictions.sha256})?'recorded':'stale';
}
