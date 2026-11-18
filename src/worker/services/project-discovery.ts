import {discoverPublicDatasets} from '../adapters/public-datasets';
import {inspectMetadata} from './dataset-preflight';
import {sourceSpec} from '../../shared/projects';

export class DiscoveryError extends Error {
 constructor(message:string,readonly status:502|504=502){super(message);}
}
const MAX_BODY=4*1024*1024;
const clean=(value:unknown,max=2000)=>typeof value==='string'?value.slice(0,max):'';
export async function discoverProjects(provider:'kaggle'|'huggingface'|'zenodo'|'uci',query:string,limit:number,cursor?:string){
 if(provider==='zenodo'||provider==='uci'){try{return await discoverPublicDatasets(provider,query,limit,cursor);}catch(error){throw new DiscoveryError(error instanceof Error?error.message:'Public metadata search failed');}}
 const url=new URL(provider==='kaggle'?'https://www.kaggle.com/api/v1/datasets/list':'https://huggingface.co/api/datasets');
 url.searchParams.set('search',query);
 if(provider==='kaggle')url.searchParams.set('page',cursor&&/^\d+$/.test(cursor)?cursor:'1');
 else{url.searchParams.set('filter','task_categories:image-classification');url.searchParams.set('limit',String(limit));url.searchParams.set('full','true');if(cursor)url.searchParams.set('cursor',cursor);}
 const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),15000);
 try{
  // No user-supplied host, credentials, redirects, dataset files or remote code.
  const response=await fetch(url,{headers:{Accept:'application/json'},redirect:'manual',signal:controller.signal});
  if(!response.ok){await response.body?.cancel();throw new DiscoveryError(`Public ${provider} metadata is unavailable (HTTP ${response.status}).`);}
  if(!response.headers.get('content-type')?.toLowerCase().includes('application/json')){await response.body?.cancel();throw new DiscoveryError('Provider returned non-JSON metadata; no datasets were imported.');}
  if(Number(response.headers.get('content-length')??0)>MAX_BODY){await response.body?.cancel();throw new DiscoveryError('Provider metadata exceeded the 4 MiB response limit.');}
  const reader=response.body?.getReader();if(!reader)throw new DiscoveryError('Provider returned empty metadata.');
  const chunks:Uint8Array[]=[];let size=0;
  while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>MAX_BODY){await reader.cancel();throw new DiscoveryError('Provider metadata exceeded the 4 MiB response limit.');}chunks.push(value);}
  const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
  let data:unknown;try{data=JSON.parse(new TextDecoder().decode(bytes));}catch{throw new DiscoveryError('Provider returned invalid JSON metadata.');}
  if(!Array.isArray(data))throw new DiscoveryError('Provider returned an unexpected metadata format.');
  const candidates=[];const seen=new Set<string>();let gated=0;
  for(const item of data){
   if(!item||typeof item!=='object')continue;
   if(item.private===true||(item.gated&&item.gated!=='false')){gated++;continue;}
   const repository=provider==='kaggle'?item.ref:item.id;
   if(!sourceSpec.safeParse({provider,repository}).success||seen.has(repository))continue;seen.add(repository);
   const card=item.cardData??{};
   const license=provider==='kaggle'?item.licenseName??item.license:card.license??item.tags?.find((tag:unknown)=>typeof tag==='string'&&tag.startsWith('license:'))?.slice(8);
   const totalBytes=provider==='kaggle'?item.totalBytes:undefined;
   const preflightReason=inspectMetadata(provider,item,{provider,repository}).reason;
   candidates.push({name:clean(provider==='kaggle'?item.title:card.pretty_name,200)||repository,repository,provider,url:provider==='kaggle'?`https://www.kaggle.com/datasets/${repository}`:`https://huggingface.co/datasets/${repository}`,description:clean(item.description??item.subtitle??card.description),...(preflightReason?{preflightReason}:{}),license:clean(Array.isArray(license)?license.join(', '):license,300)||'Not specified',...(typeof totalBytes==='number'&&Number.isSafeInteger(totalBytes)&&totalBytes>=0?{bytes:totalBytes}:{})});
   if(candidates.length>=limit)break;
  }
  let nextCursor:string|null=null;
  if(provider==='kaggle'&&data.length)nextCursor=String(Number(cursor??1)+1);
  if(provider==='huggingface'){const next=response.headers.get('link')?.match(/<([^>]+)>;\s*rel="next"/);if(next){const u=new URL(next[1]);if(u.origin===url.origin&&u.pathname===url.pathname)nextCursor=u.searchParams.get('cursor');}}
  return {candidates,nextCursor,warning:'Public metadata only. Image classification structure, category counts, download access and license suitability have not been verified.'+(!cursor&&provider==='kaggle'?' Results show the first page of search matches.':'')+(gated?' Gated/private entries were excluded.':'')};
 }catch(error){if(controller.signal.aborted)throw new DiscoveryError('Public metadata search timed out after 15 seconds.',504);if(error instanceof DiscoveryError)throw error;console.error(JSON.stringify({event:'project_discovery_failed',provider,type:error instanceof Error?error.name:'unknown',message:error instanceof Error?error.message.slice(0,200):'Unknown provider failure'}));throw new DiscoveryError('Could not retrieve public provider metadata.');}
 finally{clearTimeout(timer);}
}
