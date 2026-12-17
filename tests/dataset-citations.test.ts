import {describe,expect,it,vi} from 'vitest';
import {sourceCitations,withSourceCitations} from '../src/worker/adapters/dataset-citations';
const repository='rizwan123456789/potato-disease-leaf-datasetpld';
const description='Potato leaf disease detection in an early stage is challenging because of variations in crop species, crop diseases symptoms and environmental factors. These factors make it difficult to detect potato leaf diseases in the early stage. In this research, a multi-level deep learning model for potato leaf disease recognition has developed.';
const work={DOI:'10.3390/electronics10172064',title:['Multi-Level Deep Learning Model for Potato Leaf Disease Recognition'],published:{'date-parts':[[2021]]},abstract:'<jats:p>'+description+'</jats:p>',type:'journal-article'};
const transport=(desc:string, ref=repository)=>vi.fn(async (url:string)=>{
 const dest=new URL(url);if(dest.hostname==='api.kaggle.com')return Response.json({ref,description:desc,isPrivate:false});
 if(dest.pathname.includes('10.3390'))return Response.json({message:work});
 return Response.json({message:{items:dest.searchParams.get('query.bibliographic')?.startsWith('multi level')?[work,{...work,DOI:'10.1234/unrelated',abstract:'A related potato leaf benchmark.'}]:[]}});
 });
describe('dataset card citations',()=>{
 it('uses a distinctive card phrase to verify an older original reference even when the general search misses it',async()=>{
  const fetcher=transport(description);
  const r=await sourceCitations('kaggle',repository,fetcher as unknown as typeof fetch);
  expect(r).toMatchObject({status:'matched',papers:[{title:work.title[0],year:2021,basis:'source_citation',url:'https://doi.org/10.3390/electronics10172064',sourceUrl:'https://www.kaggle.com/datasets/'+repository,evidence:expect.stringContaining('not verified')}]});
  expect(withSourceCitations({papers:r.papers,provider:'Crossref'},r).papers).toHaveLength(1);
  expect(fetcher.mock.calls.map(([url])=>new URL(url).hostname)).toEqual(['api.kaggle.com','api.crossref.org','api.crossref.org']);
 });
 it('resolves explicit citation DOIs through the fixed scholarly registry and never opens card links',async()=>{
  const fetcher=transport('Citation: https://doi.org/10.3390/electronics10172064\nVisit http://169.254.169.254/secrets');
  const r=await sourceCitations('kaggle',repository,fetcher as unknown as typeof fetch);
  expect(r.papers[0]?.evidence).toContain('cites this DOI');
  expect(fetcher.mock.calls.map(([url])=>new URL(url).hostname)).toEqual(['api.kaggle.com','api.crossref.org']);
 });
 it('reports the pinned exact-source snapshot only if the live provider is unavailable',async()=>{
  const fail=vi.fn(async()=>new Response('temporarily unavailable',{status:503}));
  expect(await sourceCitations('kaggle',repository,fail as unknown as typeof fetch)).toMatchObject({status:'verified_snapshot',papers:[{evidence:expect.stringContaining('could not be rechecked')}]});
  expect(await sourceCitations('kaggle','another/potato-disease-leaf-datasetpld',fail as unknown as typeof fetch)).toMatchObject({status:'unavailable',papers:[]});
 });
 it('rejects untrusted hosts, mismatched cards and vague overlap',async()=>{
  const fetcher=transport(description,'unrelated/project');
  expect((await sourceCitations('kaggle','../../etc',fetcher as unknown as typeof fetch)).status).toBe('unsupported');
  expect(fetcher).not.toHaveBeenCalled();
  expect((await sourceCitations('kaggle','someone/other-dataset',fetcher as unknown as typeof fetch)).status).toBe('unavailable');
  expect(fetcher).toHaveBeenCalledTimes(1);
  const generic=transport('In this research, a multi-level deep learning model for potato leaf disease recognition has developed. '.repeat(5));
  expect((await sourceCitations('kaggle',repository,generic as unknown as typeof fetch)).papers).toEqual([]);
 });
});

