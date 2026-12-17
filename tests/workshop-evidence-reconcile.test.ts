import {it,expect,vi} from 'vitest';
import {reconcileWorkshopEvidence,type FrozenReceipt,type MeasuredReceipt} from '../src/worker/services/workshop-evidence-reconcile';

const job='a'.repeat(32), lease='b'.repeat(8)+'-bbbb-4bbb-8bbb-'+'b'.repeat(12);
const root='workshop/jobs/'+job+'/'+lease+'/';
const artifactKey=root+'results.json';
const enc=new TextEncoder();
const digest=async (b:Uint8Array<ArrayBuffer>)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)),n=>n.toString(16).padStart(2,'0')).join('');
const dataAudit={holdoutSize:12,independentUnits:6,baseline:.6,alternative:.72,benefitInterval:[.06,.18] as [number,number]};
const audit={...dataAudit,trainSize:24,trainUnits:6};
const mem=(bytes:Uint8Array<ArrayBuffer>,size=bytes.length)=>({size,body:new ReadableStream<Uint8Array>({start(c){c.enqueue(bytes);c.close();}})});
async function fixture(change:Record<string,unknown>={}){
 const pred=enc.encode('prediction fixture'), split=enc.encode('split fixture'), manifest=enc.encode('manifest fixture');
 const [p,s,m]=await Promise.all([digest(pred),digest(split),digest(manifest)]);
 const a='1'.repeat(64);
 const result=enc.encode(JSON.stringify({version:1,archive_sha256:a,manifest_sha256:m,grouped:true,splits_disjoint:true,
  train_n:24,test_n:12,train_groups:6,test_groups:6,artifacts:{'predictions.csv':p,'split.csv':s},...change}));
 const receipt:MeasuredReceipt={resultKey:artifactKey,resultSha256:await digest(result)};
 const plan:FrozenReceipt={id:job,recipe:'paired-image-robustness-v1',archiveSha256:a,manifestSha256:m,
  planSha256:'2'.repeat(64),primaryCondition:'jpeg35',...receipt};
 const objects=new Map([[artifactKey,result],[root+'predictions.csv',pred],[root+'split.csv',split],['workshop/input/manifests/'+m+'.csv',manifest]]);
 const options={
  planForResult:vi.fn(async (_:string):Promise<FrozenReceipt|null>=>plan),
  getObject:vi.fn(async (key:string)=>objects.has(key)?mem(objects.get(key)!):null),
  verify:vi.fn(async (_:unknown):Promise<typeof audit|null>=>audit),
  persist:vi.fn(async (_job:string,_write:unknown)=>true)
 };
 return {options,plan,objects,receipt,hashes:[p,s,m]};
}
it('passes bounded selected objects and preserves the frozen metric condition and hashes',async()=>{
 const {options,receipt,plan,hashes:[p,s,m]}=await fixture();
 expect(await reconcileWorkshopEvidence(job,receipt,options)).toBe('recorded');
 expect(options.verify).toHaveBeenCalledWith(expect.objectContaining({primaryCondition:'jpeg35',frozenManifest:expect.objectContaining({sha256:m})}));
 expect(options.persist).toHaveBeenCalledOnce();
 expect(options.persist).toHaveBeenCalledWith(job,{...dataAudit,resultSha256:receipt.resultSha256,planSha256:plan.planSha256,condition:'jpeg35',splitSha256:s,predictionsSha256:p});
});
it('skips artifact reads if no preregistered plan remains current',async()=>{
 const {options,receipt}=await fixture();
 options.planForResult.mockResolvedValue(null);
 expect(await reconcileWorkshopEvidence(job,receipt,options)).toBe('no_plan');
 expect(options.getObject).not.toHaveBeenCalled();
});
it('rejects a foreign, malformed, cross-lease, or stale receipt before reading artifacts',async()=>{
 const {options,receipt}=await fixture();
 expect(await reconcileWorkshopEvidence(job,{...receipt,resultKey:artifactKey.replace(job,'3'.repeat(32))},options)).toBe('invalid');
 expect(await reconcileWorkshopEvidence(job,{...receipt,resultKey:artifactKey.replace(lease,'4'.repeat(32))},options)).toBe('invalid');
 expect(await reconcileWorkshopEvidence(job,{...receipt,resultSha256:'3'.repeat(64)},options)).toBe('stale');
 expect(options.getObject).not.toHaveBeenCalled();
});
it('rejects tampered result, split, predictions and frozen manifest independently',async()=>{
 const f=await fixture();
 for(const key of f.objects.keys()){
  const original=f.objects.get(key)!;
  f.objects.set(key,enc.encode('substituted '+key));
  expect(await reconcileWorkshopEvidence(job,f.receipt,f.options)).toBe('invalid');
  f.objects.set(key,original);
 }
 expect(f.options.verify).not.toHaveBeenCalled();
 expect(f.options.persist).not.toHaveBeenCalled();
});
it('rejects missing data, oversized reports, stream-length lies and inconsistent independent-unit counts',async()=>{
 const f=await fixture();
 f.options.getObject.mockResolvedValueOnce(null);
 expect(await reconcileWorkshopEvidence(job,f.receipt,f.options)).toBe('invalid');
 const bytes=f.objects.get(artifactKey)!;
 f.options.getObject.mockResolvedValueOnce(mem(bytes,1_000_001));
 expect(await reconcileWorkshopEvidence(job,f.receipt,f.options)).toBe('invalid');
 f.options.getObject.mockResolvedValueOnce(mem(bytes,bytes.length-1));
 expect(await reconcileWorkshopEvidence(job,f.receipt,f.options)).toBe('invalid');
 f.options.verify.mockResolvedValueOnce({...audit,independentUnits:5});
 expect(await reconcileWorkshopEvidence(job,f.receipt,f.options)).toBe('invalid');
 expect(f.options.persist).not.toHaveBeenCalled();
});
it('preserves scientific no-pass for decisioning; retry after temporary failures keeps the same hashes',async()=>{
 const f=await fixture();
 f.options.getObject.mockRejectedValueOnce(new Error('transient read'));
 await expect(reconcileWorkshopEvidence(job,f.receipt,f.options)).rejects.toThrow('transient read');
 f.options.verify.mockResolvedValue({...audit,alternative:.56,benefitInterval:[-.08,-.02]});
 f.options.persist.mockResolvedValueOnce(false);
 expect(await reconcileWorkshopEvidence(job,f.receipt,f.options)).toBe('stale');
 expect(await reconcileWorkshopEvidence(job,f.receipt,f.options)).toBe('recorded');
 expect(f.options.persist.mock.calls[0]).toEqual(f.options.persist.mock.calls[1]);
});
