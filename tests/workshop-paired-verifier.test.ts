import {describe,expect,it} from 'vitest';
import {verifyPairedImageEvidence as verify} from '../src/worker/services/workshop-paired-verifier';
const sha=async (s:string)=>{
 const bytes=new TextEncoder().encode(s);
 return {bytes,sha256:[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(b=>b.toString(16).padStart(2,'0')).join('')};
};
const csv=(rows:string[][])=>rows.map(r=>r.map(x=>'"'+x.replaceAll('"','""')+'"').join(',')).join('\r\n')+'\r\n';
const conditions=['clean','jpeg10','jpeg35','half','quarter'];
const fixture=()=>{
 const s=[['member','label','group','split']], p=[['condition','member','label','baseline','augmented']];
 for(let g=0;g<8;g++)for(const label of ['a','b'])for(let i=0;i<2;i++){
  const member=JSON.stringify([g,label,i]);
  s.push([member,label,'g'+g,g<2?'train':'test']);
  if(g>=2)for(const c of conditions)p.push([c,member,label,label==='a'?'b':'a',label]);
 }
 return {s,p};
};
async function evidence(f=fixture()){return {split:await sha(csv(f.s)),predictions:await sha(csv(f.p)),primaryCondition:'jpeg10' as const};}
describe('verifyPairedImageEvidence',()=>{
 it('recomputes matched grouped macro-F1/CI; handles commas/quotes/CRLF and stable result',async()=>{
  const f=fixture();const r=await verify(await evidence(f));
  const v=r.metrics.jpeg10;
  expect(r).toMatchObject({trainCount:8,testCount:24,trainGroupCount:2,testGroupCount:6});
  expect(v).toEqual({baselineMacroF1:0,augmentedMacroF1:1,deltaMacroF1:1,baselineGroupMeanAccuracy:0,augmentedGroupMeanAccuracy:1,deltaMacroF1ClusterCI95:[1,1]});
  expect(r.metrics.clean.deltaMacroF1ClusterCI95).toBeNull();
  const shuffled={s:[f.s[0],...f.s.slice(1).reverse()],p:[f.p[0],...f.p.slice(1).reverse()]};
  const replay=await verify(await evidence(shuffled));
  expect(replay.metrics).toEqual(r.metrics);
 });
 it('weights whole source groups for group-mean accuracy, not individual images',async()=>{
  const f=fixture();
  for(let n=0;n<8;n++){
   const member='extra'+n;f.s.push([member,'a','g2','test']);
   for(const c of conditions)f.p.push([c,member,'a','a','b']);
  }
  const m=(await verify(await evidence(f))).metrics.jpeg10;
  expect(m.baselineGroupMeanAccuracy).toBeCloseTo((8/12)/6);
  expect(m.augmentedGroupMeanAccuracy).toBeCloseTo((5+4/12)/6);
  expect(m.deltaMacroF1ClusterCI95![0]).toBeLessThan(m.deltaMacroF1ClusterCI95![1]);
 });
 it('rejects a changed byte before interpreting CSV',async()=>{
  const e=await evidence();e.predictions.bytes[0]^=1;
  await expect(verify(e)).rejects.toThrow('artifact digest mismatch');
 });
 it('rejects duplicate pair even if total rows still match',async()=>{
  const f=fixture();f.p[f.p.length-1]=f.p[1];
  await expect(verify(await evidence(f))).rejects.toThrow('invalid or duplicate matched pair');
 });
 it('rejects missing condition and mismatched recorded label',async()=>{
  const a=fixture();a.p.pop();await expect(verify(await evidence(a))).rejects.toThrow('incomplete pairs');
  const b=fixture();b.p[1][2]='b';await expect(verify(await evidence(b))).rejects.toThrow('invalid or duplicate matched pair');
 });
 it('rejects predicting any train member or unknown class',async()=>{
  const a=fixture();a.p[1][1]=a.s[1][0];await expect(verify(await evidence(a))).rejects.toThrow('invalid or duplicate matched pair');
  const b=fixture();b.p[1][3]='c';await expect(verify(await evidence(b))).rejects.toThrow('invalid or duplicate matched pair');
 });
 it('rejects cross-split source leakage even with recomputed hashes',async()=>{
  const f=fixture();f.s[1][2]='g2';
  await expect(verify(await evidence(f))).rejects.toThrow('source group overlaps partitions');
 });
 it('binds byte-verified metrics to the exact frozen curator manifest',async()=>{
  const f=fixture(),e=await evidence(f),frozenManifest=await sha(csv(f.s));
  expect((await verify({...e,frozenManifest})).frozenManifestSha256).toBe(frozenManifest.sha256);
  f.s[2][2]='other-group';
  await expect(verify({...e,frozenManifest:await sha(csv(f.s))})).rejects.toThrow('split identity differs from frozen manifest');
  f.s[2][2]='g0';f.s[2][3]='test';
  await expect(verify({...e,frozenManifest:await sha(csv(f.s))})).rejects.toThrow('split assignment differs from frozen manifest');
 });
 it('rejects missing source groups and malformed CSV',async()=>{
  const f=fixture();f.s[1][2]='';
  await expect(verify(await evidence(f))).rejects.toThrow('invalid source group');
  const e=await evidence();e.split=await sha('"split,whatever');
  await expect(verify(e)).rejects.toThrow('unterminated quote');
 });
});
