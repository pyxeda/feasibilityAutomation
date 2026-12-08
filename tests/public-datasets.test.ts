import {afterEach,expect,it,vi} from 'vitest';
import {discoverProjects} from '../src/worker/services/project-discovery';
import {sourceConfig} from '../src/shared/workspace';
const json=(x:unknown)=>Response.json(x);
afterEach(()=>vi.unstubAllGlobals());
const zenodo=(id:number,files=['images.zip'],access='open')=>({id,metadata:{title:'Labeled leaf image classification',description:'Images in classes',access_right:access,resource_type:{type:'dataset'},license:{id:'cc-by-4.0'}},files:files.map(key=>({key,size:1000}))});
it('adds searchable providers without widening saved-repository providers',()=>{
 for(const provider of ['zenodo','uci'])expect(sourceConfig.parse({name:provider,kind:'search',provider}).provider).toBe(provider);
 expect(sourceConfig.safeParse({name:'bad',kind:'repository',source:{provider:'uci',repository:'123'}}).success).toBe(false);
});
it('imports only unambiguous open Zenodo ZIP datasets and constructs host-restricted URLs',async()=>{
 const fetcher=vi.fn(async()=>json({hits:{hits:[zenodo(1),zenodo(2,['a.zip','b.zip']),zenodo(3,['x.zip'],'restricted'),zenodo(4,['../bad.zip']),zenodo(5,['data.csv'])],total:30}}));vi.stubGlobal('fetch',fetcher);
 const r=await discoverProjects('zenodo','leaf AND other',5);expect(r.candidates).toHaveLength(1);expect(r.candidates[0]).toMatchObject({provider:'zip',repository:'https://zenodo.org/records/1/files/images.zip?download=1',bytes:1000});expect(r.nextCursor).toBe('2');
 const [u,o]=fetcher.mock.calls[0] as unknown as [URL,RequestInit];expect(u.origin).toBe('https://zenodo.org');expect(u.searchParams.get('q')).toContain('"leaf" AND "AND" AND "other"');expect(o.redirect).toBe('manual');
});
it('finds UCI labeled JPG archives despite legacy Multivariate metadata and rejects CSV-only image features',async()=>{
 const fetcher=vi.fn(async(u:URL)=>u.pathname.endsWith('/list')?new Response(JSON.stringify({status:200,data:[{id:486,name:'Rice'},{id:990,name:'PCB'}]}),{headers:{'Content-Type':'text/plain;charset=UTF-8'}}):u.pathname==='/api/dataset'?json({status:200,data:{uci_id:Number(u.searchParams.get('id')),name:'Images',repository_url:'https://archive.ics.uci.edu/dataset/'+u.searchParams.get('id')+'/images',abstract:u.searchParams.get('id')==='486'?'Three labeled classes of jpg images':'This CSV dataset contains pixel positions',characteristics:u.searchParams.get('id')==='486'?['Multivariate']:['Image'],tasks:['Classification']}}):new Response('<a href="/static/public/486/images.zip">Download</a><a href="https://evil.example/x.zip">Other</a>',{headers:{'Content-Type':'text/html'}}));vi.stubGlobal('fetch',fetcher);
 const r=await discoverProjects('uci','images',10);expect(r.candidates).toHaveLength(1);expect(r.candidates[0].repository).toBe('https://archive.ics.uci.edu/static/public/486/images.zip');expect(r.nextCursor).toBeNull();expect(fetcher).toHaveBeenCalledTimes(4);
});
it('rejects foreign metadata destinations and ambiguous UCI archives',async()=>{
 for(const page of ['https://evil.example/dataset/124/images','https://archive.ics.uci.edu/dataset/124/images']){
  const fetcher=vi.fn(async(u:URL)=>u.pathname.endsWith('/list')?json({status:200,data:[{id:124,name:'Images'}]}):u.pathname==='/api/dataset'?json({status:200,data:{uci_id:124,name:'Images',repository_url:page,characteristics:['Image'],tasks:['Classification']}}):new Response('<a href="/static/public/124/a.zip">A</a><a href="/static/public/124/b.zip">B</a>'));vi.stubGlobal('fetch',fetcher);
  expect((await discoverProjects('uci','images',10)).candidates).toHaveLength(0);expect(fetcher.mock.calls.every(([u])=>u.origin==='https://archive.ics.uci.edu')).toBe(true);
 }
});
it('bounds UCI metadata fanout and advances past rejected pages',async()=>{
 vi.stubGlobal('fetch',vi.fn(async(u:URL)=>u.pathname.endsWith('/list')?json({status:200,data:Array.from({length:6},(_,i)=>({id:i+1,name:'CSV'}))}):json({status:200,data:{uci_id:Number(u.searchParams.get('id')),name:'CSV',repository_url:'https://archive.ics.uci.edu/dataset/1/csv',characteristics:['Tabular'],tasks:['Regression']}})));
 const result=await discoverProjects('uci','csv',50);expect(result.candidates).toHaveLength(0);expect(result.nextCursor).toBe('2');expect(fetch).toHaveBeenCalledTimes(6);
});
it('fails closed on redirects, oversized metadata and invalid envelopes',async()=>{
 for(const response of [new Response('',{status:302,headers:{Location:'http://127.0.0.1'}}),new Response('{}',{headers:{'content-type':'application/json','content-length':String(5*1024**2)}}),json({hits:[]})]){
  vi.stubGlobal('fetch',vi.fn(async()=>response));await expect(discoverProjects('zenodo','images',10)).rejects.toMatchObject({status:502});
 }
});

it('resolves an explicit public Zenodo record only when it contains one unambiguous ZIP',async()=>{
 const {resolveZenodoRecord}=await import('../src/worker/adapters/public-datasets');
 const dataset={id:17355839,metadata:{title:'fish',access_right:'open',resource_type:{type:'dataset'}},files:[{key:'fishdata.zip',size:394400000}]};
 const fetcher=vi.fn(async(_url:URL)=>new Response(JSON.stringify(dataset),{headers:{'content-type':'application/json'}}));
 vi.stubGlobal('fetch',fetcher);
 try{
  await expect(resolveZenodoRecord('17355839')).resolves.toEqual({name:'fish',url:'https://zenodo.org/records/17355839/files/fishdata.zip?download=1'});
  expect(String(fetcher.mock.lastCall?.[0])).toBe('https://zenodo.org/api/records/17355839');
  dataset.files.push({key:'other.zip',size:1});
  await expect(resolveZenodoRecord('17355839')).resolves.toBeNull();
 }finally{vi.unstubAllGlobals();}
});
