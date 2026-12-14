import {describe,expect,it} from 'vitest';
import {holdoutFingerprint,runComparison} from '../src/worker/services/run-comparison';
import type {Env} from '../src/worker/types';
const row=(c:string,category='legal')=>({sha256:c.repeat(64),category,path:'/private/secret.png'});
const sample={train:[row('a')],holdout:[row('b'),row('c','illegal')]};
describe('Saved holdout comparisons',()=>{
 it('is order and path independent while sensitive to image identity and label',async()=>{
  const expected=await holdoutFingerprint(sample);
  expect(expected?.fingerprint).toMatch(/^[0-9a-f]{64}$/);
  expect(await holdoutFingerprint({...sample,holdout:[...sample.holdout].reverse().map(r=>({...r,path:'/other',sha256:r.sha256.toUpperCase()}))})).toEqual(expected);
  expect(await holdoutFingerprint({...sample,holdout:[row('b'),row('d','illegal')]})).not.toEqual(expected);
  expect(await holdoutFingerprint({...sample,holdout:[row('b'),row('c','legal')]})).not.toEqual(expected);
 });
 it('does not verify incomplete, duplicated or contaminated split manifests',async()=>{
  for(const holdout of [[],[row('a')],[row('b'),row('b')],[row('z')],[{category:'legal'}]])expect(await holdoutFingerprint({...sample,holdout})).toBeNull();
  expect(await holdoutFingerprint({holdout:sample.holdout})).toBeNull();
 });
 it('returns just the aggregate evidence and distinguishes actual methods',async()=>{
  const env={ARTIFACTS:{get:async()=>({size:500,text:async()=>JSON.stringify(sample)})}} as unknown as Env;
  const run={id:'sample',status:'completed',result:{protocol:'feature-screen-v1'}};
  const response=await runComparison(env,run);
  expect(response).toEqual({holdout:{count:2,fingerprint:expect.any(String)},method:'Frozen screening · ResNet-18 + ridge'});
  expect(JSON.stringify(response)).not.toContain('/private');
  const empty={ARTIFACTS:{get:async()=>null}} as unknown as Env;
  expect(await runComparison(empty,{...run,result:{architecture:'resnet152'}})).toEqual({method:'Full fine-tuning · ResNet-152',holdout:null});
 });
});
