import {evaluateTabular,numericTabularColumns,parseTabularCsv,TabularInputError,TABULAR_LIMITS} from '../../shared/tabular-feasibility';

// No DNS to user-controlled domains, arbitrary redirects, executable inputs or credentials.
export function mentorPublicCsv(value:string):URL|null {
 let url:URL;
 try{url=new URL(value);}catch{return null;}
 if(url.protocol!=='https:'||url.port||url.username||url.password||url.search||url.hash)return null;
 if(url.hostname==='github.com'){
  const blob=url.pathname.match(/^\/([\w.-]+)\/([\w.-]+)\/blob\/([\w.-]+)\/((?:[\w.-]+\/)*[\w.-]+\.csv)$/i);
  if(blob)url=new URL('https://raw.githubusercontent.com/'+blob.slice(1).join('/'));
 }
 const isGithub=url.hostname==='raw.githubusercontent.com'&&/^\/[\w.-]+\/[\w.-]+\/[\w.-]+\/(?:[\w.-]+\/)*[\w.-]+\.csv$/i.test(url.pathname);
 const isUci=url.hostname==='archive.ics.uci.edu'&&/^\/ml\/machine-learning-databases\/(?:[\w.-]+\/)*[\w.-]+\.csv$/i.test(url.pathname);
 return isGithub||isUci?url:null;
}
type NeedsReview={verdict:'weak'|'failed';reason:string};
function weak(reason:string):NeedsReview{return {verdict:'weak',reason};}
function failed(reason:string):NeedsReview{return {verdict:'failed',reason};}

export type MentorColumnPlanner=(info:{idea:string;headers:string[];numericColumns:string[]})=>Promise<{target:string;features:string[]}|null>;
export async function runMentorTabular(source:string,idea:string,download:typeof fetch=fetch,planner?:MentorColumnPlanner){
 const url=mentorPublicCsv(source);
 if(!url)return failed('The public CSV URL is not supported by this connector.');
 const fields=(key:string)=>[...idea.matchAll(new RegExp('^'+key+'\\s*:\\s*(.+)$','gim'))];
 const targets=fields('Target'),features=fields('Features');
 const independence=fields('Independent rows').at(-1)?.[1].trim().toLowerCase();
 const confirmed=independence===undefined?/\b(?:each row is an independent (?:sample|observation)|rows are independent)\b/i.test(idea):independence==='yes';
 if(!confirmed||(!planner&&(!targets.length||!features.length)))
  return weak('The CSV baseline needs a categorical target, pre-outcome numeric features, and independent rows. Add Target: column, Features: column1, column2, and Independent rows: yes if the dataset documentation supports that split.');
 if(/\b(?:patient|geographic|chronological|temporal|time series|grouped|longitudinal|repeated measures|regression|forecasting)\b/i.test(idea))
  return weak('This idea requires a different task or evaluation split than the independent-row classification runner.');
 try{
  let response:Response;
  try{response=await download(url.href,{redirect:'error',signal:AbortSignal.timeout(12000),headers:{Accept:'text/csv,text/plain,application/octet-stream'}});}
  catch(e){return failed(e instanceof Error&&e.name==='TimeoutError'?'The public CSV download timed out.':'The public CSV could not be downloaded.');}
  if(response.status===408||response.status===429||response.status>=500)return failed('The public CSV provider is temporarily unavailable.');
  if(!response.ok||!response.body)return failed('The public CSV could not be downloaded.');
  const size=response.headers.get('Content-Length'), type=response.headers.get('Content-Type')??'';
  if(size!==null&&(!/^\d+$/.test(size)||Number(size)>TABULAR_LIMITS.bytes))return failed('The CSV exceeds the 750 KB baseline limit.');
  if(!/^(?:text\/(?:csv|plain)|application\/octet-stream)(?:;|$)/i.test(type))return failed('The link did not return a plain CSV payload.');
  const reader=response.body.getReader(),data=new Uint8Array(TABULAR_LIMITS.bytes);
  let used=0;
  try{while(true){
   const {value,done}=await reader.read();if(done)break;
   if(value.length>data.length-used){void reader.cancel().catch(()=>{});return failed('The CSV exceeds the 750 KB baseline limit.');}
   data.set(value,used);used+=value.length;
  }}finally{reader.releaseLock();}
  const raw=data.slice(0,used);
  const table=parseTabularCsv(new TextDecoder('utf-8',{fatal:true}).decode(raw));
  if(table.headers.some(h=>/\b(?:email|phone|address|patient|ssn|name|passport|dob|biometric)\b/i.test(h.replaceAll('_',' '))))return weak('The CSV contains columns that may identify individuals. Use a documented non-sensitive release.');
  const selectedTarget=targets.at(-1)?.[1].trim(),selectedFeatures=features.at(-1)?.[1].split(',').map(x=>x.trim());
  const plan=selectedTarget&&selectedFeatures?{target:selectedTarget,features:selectedFeatures}:await planner?.({idea,headers:table.headers,numericColumns:numericTabularColumns(table,'')});
  if(!plan||!table.headers.includes(plan.target)||!plan.features.length||plan.features.some(x=>/\b(?:id|label|target|outcome|status|timestamp)\b/i.test(x.replaceAll('_',' '))))return weak('The idea did not identify a clear categorical target and eligible pre-outcome numeric features. Specify the exact target and feature columns and why they precede the outcome.');
  const result=evaluateTabular(table,plan);
  const variant=evaluateTabular(table,{...plan,robustScaling:true});
  const digest=await crypto.subtle.digest('SHA-256',raw);
  const metrics=({accuracy,balancedAccuracy,macroF1}:typeof result.metrics)=>({accuracy,balancedAccuracy,macroF1});
  return {verdict:'weak' as const,reason:'A tabular comparison ran. Baseline evidence alone does not verify the proposed contribution, provenance, or novelty.',evidence:{
   source:url.href,sha256:[...new Uint8Array(digest)].map(x=>x.toString(16).padStart(2,'0')).join(''),method:result.method,
   rows:result.rowCount,removedDuplicates:result.removedDuplicates,holdoutRows:result.manifest.holdoutRows.length,seed:result.seed,
   target:result.target,features:result.features,model:metrics(result.metrics),majorityBaseline:metrics(result.baseline),
   crossValidation:result.crossValidation,gate:result.gate,
   testedVariant:{question:'Does median/IQR scaling instead of mean/standard-deviation scaling change held-out performance?',split:'Same rows, folds, and holdout as the standardized model; preprocessing fit on training rows only.',model:metrics(variant.metrics),crossValidation:variant.crossValidation,deltaBalancedAccuracy:variant.metrics.balancedAccuracy-result.metrics.balancedAccuracy},
  }};
 }catch(error){if(error instanceof TabularInputError)return weak(error.message);return failed('The CSV was unavailable or could not be decoded as UTF-8.');}
}
