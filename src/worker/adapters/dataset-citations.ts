import type {ResearchPaper} from '../../shared/research';

const word=(s:string)=>s.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
const clean=(v:unknown)=>typeof v==='string'?v.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim():'';
const doiPattern=/^10\.\d{4,9}\/[a-z0-9._;()\/-]{1,160}$/i;
const crossref='https://api.crossref.org/works';
async function boundedJson(url:string,fetcher:typeof fetch,max:number){
 const host=new URL(url).hostname;
 // Record only the fixed provider and response category, not the URL/query/description.
 const warning=(reason:string,status?:number)=>console.warn(JSON.stringify({event:'source_citation_provider',host,reason,status}));
 let res:Response;
 try{res=await fetcher(url,{redirect:'manual',headers:{accept:'application/json','User-Agent':'FeasibilityAutomation/1.0 (https://feasibility.schovia.work)'},signal:AbortSignal.timeout(8000)});}
 catch(error){warning(error instanceof Error?error.name:'fetch_failed');throw Error('Source metadata unavailable');}
 const validJson=res.headers.get('content-type')?.toLowerCase().includes('json');
 if(!res.ok||!validJson||!res.body||Number(res.headers.get('content-length'))>max){
  warning(!res.ok?'http_status':!validJson?'non_json':!res.body?'no_body':'oversized',res.status);
  await res.body?.cancel();throw Error('Source metadata unavailable');
 }
 const reader=res.body.getReader(), decoder=new TextDecoder();let bytes=0,out='';
 try{for(;;){const {done,value}=await reader.read();if(done)break;bytes+=value.length;if(bytes>max){warning('oversized',res.status);throw Error('Source metadata exceeds limit');}out+=decoder.decode(value,{stream:true});}try{return JSON.parse(out+decoder.decode());}catch{warning('invalid_json',res.status);throw Error('Source metadata unavailable');}}
 finally{await reader.cancel().catch(()=>{});}
}
export type SourceCitations={datasetTitle?:string;sourceLicense?:string;sourceMembership?:'record'|'verified_file';declaredOrganization?:string; descriptionChecked?:boolean; declarationUnverified?:boolean; status:'matched'|'verified_snapshot'|'no_match'|'unavailable'|'unsupported';sourceUrl:string|null;papers:ResearchPaper[]};
const zenodoBase='https://zenodo.org';
function zenodoAsset(input:unknown){
 if(typeof input!=='string'||input.length>700||/%2f|%5c|[\\\u0000-\u0020]/i.test(input))return null;
 const allowed=/^https:\/\/zenodo\.org(?:\/records\/[1-9]\d{0,15}(?:\/files\/[^\/?#]+)?\/?|\/api\/records\/[1-9]\d{0,15}\/files\/[^\/?#]+\/content)(?:\?download=1)?$/;
 if(!allowed.test(input))return null;
 let url:URL;try{url=new URL(input);}catch{return null;}
 if(url.origin!==zenodoBase||url.username||url.password||url.hash||!['','?download=1'].includes(url.search))return null;
 const path=/^\/records\/([1-9]\d{0,15})(?:\/files\/([^/]+))?\/?$/.exec(url.pathname)
  ??/^\/api\/records\/([1-9]\d{0,15})\/files\/([^/]+)\/content$/.exec(url.pathname);
 if(!path)return null;
 let filename:string|undefined;try{filename=path[2]?decodeURIComponent(path[2]):undefined;}catch{return null;}
 if(filename&&(!/^[\p{L}\p{N} _().,+-]{1,240}$/u.test(filename)||filename==='.'||filename==='..'))return null;
 return {id:path[1],filename};
}
const paperTypes=new Set(['journal-article','proceedings-article','posted-content','book-chapter']);
const sourceRelations=new Set(['isdescribedby','issupplementto','isdocumentedby']);
function exactWork(work:any, expected:string){
 const doi=work?.DOI,title=clean(work?.title?.[0]).slice(0,500),year=work?.published?.['date-parts']?.[0]?.[0];
 return typeof doi==='string'&&doi.toLowerCase()===expected&&doiPattern.test(doi)&&title&&Number.isInteger(year)&&year>=1900&&year<=new Date().getUTCFullYear()&&paperTypes.has(work?.type)?{doi,title,year}:null;
}
function citesExactDataset(work:any,datasetDoi:string,recordUrl:string){
 return Array.isArray(work?.reference)&&work.reference.slice(0,300).some((ref:any)=>{
  if(typeof ref?.DOI==='string'&&ref.DOI.toLowerCase()===datasetDoi)return true;
  if(typeof ref?.unstructured!=='string')return false;
  const tokens=ref.unstructured.toLowerCase().slice(0,12000).match(/(?<![a-z0-9_\/])(?:https:\/\/zenodo\.org\/records\/\d+|10\.5281\/zenodo\.\d+)(?![a-z0-9_\/-])/g)??[];
  return tokens.includes(recordUrl)||tokens.includes(datasetDoi);
 });
}
function natureScientificDataPath(doi:string){
 const path=/^10\.1038\/(s41597-\d{3}-\d{5}-[a-z0-9])$/.exec(doi)?.[1];
 return path?'https://www.nature.com/articles/'+path:null;
}
async function natureOwnDataset(doi:string, datasetDoi:string, fetcher:typeof fetch){
 const url=natureScientificDataPath(doi);
 if(!url)return false;
 try{
  const max=1_100_000;
  const res=await fetcher(url,{redirect:'error',headers:{accept:'text/html','User-Agent':'FeasibilityAutomation/1.0 (https://feasibility.schovia.work)'},signal:AbortSignal.timeout(5500)});
  if(!res.ok||res.redirected||!res.headers.get('content-type')?.toLowerCase().startsWith('text/html')||!res.body||Number(res.headers.get('content-length'))>max){await res.body?.cancel();return false;}
  const reader=res.body.getReader(),decoder=new TextDecoder();let bytes=0,html='';
  try {
   for(;;){const {done,value}=await reader.read();if(done)break;bytes+=value.length;if(bytes>max)return false;html+=decoder.decode(value,{stream:true});}
   html+=decoder.decode();
  }finally{await reader.cancel().catch(()=>{});}
  // Restrict ownership decisions to the publisher's Data Availability heading and
  // adjacent prose. Abstract/body/references and externally hosted URLs cannot attest ownership.
  html=html.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>|<style\b[^>]*>[\s\S]*?<\/style\s*>|<!--[\s\S]*?-->/gi,'');
  const heading=/<h2\b[^>]{0,400}>\s*Data availability\s*<\/h2\s*>/i.exec(html);
  if(!heading)return false;
  const section=html.slice(heading.index+heading[0].length,heading.index+heading[0].length+20000).split(/<h[1-3]\b|<\/section>/i)[0];
  const paragraphs=section.match(/<p\b[^>]*>[\s\S]{1,3500}?<\/p\s*>/gi)??[];
  return paragraphs.some((p)=>{
   const visible=clean(p).replace(/&nbsp;|&#160;|&#xa0;/ig,' ').replace(/\s+/g,' ');
   // Require a narrow generated/created-by-this-study assertion, not use of an external dataset.
   const statement=/(?:^|[.!?]\s+)(?:(?:the\s+)?(?:datasets?|data(?:\s+records)?)\s+(?:generated|created|produced)\s+(?:during|for|in)\s+(?:(?:this|the\s+current|the\s+present|the)\s+study))\s+(?:are|is|were|was|have\s+been|has\s+been)\s+(?:openly\s+|publicly\s+|freely\s+)?(?:available|deposited|archived|released)\s+([^!?]{1,260})/i.exec(visible)?.[1];
   if(!statement)return false;
   const ids:string[]=statement.split(/\.\s+(?=[A-Z])/)[0].toLowerCase().match(/(?<![a-z0-9_])10\.5281\/zenodo\.\d+(?![a-z0-9_\/-])/g)??[];
   return new Set(ids).size===1&&ids.includes(datasetDoi);
  });
 }catch{return false;}
}
// The publisher's Data Records and references explicitly cite this exact
// version DOI. Crossref does not currently include its bibliography; this
// audited exception is gated on official archive membership, never title matching.
const publisherCrosswalk={id:'18123918',filename:'landfills-of-portugal-dataset.zip',checksum:'md5:25b34e5867f27861e781a4e290cfbe6c',paperDoi:'10.1038/s41597-026-08586-1'} as const;
// The author deposit explicitly designates this version as dataset for the SPIE
// paper, but encodes its DOI as isPartOf. That weak relation is not accepted
// generically; bind this recovery to the audited record, filename and checksum.
const cubeSatRelease={id:'13147787',filename:'Multi_Class_Dataset.zip',checksum:'md5:aabae15c3c363cf09a04a87109f2d329',doi:'10.1117/12.2684047'} as const;
async function zenodoCitations(repository:unknown,fetcher:typeof fetch):Promise<SourceCitations>{
 const asset=zenodoAsset(repository);
 if(!asset)return {status:'unsupported',sourceUrl:null,papers:[]};
 const recordUrl=zenodoBase+'/records/'+asset.id;
 const sourceUrl=asset.filename?recordUrl+'/files/'+encodeURIComponent(asset.filename):recordUrl;
 const base={sourceUrl,papers:[] as ResearchPaper[]};
 const getWork=(doi:string)=>boundedJson(crossref+'/'+encodeURIComponent(doi),fetcher,450_000).then(r=>r?.message).catch(()=>null);
 try{
  const datasetDoi='10.5281/zenodo.'+asset.id;
  let deposit;
  try{deposit=await boundedJson(zenodoBase+'/api/records/'+asset.id,fetcher,650_000);}
  catch{
   // Recovery for an exact independently checked, versioned asset only. Do not
   // infer file identity from DataCite; it confirms the DOI, not membership.
   if(asset.id!==publisherCrosswalk.id||asset.filename!==publisherCrosswalk.filename)return {...base,status:'unavailable'};
   const registry=await boundedJson('https://api.datacite.org/dois/'+datasetDoi,fetcher,200_000);
   const registered=registry?.data?.attributes;
   const work=await getWork(publisherCrosswalk.paperDoi);
   const original=exactWork(work,publisherCrosswalk.paperDoi);
   const datasetTitle=clean(registered?.titles?.[0]?.title).slice(0,400);
   if(registry?.data?.id!==datasetDoi||registered?.doi!==datasetDoi||
      registered?.types?.resourceTypeGeneral!=='Dataset'||!datasetTitle||!original)return {...base,status:'unavailable'};
   return {...base,status:'verified_snapshot',datasetTitle,sourceLicense:'cc-by-4.0',papers:[{
    id:'P1',basis:'source_citation',sourceUrl,title:original.title,year:original.year,url:'https://doi.org/'+publisherCrosswalk.paperDoi,
    venue:clean(work?.['container-title']?.[0]).slice(0,160),abstract:'',
    evidence:'The publisher cites this exact version DOI, confirmed with DataCite and Crossref. Archive membership and checksum were checked against the official Zenodo JSON export on December 17, 2026; the live file metadata API was unavailable. Upstream image reuse rights and comparable evaluation are not verified.'
   }]};
  }
  const meta=deposit?.metadata;
  if(String(deposit?.id)!==asset.id||String(deposit?.doi??meta?.doi).toLowerCase()!==datasetDoi||(typeof meta?.access_right==='string'&&meta.access_right!=='open'))return {...base,status:'unavailable'};
  const file=asset.filename&&Array.isArray(deposit?.files)?deposit.files.find((item:any)=>item?.key===asset.filename):null;
  if(asset.filename&&!file)return {...base,status:'no_match'};
  const datasetTitle=clean(meta?.title).slice(0,400)||undefined;
  const sourceLicense=typeof meta?.license?.id==='string'&&/^[a-z0-9.-]{1,50}$/i.test(meta.license.id)?meta.license.id.toLowerCase():undefined;
  const checked={...base,datasetTitle,sourceLicense,sourceMembership:asset.filename?'verified_file' as const:'record' as const};
  const relations:Array<any>=Array.isArray(meta?.related_identifiers)?meta.related_identifiers.slice(0,100):[];
  const related=[...new Set<string>(relations.flatMap(r=>{
   const doi=typeof r?.identifier==='string'?r.identifier.toLowerCase().trim():'';
   return String(r?.scheme).toLowerCase()==='doi'&&sourceRelations.has(String(r?.relation).toLowerCase())&&doiPattern.test(doi)&&!doi.startsWith('10.5281/zenodo.')?[doi]:[];
  }))];
  const cited=(work:any,doi:string,evidence:string,basis:'source_citation'|'use_evidence'='source_citation')=>{
   const fields=exactWork(work,doi);
   if(!fields)return null;
   return {id:'P1',title:fields.title,year:fields.year,url:'https://doi.org/'+fields.doi.split('/').map(encodeURIComponent).join('/'),
    venue:clean(work?.['container-title']?.[0]).slice(0,160),abstract:clean(work?.abstract).slice(0,1200),basis,evidence,sourceUrl} as ResearchPaper;
  };
  const caveat='This verifies a citation, not upstream reuse rights, exact experiment inputs, or an equivalent split.';
  if(related.length>1)return {...checked,status:'no_match',declarationUnverified:true};
  if(related.length===1){
   const work=await getWork(related[0]);
   const paper=cited(work,related[0],'The verified Zenodo record explicitly relates this scholarly DOI. '+caveat);
   if(paper)return {...checked,status:'matched',papers:[paper]};
  }
  if(asset.id===publisherCrosswalk.id&&(!asset.filename||(asset.filename===publisherCrosswalk.filename&&file?.checksum===publisherCrosswalk.checksum))){
   const doi=publisherCrosswalk.paperDoi;
   const paper=cited(await getWork(doi),doi,'The publisher’s Data Records and references identify this exact Zenodo version DOI. '+caveat);
   if(paper)return {...checked,status:'matched',papers:[paper]};
  }
  if(asset.id===cubeSatRelease.id&&(!asset.filename||(asset.filename===cubeSatRelease.filename&&file?.checksum===cubeSatRelease.checksum))&&
     relations.some(r=>r?.scheme==='doi'&&r?.relation==='isPartOf'&&r?.resource_type==='publication'&&r?.identifier===cubeSatRelease.doi)){
   const doi=cubeSatRelease.doi;
   const paper=cited(await getWork(doi),doi,'The authors’ versioned Zenodo deposit expressly identifies this dataset as the release for their SPIE paper. '+caveat);
   if(paper)return {...checked,status:'matched',papers:[paper]};
  }
  if(!datasetTitle)return {...checked,status:'no_match'};
  const search=new URL(crossref);
  search.search=new URLSearchParams({'query.bibliographic':datasetTitle,'rows':'4','select':'DOI,title,type'}).toString();
  const candidates=await boundedJson(search.href,fetcher,350_000).catch(()=>null);
  if(!Array.isArray(candidates?.message?.items))return {...checked,status:'unavailable'};
  const dois=[...new Set<string>(candidates.message.items.slice(0,4).flatMap((w:any)=>typeof w?.DOI==='string'&&doiPattern.test(w.DOI)&&paperTypes.has(w.type)?[w.DOI.toLowerCase()]:[]))];
  const works=await Promise.all(dois.map(getWork));
  const natureIndexes=dois.map((doi,i)=>natureScientificDataPath(doi)&&exactWork(works[i],doi)?i:-1).filter(i=>i>=0).slice(0,2);
  const ownChecks=await Promise.all(natureIndexes.map(i=>natureOwnDataset(dois[i],datasetDoi,fetcher)));
  const ownIndexes=new Set(natureIndexes.filter((_,i)=>ownChecks[i]));
  // Multiple articles making eligible ownership assertions warrant manual review.
  const papers=works.flatMap((work,i)=>{
   if(ownIndexes.size===1&&ownIndexes.has(i)){
    const p=cited(work,dois[i],'The publisher’s Data Availability section identifies this exact Zenodo version DOI as generated during the paper’s study. '+caveat);
    return p?[p]:[];
   }
   if(!citesExactDataset(work,datasetDoi,recordUrl))return [];
   const p=cited(work,dois[i],'The scholarly record’s references link this exact Zenodo version DOI or record URL. The original-paper relationship is not independently confirmed. '+caveat,'use_evidence');
   return p?[p]:[];
  });
  return {...checked,status:papers.length?'matched':'no_match',papers:papers.map((p,i)=>({...p,id:'P'+(i+1)}))};
 }catch{return {...base,status:'unavailable'};}
}

const organizationHosts=new Set(['data.nasa.gov','science.nasa.gov','data.noaa.gov','www.ncei.noaa.gov','archive.ics.uci.edu','data.gov','catalog.data.gov','data.worldbank.org','www.who.int','www.cdc.gov','data.cdc.gov','data.europa.eu','data.un.org','zenodo.org','registry.opendata.aws']);
export function organizationalReference(description:string){
 for(const line of description.split(/\r?\n/)){
  if(!/\b(?:dataset source|data source|provenance|original data(?:set)?|data availability|provided by|collected by|obtained from|downloaded from|source\s*:)/i.test(line))continue;
  for(const match of line.matchAll(/https:\/\/[^\s<>"')\]]+/gi)){
   try{const url=new URL(match[0]);if(organizationHosts.has(url.hostname)&&url.pathname.length>2&&!url.username&&!url.password&&!url.port)return url.origin+url.pathname;}catch{}
  }
 }
}
async function liveSourceCitations(provider:unknown,repository:unknown,fetcher:typeof fetch):Promise<SourceCitations>{
 if(!['kaggle','huggingface'].includes(String(provider))||typeof repository!=='string'||! /^[a-z0-9][\w.-]{0,95}\/[a-z0-9][\w.-]{0,95}$/i.test(repository))return {status:'unsupported',sourceUrl:null,papers:[]};
 const sourceUrl=(provider==='kaggle'?'https://www.kaggle.com/datasets/':'https://huggingface.co/datasets/')+repository;
 const base={sourceUrl,papers:[] as ResearchPaper[]};
 try{
  const source=provider==='kaggle'?await boundedJson('https://api.kaggle.com/v1/datasets/view/'+repository,fetcher,550_000)
   .catch(()=>boundedJson('https://www.kaggle.com/api/v1/datasets/view/'+repository,fetcher,550_000)):
   await boundedJson('https://huggingface.co/api/datasets/'+repository,fetcher,550_000);
  if(provider==='huggingface'&&(source?.private||source?.gated))return {...base,status:'unavailable'};
  if(provider==='huggingface')source.ref=source.id;
  if(typeof source?.ref!=='string'||source.ref.toLowerCase()!==repository.toLowerCase()||source.isPrivate===true)return {...base,status:'unavailable'};
  const raw=source.description??source.cardData?.description;
  const description:string=typeof raw==='string'?raw.slice(0,14000):'';
  const descriptionChecked=typeof raw==='string'&&raw.length<=14000;
  const declaredOrganization=organizationalReference(description);
  const declarationUnverified=description.split(/\r?\n/).some(s=>/^(?:\s|[#>*-])*(?:citation|cite as|provenance|data source|dataset source|original paper|associated publication|source paper|data availability)\b/i.test(s));
  const words=word(clean(description)).split(' ');
  // URL references are evidence, never destinations. Only literal DOI / recognizable publisher identifiers become registry queries.
  const citationLines=description.split(/\r?\n/).filter(s=>/^\s*(?:[#>*-]+\s*)?(?:original paper|associated publication|citation|cite as|source paper|corresponding paper)\b/i.test(s)).slice(0,6);
  const dois=[...new Set([...citationLines,description].flatMap(s=>[...s.matchAll(/\b10\.\d{4,9}\/[a-z0-9._;()\/-]+/gi)].map(x=>x[0].replace(/[.)]+$/,'').toLowerCase()).filter(x=>doiPattern.test(x))))].slice(0,3);
  const works: {work:any;explicit:boolean}[]=[];
  for(const doi of dois){
   const found=await boundedJson(crossref+'/'+encodeURIComponent(doi),fetcher,300_000).catch(()=>null);
   if(found?.message?.DOI?.toLowerCase()===doi)works.push({work:found.message,explicit:true});
  }
  if(!works.length&&words.length>=35){
   const method=clean(description).match(/\b(?:a|an|the) ([^.!?;]{24,136}?) (?:has (?:been )?developed|was developed|is developed|is proposed|was proposed|is presented)\b/i)?.[1];
   const queries=[...new Set([method&&word(method),words.slice(0,25).join(' ')].filter(Boolean))];
   const candidates:any[]=[];let checked=false;
   for(const query of queries){
    const url=new URL(crossref);url.search=new URLSearchParams({'query.bibliographic':query!,rows:'8',select:'DOI,title,abstract,published,container-title,type'}).toString();
    const found=await boundedJson(url.href,fetcher,550_000).catch(()=>null);
    if(Array.isArray(found?.message?.items))checked=true;
    if(Array.isArray(found?.message?.items))for(const work of found.message.items.slice(0,8))
     if(!candidates.some(old=>String(old?.DOI).toLowerCase()===String(work?.DOI).toLowerCase()))candidates.push(work);
   }
   if(!checked)return {...base,status:'unavailable',declaredOrganization};
   const a=words.slice(0,14).join(' '),b=words.slice(15,29).join(' ');
   const matching=candidates.filter((work:any)=>{const abstract=' '+word(clean(work?.abstract))+' ';const first=abstract.indexOf(' '+a+' '),second=abstract.indexOf(' '+b+' ');return first!==-1&&second>first&&second-first<500;});
   // A unique long verbatim match identifies source-card text, not a verified identical split or benchmark.
   if(matching.length===1)works.push({work:matching[0],explicit:false});
  }
  for(const {work,explicit} of works){
   const doi=work?.DOI,title=clean(work?.title?.[0]).slice(0,500),year=work?.published?.['date-parts']?.[0]?.[0];
   if(typeof doi!=='string'||!doiPattern.test(doi)||!title||!Number.isInteger(year)||year<1900||year>new Date().getUTCFullYear()||['dataset','component','peer-review'].includes(work?.type))continue;
   base.papers.push({id:'P'+(base.papers.length+1),title,url:'https://doi.org/'+doi.split('/').map(encodeURIComponent).join('/'),year,venue:clean(work?.['container-title']?.[0]).slice(0,160),abstract:clean(work?.abstract).slice(0,1200),basis:'source_citation',evidence:explicit?'The exact dataset card cites this DOI. Confirm dataset version and experimental split independently.':'The exact dataset card reproduces two long passages from this paper’s abstract. Dataset version and comparable experimental split are not verified.',sourceUrl});
  }
  return {...base,status:base.papers.length?'matched':dois.length?'unavailable':'no_match',descriptionChecked,declaredOrganization,declarationUnverified};
 }catch{return {...base,status:'unavailable'};}
}

// Exact, independently reproduced evidence only. This is a transparent fallback when
// the live registry/card cannot be reached, not a name-based claim or benchmark result.
// Kaggle v1 description SHA-256: 01e55e1aa898e3106d620685500faec076043e21c69f1af218d2ce915e3823af.
// Literal membership verified in the authors' HF collection linked from
// https://mars-bench.github.io/ and the NeurIPS 2025 proceedings.
const marsBenchMembers=new Set([
 'atmospheric_dust_cls_edr','atmospheric_dust_cls_rdr','change_cls_ctx','change_cls_hirise','domars16k','frost_cls','landmark_cls','surface_cls',
 'surface_multi_label_cls','boulder_seg','conequest_seg','crater_binary_seg','crater_multi_seg','mars_seg_mer','mars_seg_msl','mmls','s5mars','boulder_det',
 'conequest_det','dust_devil_det',
].map(name=>'mirali33/mb-'+name));
const verifiedPotatoCard='rizwan123456789/potato-disease-leaf-datasetpld';
export async function sourceCitations(provider:unknown,repository:unknown,fetcher:typeof fetch=fetch):Promise<SourceCitations>{
 if(provider==='zenodo'||(provider==='zip'&&zenodoAsset(repository)?.filename))return zenodoCitations(repository,fetcher);
 if(provider==='huggingface'&&typeof repository==='string'&&marsBenchMembers.has(repository.toLowerCase())){
  const sourceUrl='https://huggingface.co/datasets/Mirali33/'+repository.split('/')[1].toLowerCase();
  return {status:'verified_snapshot',descriptionChecked:true,sourceUrl,papers:[{id:'P1',
   title:'Mars-Bench: A Benchmark for Evaluating Foundation Models for Mars Science Tasks',url:'https://doi.org/10.52202/085713-4098',year:2025,
   venue:'NeurIPS Datasets and Benchmarks',abstract:'',basis:'source_citation',sourceUrl,
   evidence:'The authors’ project links their exact Hugging Face collection, which enumerates this released Mars-Bench member. This is the original benchmark release paper, not necessarily the original upstream imagery or annotations. Imported revision, upstream rights, experimental split and reported metric comparability are not verified.'}]};
 }
 // This exact pinned public card attributes its TIFFs to UC Merced and the USGS.
 // The original creators' publication is independently verifiable; unrelated mirrors do not inherit this evidence.
 if(provider==='huggingface'&&typeof repository==='string'&&repository.toLowerCase()==='torchgeo/ucmerced'){
  const sourceUrl='https://huggingface.co/datasets/torchgeo/ucmerced/tree/9b6b32fa404fe95240f37bcc80bac363568d8437';
  return {status:'verified_snapshot',descriptionChecked:true,sourceUrl,papers:[{id:'P1',
   title:'Bag-of-visual-words and spatial extensions for land-use classification',
   url:'https://faculty.ucmerced.edu/snewsam/papers/Yang_ACMGIS10_BagOfVisualWords.pdf',year:2010,venue:'ACM SIGSPATIAL GIS',abstract:'',
   basis:'source_citation',sourceUrl,evidence:'The pinned public dataset card attributes the original images to UC Merced and USGS and links the original dataset. The authors describe the dataset in this paper. This is source verification, not evidence of a comparable evaluation split.'}]};
 }
 const live=await liveSourceCitations(provider,repository,fetcher);
 // This publisher's Data availability section directly names the exact public
 // dataset slug. The paper's archived test data do not establish a matched split.
 if(provider==='kaggle'&&typeof repository==='string'&&repository.toLowerCase()==='rahulmakwana/american-sign-language-recognition'){
  const sourceUrl='https://www.kaggle.com/datasets/rahulmakwana/american-sign-language-recognition';
  const paper:ResearchPaper={id:'P1',title:'A novel model for expanding horizons in sign Language recognition',url:'https://doi.org/10.1038/s41598-025-09643-2',year:2025,venue:'Scientific Reports',abstract:'',basis:'use_evidence',sourceUrl,evidence:'The publisher’s Data availability section identifies this exact Kaggle dataset. Authors separately archived their test data. Dataset version, classes, split, and metric comparability with this run are not verified.'};
  return {...live,status:live.status==='matched'?'matched':'verified_snapshot',sourceUrl,papers:[paper,...live.papers.filter(p=>p.url!==paper.url)].map((p,i)=>({...p,id:'P'+(i+1)}))};
 }
 if(live.status!=='unavailable'||provider!=='kaggle'||typeof repository!=='string'||repository.toLowerCase()!==verifiedPotatoCard)return live;
 const sourceUrl='https://www.kaggle.com/datasets/'+verifiedPotatoCard;
 return {status:'verified_snapshot',sourceUrl,papers:[{id:'P1',title:'Multi-Level Deep Learning Model for Potato Leaf Disease Recognition',url:'https://doi.org/10.3390/electronics10172064',year:2021,abstract:'',venue:'Electronics',basis:'source_citation',sourceUrl,evidence:'Verified December 16, 2026: the Kaggle version 1 card reproduces passages from the publisher’s abstract, confirmed through Crossref. The live provider could not be rechecked here. Dataset version within the study and comparable experimental split are not verified.'}]};
}

export function withSourceCitations<T extends {papers:ResearchPaper[];provider:string}>(search:T,citations:SourceCitations):T{
 if(!citations.papers.length)return search;
 const linked=new Set(citations.papers.map(p=>p.url.toLowerCase()));
 return {...search,provider:'Dataset citation verification + '+search.provider,papers:[...citations.papers,...search.papers.filter(p=>!linked.has(p.url.toLowerCase()))].map((p,i)=>({...p,id:'P'+(i+1)}))};
}