it('retains directly verified same-dataset ASL evidence even if the Kaggle API is down',async()=>{
 const offline=async()=>new Response('Unavailable',{status:503});
 const result=await sourceCitations('kaggle','rahulmakwana/american-sign-language-recognition',offline as typeof fetch);
 expect(result).toMatchObject({status:'verified_snapshot',papers:[{
  url:'https://doi.org/10.1038/s41598-025-09643-2',basis:'use_evidence',evidence:expect.stringContaining('comparability with this run are not verified')
 }]});
 expect((await sourceCitations('kaggle','different/american-sign-language-recognition',offline as typeof fetch)).papers).toHaveLength(0);
});
describe('official Zenodo asset citations',()=>{
 const cleanWork=(doi:string,title='Machine learning in production',reference:any[]=[])=>({DOI:doi,title:[title],published:{'date-parts':[[2025]]},type:'journal-article',reference});
 const fake=vi.fn;
 const run=(url:string,f:ReturnType<typeof fake>)=>sourceCitations('zenodo',url,f as unknown as typeof fetch);
 const portugal='https://zenodo.org/records/18123918/files/landfills-of-portugal-dataset.zip?download=1';
 const ptDoi='10.1038/s41597-026-08586-1';
 const ptRecord={id:18123918,doi:'10.5281/zenodo.18123918',metadata:{title:'Landfills of Portugal: Dataset of Legal and Illegal Waste Sites',license:{id:'cc-by-4.0'}},files:[{key:'landfills-of-portugal-dataset.zip',checksum:'md5:25b34e5867f27861e781a4e290cfbe6c'}]};
 it('verifies the exact Portugal asset even though neither registry has a reverse relationship',async()=>{
  const f=fake(async (url:string,init?:RequestInit)=>{
   expect(init?.redirect).toBe('manual');
   if(url==='https://zenodo.org/api/records/18123918')return Response.json(ptRecord);
   expect(decodeURIComponent(url)).toBe('https://api.crossref.org/works/'+ptDoi);
   return Response.json({message:cleanWork(ptDoi,'Characterizing Legal and Illegal Waste Sites: A Dataset of Landfills in Portugal')});
  });
  expect(await run(portugal,f)).toMatchObject({status:'matched',sourceMembership:'verified_file',datasetTitle:ptRecord.metadata.title,sourceLicense:'cc-by-4.0',papers:[{basis:'source_citation',url:'https://doi.org/'+ptDoi,evidence:expect.stringContaining('not upstream reuse rights')}]});
  expect(f).toHaveBeenCalledTimes(2);
 });
 it('retains the exact audited asset citation during a Zenodo outage, not for an unknown file',async()=>{
  const f=fake(async (url:string)=>{
   if(url.startsWith('https://zenodo.org/'))return new Response(null,{status:503});
   if(url.startsWith('https://api.datacite.org/'))return Response.json({data:{id:ptRecord.doi,attributes:{doi:ptRecord.doi,types:{resourceTypeGeneral:'Dataset'},titles:[{title:ptRecord.metadata.title}]}}});
   return Response.json({message:cleanWork(ptDoi)});
  });
  expect(await run(portugal,f)).toMatchObject({status:'verified_snapshot',papers:[{basis:'source_citation',url:'https://doi.org/'+ptDoi,evidence:expect.stringContaining('live file metadata API was unavailable')}]});
  expect(await run(portugal.replace('.zip','-different.zip'),f)).toMatchObject({status:'unavailable',papers:[]});
  expect(f).toHaveBeenCalledTimes(4);
 });
 it('rejects wrong asset before looking for any paper',async()=>{
  const f=fake(async()=>Response.json(ptRecord));
  expect(await run(portugal.replace('landfills-of-portugal-dataset.zip','another.zip'),f)).toMatchObject({status:'no_match',papers:[]});
  expect(f).toHaveBeenCalledTimes(1);
 });
 it('checks generic explicit relations and suppresses ambiguous declarations',async()=>{
  const record={id:123,doi:'10.5281/zenodo.123',metadata:{title:'Example set',related_identifiers:[{scheme:'doi',relation:'isDescribedBy',identifier:'10.1234/paper'}]}};
  const f=fake(async(url:string)=>Response.json(url.includes('zenodo.org')?record:{message:cleanWork('10.1234/paper')}));
  expect(await run('https://zenodo.org/records/123',f)).toMatchObject({status:'matched',papers:[{basis:'source_citation'}]});
  record.metadata.related_identifiers.push({scheme:'doi',relation:'isSupplementTo',identifier:'10.1234/also'});
  expect(await run('https://zenodo.org/records/123',f)).toMatchObject({status:'no_match',papers:[],declarationUnverified:true});
  expect(f).toHaveBeenCalledTimes(3);
 });
 it('uses generic title search only for discovery and requires an exact reverse bibliographic backlink',async()=>{
  const record={id:123,doi:'10.5281/zenodo.123',metadata:{title:'Example set'}};
  const near=cleanWork('10.1234/near','Example set',[{unstructured:'Data DOI 10.5281/zenodo.1234'}]);
  const exact=cleanWork('10.1234/exact','Example set',[{DOI:'10.5281/zenodo.123'}]);
  const f=fake(async(url:string)=>Response.json(url.includes('zenodo.org')?record:
   url.includes('?')?{message:{items:[near,exact]}}:{message:decodeURIComponent(url).endsWith('/exact')?exact:near}));
  expect(await run('https://zenodo.org/records/123',f)).toMatchObject({status:'matched',papers:[{basis:'use_evidence',url:'https://doi.org/10.1234/exact'}]});
 });
 it('rejects bad hosts, malformed routes, and a deposit without the correct DOI',async()=>{
  const f=fake(async()=>Response.json({id:123,files:[],metadata:{title:'Wrong'}}));
  for(const s of ['http://zenodo.org/records/123','https://zenodo.org.example/records/123','https://person@zenodo.org/records/123','https://zenodo.org/records/123/files/a%2Fb.zip','https://zenodo.org/api/records/123','https://zenodo.org/records/123?token=secret'])expect((await run(s,f)).status).toBe('unsupported');
  expect(f).not.toHaveBeenCalled();
  expect(await run('https://zenodo.org/records/123',f)).toMatchObject({status:'unavailable',papers:[]});
  expect(f).toHaveBeenCalledTimes(1);
 });
 it('retains existing Hugging Face explicit citation handling and provider bounds',async()=>{
  const f=fake(async (url:string)=>Response.json(new URL(url).hostname==='huggingface.co'?{id:'example/cards',description:'Citation: 10.1234/example'}:{message:cleanWork('10.1234/example')}));
  expect(await sourceCitations('huggingface','example/cards',f as unknown as typeof fetch)).toMatchObject({status:'matched',papers:[{basis:'source_citation'}]});
 });
});

