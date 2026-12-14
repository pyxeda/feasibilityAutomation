import type {Env} from '../types';

type UnknownRecord=Record<string,unknown>;
function asObject(input:unknown):UnknownRecord{
 try{const value=typeof input==='string'?JSON.parse(input):input;return value&&typeof value==='object'&&!Array.isArray(value)?value as UnknownRecord:{};}catch{return {};}
}

export async function holdoutFingerprint(input:unknown){
 const {holdout,train}=asObject(input);
 if(!Array.isArray(holdout)||!holdout.length||holdout.length>100000||!Array.isArray(train)||!train.length)return null;
 const valid=(value:unknown)=>typeof value==='string'&&/^[0-9a-f]{64}$/i.test(value);
 const fit=new Set<string>();
 for(const row of train){const {sha256}=asObject(row);if(!valid(sha256))return null;fit.add((sha256 as string).toLowerCase());}
 const seen=new Set<string>(),rows:string[]=[];
 for(const row of holdout){
  const {sha256,category}=asObject(row);
  if(!valid(sha256)||typeof category!=='string'||!category.trim()||category.length>512)return null;
  const digest=(sha256 as string).toLowerCase();
  if(seen.has(digest)||fit.has(digest))return null;
  seen.add(digest);rows.push(JSON.stringify([digest,category]));
 }
 const data=new TextEncoder().encode('holdout-v1\n'+rows.sort().join('\n'));
 const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',data));
 return {fingerprint:Array.from(bytes,x=>x.toString(16).padStart(2,'0')).join(''),count:rows.length};
}

export async function runComparison(env:Env,run:{id:string;result?:unknown;status:string}){
 const result=asObject(run.result);
 const method=result.protocol==='feature-screen-v1'||(result.architecture==='resnet18'&&String(result.classifier).includes('ridge'))
  ?'Frozen screening · ResNet-18 + ridge':result.architecture==='resnet152'?'Full fine-tuning · ResNet-152':'Evaluation method unverified';
 let holdout:null|Awaited<ReturnType<typeof holdoutFingerprint>>=null;
 if(run.status==='completed'){
  try{
   const manifest=await env.ARTIFACTS.get('runs/'+run.id+'/manifest.json');
   if(manifest){
    if(manifest.size<=8_000_000)holdout=await holdoutFingerprint(JSON.parse(await manifest.text()));
    else await manifest.body.cancel();
   }
  }catch{/* Missing or unreadable legacy provenance is never treated as a match. */}
 }
 return {method,holdout};
}
