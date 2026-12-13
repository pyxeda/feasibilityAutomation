import {useEffect,useRef,useState,type FormEvent} from "react";
import {numericTabularColumns,parseTabularCsv,TABULAR_LIMITS,type TabularCsv,type TabularResult} from "../../shared/tabular-feasibility";

import "./TabularPilot.css";

const sampleName="synthetic-factory-sensors.csv";
const sampleCsv=["temperature,vibration,condition",...Array.from({length:180},(_,i)=>{
 const j=i%90, off=i>=90;
 return [((off?32:18)+j/100).toFixed(2),((off?3:1)+(j*13%90)/100).toFixed(2),off?"shifted":"normal"].join(",");
})].join("\n")+"\n";
function downloadText(name:string,text:string,type:string){
 const url=URL.createObjectURL(new Blob([text],{type}));
 const anchor=document.createElement("a");anchor.href=url;anchor.download=name;anchor.click();
 setTimeout(()=>URL.revokeObjectURL(url),5000);
}

const percent=(n:number)=>(n*100).toFixed(1)+"%";
function download(name:string,content:unknown){
 downloadText(name,JSON.stringify(content,null,2)+"\n","application/json");
}
const reproduce=`
# Change to the path of the same CSV, without changing its row order.
CSV_PATH = "dataset.csv"
import csv, hashlib, io, json, math, re

with open(CSV_PATH, "rb") as file:
    raw = file.read(750_001)
if len(raw) > 750_000 or hashlib.sha256(raw).hexdigest() != settings["sha256"]:
    raise ValueError("Choose the exact original CSV used for this run.")
matrix = [[cell.strip() for cell in row] for row in csv.reader(io.StringIO(raw.decode("utf-8-sig"), newline=""), strict=True)]
matrix = [row for row in matrix if any(row)]
header, *rows = matrix
columns = [header.index(c) for c in settings["features"]]
target = header.index(settings["target"])
labels = settings["labels"]
number_pattern = re.compile(r"^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:e[+-]?[0-9]+)?$", re.I)

def feature(value):
    if not number_pattern.fullmatch(value):
        return None
    result = float(value)
    return result if math.isfinite(result) and abs(result) <= 1e15 else None

def sample(index):
    row = rows[index - 1]  # One-based nonblank data records, excluding the header.
    return row[target], [feature(row[i]) for i in columns]

def avg(values):
    return sum(values) / len(values)

def fit(indices):
    data = [sample(i) for i in indices]
    observed = [[v[j] for _, v in data if v[j] is not None] for j in range(len(columns))]
    mean = [avg(x) for x in observed]
    std = [math.sqrt(avg([(v - mean[j]) ** 2 for v in x])) or 1 for j, x in enumerate(observed)]
    def transform(values):
        return [0 if v is None else (v - mean[j]) / std[j] for j, v in enumerate(values)]
    groups = [[transform(v) for label, v in data if label == c] for c in labels]
    centers = [[avg([v[j] for v in g]) for j in range(len(columns))] for g in groups]
    majority = labels[max(range(len(labels)), key=lambda i: len(groups[i]))]
    def predict(values):
        z = transform(values)
        k = min(range(len(labels)), key=lambda i: sum((c - v) ** 2 for c, v in zip(centers[i], z)))
        return labels[k]
    return predict, majority

def score(indices, predict):
    counts = [[0] * len(labels) for _ in labels]
    for i in indices:
        label, features = sample(i)
        counts[labels.index(label)][labels.index(predict(features))] += 1
    diagonal = [row[i] for i, row in enumerate(counts)]
    actual = [sum(row) for row in counts]
    predicted = [sum(row[i] for row in counts) for i in range(len(labels))]
    return {
        "accuracy": sum(diagonal) / len(indices),
        "balancedAccuracy": avg([m / n for m, n in zip(diagonal, actual)]),
        "macroF1": avg([2 * m / (a + p) for m, a, p in zip(diagonal, actual, predicted)]),
        "confusion": counts,
    }

manifest = settings["manifest"]
assert not set(manifest["trainRows"]).intersection(manifest["holdoutRows"])
folds = manifest["foldValidationRows"]
cv = []
for i, validation in enumerate(folds):
    training = [row for j, fold in enumerate(folds) if i != j for row in fold]
    model, _ = fit(training)
    cv.append(score(validation, model))
model, majority = fit(manifest["trainRows"])
heldout = score(manifest["holdoutRows"], model)
baseline = score(manifest["holdoutRows"], lambda _: majority)
print(json.dumps({"labels": labels, "holdout": heldout, "majority": baseline, "folds": cv}, indent=2))
`.trimStart();
export function makeTabularNotebook(result:TabularResult,sha256:string){
 if(!result.gate.passed||!/^[a-f0-9]{64}$/.test(sha256))return null;
 const source=(text:string)=>text.split(/(?<=\n)/);
 const settings=JSON.stringify({target:result.target,features:result.features,labels:result.labels,manifest:result.manifest,sha256});
 const markdown=(text:string)=>({cell_type:"markdown",metadata:{},source:source(text)});
 const code=(text:string)=>({cell_type:"code",execution_count:null,metadata:{},outputs:[],source:source(text)});
 return {nbformat:4,nbformat_minor:4,metadata:{kernelspec:{display_name:"Python 3",language:"python",name:"python3"}},
  cells:[
   markdown("# Reproduce the tabular feasibility pilot\n\nUse the exact original CSV from this run. The CSV is not included in this notebook. Change CSV_PATH in the final cell before running. The notebook checks its SHA-256 before reusing the recorded split.\n\nA fixed standardized nearest-centroid comparator is fit separately within every training fold. Missing features receive the corresponding training means; the holdout never fits a transform or chooses a model. The benchmark includes a majority-class baseline fitted from development data.\n\nPassing is an internal screening signal, not external validation. This random stratified split is not suitable for repeated people, time series, or spatial groups without separate work. Near duplicates and mislabeled columns require human review."),
   code("import json\nsettings = json.loads("+JSON.stringify(settings).replace(/\u2028/g,"\\u2028").replace(/\u2029/g,"\\u2029")+")\n"),
   code(reproduce)
  ]};
}

