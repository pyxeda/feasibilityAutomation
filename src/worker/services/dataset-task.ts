export type DatasetTask='classification'|'detection'|'segmentation'|'review';
export function inferDatasetTask(tags:string[]):DatasetTask{
 const tokens=tags.map(x=>x.toLowerCase().replace(/^task_categories:/,''));
 const classes=['image-classification'];
 const boxes=['object-detection','bounding-boxes'];
 const masks=['image-segmentation','semantic-segmentation','instance-segmentation','panoptic-segmentation','segmentation-masks'];
 const hits=[classes,boxes,masks].map(set=>set.some(tag=>tokens.includes(tag)));
 return hits.filter(Boolean).length===1?(['classification','detection','segmentation'] as const)[hits.indexOf(true)]:'review';
}
export async function inspectDatasetTask(input:string){
 let url:URL;try{url=new URL(input);}catch{return null;}
 if(url.protocol!=='https:'||url.username||url.password||url.port)return null;
 const review={task:'review' as const,evidence:'No unambiguous task metadata was verified. Inspect the dataset labels and splits before choosing a runner.'};
 const id=url.pathname.match(/^\/datasets\/([A-Za-z0-9_-][\w.-]{0,95})\/([A-Za-z0-9_-][\w.-]{0,95})\/?$/);
 if(url.hostname!=='huggingface.co'||!id)return review;
 try{
  const r=await fetch('https://huggingface.co/api/datasets/'+id[1]+'/'+id[2],{redirect:'manual',signal:AbortSignal.timeout(6000),headers:{Accept:'application/json'}});
  if(!r.ok||!r.headers.get('content-type')?.includes('application/json')||Number(r.headers.get('content-length'))>262144){await r.body?.cancel();return review;}
  const reader=r.body?.getReader();if(!reader)return review;
  let size=0,raw='';const decoder=new TextDecoder();
  while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>262144){await reader.cancel();return review;}raw+=decoder.decode(value,{stream:true});}raw+=decoder.decode();
  const data=JSON.parse(raw);if(data.private||data.gated||data.id?.toLowerCase()!==(id[1]+'/'+id[2]).toLowerCase())return review;
  const tags=Array.isArray(data.tags)?data.tags.filter((t:unknown):t is string=>typeof t==='string'):[];
  const task=inferDatasetTask(tags);
  return task==='review'?review:{task,evidence:'Hugging Face’s public task tags indicate this task. The runner still validates the actual dataset structure.'};
 }catch{return review;}
}
