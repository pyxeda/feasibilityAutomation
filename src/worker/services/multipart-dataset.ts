import { DATASET_PART_BYTES, expectedPartSize, isCompletePartList } from '../../shared/multipart-upload';
import { MultipartUploads } from '../repositories/multipart-uploads';
import type {Env} from '../types';
export class UploadError extends Error {
 constructor(message:string,readonly status:400|404|409|413|503){super(message);}
}
export class MultipartDataset {
 private readonly repo:MultipartUploads;
 constructor(private readonly env:Env){this.repo=new MultipartUploads(env);}
 private key(id:string){return `runs/${id}/dataset.zip`;}
 async begin(id:string,owner:string,size:number){
  const prior=await this.repo.current(id,owner);
  if(prior?.state==='active'&&prior.size_bytes===size)return {partBytes:DATASET_PART_BYTES};
  if(!await this.repo.lock(id,owner))throw new UploadError('Another upload or analysis is already in progress.',409);
  let upload:R2MultipartUpload|undefined;
  try{
   if(await this.env.ARTIFACTS.head(this.key(id)))throw new UploadError('This run already has a dataset. Create a new run to replace it.',409);
   upload=await this.env.ARTIFACTS.createMultipartUpload(this.key(id),{httpMetadata:{contentType:'application/zip'}});
   await this.repo.save(id,upload.uploadId,size);
   return {partBytes:DATASET_PART_BYTES};
  }catch(error){
   if(upload)await upload.abort().catch(()=>undefined);
   await this.repo.release(id,owner);throw error;
  }
 }
 async part(id:string,owner:string,number:number,req:Request){
  const state=await this.repo.current(id,owner);
  if(!state||state.state!=='active')throw new UploadError('No active upload for this run.',409);
  const expected=expectedPartSize(state.size_bytes,number);
  if(expected===null)throw new UploadError('Invalid ZIP chunk number.',400);
  if(Number(req.headers.get('content-length'))!==expected)throw new UploadError('Unexpected ZIP chunk size.',413);
  const data=await req.arrayBuffer();
  if(data.byteLength!==expected)throw new UploadError('Unexpected ZIP chunk size.',413);
  if(number===1){const b=new Uint8Array(data);if(b.length<4||b[0]!==0x50||b[1]!==0x4b||b[2]!==3||b[3]!==4)throw new UploadError('Choose a nonempty ZIP archive.',400);}
  return this.env.ARTIFACTS.resumeMultipartUpload(this.key(id),state.upload_id).uploadPart(number,data);
 }
 async complete(id:string,owner:string,parts:R2UploadedPart[]){
  const state=await this.repo.current(id,owner);
  if(!state){
   // Idempotent response after a transport failure following completion.
   if(await this.env.ARTIFACTS.head(this.key(id)))return {ok:true};
   throw new UploadError('No upload to complete.',409);
  }
  if(!isCompletePartList(state.size_bytes,parts))throw new UploadError('The ZIP upload is missing one or more chunks.',400);
  if(!await this.repo.move(id,owner,'active','completing'))throw new UploadError('Upload is already being completed.',409);
  try{
   const result=await this.env.ARTIFACTS.resumeMultipartUpload(this.key(id),state.upload_id).complete(parts);
   if(result.size!==state.size_bytes){await this.env.ARTIFACTS.delete(this.key(id));await this.repo.release(id,owner);throw new UploadError('The uploaded ZIP did not match the declared size.',413);}
  }catch(error){
   if(error instanceof UploadError)throw error;
   const existing=await this.env.ARTIFACTS.head(this.key(id));
   if(existing?.size!==state.size_bytes){await this.repo.move(id,owner,'completing','active');throw error;}
  }
  await this.repo.release(id,owner);
  return {ok:true};
 }
 async abort(id:string,owner:string){
  const state=await this.repo.current(id,owner);
  if(!state)return {ok:true};
  if(!await this.repo.move(id,owner,'active','aborting'))throw new UploadError('Upload is finishing; try again shortly.',409);
  try{await this.env.ARTIFACTS.resumeMultipartUpload(this.key(id),state.upload_id).abort();}
  catch(error){await this.repo.move(id,owner,'aborting','active');throw error;}
  await this.repo.release(id,owner);return {ok:true};
 }
}
