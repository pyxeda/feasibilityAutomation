/** Paired-image-robustness-v1 evidence verification. No I/O beyond hashing caller-supplied bytes. */
const CONDITIONS=['clean','jpeg10','jpeg35','half','quarter'] as const;
export type PairedCondition=typeof CONDITIONS[number];
type Artifact={bytes:Uint8Array<ArrayBuffer>;sha256:string};
type Split={member:string;label:string;group:string;isTest:boolean};
const ROW_CAP=2400, BYTE_CAP=2_000_000, REPS=511;
export class InvalidPairedImageEvidence extends Error{
 constructor(why:string){super('Invalid paired evidence: '+why);this.name='InvalidPairedImageEvidence';}
}
function ensure(x:unknown,why:string):asserts x{if(!x)throw new InvalidPairedImageEvidence(why);}
async function rows(a:Artifact,header:string[],max:number){
 ensure(a.bytes.byteLength>0&&a.bytes.byteLength<=BYTE_CAP,'artifact size');
 ensure(/^[a-f0-9]{64}$/.test(a.sha256),'trusted digest format');
 // Snapshot mutable input, then hash and decode the same bytes.
 const bytes=new Uint8Array(a.bytes);
 const digest=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(b=>b.toString(16).padStart(2,'0')).join('');
 ensure(digest===a.sha256,'artifact digest mismatch');
 let text:string;
 try{text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}
 catch(e){if(e instanceof TypeError)throw new InvalidPairedImageEvidence('invalid UTF-8');throw e;}
 const out:string[][]=[]; let row:string[]=[],cell='',mode:'start'|'plain'|'quoted'|'end'='start';
 function field(){ensure(row.length<header.length,'field count');row.push(cell);cell='';mode='start';}
 function record(){field();ensure(row.length===header.length,'field count');out.push(row);ensure(out.length<=max+1,'row cap');row=[];}
 for(let i=0;i<text.length;i++){
  const c=text[i];
  if(mode==='quoted'){
   if(c==='"'){if(text[i+1]==='"'){cell+='"';i++;}else mode='end';}
   else {ensure(c.charCodeAt(0)>=32&&c!=='\x7f','control character');cell+=c;}
  }else if(c===','){field();}
  else if(c==='\n'||(c==='\r'&&text[i+1]==='\n')){if(c==='\r')i++;record();}
  else if(c==='"'&&mode==='start'){mode='quoted';}
  else{ensure(c!=='"'&&mode!=='end'&&c.charCodeAt(0)>=32&&c!=='\x7f','invalid CSV field');cell+=c;mode='plain';}
  ensure(cell.length<=300,'field cap');
 }
 ensure(mode!=='quoted','unterminated quote');
 if(row.length||mode!=='start')record();
 ensure(out.shift()?.every((c,i)=>c===header[i]),'schema');
 return out;
}
export async function verifyPairedImageEvidence(input:{split:Artifact;predictions:Artifact;primaryCondition:PairedCondition;frozenManifest?:Artifact}){
 ensure(CONDITIONS.includes(input.primaryCondition),'unknown primary condition');
 const [s,p,m]=await Promise.all([rows(input.split,['member','label','group','split'],ROW_CAP),rows(input.predictions,['condition','member','label','baseline','augmented'],ROW_CAP*5),input.frozenManifest?rows(input.frozenManifest,['member','label','group','split'],ROW_CAP):undefined]);
 const samples=new Map<string,Split>(),groups=new Map<string,boolean>();
 const counts=[new Map<string,Set<string>>(),new Map<string,Set<string>>()];const classCounts=[new Map<string,number>(),new Map<string,number>()];
 for(const [member,label,group,split] of s){
  ensure(member.trim()===member&&member.length>0&&!samples.has(member),'duplicate or missing member');
  ensure(label.trim()===label&&label.length>0&&label.length<=81,'invalid label');
  ensure(group.trim()===group&&group.length>0&&group.length<=121&&(split==='train'||split==='test'),'invalid source group or split');
  const isTest=split==='test', part=isTest?1:0;
  ensure(!groups.has(group)||groups.get(group)===isTest,'source group overlaps partitions');
  groups.set(group,isTest);samples.set(member,{member,label,group,isTest});
  const set=counts[part].get(label)??new Set<string>();set.add(group);counts[part].set(label,set);
  classCounts[part].set(label,(classCounts[part].get(label)??0)+1);
 }
 if(m){
  ensure(m.length===samples.size,'frozen manifest member count');
  const seen=new Set<string>();
  const csvGuard=(v:string)=>/^[=+@-]/.test(v)?"'"+v:v;
  const hasSplit=m.some(r=>r[3]!=='');
  for(const [member,label,group,split] of m){
   const key=csvGuard(member),sample=samples.get(key);
   ensure(!seen.has(key)&&sample?.label===csvGuard(label)&&sample?.group===csvGuard(group),'split identity differs from frozen manifest');
   ensure(hasSplit?split===(sample.isTest?'test':'train'):split==='','split assignment differs from frozen manifest');
   seen.add(key);
  }
 }
 const labelList=[...counts[0].keys()].sort();
 ensure(labelList.length>=2&&labelList.length<=50&&counts[1].size===labelList.length,'class set mismatch');
 for(const l of labelList)for(const i of [0,1])ensure((counts[i].get(l)?.size??0)>=2&&(classCounts[i].get(l)??0)>=4,'insufficient groups/examples per class');
 const test=[...samples.values()].filter(v=>v.isTest);
 const testGroups=[...groups].filter(([,v])=>v).map(([g])=>g).sort();
 ensure(testGroups.length>=5,'fewer than five independent held-out groups');
 const labelIndex=new Map(labelList.map((l,i)=>[l,i])), groupIndex=new Map(testGroups.map((g,i)=>[g,i]));
 const index=new Map(CONDITIONS.map(c=>[c,new Map<string,[number,number]>] as const));
 ensure(p.length===test.length*CONDITIONS.length,'incomplete pairs');
 for(const [c,member,label,baseline,augmented] of p){
  const map=index.get(c as PairedCondition), sample=samples.get(member);
  const b=labelIndex.get(baseline),a=labelIndex.get(augmented);
  ensure(map&&sample?.isTest&&sample.label===label&&b!==undefined&&a!==undefined&&!map.has(member),'invalid or duplicate matched pair');
  map.set(member,[b,a]);
 }
 function macroF1(v:Int32Array,offset:number){
  let total=0;
  for(let i=0;i<labelList.length;i++){const j=i*5,den=v[j]+v[j+offset];if(den)total+=2*v[j+offset+1]/den;}
  return total/labelList.length;
 }
 const metrics=Object.fromEntries(CONDITIONS.map(condition=>{
  const map=index.get(condition)!, summary=new Int32Array(labelList.length*5);
  const grouped=condition===input.primaryCondition?testGroups.map(()=>new Map<number,number>()):undefined;
  let accurateGroupBase=0,accurateGroupAug=0;
  const correct=testGroups.map(()=>[0,0,0]);
  for(const x of test){
   const predicted=map.get(x.member);ensure(predicted,'missing condition/member pair');
   const [b,a]=predicted,y=labelIndex.get(x.label)!;
   const gi=groupIndex.get(x.group)!;const v=correct[gi];v[0]++;v[1]+=Number(y===b);v[2]+=Number(y===a);
   const events=[5*y,5*b+1,5*a+3];if(y===b)events.push(5*y+2);if(y===a)events.push(5*y+4);
   for(const n of events){summary[n]++;const g=grouped?.[gi];if(g)g.set(n,(g.get(n)??0)+1);}
  }
  for(const [n,b,a] of correct){accurateGroupBase+=b/n;accurateGroupAug+=a/n;}
  const baselineMacroF1=macroF1(summary,1),augmentedMacroF1=macroF1(summary,3);
  // Resample complete source groups in matched pairs. Group ordering and PRNG are fixed.
  let deltaMacroF1ClusterCI95:[number,number]|null=null;
  if(grouped){
   const sparse=grouped.map(g=>Array.from(g).sort(([a],[b])=>a-b));
   const boot:number[]=[];let rng=0x49694d31;
   for(let i=0;i<REPS;i++){
    const res=new Int32Array(summary.length);
    for(let j=0;j<sparse.length;j++){
     rng^=rng<<13;rng^=rng>>>17;rng^=rng<<5;
     for(const [k,n] of sparse[(rng>>>0)%sparse.length])res[k]+=n;
    }
    boot.push(macroF1(res,3)-macroF1(res,1));
   }
   boot.sort((a,b)=>a-b);deltaMacroF1ClusterCI95=[boot[Math.floor(.025*(REPS-1))],boot[Math.ceil(.975*(REPS-1))]];
  }
  return [condition,{baselineMacroF1,augmentedMacroF1,deltaMacroF1:augmentedMacroF1-baselineMacroF1,
   baselineGroupMeanAccuracy:accurateGroupBase/testGroups.length,augmentedGroupMeanAccuracy:accurateGroupAug/testGroups.length,
   deltaMacroF1ClusterCI95}];
 }));
 return {recipe:'paired-image-robustness-v1' as const,splitSha256:input.split.sha256,predictionsSha256:input.predictions.sha256,
  frozenManifestSha256:input.frozenManifest?.sha256??null,
  primaryCondition:input.primaryCondition,trainCount:s.length-test.length,testCount:test.length,trainGroupCount:groups.size-testGroups.length,
  testGroupCount:testGroups.length,labels:labelList,samplesPerTestGroup:testGroups.map(group=>test.filter(x=>x.group===group).length),
  method:'paired-source-group-percentile-bootstrap-v1' as const,bootstrapReplicates:REPS,metrics};
}
