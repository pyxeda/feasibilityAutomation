import {z} from 'zod';
export type PublicDatasetCandidate={name:string;repository:string;provider:'zip';url:string;description:string;license:string;bytes?:number;preflightReason?:string};
const text=(v:unknown,max=2000)=>typeof v==='string'?v.replace(/<[^>]*>/g,' ').slice(0,max):'';
const id=z.union([z.number().int().positive(),z.string().regex(/^\d+$/)]);
const zenodoRecord=z.object({id,metadata:z.object({title:z.string(),description:z.string().optional(),access_right:z.string(),resource_type:z.object({type:z.string()}),license:z.object({id:z.string()}).optional()}),files:z.array(z.object({key:z.string(),size:z.number().nonnegative().optional()})).default([])});
const uciRecord=z.object({uci_id:z.number().int().positive(),name:z.string(),repository_url:z.string().url(),abstract:z.string().nullable().optional(),tasks:z.array(z.string()).default([]),characteristics:z.array(z.string()).default([]),additional_info:z.object({summary:z.string().nullable().optional()}).nullable().optional()});
async function official(url:URL,signal:AbortSignal,json=true){
 if(!['https://zenodo.org','https://archive.ics.uci.edu'].includes(url.origin)||url.username||url.password)throw Error('Unapproved metadata host');
 const response=await fetch(url,{redirect:'manual',signal,headers:{Accept:json?'application/json':'text/html','User-Agent':'FeasibilityAutomation/1.0 (https://feasibility.schovia.work)'}});
 if(!response.ok){await response.body?.cancel();throw Error(`Public metadata unavailable (HTTP ${response.status})`);}
 if(json&&!response.headers.get('content-type')?.includes('application/json')&&!(url.origin==='https://archive.ics.uci.edu'&&url.pathname.startsWith('/api/')&&response.headers.get('content-type')?.startsWith('text/plain'))){await response.body?.cancel();throw Error('Provider returned non-JSON metadata');}
 const max=4*1024**2;
 if(Number(response.headers.get('content-length')??0)>max){await response.body?.cancel();throw Error('Provider metadata exceeds 4 MiB');}
 const reader=response.body?.getReader();if(!reader)throw Error('Empty provider response');
 const chunks:Uint8Array[]=[];let size=0;
 for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>max){await reader.cancel();throw Error('Provider metadata exceeds 4 MiB');}chunks.push(value);}
 const bytes=new Uint8Array(size);let offset=0;for(const part of chunks){bytes.set(part,offset);offset+=part.length;}
 const body=new TextDecoder().decode(bytes);return json?JSON.parse(body):body;
}
function zenodoCandidate(raw:unknown):PublicDatasetCandidate|null{
 const parsed=zenodoRecord.safeParse(raw);if(!parsed.success)return null;const r=parsed.data,m=r.metadata;
 if(m.access_right!=='open'||m.resource_type.type!=='dataset')return null;
 const archives=r.files.filter(f=>/\.zip$/i.test(f.key));
 // Multiple archives may encode splits, classes or unrelated datasets. Never pick one silently.
 if(archives.length!==1||!/\b(classif\w*|labels?|categories|classes)\b/i.test(m.title+' '+m.description))return null;
 const file=archives[0];if(!file.key||/[\\/]/.test(file.key))return null;
 return {name:text(m.title,150),provider:'zip',repository:`https://zenodo.org/records/${r.id}/files/${encodeURIComponent(file.key)}?download=1`,url:`https://zenodo.org/records/${r.id}`,description:text(m.description),license:m.license?.id??'Not specified',...(file.size===undefined?{}:{bytes:file.size})};
}
// Resolve an explicitly supplied public record without downloading its archive.
export async function resolveZenodoRecord(recordId:string) {
 if(!/^\d{1,20}$/.test(recordId))return null;
 const raw=await official(new URL('https://zenodo.org/api/records/'+recordId),AbortSignal.timeout(12000));
 const parsed=zenodoRecord.safeParse(raw);
 if(!parsed.success||String(parsed.data.id)!==recordId)return null;
 const {metadata,files}=parsed.data;
 if(metadata.access_right!=='open'||metadata.resource_type.type!=='dataset')return null;
 const archives=files.filter(f=>/\.zip$/i.test(f.key));
 if(archives.length!==1||/[\\/]/.test(archives[0].key))return null;
 return {name:text(metadata.title,150),url:'https://zenodo.org/records/'+recordId+'/files/'+encodeURIComponent(archives[0].key)+'?download=1'};
}
async function uciCandidate(raw:unknown,signal:AbortSignal):Promise<PublicDatasetCandidate|null>{
 const parsed=uciRecord.safeParse(raw);if(!parsed.success)return null;const r=parsed.data;
 const description=text([r.abstract,r.additional_info?.summary].filter(Boolean).join(' '));
 if(!r.tasks.some(t=>/^classification$/i.test(t))||(!r.characteristics.some(t=>/^image$/i.test(t))&&!/\b(jpe?g|png|bmp|pgm|ppm|tiff?)\b/i.test(description)))return null;
 if(/\b(CSV dataset|extracted features|feature vectors|pixel positions)\b/i.test(description))return null;
 const page=new URL(r.repository_url);if(page.origin!=='https://archive.ics.uci.edu'||!page.pathname.startsWith(`/dataset/${r.uci_id}/`))return null;
 const html=await official(page,signal,false) as string;
 const links=[...html.matchAll(/href=["']([^"']+\.zip(?:\?[^"']*)?)["']/gi)].map(m=>{try{return new URL(m[1].replaceAll('&amp;','&'),page);}catch{return null;}}).filter((u):u is URL=>!!u&&u.origin===page.origin&&u.pathname.startsWith(`/static/public/${r.uci_id}/`)&&!u.username&&!u.password);
 const unique=[...new Set(links.map(u=>u.href))];if(unique.length!==1)return null;
 return {name:text(r.name,150),provider:'zip',repository:unique[0],url:page.href,description,license:'See UCI dataset page'};
}
export async function discoverPublicDatasets(provider:'zenodo'|'uci',query:string,limit:number,cursor?:string){
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),15000);
 try{
  const page=cursor&&/^\d+$/.test(cursor)?Number(cursor):1;if(!Number.isSafeInteger(page)||page<1||page>10000)throw Error('Invalid discovery cursor');
  let candidates:PublicDatasetCandidate[]=[],nextCursor:string|null=null;
  if(provider==='zenodo'){
   const url=new URL('https://zenodo.org/api/records');const terms=query.match(/[\p{L}\p{N}]+/gu)??[];
   url.searchParams.set('q','resource_type.type:dataset AND ('+terms.map(t=>'"'+t+'"').join(' AND ')+')');url.searchParams.set('size',String(Math.min(limit,25)));url.searchParams.set('page',String(page));url.searchParams.set('sort','bestmatch');
   const data=z.object({hits:z.object({hits:z.array(z.unknown()),total:z.union([z.number(),z.object({value:z.number()})]).optional()})}).parse(await official(url,controller.signal));
   candidates=data.hits.hits.map(zenodoCandidate).filter((c):c is PublicDatasetCandidate=>!!c);
   const total=typeof data.hits.total==='number'?data.hits.total:data.hits.total?.value;
   if(data.hits.hits.length&&(total===undefined?data.hits.hits.length===Math.min(limit,25):page*Math.min(limit,25)<total))nextCursor=String(page+1);
  }else{
   const url=new URL('https://archive.ics.uci.edu/api/datasets/list');url.searchParams.set('search',query);
   const data=z.object({status:z.literal(200),data:z.array(z.object({id:z.number().int().positive(),name:z.string()}))}).parse(await official(url,controller.signal));
   const size=Math.min(limit,5),start=(page-1)*size,rows=data.data.slice(start,start+size);
   const found=await Promise.all(rows.map(async row=>{const metadata=z.object({status:z.literal(200),data:z.unknown()}).parse(await official(new URL(`https://archive.ics.uci.edu/api/dataset?id=${row.id}`),controller.signal));return uciCandidate(metadata.data,controller.signal);}));
   candidates=found.filter((c):c is PublicDatasetCandidate=>!!c);if(start+size<data.data.length)nextCursor=String(page+1);
  }
  return {candidates,nextCursor,warning:'Public labeled-image ZIP candidates only. Labels, archive structure and license suitability require validation during import.'};
 }finally{clearTimeout(timer);}
}
