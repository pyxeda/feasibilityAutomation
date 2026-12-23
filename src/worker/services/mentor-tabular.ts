import {evaluateMentorForecast} from './mentor-forecast';
import {evaluateTabular,numericTabularColumns,parseTabularCsv,TabularInputError,TABULAR_LIMITS,type TabularCsv} from '../../shared/tabular-feasibility';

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
type NeedsReview={verdict:'weak'|'failed';reason:string;inspection?:{rows:number;columns:number;eligibleNumericColumns:number;observedClockColumns:number}};
function weak(reason:string):NeedsReview{return {verdict:'weak',reason};}
function failed(reason:string):NeedsReview{return {verdict:'failed',reason};}

function categorical(table:TabularCsv,target:string){
 const i=table.headers.indexOf(target);
 if(i===-1)return false;
 const counts=new Map<string,number>();
 for(const row of table.rows){
  const v=row[i];
  if(!/^(?:|na|n\/a|null|nan)$/i.test(v)&&v.length<=60)counts.set(v,(counts.get(v)??0)+1);
 }
 return counts.size>=2&&counts.size<=TABULAR_LIMITS.classes&&[...counts.values()].every(n=>n>=TABULAR_LIMITS.minPerClass);
}
function potentiallyIdentifyingValues(table:TabularCsv){
 return table.rows.some(row=>row.some(v=>/^[^ @]+@[^ @]+\.[a-z]{2,}$/i.test(v)||/^\d{3}-\d{2}-\d{4}$/.test(v)));
}
export type MentorColumnPlanner=(info:{idea:string;headers:string[];numericColumns:string[]})=>Promise<{target:string;features:string[]}|null>;
export async function runMentorTabular(source:string,idea:string,download:typeof fetch=fetch,planner?:MentorColumnPlanner){
 const url=mentorPublicCsv(source);
 if(!url)return failed('The public CSV URL is not supported by this connector.');
 const fields=(key:string)=>[...idea.matchAll(new RegExp('^'+key+'\\s*:\\s*(.+)$','gim'))];
 const targets=fields('Target'),features=fields('Features');
 const selectedTarget=targets.at(-1)?.[1].trim(),selectedFeatures=features.at(-1)?.[1].split(',').map(x=>x.trim());
 const independence=fields('Independent rows').at(-1)?.[1].trim().toLowerCase();
 const confirmed=independence==='yes'||(independence===undefined&&/\b(?:each row is an independent (?:sample|observation)|rows are independent)\b/i.test(idea));
 const inferredClock=fields('Time(?: column|stamp)?').at(-1)?.[1].trim();
 const forecast=!!inferredClock||/\b(?:forecast\w*|time[ -]series|one[ -]step|rolling origin)\b/i.test(idea);
 const grouped=/\b(?:patient|geographic|grouped|longitudinal|repeated measures|multi[ -]series|panel data)\b/i.test(idea);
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
  const normalized=(h:string)=>h.replace(/([a-z])([A-Z])/g,'$1 $2').replace(/[_-]/g,' ').toLowerCase();
  if(table.headers.some(h=>/\b(?:email|phone|street address|address|patient|ssn|name|passport|dob|biometric|latitude|longitude)\b/.test(normalized(h)))||potentiallyIdentifyingValues(table))
   return weak('The CSV may contain identifying data. Use a documented non-sensitive release.');
  const clock=table.headers.filter(h=>/^(?:time|timestamp|datetime|date|year|period|time index)$/.test(normalized(h)));
  const inspection={rows:table.rows.length,columns:table.headers.length,eligibleNumericColumns:numericTabularColumns(table,'').length,observedClockColumns:clock.length};
  const stop=(reason:string)=>({...weak(reason),inspection});
  const digest=await crypto.subtle.digest('SHA-256',raw);
  const sha256=[...new Uint8Array(digest)].map(x=>x.toString(16).padStart(2,'0')).join('');
  const observedGroups=table.headers.some(h=>/^(?:(?:group|site|subject|entity|station|sensor|location|unit|participant|device|series|region|account|customer|household)(?:| id| code| index)|(?:train|test|validation)? ?split|fold)$/.test(normalized(h)));
  if(grouped||observedGroups)return stop('Inspection found a group, panel, or prescribed split. No independent-row result was substituted; this dataset needs a documented group-aware benchmark.');
  if(forecast){
   if(/\b(?:multi[ -]step|(?:[2-9]|[1-9]\d+)[ -](?:day|hour|month|week|step)s?[ -](?:ahead|forecast|horizon)|known[ -]future covariates)\b/i.test(idea))return stop('The requested forecast needs a horizon or covariates beyond the supported one-step univariate runner.');
   const time=inferredClock??(clock.length===1?clock[0]:undefined);
   const others=numericTabularColumns(table,time??'').filter(h=>!clock.includes(h));
   const target=selectedTarget??(others.length===1?others[0]:undefined);
   if(!time||!target||time===target||!table.headers.includes(time)||!table.headers.includes(target))
    return stop('The forecast inspection did not identify one numeric response and one observed clock. No random split was substituted.');
   try{
    const result=evaluateMentorForecast(table,{target,time});
    return {...result,evidence:{...result.evidence,source:url.href,sha256,inspection}};
   }catch(error){if(error instanceof TabularInputError)return stop(error.message);throw error;}
  }
  if(independence==='no'||/^\s*independent rows\s*:\s*(?!yes\s*$)\S/im.test(idea)||clock.length||/\b(?:chronological|temporal|regression)\b/i.test(idea))
   return stop('The inspected data or idea needs a temporal, grouped, or regression benchmark. No independent-row result was substituted.');
  const numeric=numericTabularColumns(table,selectedTarget??'');
  const eligibleFeature=(h:string)=>numeric.includes(h)&&!/\b(?:id|index|label|target|outcome|status|timestamp|score|prediction|probability|result|post|after|assigned|class|split|fold)\b/.test(normalized(h));
  const labels=table.headers.filter(h=>/^(?:class|label|category|target)$/.test(normalized(h))&&categorical(table,h));
  let selectedFeaturesForPlanner:string[]|undefined;
  let defaultTarget=selectedTarget??(labels.length===1?labels[0]:undefined);
  if(!defaultTarget&&planner){
   const supplied=await planner({idea,headers:table.headers,numericColumns:numeric.filter(eligibleFeature)});
   if(supplied?.target&&supplied.features.length&&table.headers.includes(supplied.target)&&categorical(table,supplied.target))
    defaultTarget=supplied.target,selectedFeaturesForPlanner=supplied.features;
  }
  if(!defaultTarget||!categorical(table,defaultTarget))
   return stop('The inspected data did not identify an unambiguous categorical target. No label or task was invented.');
  const plan={target:defaultTarget,features:selectedFeatures??selectedFeaturesForPlanner??numeric.filter(h=>h!==defaultTarget&&eligibleFeature(h)).slice(0,TABULAR_LIMITS.features)};
  if(!plan.features.length||plan.features.some(x=>x===plan.target||!eligibleFeature(x)))return stop('No eligible numeric features could be used without a clear leakage risk.');
  let result,variant,gaussian;
  try{
   result=evaluateTabular(table,{...plan,repair:true});
   variant=evaluateTabular(table,{...plan,repair:true,robustScaling:true});
   gaussian=evaluateTabular(table,{...plan,repair:true,gaussian:true});
  }catch(error){if(error instanceof TabularInputError)return stop(error.message);throw error;}
  const metrics=({accuracy,balancedAccuracy,macroF1}:typeof result.metrics)=>({accuracy,balancedAccuracy,macroF1});
  return {verdict:'weak' as const,reason:'A tabular comparison ran. Baseline evidence alone does not verify the proposed contribution, provenance, or novelty.',evidence:{
   source:url.href,sha256,inspection,method:result.method,
   splitAssumption:confirmed?'Independent rows stated by submitter; not audited.':'Exploratory stratified split: no group or clock column detected; independence and feature availability at prediction time are unverified.',
   rows:result.rowCount,removedDuplicates:result.removedDuplicates,repair:result.repair,holdoutRows:result.manifest.holdoutRows.length,seed:result.seed,
   target:result.target,features:result.features,model:metrics(result.metrics),majorityBaseline:metrics(result.baseline),
   crossValidation:result.crossValidation,gate:result.gate,
   secondModel:{method:gaussian.method,model:metrics(gaussian.metrics),crossValidation:gaussian.crossValidation,deltaBalancedAccuracy:gaussian.metrics.balancedAccuracy-result.metrics.balancedAccuracy},
   testedVariant:{question:'Does median/IQR scaling instead of mean/standard-deviation scaling change held-out performance?',split:'Same rows, folds, and holdout as the standardized model; preprocessing fit on training rows only.',model:metrics(variant.metrics),crossValidation:variant.crossValidation,deltaBalancedAccuracy:variant.metrics.balancedAccuracy-result.metrics.balancedAccuracy},
  }};
 }catch(error){if(error instanceof TabularInputError)return weak(error.message);return failed('The CSV was unavailable or could not be decoded as UTF-8.');}
}
