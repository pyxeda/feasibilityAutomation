import {Hono} from 'hono';
import type {AppBindings} from '../types';
import {curatorAllowed,WorkshopEvidenceRepository,workshopAdmission} from '../repositories/workshop-evidence';

const LIMIT=48*1024;
const encoding=new TextDecoder('utf-8',{fatal:true});
async function body(request:Request):Promise<{value:unknown}|{status:400|413|415}>{
 const type=request.headers.get('Content-Type')??'',contentEncoding=request.headers.get('Content-Encoding'),length=request.headers.get('Content-Length');
 if(!/^application\/json(?:;\s*charset=utf-8)?$/i.test(type)||(contentEncoding!==null&&contentEncoding.toLowerCase()!=='identity'))return {status:415};
 if(length!==null&&(!/^\d+$/.test(length)||Number(length)>LIMIT))return {status:413};
 if(!request.body)return {status:400};
 const reader=request.body.getReader(),bytes=new Uint8Array(LIMIT);
 let size=0;
 try{
  for(;;){
   const {done,value}=await reader.read();if(done)break;
   if(size+value.byteLength>LIMIT){await reader.cancel().catch(()=>{});return {status:413};}
   bytes.set(value,size);size+=value.byteLength;
  }
  return {value:JSON.parse(encoding.decode(bytes.subarray(0,size)))};
 }catch{return {status:400};}
 finally{reader.releaseLock();}
}
export const workshopCuration=new Hono<AppBindings>();
workshopCuration.post('/:id/curate-experiment',async c=>{
 const curators=(c.env.WORKSHOP_CURATOR_EMAILS??'').split(',').map(x=>x.trim()).filter(Boolean);
 const identity=c.get('identity');
 const origin=c.req.header('Origin');
 if(c.env.WORKSHOP_EXPERIMENTS_ENABLED!=='true'||!curatorAllowed(identity,curators)||origin&&origin!==c.env.APP_URL)
  return c.json({error:'API route not found'},404);
 const result=await body(c.req.raw);
 if('status' in result)return c.json({error:'Invalid curation request.'},result.status);
 const input=workshopAdmission.safeParse(result.value);
 if(!input.success)return c.json({error:'Invalid curation request.'},400);
 const id=await new WorkshopEvidenceRepository(c.env).admit(c.req.param('id'),input.data,identity,curators);
 return id?c.json({id},202):c.json({error:'Unable to admit the current workshop request.'},409);
});
