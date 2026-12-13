import { DATASET_PART_BYTES } from '../shared/multipart-upload';
type API = (path:string,init?:RequestInit)=>Promise<any>;
const json=(body:unknown):RequestInit=>({method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
export async function uploadDataset(api:API,runId:string,blob:Blob,onProgress:(loaded:number,total:number)=>void,base='/api/feasibility/runs'){
 const root=base+'/'+encodeURIComponent(runId)+'/multipart';
 const {partBytes}=await api(root,json({size:blob.size}));
 if(partBytes!==DATASET_PART_BYTES)throw new Error('Unexpected upload configuration. Refresh the page and try again.');
 const parts:{partNumber:number;etag:string}[]=[];
 onProgress(0,blob.size);
 try{
  for(let start=0;start<blob.size;start+=partBytes){
   const number=parts.length+1,end=Math.min(blob.size,start+partBytes);
   const body=blob.slice(start,end,'application/octet-stream');
   let receipt;
   for(let attempt=0;attempt<3;attempt++){
    try{receipt=await api(root+'/'+number,{method:'PUT',body});break;}
    catch(e){if(attempt===2||e instanceof Error&&/Unexpected ZIP|nonempty ZIP|No active upload|Invalid ZIP/.test(e.message))throw e;}
   }
   if(receipt?.partNumber!==number||typeof receipt.etag!=='string')throw new Error('Unable to verify ZIP upload. Please retry.');
   parts.push(receipt);onProgress(end,blob.size);
  }
  await api(root+'/complete',json({parts}));
 }catch(e){await api(root,{method:'DELETE'}).catch(()=>undefined);throw e;}
}