it('attests a generic Nature Scientific Data paper only when its own Data Availability links the exact version DOI',async()=>{
 const doi='10.1038/s41597-026-07401-1',rid='17694315',data='10.5281/zenodo.'+rid,title='A multi-decadal assessment dataset of soil organic matter in the Sanjiang Plain black soil region (1984–2023)';
 const work={DOI:doi,title:[title],published:{'date-parts':[[2026]]},type:'journal-article',URL:'http://169.254.169.254/private'};
 const heading='<h2 id="data-availability">Data availability</h2>';
 const good='<p>The dataset generated during this study is available in the Zenodo repository under the identifier <a href="https://doi.org/'+data+'">https://doi.org/'+data+'</a>.</p>';
 const transport=(html:string, redirect=false)=>vi.fn(async(url:string,init?:RequestInit)=>{
  const host=new URL(url).hostname;
  if(host==='zenodo.org')return Response.json({id:Number(rid),doi:data,metadata:{title}});
  if(host==='api.crossref.org')return Response.json({message:url.includes('?')?{items:[work]}:work});
  expect(url).toBe('https://www.nature.com/articles/s41597-026-07401-1');expect(init?.redirect).toBe('error');
  return redirect?new Response('',{status:302,headers:{location:'http://169.254.169.254/private','content-type':'text/html'}}):new Response(html,{headers:{'content-type':'text/html'}});
 });
 const fetcher=transport(heading+good+'</section>');
 const run=(f:typeof fetcher)=>sourceCitations('zenodo','https://zenodo.org/records/'+rid,f as unknown as typeof fetch);
 expect(await run(fetcher)).toMatchObject({status:'matched',papers:[{basis:'source_citation',evidence:expect.stringContaining('generated during')}]});
 for(const html of [
  '<h2>References</h2>'+good,
  heading+'<p>We used an earlier dataset, https://doi.org/'+data+'.</p>',
  heading+good.replaceAll(data,data+'8'),
  heading+'<p>The dataset generated during this study is available in another repository. The earlier dataset was https://doi.org/'+data+'.</p>',
  heading+'<script>'+good+'</script>',
 ])expect(await run(transport(html))).toMatchObject({status:'no_match',papers:[]});
 expect(await run(transport(heading+good,true))).toMatchObject({status:'no_match',papers:[]});
});
it('recognizes the legacy ZIP caller only for strict Zenodo file or API-content identities',async()=>{
 const d='10.1038/s41597-026-08586-1',file='landfills-of-portugal-dataset.zip';
 const transport=vi.fn(async (url:string)=>{
  if(url==='https://zenodo.org/api/records/18123918')return Response.json({id:18123918,doi:'10.5281/zenodo.18123918',metadata:{title:'Landfills of Portugal'},files:[{key:file,checksum:'md5:25b34e5867f27861e781a4e290cfbe6c'}]});
  expect(decodeURIComponent(url)).toBe('https://api.crossref.org/works/'+d);
  return Response.json({message:{DOI:d,title:['Characterizing Legal and Illegal Waste Sites'],type:'journal-article',published:{'date-parts':[[2026]]}}});
 });
 const f=transport as unknown as typeof fetch;
 for(const u of ['https://example.test/data.zip','https://www.zenodo.org/records/18123918/files/'+file,'https://zenodo.org/records/18123918','https://zenodo.org/api/records/18123918/files/'+file+'/contents','https://zenodo.org/records/18123918/files/x/%2e%2e/'+file]){
  expect(await sourceCitations('zip',u,f)).toMatchObject({status:'unsupported',papers:[]});
 }
 expect(transport).not.toHaveBeenCalled();
 const canonical='https://zenodo.org/records/18123918/files/'+file;
 const api='https://zenodo.org/api/records/18123918/files/'+file+'/content';
 for(const [provider,url] of [['zip',canonical],['zip',api],['zenodo',api]])expect(await sourceCitations(provider,url,f)).toMatchObject({
  status:'matched',sourceMembership:'verified_file',sourceUrl:canonical,papers:[{basis:'source_citation',url:'https://doi.org/'+d}]
 });
});

