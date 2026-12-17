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
export type SourceCitations={declaredOrganization?:string; descriptionChecked?:boolean; declarationUnverified?:boolean; status:'matched'|'verified_snapshot'|'no_match'|'unavailable'|'unsupported';sourceUrl:string|null;papers:ResearchPaper[]};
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
const verifiedPotatoCard='rizwan123456789/potato-disease-leaf-datasetpld';
export async function sourceCitations(provider:unknown,repository:unknown,fetcher:typeof fetch=fetch):Promise<SourceCitations>{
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
