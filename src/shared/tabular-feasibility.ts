export class TabularInputError extends Error {}
export const TABULAR_LIMITS={bytes:750_000,rows:2_500,columns:48,features:24,classes:8,minPerClass:15} as const;
export type TabularCsv={headers:string[];rows:string[][]};
export function parseTabularCsv(source:string):TabularCsv{
 if(new TextEncoder().encode(source).length>TABULAR_LIMITS.bytes)throw new TabularInputError("CSV exceeds 750 KB.");
 const s=source.replace(/^\ufeff/,"");if(!s.trim()||s.includes("\0"))throw new TabularInputError("Choose a valid UTF-8 CSV.");
 const rows:string[][]=[];let row:string[]=[],value="",quoted=false,closed=false;
 const cell=()=>{row.push(value.trim());if(row.length>TABULAR_LIMITS.columns)throw new TabularInputError("CSV exceeds 48 columns.");value="";closed=false;};
 const record=()=>{cell();if(row.some(Boolean))rows.push(row);if(rows.length>TABULAR_LIMITS.rows+1)throw new TabularInputError("CSV exceeds 2,500 data rows.");row=[];};
 for(let i=0;i<s.length;i++){
  const c=s[i];
  if(quoted){
   if(c==='"'){if(s[i+1]==='"'){value+='"';i++;}else{quoted=false;closed=true;}}else value+=c;
  }else if(c===',')cell();
  else if(c==='\n'||c==='\r'){if(c==='\r'&&s[i+1]==='\n')i++;record();}
  else if(c==='"'){if(value||closed)throw new TabularInputError("Malformed CSV quote.");quoted=true;}
  else if(closed)throw new TabularInputError("Malformed CSV after a closing quote.");
  else value+=c;
  if(value.length>500)throw new TabularInputError("CSV fields must be at most 500 characters.");
 }
 if(quoted)throw new TabularInputError("An input field is missing its closing quote.");
 if(value||row.length||closed)record();
 const headers=rows.shift();
 if(!headers||headers.length<2||headers.some(h=>!h||h.length>80)||new Set(headers.map(h=>h.toLowerCase())).size!==headers.length)throw new TabularInputError("CSV needs distinct nonempty column names (at most 80 characters).");
 if(!rows.length||rows.some(r=>r.length!==headers.length))throw new TabularInputError("Every data row must have the same number of fields as the header.");
 return {headers,rows};
}
const missing=(cell:string)=>/^(?:|na|n\/a|null|nan)$/i.test(cell);
const numberPattern=/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const asNumber=(s:string)=>numberPattern.test(s)&&Math.abs(Number(s))<=1e15?Number(s):null;
export function numericTabularColumns(table:TabularCsv,target:string){
 return table.headers.filter((header,i)=>{
  if(header===target||/(?:^|[^a-z])(?:id|index|uuid|identifier|date|timestamp|time)(?:$|[^a-z])/i.test(header))return false;
  const present=table.rows.map(row=>row[i]).filter(x=>!missing(x));
  return present.length>=Math.ceil(table.rows.length/2)&&present.every(s=>asNumber(s)!==null);
 });
}
type Sample={row:number;label:string;values:(number|null)[]};
export type TabularMetrics={accuracy:number;balancedAccuracy:number;macroF1:number;confusion:number[][]};
export type TabularResult={
 method:"standardized-nearest-centroid"|"regularized-gaussian-naive-bayes";target:string;features:string[];labels:string[];
 rowCount:number;removedDuplicates:number;repair?:{removedInvalid:number;removedConflicting:number};seed:number;threshold:number;metrics:TabularMetrics;baseline:TabularMetrics;
 crossValidation:{accuracy:number;balancedAccuracy:number;macroF1:number}[];
 manifest:{trainRows:number[];holdoutRows:number[];foldValidationRows:number[][]};holdoutSupport:{label:string;count:number}[];
 gate:{passed:boolean;reasons:string[]};
};
const average=(xs:number[])=>xs.reduce((a,b)=>a+b,0)/xs.length;
const quantile=(values:number[],p:number)=>{const i=(values.length-1)*p,k=Math.floor(i);return values[k]+(values[Math.ceil(i)]-values[k])*(i-k);};
function fit(train:Sample[],labels:string[],size:number,robust:boolean,gaussian=false){
 const sums=Array.from({length:size},(_,i)=>train.flatMap(r=>r.values[i]===null?[]:[r.values[i]!]));
 if(sums.some(values=>!values.length))throw new TabularInputError("A training fold has an entirely empty feature. Remove sparse features and retry.");
 const ordered=robust?sums.map(values=>[...values].sort((a,b)=>a-b)):null;
 const mean=ordered?ordered.map(x=>quantile(x,.5)):sums.map(average);
 const sd=ordered?ordered.map(x=>(quantile(x,.75)-quantile(x,.25))||1):sums.map((values,i)=>Math.sqrt(average(values.map(x=>(x-mean[i])**2)))||1);
 const scale=(row:Sample)=>row.values.map((x,i)=>x===null?0:(x-mean[i])/sd[i]);
 const classes=labels.map(label=>train.filter(r=>r.label===label).map(scale));
 const centers=classes.map(rows=>Array.from({length:size},(_,i)=>average(rows.map(x=>x[i]))));
 const vars=gaussian?classes.map((rows,c)=>Array.from({length:size},(_,i)=>Math.max(.05,average(rows.map(x=>(x[i]-centers[c][i])**2))))):null;
 let largest=0;for(let i=1;i<classes.length;i++)if(classes[i].length>classes[largest].length)largest=i;
 return {majority:labels[largest],predict(row:Sample){
  const values=scale(row),distance=(k:number)=>centers[k].reduce((total,c,i)=>{const d=(c-values[i])**2,v=vars?.[k][i];return total+(v===undefined?d:d/v+Math.log(v));},0);
  let best=0,d=distance(0);for(let i=1;i<centers.length;i++){const x=distance(i);if(x<d){best=i;d=x;}}return labels[best];
 }};
}
function metrics(rows:Sample[],predict:(row:Sample)=>string,labels:string[]):TabularMetrics{
 const n=labels.length,m=Array.from({length:n},()=>Array<number>(n).fill(0)),idx=new Map(labels.map((label,i)=>[label,i]));
 for(const row of rows)m[idx.get(row.label)!][idx.get(predict(row))!]++;
 let correct=0;const recall:number[]=[],f1:number[]=[];
 for(let i=0;i<n;i++){const tp=m[i][i],pos=m[i].reduce((a,b)=>a+b,0),pred=m.reduce((total,line)=>total+line[i],0);correct+=tp;recall.push(tp/pos);f1.push((2*tp)/(pred+pos));}
 return {accuracy:correct/rows.length,balancedAccuracy:average(recall),macroF1:average(f1),confusion:m};
}
export function evaluateTabular(table:TabularCsv,options:{target:string;features:string[];qualityThreshold?:number;seed?:number;robustScaling?:boolean;repair?:boolean;gaussian?:boolean}):TabularResult{
 const {target,features}=options,seed=options.seed??42,threshold=options.qualityThreshold??.8;
 if(!Number.isInteger(seed)||seed<1||seed>2_147_483_646)throw new TabularInputError("Seed must be a positive 32-bit integer.");
 if(!Number.isFinite(threshold)||threshold<0||threshold>1)throw new TabularInputError("Quality threshold must be between 0 and 1.");
 const targetIndex=table.headers.indexOf(target),eligible=new Set(numericTabularColumns(table,target));
 if(targetIndex===-1)throw new TabularInputError("Choose a target column with class labels.");
 if(!features.length||features.length>TABULAR_LIMITS.features||new Set(features).size!==features.length||features.some(f=>!eligible.has(f)))throw new TabularInputError("Select 1–24 eligible numeric features, excluding the target.");
 const cols=features.map(f=>table.headers.indexOf(f)),groups=new Map<string,Sample[]>(),seen=new Map<string,Sample[]>();
 let removedDuplicates=0,removedInvalid=0,removedConflicting=0;
 const originalLabels=new Set<string>();
 for(let i=0;i<table.rows.length;i++){
  const r=table.rows[i],label=r[targetIndex],validLabel=!missing(label)&&label.length<=60;
  if(validLabel)originalLabels.add(label);
  if(!validLabel){
   if(!options.repair)throw new TabularInputError("Class labels must be present and at most 60 characters.");
   removedInvalid++;continue;
  }
  const values=cols.map(c=>asNumber(r[c]));
  if(values.every(n=>n===null)){
   if(!options.repair)throw new TabularInputError("A row has no selected feature values. Remove unusable rows or select more features.");
   removedInvalid++;continue;
  }
  const key=JSON.stringify(values),prior=seen.get(key)??[];
  if(!options.repair&&prior.length&&prior[0].label!==label)throw new TabularInputError("Identical feature rows have conflicting labels. Resolve them before evaluating.");
  prior.push({row:i+1,label,values});seen.set(key,prior);
 }
 for(const matching of seen.values()){
  const first=matching[0];
  if(matching.some(r=>r.label!==first.label)){removedConflicting+=matching.length;continue;}
  removedDuplicates+=matching.length-1;
  if(!groups.has(first.label))groups.set(first.label,[]);
  groups.get(first.label)!.push(first);
 }
 if(options.repair&&((removedInvalid+removedConflicting)/table.rows.length>.15||groups.size!==originalLabels.size))
  throw new TabularInputError("Repair would drop more than 15% of rows or remove a class. No labels or missing observations were guessed.");
 if(groups.size<2||groups.size>TABULAR_LIMITS.classes||[...groups.values()].some(r=>r.length<TABULAR_LIMITS.minPerClass))throw new TabularInputError("Use 2–8 classes with at least 15 unique rows per class.");
 if(cols.every((_,i)=>new Set([...groups.values()].flat().map(r=>r.values[i]).filter(v=>v!==null)).size<2))throw new TabularInputError("Selected features have no informative variation.");
 const labels=[...groups.keys()].sort(),held:Sample[]=[],train:Sample[]=[],folds=Array.from({length:5},()=>[] as Sample[]);
 let state=seed;
 const shuffle=(rows:Sample[])=>{const a=[...rows];for(let i=a.length-1;i>0;i--){state=(Math.imul(state,1664525)+1013904223)>>>0;const j=Math.floor((state/4294967296)*(i+1));[a[i],a[j]]=[a[j],a[i]];}return a;};
 for(const label of labels){
  const g=shuffle(groups.get(label)!);const holdoutSize=Math.floor(g.length*.2);
  held.push(...g.slice(0,holdoutSize));
  const pool=g.slice(holdoutSize);train.push(...pool);
  pool.forEach((x,i)=>folds[i%5].push(x));
 }
 const crossValidation=folds.map((validation,i)=>{
  const {predict}=fit(folds.filter((_,j)=>j!==i).flat(),labels,cols.length,options.robustScaling===true,options.gaussian===true);
  const {accuracy,balancedAccuracy,macroF1}=metrics(validation,predict,labels);return {accuracy,balancedAccuracy,macroF1};
 });
 const model=fit(train,labels,cols.length,options.robustScaling===true,options.gaussian===true),performance=metrics(held,model.predict,labels),baseline=metrics(held,()=>model.majority,labels);
 const holdoutSupport=labels.map(label=>({label,count:held.filter(r=>r.label===label).length}));
 const reasons:string[]=[];
 if(held.length<30||holdoutSupport.some(s=>s.count<5))reasons.push("Holdout support is too small for the pilot gate: at least 30 total and 5 per class.");
 if(performance.accuracy<threshold||performance.balancedAccuracy<threshold||average(crossValidation.map(f=>f.balancedAccuracy))<threshold)reasons.push("Holdout accuracy, holdout balanced accuracy, and mean CV balanced accuracy must all meet the selected threshold.");
 if(performance.balancedAccuracy<=baseline.balancedAccuracy)reasons.push("Holdout balanced accuracy did not beat the training majority baseline.");
 return {method:options.gaussian?"regularized-gaussian-naive-bayes":"standardized-nearest-centroid",target,features:[...features],labels,rowCount:table.rows.length,removedDuplicates,...(options.repair?{repair:{removedInvalid,removedConflicting}}:{}),seed,threshold,metrics:performance,baseline,crossValidation,
  manifest:{trainRows:train.map(r=>r.row),holdoutRows:held.map(r=>r.row),foldValidationRows:folds.map(rows=>rows.map(r=>r.row))},holdoutSupport,gate:{passed:!reasons.length,reasons}};
}