it('recognizes only literal author Mars-Bench release members as original benchmark provenance',async()=>{
 const offline=vi.fn(async()=>new Response(null,{status:503}));
 const fetcher=offline as unknown as typeof fetch;
 for(const repo of ['Mirali33/mb-atmospheric_dust_cls_edr','Mirali33/mb-crater_multi_seg','Mirali33/mb-s5mars','Mirali33/mb-mmls']){
  expect(await sourceCitations('huggingface',repo,fetcher)).toMatchObject({status:'verified_snapshot',sourceUrl:'https://huggingface.co/datasets/'+repo,papers:[{basis:'source_citation',url:'https://doi.org/10.52202/085713-4098',evidence:expect.stringContaining('upstream rights')}]});
 }
 expect(offline).not.toHaveBeenCalled();
 for(const repo of ['another/mb-s5mars','Mirali33/mb-unknown','Mirali33/mb-s5mars/tree/main'])expect((await sourceCitations('huggingface',repo,fetcher)).papers).toHaveLength(0);
});

it('requires exact CubeSat deposit, file checksum and explicit publication relation before source attribution',async()=>{
 const name='Multi_Class_Dataset.zip',id=13147787,work='10.1117/12.2684047';
 const relation={identifier:work,scheme:'doi',relation:'isPartOf',resource_type:'publication'};
 const deposit={id,doi:'10.5281/zenodo.'+id,metadata:{title:'Astronomical Image Classification Dataset',license:{id:'cc-by-4.0'},related_identifiers:[relation]},files:[{key:name,checksum:'md5:aabae15c3c363cf09a04a87109f2d329'}]};
 const mock=(record:unknown)=>vi.fn(async (url:string)=>Response.json(url.includes('zenodo.org')?record:url.includes('?')?{message:{items:[]}}:
  {message:{DOI:work,title:['Data downlink prioritization using image classification on-board a 6U CubeSat'],type:'proceedings-article',published:{'date-parts':[[2023]]}}}));
 const u='https://zenodo.org/records/'+id+'/files/'+name;
 const run=(url:string,r:unknown)=>sourceCitations('zip',url,mock(r) as unknown as typeof fetch);
 expect(await run(u,deposit)).toMatchObject({status:'matched',sourceMembership:'verified_file',sourceLicense:'cc-by-4.0',papers:[{basis:'source_citation',url:'https://doi.org/'+work}]});
 for(const r of [{...deposit,files:[{key:name,checksum:'md5:incorrect'}]},{...deposit,metadata:{...deposit.metadata,related_identifiers:[{...relation,resource_type:'dataset'}]}}])expect((await run(u,r)).papers).toHaveLength(0);
 expect((await run(u.replace(name,'wrong.zip'),deposit)).papers).toHaveLength(0);
});
