import {afterEach,describe,expect,it,vi} from 'vitest';
import {discoverProjects} from '../src/worker/services/project-discovery';
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();});
const json=(data:unknown)=>new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json'}});
describe('bounded official public discovery',()=>{
 it('normalizes Kaggle metadata, limits candidates and does not download or send credentials',async()=>{
  const fetcher=vi.fn(async()=>json([{ref:'owner/cats',title:'Cats',subtitle:'Images',licenseName:'CC0',totalBytes:123},{ref:'owner/dogs',title:'Dogs'}]));vi.stubGlobal('fetch',fetcher);
  const result=await discoverProjects('kaggle','cats & dogs',1);expect(result.candidates).toEqual([{name:'Cats',repository:'owner/cats',provider:'kaggle',url:'https://www.kaggle.com/datasets/owner/cats',description:'Images',license:'CC0',bytes:123}]);expect(result.warning).toContain('not been verified');
  const [url,init]=fetcher.mock.calls[0] as unknown as [URL,RequestInit];expect(url.origin+url.pathname).toBe('https://www.kaggle.com/api/v1/datasets/list');expect(url.searchParams.get('search')).toBe('cats & dogs');expect(init).toMatchObject({redirect:'manual',headers:{Accept:'application/json'}});expect(fetcher).toHaveBeenCalledTimes(1);
 });
 it('normalizes HF image metadata while omitting gated/private/invalid and duplicate entries',async()=>{
  const fetcher=vi.fn(async()=>json([{id:'owner/gated',gated:'auto'},{id:'owner/private',private:true},{id:'../evil'},{id:'owner/public',cardData:{pretty_name:'Public',license:'mit'},description:'Flowers'},{id:'owner/public'}]));vi.stubGlobal('fetch',fetcher);
  const result=await discoverProjects('huggingface','flowers',10);expect(result.candidates).toHaveLength(1);expect(result.candidates[0]).toMatchObject({name:'Public',repository:'owner/public',license:'mit'});expect(result.warning).toContain('Gated/private');const [url]=fetcher.mock.calls[0] as unknown as [URL];expect(url.origin).toBe('https://huggingface.co');expect(url.searchParams.get('filter')).toBe('task_categories:image-classification');
 });
 it('rejects provider errors, login HTML, malformed JSON and unexpected envelopes',async()=>{
  for(const response of [new Response('redirect',{status:302,headers:{Location:'https://untrusted.example'}}),new Response('denied',{status:403}),new Response('<html>Login</html>',{headers:{'Content-Type':'text/html'}}),new Response('{',{headers:{'Content-Type':'application/json'}}),json({error:'gated'})]){
   vi.stubGlobal('fetch',vi.fn(async()=>response));await expect(discoverProjects('kaggle','test',10)).rejects.toMatchObject({status:502});
  }
 });
 it('rejects oversized declared and streamed responses',async()=>{
  for(const response of [new Response('[]',{headers:{'Content-Type':'application/json','Content-Length':String(4*1024*1024+1)}}),new Response(' '.repeat(4*1024*1024+1),{headers:{'Content-Type':'application/json'}})]){
   vi.stubGlobal('fetch',vi.fn(async()=>response));await expect(discoverProjects('kaggle','test',10)).rejects.toThrow('4 MiB');
  }
 });
 it('bounds provider latency and reports timeout',async()=>{
  vi.useFakeTimers();vi.stubGlobal('fetch',vi.fn((_url:URL,init:RequestInit)=>new Promise((_resolve,reject)=>init.signal!.addEventListener('abort',()=>reject(new Error('aborted'))))));
  const pending=expect(discoverProjects('kaggle','test',10)).rejects.toMatchObject({status:504});await vi.advanceTimersByTimeAsync(15000);await pending;
 });
 it('maps network errors to safe public errors',async()=>{vi.stubGlobal('fetch',vi.fn(async()=>{throw Error('private detail');}));await expect(discoverProjects('huggingface','test',10)).rejects.toThrow('Could not retrieve public provider metadata.');});
});
