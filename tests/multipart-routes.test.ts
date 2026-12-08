import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import {Hono} from 'hono';
import {expect,it,vi} from 'vitest';
import type {AppBindings,Env} from '../src/worker/types';
import {feasibility} from '../src/worker/routes/feasibility';
import {DATASET_PART_BYTES as chunk} from '../src/shared/multipart-upload';

it('enforces run ownership, size, completeness and releases the queue gate only after assembly',async()=>{
 const sqlite=new DatabaseSync(':memory:');
 for(const p of readdirSync('migrations').filter(x=>x.endsWith('.sql')).sort())sqlite.exec(readFileSync('migrations/'+p,'utf8'));
 const q=(s:string)=>{const p=sqlite.prepare(s);let args:never[]=[];return {bind(...a:never[]){args=a;return this;},async run(){return {meta:{changes:Number(p.run(...args).changes)}}},async first(){return p.get(...args)??null;}}};
 const DB={prepare:q,batch:(qs:{run:()=>Promise<unknown>}[])=>Promise.all(qs.map(q=>q.run()))};
 const byteSizes=new Map<number,number>();let stored=0;
 const multipart={uploadId:'private-id',uploadPart:vi.fn(async(partNumber:number,b:ArrayBuffer)=>{
  byteSizes.set(partNumber,b.byteLength);return {partNumber,etag:String(partNumber)};
 }),complete:vi.fn(async(parts:{partNumber:number,etag:string}[])=>{
  stored=parts.reduce((sum,p)=>sum+(byteSizes.get(p.partNumber)??0),0);return {size:stored};
 }),abort:vi.fn(async()=>undefined)};
 const ARTIFACTS={createMultipartUpload:async()=>multipart,resumeMultipartUpload:()=>multipart,head:async()=>stored?{size:stored}:null};
 const env={DB,ARTIFACTS,TRAINING_ENABLED:'true'} as unknown as Env;
 const app=new Hono<AppBindings>();
 app.use('*',async(c,next)=>{c.set('identity',{email:c.req.header('X-Test-Email')??'owner@example.com'} as never);await next();});
 app.onError((e,c)=>c.json({error:e.message},('status'in e?Number(e.status):500) as 400));
 app.route('/',feasibility);
 const send=(p:string,method='GET',body?:BodyInit,headers?:Record<string,string>)=>app.request(p,{method,body,headers},env);
 const created=await send('/runs','POST',JSON.stringify({name:'ZIP',config:{}}));
 expect(created.status).toBe(201);const {id}=await created.json() as {id:string};const base='/runs/'+id;
 const upload=base+'/multipart';const size=chunk+9;
 expect((await send(upload,'POST',JSON.stringify({size:501*1024*1024}))).status).toBe(413);
 expect((await send(upload,'POST',JSON.stringify({size}),{'X-Test-Email':'other@example.com'})).status).toBe(404);
 expect((await send(upload,'POST',JSON.stringify({size}))).status).toBe(200);
 expect((await send(base+'/start','POST')).status).toBe(409);
 const a=new Uint8Array(chunk);a.set([0x50,0x4b,3,4]);const b=new Uint8Array(9);
 expect((await send(upload+'/1','PUT',a,{'Content-Length':String(chunk)})).status).toBe(200);
 expect((await send(upload+'/complete','POST',JSON.stringify({parts:[{partNumber:1,etag:'1'}]}))).status).toBe(400);
 expect((await send(upload+'/2','PUT',b,{'Content-Length':'10'})).status).toBe(413);
 expect((await send(upload+'/2','PUT',b,{'Content-Length':'9'})).status).toBe(200);
 const complete=JSON.stringify({parts:[{partNumber:1,etag:'1'},{partNumber:2,etag:'2'}]});
 expect((await send(upload+'/complete','POST',complete)).status).toBe(200);
 expect((await send(upload+'/complete','POST',complete)).status).toBe(200);
 expect(multipart.complete).toHaveBeenCalledOnce();expect(stored).toBe(size);
 expect((await (await send(base)).json())).toMatchObject({status:'uploading'});
});
