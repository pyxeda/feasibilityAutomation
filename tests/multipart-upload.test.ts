import {describe,expect,it,vi} from 'vitest';
import {DATASET_PART_BYTES as chunk,MAX_DATASET_ZIP_BYTES as cap,expectedPartSize,isCompletePartList,startMultipartInput,finishMultipartInput} from '../src/shared/multipart-upload';
import {uploadDataset} from '../src/client/dataset-upload';
describe('multipart ZIP limits',()=>{
 it('accepts the 394.4 MB archive and caps each request independently',()=>{
  expect(startMultipartInput.safeParse({size:394_400_000}).success).toBe(true);
  expect(startMultipartInput.safeParse({size:cap}).success).toBe(true);
  expect(startMultipartInput.safeParse({size:cap+1}).success).toBe(false);
  expect(finishMultipartInput.safeParse({parts:[{partNumber:1,etag:"a".repeat(192)}]}).success).toBe(true);
  expect(expectedPartSize(cap,63)).toBe(4*1024*1024);
  expect(expectedPartSize(cap,64)).toBeNull();
  expect(expectedPartSize(chunk*2,2)).toBe(chunk);
  expect(isCompletePartList(chunk+1,[{partNumber:1},{partNumber:1}])).toBe(false);
  expect(isCompletePartList(chunk+1,[{partNumber:1},{partNumber:2}])).toBe(true);
 });
 it('retries a failed part, reports confirmed byte progress and completes in order',async()=>{
  const blob=new Blob([new Uint8Array(chunk+9)]);let tries=0;
  const api=vi.fn(async(path:string,init?:RequestInit)=>{
   if(path.endsWith('/multipart'))return {partBytes:chunk};
   if(path.endsWith('/1')){
    if(++tries===1)throw new Error('Request failed (503)');
    expect((init?.body as Blob).size).toBe(chunk);return {partNumber:1,etag:'a'};
   }
   if(path.endsWith('/2')){expect((init?.body as Blob).size).toBe(9);return {partNumber:2,etag:'b'};}
   expect(JSON.parse(init?.body as string)).toEqual({parts:[{partNumber:1,etag:'a'},{partNumber:2,etag:'b'}]});
   return {ok:true};
  });
  const report=vi.fn(); await uploadDataset(api,'x',blob,report);
  expect(report.mock.calls).toEqual([[0,blob.size],[chunk,blob.size],[blob.size,blob.size]]);
  expect(api).toHaveBeenCalledTimes(5);
 });
 it('aborts without completing when a ZIP header is refused',async()=>{
  const api=vi.fn(async(path:string,init?:RequestInit)=>{
   if(init?.method==='DELETE')return {ok:true};
   if(path.endsWith('/multipart'))return {partBytes:chunk};
   throw Error('Choose a nonempty ZIP archive.');
  });
  await expect(uploadDataset(api,'x',new Blob(['invalid']),()=>{})).rejects.toThrow('nonempty ZIP');
  expect(api.mock.calls.map(([,i])=>i?.method)).toEqual(['POST','PUT','DELETE']);
 });
});