export function TabularPilot({qualityThreshold=.8}:{qualityThreshold?:number}={}){
 const [table,setTable]=useState<TabularCsv|null>(null),[filename,setFilename]=useState(""),[hash,setHash]=useState("");
 const [file,setFile]=useState<File|null>(null),[running,setRunning]=useState(false);
 const pending=useRef<AbortController|null>(null);
 useEffect(()=>()=>{pending.current?.abort();},[]);
 const [target,setTarget]=useState(""),[features,setFeatures]=useState<string[]>([]),[confirmed,setConfirmed]=useState(false);
 const [error,setError]=useState(""),[reading,setReading]=useState(false),[result,setResult]=useState<TabularResult|null>(null);
 const [threshold,setThreshold]=useState(String(qualityThreshold*100));
 const [sourceUrl,setSourceUrl]=useState(""),[description,setDescription]=useState("");
 const [source,setSource]=useState<{url:string;description:string}|null>(null);
 const eligible=table&&target?numericTabularColumns(table,target):[];
 async function load(file?:File){
  setTable(null);setFile(null);setFilename("");setHash("");setResult(null);setTarget("");setFeatures([]);setConfirmed(false);setError("");setSource(null);setSourceUrl("");setDescription("");
  if(!file)return;
  if(!/\.csv$/i.test(file.name)||file.size>TABULAR_LIMITS.bytes){setError("Choose a plain CSV file no larger than 750 KB.");return;}
  setReading(true);
  try{
   const bytes=await file.arrayBuffer();
   const text=new TextDecoder("utf-8",{fatal:true}).decode(bytes);
   setTable(parseTabularCsv(text));setFile(file);setFilename(file.name);
  }catch(err){setError(err instanceof Error?err.message:"Could not read CSV.");}
  finally{setReading(false);}
 }
 async function useSample(){
  await load(new File([sampleCsv],sampleName,{type:"text/csv"}));
  setTarget("condition");setFeatures(["temperature","vibration"]);
  setDescription("Fictional factory sensors with deliberately separated classes. For demonstration, not evidence about actual equipment.");
 }
 async function run(e:FormEvent){
  e.preventDefault();
  if(!table||!file||!confirmed||pending.current)return;
  setResult(null);setError("");setHash("");
  const controller=new AbortController();pending.current=controller;setRunning(true);
  try{
   if(!threshold.trim())throw new Error("Choose a quality threshold.");
   let url="";
   if(sourceUrl.trim()){
    let parsed:URL;
    try{parsed=new URL(sourceUrl.trim());}catch{throw new Error("The optional source must be a valid HTTPS URL.");}
    if(parsed.protocol!=="https:"||parsed.username||parsed.password||parsed.port)throw new Error("Enter an HTTPS source URL without credentials or a custom port.");
    parsed.search="";parsed.hash="";url=parsed.href;
   }
   const body=new FormData();
   // The source URL, description and original local filename are not sent.
   body.set("csv",file,"dataset.csv");
   body.set("options",JSON.stringify({target,features,qualityThreshold:Number(threshold)/100,confirmIndependentRows:true}));
   const response=await fetch("/api/tabular/evaluate",{method:"POST",body,credentials:"same-origin",cache:"no-store",redirect:"manual",signal:controller.signal});
   if(response.status===401||response.status===403||response.type==="opaqueredirect"||response.redirected)
    throw new Error("Your session has expired or does not have access. Sign in again, then retry the pilot.");
   if(response.status===413)throw new Error("Choose a plain CSV file no larger than 750 KB.");
   if(!response.headers.get("content-type")?.toLowerCase().includes("application/json"))
    throw new Error("The cloud evaluator did not respond. Check your connection and try again.");
   const data: {result?:TabularResult;sha256?:string;error?:string}=await response.json();
   if(!response.ok)throw new Error(response.status===400&&typeof data.error==="string"?data.error:"The cloud evaluator could not finish. Try again.");
   if(!data.result||typeof data.sha256!=="string"||!/^[0-9a-f]{64}$/.test(data.sha256))
    throw new Error("The cloud evaluator returned an incomplete result. Try again.");
   setResult(data.result);setHash(data.sha256);
   setSource({url,description:description.trim()});
  }catch(err){
   if(!controller.signal.aborted)setError(err instanceof TypeError?"Could not connect to the cloud evaluator. Check your connection and retry.":err instanceof Error?err.message:"The pilot could not evaluate these data.");
  }finally{
   if(pending.current===controller)pending.current=null;
   if(!controller.signal.aborted)setRunning(false);
  }
 }
 return <section className="panel tabular-pilot" aria-labelledby="tabular-pilot-heading">
  <h1 id="tabular-pilot-heading">Tabular feasibility pilot</h1>
  <p>Screen a labeled numeric classification problem before committing training resources. The browser previews columns only. When you choose Evaluate in cloud, the CSV is sent to your signed-in workspace for one evaluation. The evaluator does not save the file or results. Download the results to keep a copy.</p>
  <p className="muted">Plain UTF‑8 CSV with a header, at most 750 KB, 2,500 rows, and 48 columns. No ZIPs, regression, or categorical features in this pilot.</p>
  <form onSubmit={run}>
   <fieldset disabled={running} aria-busy={running}>
   <label className="field"><span>Local CSV</span><input type="file" accept=".csv,text/csv" disabled={reading} onChange={e=>void load(e.target.files?.[0])}/></label>
   <button type="button" disabled={reading} onClick={()=>void useSample()}>Try synthetic sample</button>
   <button type="button" onClick={()=>downloadText(sampleName,sampleCsv,"text/csv")}>Download sample CSV</button>
   {reading&&<p role="status">Reading CSV…</p>}
   {table&&<>
    <p>{filename}: {table.rows.length.toLocaleString()} data rows · {table.headers.length} columns</p>
    <label className="field"><span>Dataset source URL (optional, not fetched)</span><input type="url" maxLength={500} value={sourceUrl} onChange={e=>{setSourceUrl(e.target.value);setResult(null);}}/></label>
    <label className="field"><span>Dataset description (optional)</span><textarea maxLength={600} value={description} onChange={e=>{setDescription(e.target.value);setResult(null);}}/></label>
    <label className="field"><span>Target column (class labels)</span><select required value={target} onChange={e=>{setTarget(e.target.value);setFeatures([]);setConfirmed(false);setResult(null);setError("");}}>
     <option value="">Choose the target</option>{table.headers.map(h=><option key={h}>{h}</option>)}
    </select></label>
    {target&&<fieldset><legend>Numeric features</legend><p className="muted">Choose variables known at prediction time. IDs, apparent time columns, and nonnumeric columns are not offered.</p>
     {eligible.length? eligible.map(h=><label key={h} style={{display:"block"}}><input type="checkbox" checked={features.includes(h)} disabled={!features.includes(h)&&features.length>=TABULAR_LIMITS.features}
      onChange={e=>{setFeatures(e.target.checked?[...features,h]:features.filter(f=>f!==h));setConfirmed(false);setResult(null);}}/> {h}</label>):<p>No eligible numeric features.</p>}
    </fieldset>}
    <label className="field"><span>Quality threshold (%)</span><input type="number" min="0" max="100" step="0.1" required value={threshold} onChange={e=>{setThreshold(e.target.value);setResult(null);}}/></label>
    <label style={{display:"block"}}><input type="checkbox" checked={confirmed} onChange={e=>{setConfirmed(e.target.checked);setResult(null);}}/> I excluded leakage-prone features; the rows are independent and do not require a group or time split.</label>
    <button type="submit" disabled={reading||running||!target||!features.length||!confirmed}>Evaluate in cloud</button>
   </>}
   </fieldset>
  </form>
  {running&&<p role="status">Evaluating in the cloud…</p>}
  {error&&<p role="alert">{error}</p>}
  {result&&<section className="tabular-output" aria-label="Tabular feasibility results">
   <h2>Feasibility screening: {filename}</h2>
   <h3>{result.gate.passed?"Meets the pilot gate":"Does not meet the pilot gate"}</h3>
   <p>{result.manifest.trainRows.length} development and {result.manifest.holdoutRows.length} untouched holdout records after removing {result.removedDuplicates} exact duplicate feature rows.</p>
   <p>Target: {result.target} · Quality threshold: {percent(result.threshold)}</p>
   <p>Features: {result.features.join(", ")}</p>
   {source?.url&&<p>Dataset source (entered, not verified): {source.url}</p>}
   {source?.description&&<p>Dataset description: {source.description}</p>}
   <dl>
    <dt>Holdout accuracy</dt><dd>{percent(result.metrics.accuracy)} (majority baseline {percent(result.baseline.accuracy)})</dd>
    <dt>Holdout balanced accuracy</dt><dd>{percent(result.metrics.balancedAccuracy)} (majority baseline {percent(result.baseline.balancedAccuracy)})</dd>
    <dt>Holdout macro F1</dt><dd>{percent(result.metrics.macroF1)}</dd>
    <dt>Five-fold mean balanced accuracy</dt><dd>{percent(result.crossValidation.reduce((a,x)=>a+x.balancedAccuracy,0)/5)}</dd>
    <dt>Holdout class counts</dt><dd>{result.holdoutSupport.map(x=>x.label+": "+x.count).join(" · ")}</dd>
   </dl>
   {result.gate.reasons.length>0&&<ul>{result.gate.reasons.map(s=><li key={s}>{s}</li>)}</ul>}
   <p className="muted">Reproducible seed {result.seed}; standardized nearest centroid with train-only mean imputation and scaling. This is an internal screen, not proof of real-world performance.</p>
   <button type="button" onClick={()=>download("tabular-feasibility.json",{...result,sha256:hash||undefined,source:source??undefined})}>Download results and split</button>
   <button type="button" onClick={()=>window.print()}>Print / Save PDF</button>
   {result.gate.passed&&hash&&<button type="button" onClick={()=>download("tabular-feasibility.ipynb",makeTabularNotebook(result,hash))}>Download notebook</button>}

  </section>}
 </section>;
}
