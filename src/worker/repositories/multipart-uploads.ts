import type {Env} from '../types';
export type UploadState = 'active'|'completing'|'aborting';
export interface Upload {run_id:string;upload_id:string;size_bytes:number;state:UploadState;created_at:string}
export class MultipartUploads {
 constructor(private readonly env:Env){}
 async lock(id:string,owner:string){
  const r=await this.env.DB.prepare("UPDATE feasibility_runs SET status='receiving',updated_at=? WHERE id=? AND owner=? AND status='uploading' AND project_id IS NULL").bind(new Date().toISOString(),id,owner).run();
  return !!r.meta.changes;
 }
 current(id:string,owner:string){
  return this.env.DB.prepare("SELECT m.* FROM feasibility_multipart_uploads m JOIN feasibility_runs r ON r.id=m.run_id WHERE m.run_id=? AND r.owner=? AND r.status='receiving'").bind(id,owner).first<Upload>();
 }
 async save(id:string,uploadId:string,size:number){
  await this.env.DB.prepare("INSERT INTO feasibility_multipart_uploads VALUES(?,?,?,'active',?)").bind(id,uploadId,size,new Date().toISOString()).run();
 }
 async move(id:string,owner:string,from:UploadState,to:UploadState){
  const r=await this.env.DB.prepare("UPDATE feasibility_multipart_uploads SET state=? WHERE run_id=? AND state=? AND EXISTS(SELECT 1 FROM feasibility_runs WHERE id=? AND owner=? AND status='receiving')").bind(to,id,from,id,owner).run();
  return !!r.meta.changes;
 }
 async release(id:string,owner:string){
  await this.env.DB.batch([
   this.env.DB.prepare("DELETE FROM feasibility_multipart_uploads WHERE run_id=? AND EXISTS(SELECT 1 FROM feasibility_runs WHERE id=? AND owner=?)").bind(id,id,owner),
   this.env.DB.prepare("UPDATE feasibility_runs SET status='uploading',updated_at=? WHERE id=? AND owner=? AND status='receiving'").bind(new Date().toISOString(),id,owner),
  ]);
 }
}
