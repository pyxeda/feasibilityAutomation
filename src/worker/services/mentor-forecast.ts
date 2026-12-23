import {TabularInputError,type TabularCsv} from '../../shared/tabular-feasibility';

const decimal=/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const dateOnly=/^\d{4}-\d{2}-\d{2}$/;
const isoUtc=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const average=(values:number[])=>values.reduce((a,b)=>a+b,0)/values.length;
function timestamp(v:string){
 if(decimal.test(v))return Number(v);
 if(!(dateOnly.test(v)||isoUtc.test(v)))return NaN;
 const value=Date.parse(v);
 if(!Number.isFinite(value)||new Date(value).toISOString().slice(0,10)!==v.slice(0,10))return NaN;
 return value;
}

/** One-step-ahead only: the prior actual is known before the next forecast. */
export function evaluateMentorForecast(table:TabularCsv,plan:{target:string;time:string}){
 const ti=table.headers.indexOf(plan.time),yi=table.headers.indexOf(plan.target);
 if(ti<0||yi<0||ti===yi)throw new TabularInputError('Choose distinct observed timestamp and numeric target columns.');
 if(table.rows.length<60)throw new TabularInputError('A forward benchmark requires at least 60 observations.');
 const clockTypes=new Set<string>();
 const raw=table.rows.map(row=>{
  const time=row[ti].trim(),target=row[yi].trim();
  clockTypes.add(decimal.test(time)?'numeric':dateOnly.test(time)?'date':'utc');
  return {time:timestamp(time),y:decimal.test(target)?Number(target):NaN};
 });
 if(clockTypes.size!==1||raw.some(r=>!Number.isFinite(r.time)||!Number.isFinite(r.y)||Math.abs(r.y)>1e15))
  throw new TabularInputError('Use one consistent timestamp format and finite numeric targets with no missing rows.');
 const dedup=new Map<number,number>();
 for(const r of raw){
  if(dedup.has(r.time)&&dedup.get(r.time)!==r.y)throw new TabularInputError('Duplicate timestamps contain conflicting targets; a documented single series or aggregation rule is required.');
  dedup.set(r.time,r.y);
 }
 const rows=[...dedup].map(([time,y])=>({time,y})).sort((a,b)=>a.time-b.time);
 if(rows.length<60)throw new TabularInputError('Fewer than 60 unique observations remain after duplicate timestamp cleanup.');
 const step=rows[1].time-rows[0].time;
 if(rows.some((r,i)=>i>0&&r.time<=rows[i-1].time))throw new TabularInputError('Duplicate timestamps make the series ambiguous. Select a documented single series or aggregate repetitions before evaluation.');
 if(!Number.isFinite(step)||rows.some((r,i)=>i>0&&Math.abs(r.time-rows[i-1].time-step)>Math.abs(step)*1e-8))
  throw new TabularInputError('The time series is not regularly spaced. A suitable calendar or gap-aware evaluation is needed.');
 const y=rows.map(r=>r.y), split=Math.floor(.8*y.length), initial=Math.floor(.5*split);
 const compare=(from:number,to:number)=>{
  // No refitting on future observations; latest recorded actual only enters the next prediction.
  const drift=(y[from-1]-y[0])/(from-1);
  const persistence:number[]=[],alternative:number[]=[],autoregressive:number[]=[];
  // Fit lag-1 linear regression only on this fold's training prefix. A constant lag
  // series uses the training mean. Deliberately do not choose a method on holdout.
  const lagMean=average(y.slice(0,from-1)),responseMean=average(y.slice(1,from));
  let covariance=0,variance=0;
  for(let i=1;i<from;i++){const d=y[i-1]-lagMean;covariance+=d*(y[i]-responseMean);variance+=d*d;}
  const slope=variance>0?covariance/variance:0;
  for(let i=from;i<to;i++)autoregressive.push(Math.abs(y[i]-(responseMean+slope*(y[i-1]-lagMean))));

  for(let i=from;i<to;i++){
   persistence.push(Math.abs(y[i]-y[i-1]));
   alternative.push(Math.abs(y[i]-y[i-1]-drift));
  }
  return {trainingObservations:from,testObservations:to-from,trainedThrough:rows[from-1].time,testFrom:rows[from].time,testThrough:rows[to-1].time,persistenceMAE:average(persistence),driftMAE:average(alternative),autoregressiveMAE:average(autoregressive),trainingDrift:drift};
 };
 const crossValidation=Array.from({length:5},(_,i)=>compare(initial+Math.floor(i*(split-initial)/5),initial+Math.floor((i+1)*(split-initial)/5)));
 const holdout=compare(split,rows.length);
 return {verdict:'weak' as const,reason:'A chronological forecasting comparison ran. Evidence from one series does not establish novelty or publishability.',evidence:{
  method:'rolling-one-step-persistence-drift-and-lag-regression',target:plan.target,time:plan.time,observations:rows.length,removedDuplicateTimestamps:raw.length-rows.length,
  timeUnit:clockTypes.has('numeric')?'input units':'milliseconds',step,crossValidation,holdout,
  limitations:['Single regularly sampled series.', 'One-step forecasts condition on the previous observed outcome; not a multi-step result.', 'No contemporaneous or future covariates are used.', 'This comparison assumes the prior observation was available at forecast time; the CSV cannot verify publication lag.'],
 }};
}
