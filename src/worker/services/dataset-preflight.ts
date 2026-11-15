import type {ProjectSource} from '../../shared/projects';

export type Preflight = {bytes?:number;reason?:string;warnings:string[];files?:number};
const GIB=1024**3;
const generic=new Set('image images classification dataset datasets data ai project projects science learning machine detection analysis research and the for with from of in health space'.split(' '));
const tokens=(s:string)=>s.toLowerCase().match(/[a-z]+/g)?.filter(w=>w.length>2&&!generic.has(w)).map(w=>w.endsWith('ies')?w.slice(0,-3)+'y':w.replace(/s$/,''))??[];
export function relevanceReason(candidate:{name?:string;description?:string;repository?:string},interest:{name:string;terms?:string[]}){
 const wanted=new Set(tokens([interest.name,...interest.terms??[]].join(' ')));
 const found=tokens([candidate.name,candidate.description,candidate.repository].join(' '));
 return wanted.size&&!found.some(w=>wanted.has(w))?'No subject evidence in provider metadata. Review or import the URL explicitly.':undefined;
}
export function inspectMetadata(provider:string,metadata:any,source:Partial<ProjectSource>={},limit=Infinity):Preflight{
 const out:Preflight={warnings:[]};
 if(metadata.private===true||metadata.isPrivate===true||(metadata.gated&&metadata.gated!=='false'))return {...out,reason:'Dataset is private or gated'};
 const card=metadata.cardData??{},info=card.dataset_info;
 const configs=Array.isArray(info)?info:info?[info]:[];
 const selected=source.subset?configs.filter((x:any)=>x.config_name===source.subset):configs;
 for(const config of selected){
  if(!Array.isArray(config.features))continue;
  const image=config.features.find((f:any)=>f.name===source.imageColumn||(!source.imageColumn&&f.dtype==='image'));
  const label=config.features.find((f:any)=>source.labelColumn?f.name===source.labelColumn:(typeof f.dtype==='object'&&f.dtype?.class_label)||(['label','category','class'].includes(f.name)&&['string','int64','int32'].includes(f.dtype)));
  if(!image||!label)return {...out,reason:'Metadata has no supported image and single classification label columns'};
  const names=label.dtype?.class_label?.names;
  if(names&&Object.keys(names).length<2)return {...out,reason:'Classification requires at least two labels'};
 }
 const taskList=card.task_categories??metadata.tags?.filter((t:unknown)=>typeof t==='string'&&t.startsWith('task_categories:')).map((t:string)=>t.slice(16))??[];
 const tasks=typeof taskList==='string'?[taskList]:Array.isArray(taskList)?taskList:[];
 if(tasks.length&&!tasks.includes('image-classification'))return {...out,reason:'Provider task metadata does not support image classification'};
 const title=String(metadata.title??card.pretty_name??source.repository??'').replace(/[_-]/g,' ');
 if(!tasks.includes('image-classification')&&!/classification/i.test(title)&&/\b(yolo[v\d]*|segmentation|object detection|captioning|text.to.image|image.to.text)\b/i.test(title))return {...out,reason:'Source describes a non-classification task; supply a labeled classification subset'};
 if(provider==='kaggle'&&Array.isArray(metadata.resources)&&metadata.resources.length&&metadata.resources.every((f:any)=>typeof f.name==='string')&&!metadata.resources.some((f:any)=>/\.(png|jpe?g|tiff?|webp|bmp|gif|ppm|pgm|zip|parquet)$/i.test(f.name)))return {...out,reason:'Provider file listing has no supported images, ZIP or Parquet'};
 if(provider==='kaggle'&&Number.isSafeInteger(metadata.totalBytes)&&metadata.totalBytes>=0)out.bytes=metadata.totalBytes;
 if(provider==='huggingface'){
  const siblings=metadata.siblings;
  if(Array.isArray(siblings)){
   const files=siblings.filter((f:any)=>typeof f.rfilename==='string'&&(!source.subset||f.rfilename.startsWith(source.subset+'/')||f.rfilename.startsWith('data/'+source.subset+'/')));
   const parquet=files.filter((f:any)=>/\.parquet$/i.test(f.rfilename));
   const images=files.filter((f:any)=>/\.(png|jpe?g|tiff?|webp|bmp|gif|ppm|pgm)$/i.test(f.rfilename));
   const archives=files.filter((f:any)=>/\.zip$/i.test(f.rfilename));
   const chosen=parquet.length?parquet:images.length?images:archives;
   out.files=chosen.length;
   if(!parquet.length&&!images.length&&archives.length>1)return {...out,reason:'Multiple ZIP archives require a specific subset'};
   if(chosen.length&&chosen.every((f:any)=>Number.isSafeInteger(f.size??f.lfs?.size)&&(f.size??f.lfs?.size)>=0))out.bytes=chosen.reduce((n:number,f:any)=>n+(f.size??f.lfs?.size),0);
   if(!chosen.length)out.warnings.push('File format requires converted-Parquet validation');
  }
 }
 if(out.bytes!==undefined&&out.bytes>limit)out.reason='Provider-reported size exceeds download budget';
 if(!selected.some((c:any)=>c.features))out.warnings.push('Classification labels require validation during import');
 if(out.bytes===undefined)out.warnings.push('Source size unknown; use large container');
 return out;
}
export async function preflightSource(source:ProjectSource,limit:number):Promise<Preflight>{
 if(!['kaggle','huggingface'].includes(source.provider))return {warnings:['Public ZIP structure is validated during import']};
 const url=source.provider==='kaggle'?`https://www.kaggle.com/api/v1/datasets/view/${source.repository}`:`https://huggingface.co/api/datasets/${source.repository}/revision/${encodeURIComponent(source.revision??'main')}?blobs=true`;
 try{
  const response=await fetch(url,{redirect:'manual',signal:AbortSignal.timeout(15000),headers:{Accept:'application/json'}});
  if(!response.ok){await response.body?.cancel();return {warnings:[`Metadata unavailable (HTTP ${response.status}); validate during import`]};}
  if(!response.headers.get('content-type')?.includes('application/json')||Number(response.headers.get('content-length'))>4*1024**2){await response.body?.cancel();return {warnings:['Metadata unavailable or oversized; validate during import']};}
  const reader=response.body!.getReader();let size=0;const chunks:Uint8Array[]=[];
  for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>4*1024**2){await reader.cancel();return {warnings:['Metadata oversized; validate during import']};}chunks.push(value);}
  const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  const metadata=JSON.parse(new TextDecoder().decode(bytes));
  if(!metadata||typeof metadata!=='object'||Array.isArray(metadata))return {warnings:['Invalid provider metadata; validate during import']};
  return inspectMetadata(source.provider,metadata,source,limit);
 }catch{return {warnings:['Metadata unavailable; validate during import']};}
}
export function downloadInstance(limits:Record<string,number>,preflight:Preflight):'standard-2'|'standard-4'{
 // Reserve >=5 GiB for image/runtime, metadata and temporary files on the 12 GB disk.
 // A large override or unknown source stays on the existing 20 GB / 12 GiB instance.
 const extracted=limits.maxExtractedBytes??GIB,snapshot=limits.maxSnapshotBytes??GIB;
 return preflight.bytes!==undefined&&preflight.bytes<=2*GIB&&extracted<=GIB&&snapshot<=GIB&&(limits.maxImages??2000)<=2000&&(limits.maxFiles??100000)<=100000?'standard-2':'standard-4';
}
