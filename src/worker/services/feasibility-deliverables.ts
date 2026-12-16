import {zipSync,strToU8} from 'fflate';
import {runConfig} from '../../shared/contracts';
import sources from '../generated/local-runner.json';

import {publicationStandard} from '../../shared/workshop-publication';
export type FeasibilityDeliverableInput={
 publication?:unknown;
 datasetName:string;runId:string;createdAt:string;measuredAccuracy:number|null;qualityThreshold:number;
 results?:unknown;config?:unknown;sourceUrl?:string|null;snapshotId?:string|null;datasetSha256?:string|null;dataLimits?:{maxFiles:number;maxExtractedBytes?:number};
};
const utf8=new TextEncoder();
const object=(value:unknown):Record<string,unknown>=>value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
const finite=(v:unknown):number|null=>typeof v==='number'&&Number.isFinite(v)?v:null;
const fraction=(v:unknown):number|null=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=1?v:null;
const count=(v:unknown):number|null=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0?v:null;
const pct=(v:unknown)=>{const n=fraction(v);return n===null?'Not recorded':(100*n).toFixed(1)+'%';};
const numberText=(v:unknown)=>count(v)?.toLocaleString('en-US')??'Not recorded';
function plain(v:unknown,n=180){
 return typeof v==='string'?v.normalize('NFKC').replace(/[\p{Cc}\p{Cf}]/gu,' ').replace(/\s+/g,' ').trim().slice(0,n):'';
}
function publicOrigin(v:unknown){
 if(typeof v!=='string')return '';
 // Report links include no search parameters, fragments, usernames, or passwords.
 // Clip to the origin: paths or link labels can also contain credentials or IDs.
 try{const u=new URL(v);return u.protocol==='https:'&&!u.username&&!u.password?plain(u.origin):'';}catch{return '';}
}
function dateText(v:unknown){const iso=plain(v,35);return /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(iso)?iso:'Not recorded';}
function inputConfig(input:FeasibilityDeliverableInput){
 for(const value of [object(input.results).config,input.config]){
  let raw=value;
  if(typeof raw==='string'&&raw.length<=4096){try{raw=JSON.parse(raw);}catch{continue;}}
  const data=object(raw);
  // Legacy rows with no saved seed/time budget are not silently replayed using defaults.
  if(!Object.hasOwn(data,'seed')||!Object.hasOwn(data,'maxRunSeconds')||!Object.hasOwn(data,'learningRates'))continue;
  const evidence=object(input.results);
  const protocol=data.trainingProtocol??(evidence.architecture==='resnet152'?'resnet152-v1':evidence.protocol==='feature-screen-v1'?'feature-screen-v1':undefined);
  if(!protocol)continue;
  const parsed=runConfig.safeParse({...data,trainingProtocol:protocol});
  if(parsed.success)return parsed.data;
 }
}
function report(input:FeasibilityDeliverableInput){
 const result=object(input.results),m=object(result.holdoutMetrics),sampling=object(result.sampling),balance=object(result.balance);
 const train=count(sampling.finalTrainImages)??count(balance.trainCount);
 const matrix=Array.isArray(m.confusionMatrix)&&m.confusionMatrix.length<=100?m.confusionMatrix:null;
 const matrixCount=matrix&&matrix.every(row=>Array.isArray(row)&&row.length===matrix.length&&row.every(cell=>count(cell)!==null))
   ?matrix.reduce((a:number,row:unknown)=>a+(row as number[]).reduce((n,c)=>n+c,0),0):null;
 const holdout=count(sampling.holdoutImages)??count(balance.testCount)??count(balance.holdoutCount)??count(result.holdoutCount)??count(matrixCount);
 const macro=object(m.macro);
 const checked=fraction(input.measuredAccuracy);
 const threshold=fraction(input.qualityThreshold);
 const status=checked===null||threshold===null?'Insufficient evidence to compare with the quality threshold':checked>=threshold?'Meets quality threshold':'Below quality threshold';
 const config=inputConfig(input);
 const protocol=/^(?:resnet152|feature-screen-v1|resnet152-v1|resnet18)$/.test(plain(result.protocol??result.architecture))
   ?plain(result.protocol??result.architecture):config?.trainingProtocol??'Not recorded';
 const rates=Array.isArray(result.trials)?result.trials.slice(0,20).map(object):[];
 const selected=finite(result.selectedLearningRate)??finite(result.selectedRegularizationAlpha);
 const trial=rates.find(t=>selected!==null&&(t.learningRate===selected||t.regularizationAlpha===selected));
 const src=publicOrigin(input.sourceUrl),publication=object(input.publication),caseData=object(publication.result);
 const pitch=publication.status==='promising'?plain(caseData.pitch,620):'';
 const papers=Array.isArray(caseData.papers)?caseData.papers.slice(0,4).map(object):[];
 const references=papers.flatMap(p=>{
  const caption=plain(p.title,115);if(!caption)return [];
  let link='';try{const u=new URL(String(p.url));if(u.protocol==='https:'&&!u.username&&!u.password){
   const publicId=u.hostname==='doi.org'&&/^\/10\.\d{4,9}\/[a-z0-9.()_:/-]+$/i.test(u.pathname)
    ||u.hostname==='arxiv.org'&&/^\/abs\/[a-z0-9./-]+$/i.test(u.pathname);
   link=u.origin+(publicId?u.pathname:'');
  }}catch{}
  return ['- '+caption+(link?' | '+plain(link,160):'')];
 });
 const runPath=/^[a-zA-Z0-9_-]{1,100}$/.test(input.runId)?'https://feasibility.schovia.work/api/feasibility/runs/'+input.runId:'';
 const digest=typeof input.datasetSha256==='string'&&/^[a-f0-9]{64}$/i.test(input.datasetSha256)?input.datasetSha256.toLowerCase():'Not recorded';
 const assessed=publication.status==='promising'||publication.status==='poor';
 return [
  'IMAGE CLASSIFICATION | EXPERIMENT RECORD',
  'Dataset: '+(plain(input.datasetName)||'Unnamed dataset'),
  'Run: '+(plain(input.runId,100)||'Not recorded'),
  'Run date (UTC): '+dateText(input.createdAt),
  '',
  'PUBLICATION CASE',
  (assessed?'Assessment: ':'Review note: ')+(plain(caseData.rationale,1100)||'A workshop publication case has not been verified for this run.'),
  'Student pitch: '+(pitch||'No validated pitch yet.'),
  'Target standard: '+publicationStandard+'.',
  'Specific venue, submission deadline and TIE: Not recorded in this run. Check the study planning record before pitching.',
  '',
  'RESEARCH QUESTION AND METHODOLOGY',
  'Proposed research angle: '+(plain(caseData.experiment,1000)||'Not recorded. The technical screening question is whether the selected image classifier meets the recorded holdout threshold.'),
  'Angle evidence: '+(caseData.validation==='tested'?'The assessment cites a completed experiment; compare its scope with the technical results below.':caseData.validation==='proposed'?'Proposed; not demonstrated by the technical run.':'Not established.'),
  'Technical screening selects parameters on training-side validation data and reports held-out results separately.',
  '',
  'INPUTS FOR THE MODEL',
  'Images and class labels. Exact preprocessing details, class allocation and split membership are in the run artifacts when available.',
  '',
  'KNOWLEDGE SHARE',
  'Cross-validation compares modeling choices on different portions of the training data. The holdout measures the selected setup on data kept outside that comparison. Macro scores give each class equal weight.',
  '',
  'DATASET INFORMATION',
  'Snapshot: '+(plain(input.snapshotId,100)||'Not recorded'),
  'Snapshot SHA-256: '+digest,
  ...(src?['Source site: '+src]:['Source site: Not recorded']),
  'Protocol: '+protocol+' | Training: '+numberText(train)+' | Holdout: '+numberText(holdout)+' images',
  '',
  'PROJECT STEPS AND REPRODUCIBILITY',
  'Processing and splitting: Review training and holdout membership in the manifest; verify deduplication and source-group separation.',
  'Training: Inspect the saved protocol and parameters. '+(config?'Recorded random seed: '+config.seed+'.':'Reproducible model configuration not recorded.'),
  'Evaluation: Compare validation and holdout using the same metric and data units. Refer to raw results for per-class details.',
  ...(runPath?['Sign-in required; download recorded artifacts if available:',runPath+'/artifacts/manifest.json',runPath+'/artifacts/results.json',...(checked!==null&&threshold!==null&&checked>=threshold?[runPath+'/deliverables/feasibility-notebook.ipynb']:[])]:['Run reproducibility links: Not recorded.']),
  '',
  'TECHNICAL DECISION',
  status+'. Notebook eligibility uses the measured holdout and threshold recorded for this run; it is not a scientific approval.',
  '',
  'VALIDATION RESULTS',
  'Selected mean cross-validation accuracy: '+pct(trial?.meanAccuracy),
  'Selected hyperparameter: '+(selected===null?'Not recorded':String(selected)),
  '',
  'HELD-OUT RESULTS',
  'Holdout accuracy: '+pct(checked)+' | Quality threshold: '+pct(threshold),
  'Macro precision: '+pct(macro.precision??m.precisionMacro)+' | Macro recall: '+pct(macro.recall??m.recallMacro)+' | Macro F1: '+pct(macro.f1??m.f1Macro),
  ...(holdout!==null&&holdout<30?['CAUTION: Fewer than 30 held-out images. The score is an unstable estimate; do not treat it as a performance guarantee.']:[]),
  '',
  'STUDY LIMITS AND LEAKAGE AUDIT',
  'This screening does not establish novelty, causality or external validity. Exact deduplication is intended in the standard trainer; near-duplicate, subject and collection-group separation are not established by this export.',
  'A run holdout is not necessarily the publisher test set. Confirm exact split provenance in the manifest before claiming a comparable external or publisher result.',

  'A reproducibility bundle can reproduce the protocol, not necessarily the identical numeric result. The production container and local runtime can differ. Review image rights before use.',
  '',
  'APPLICATION POSSIBILITY',
  'Potential use: an exploratory research or classroom comparison. Deployment suitability has not been assessed.',
  '',
  'POSSIBLE EXTENSIONS',
  'Compare against a published baseline on aligned data and metrics; check source-group separation; validate on an independent acquisition or holdout. Do not tune on this holdout.',
  '',
  'VENUE OPTIONS',
  'No specific verified venue is recorded in this run. Check the call, workshop track, deadline and available time before choosing a target.',
  '',
  'SOURCES',
  ...(references.length?references:['No supporting paper source is recorded for this run.']),
 
 ];
}
// This editable export is a manual Google Docs bridge. No Drive ACL or
// document is created by a report download.
export const editableReportContentType='application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export function buildFeasibilityDocx(input:FeasibilityDeliverableInput,{datasetAvailable=false,tieMonths=null}:{datasetAvailable?:boolean;tieMonths?:number|null}={}):Uint8Array{
 const xml=(v:string)=>v.replace(/[\uD800-\uDFFF]/gu,'�').replace(/[<>&"']/g,c=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&apos;'}[c]!));
 const runId=/^[a-zA-Z0-9_-]{1,100}$/.test(input.runId)?input.runId:'';
 const datasetLink=datasetAvailable&&runId?'https://feasibility.schovia.work/api/feasibility/runs/'+runId+'/deliverables/evaluation-dataset.zip':'';
 const rows=[
 ['Feasibility report','Title'],
 ['Generated by Feasibility Automator','Subtitle'],
 ['Dataset: '+(plain(input.datasetName)||'Unnamed dataset'),''],
 ['Time to implement and evaluate (TIE): '+(tieMonths!==null&&Number.isSafeInteger(tieMonths)&&tieMonths>0&&tieMonths<=12?tieMonths+' months (recorded estimate)':'Not assessed; confirm the dataset, modeling and hardware scope.'),''],
 ] as [string,string][];
 for(const line of report(input).slice(2)){
  if(line==='DATASET INFORMATION'&&datasetLink){rows.push([line,'Heading1'],[datasetLink,'DatasetLink']);continue;}
  if(line==='VALIDATION RESULTS'){rows.push(['Results: training-side validation','Heading1']);continue;}
  if(line==='HELD-OUT RESULTS'){rows.push(['Test results: run holdout','Heading1']);continue;}
  if(line==='POSSIBLE EXTENSIONS'){rows.push([line,'Heading1']);continue;}
  if(line==='Specific venue, submission deadline and TIE: Not recorded in this run. Check the study planning record before pitching.'){
   rows.push(['Specific venue and submission deadline: Not verified in this run. Check the study planning record before pitching.','']);continue;
  }
  if(line==='KNOWLEDGE SHARE'){
   rows.push(['Baseline models and interpretations','Heading1'],['Use the saved protocol below to compare this run with a baseline on the same split. A directly comparable external baseline is not established.',''],
    ['Advanced implementations','Heading1'],['Advanced variants are not established by the screening result. Review the saved experiment records before reporting a comparison.','']);
  }
  if(line==='SOURCES'){
   rows.push(['Release and submission readiness','Heading1'],['Review split provenance, reproducibility, dataset license and venue requirements. This report does not establish submission readiness.','']);
  }
  rows.push([line,/^[A-Z][A-Z &]{3,}$/.test(line)?'Heading1':'']);
 }
 const paragraphs=rows.map(([line,style])=>style==='DatasetLink'
  ?'<w:p><w:hyperlink r:id="rDataset"><w:r><w:t>Open the exact evaluated dataset snapshot (staff sign-in required)</w:t></w:r></w:hyperlink></w:p>'
  :'<w:p>'+(style?'<w:pPr><w:pStyle w:val="'+style+'"/></w:pPr>':'')+'<w:r><w:t xml:space="preserve">'+xml(line)+'</w:t></w:r></w:p>').join('');
 const rel='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
 const pkg='http://schemas.openxmlformats.org/package/2006/relationships';
 const files={
  '[Content_Types].xml':'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>',
  '_rels/.rels':'<Relationships xmlns="'+pkg+'"><Relationship Id="rDoc" Type="'+rel+'/officeDocument" Target="word/document.xml"/></Relationships>',
  'word/document.xml':'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="'+rel+'"><w:body>'+paragraphs+'<w:sectPr/></w:body></w:document>',
  'word/styles.xml':'<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'+[['Title','36'],['Subtitle','22'],['Heading1','26']].map(([name,sz])=>'<w:style w:type="paragraph" w:styleId="'+name+'"><w:name w:val="'+name+'"/><w:rPr><w:b/><w:sz w:val="'+sz+'"/></w:rPr></w:style>').join('')+'</w:styles>',
  'word/_rels/document.xml.rels':'<Relationships xmlns="'+pkg+'"><Relationship Id="rStyle" Type="'+rel+'/styles" Target="styles.xml"/>'+(datasetLink?'<Relationship Id="rDataset" Type="'+rel+'/hyperlink" Target="'+xml(datasetLink)+'" TargetMode="External"/>':'')+'</Relationships>',
 };
 return zipSync(Object.fromEntries(Object.entries(files).map(([name,data])=>[name,strToU8(data)])));
}

function pdfSafe(value:string){
 return value.normalize('NFKD').replace(/\p{M}/gu,'').replace(/[\u2018\u2019]/g,"'").replace(/[\u2013\u2014]/g,'-').replace(/[^\x20-\x7e]/g,'?');
}
function wrap(line:string,max=88){
 const words=pdfSafe(line).split(' '),lines:string[]=[];
 let current='';
 for(let word of words){
  if(current&&current.length+word.length+1>max){lines.push(current);current='';}
  while(word.length>max){lines.push(word.slice(0,max));word=word.slice(max);}
  if(!word)continue;
  current+=(current?' ':'')+word;
 }
 lines.push(current);
 return lines;
}
export function buildFeasibilityPdf(input:FeasibilityDeliverableInput):Uint8Array{
 const lines=report(input).flatMap(l=>wrap(l));
 const pages: string[][]=[];
 for(let i=0;i<lines.length;i+=44)pages.push(lines.slice(i,i+44));
 const escape=(s:string)=>s.replace(/[\\()]/g,'\\$&');
 const objects=['<< /Type /Catalog /Pages 2 0 R >>','', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
 const pageIds:number[]=[];
 for(const [i,page] of pages.entries()){
  const pageId=objects.length+1;
  pageIds.push(pageId);
  objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents '+(pageId+1)+' 0 R >>');
  const stream='BT /F1 18 Tf 48 749 Td (Feasibility report) Tj ET\nBT /F1 10 Tf 13 TL 48 718 Td\n'+
   page.map(l=>'('+escape(l)+') Tj T*').join('\n')+'\nET\nBT /F1 9 Tf 48 35 Td (Schovia | '+(i+1)+' / '+pages.length+') Tj ET\n';
  objects.push('<< /Length '+stream.length+' >>\nstream\n'+stream+'endstream');
 }
 objects[1]='<< /Type /Pages /Kids ['+pageIds.map(id=>id+' 0 R').join(' ')+'] /Count '+pageIds.length+' >>';
 let body='%PDF-1.4\n';
 const offsets=[0];
 for(const [i,o] of objects.entries()){offsets.push(body.length);body+=(i+1)+' 0 obj\n'+o+'\nendobj\n';}
 const xref=body.length;
 body+='xref\n0 '+offsets.length+'\n0000000000 65535 f \n'+offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+
  'trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n';
 return utf8.encode(body);
}

export function buildFeasibilityNotebook(input:FeasibilityDeliverableInput):Uint8Array{
 const config=inputConfig(input);
 const validHash=typeof input.datasetSha256==='string'&&/^[a-f0-9]{64}$/i.test(input.datasetSha256)?input.datasetSha256.toLowerCase():null;
 const modelKit=Object.fromEntries(Object.entries(sources).filter(([k])=>['time_budget.py','feature_screen.py','engine.py','run.py','requirements.txt'].includes(k)));
 const cells:unknown[]=[];
 const add=(cell_type:'markdown'|'code',source:string)=>{
  cells.push({id:'step-'+(cells.length+1),cell_type,metadata:{},source,
   ...(cell_type==='code'?{execution_count:null,outputs:[]}:{} )});
 };
 add('markdown','# Reproduce an image classification feasibility run\n\nThis notebook reruns the saved protocol on the original dataset snapshot. In the authenticated feasibility app, open **Results & logs**, select this run, and download its **evaluation-dataset.zip** snapshot and **training-kit.zip**. The notebook contains the same local runner; keep the kit for command-line replay. Optionally download the original **manifest.json** to compare split membership. No dataset, API key or app login is contained in this notebook. Run it in a private local Python 3.11+ Jupyter environment; opening it on a hosted service moves data to that service only if you choose to upload it.\n\n## Recorded observations\n\n'+report(input).filter(l=>l.length>0).map(l=>'    '+l).join('\n')+'\n');
 add('markdown','## 1. Set up the pinned runner\n\nRun this once to write the trusted runner files into a new private temporary directory. Review the requirements and install them in a dedicated virtual environment if needed. Package installation and the first download of official ImageNet weights require network access unless pre-cached. The notebook does not install packages automatically.');
 // JSON is emitted as an escaped literal piped through json.loads; metadata never becomes Python syntax.
 const payload=JSON.stringify({files:modelKit,config:config??null,dataset:{sha256:validHash,qualityThreshold:fraction(input.qualityThreshold)??.8,dataLimits:input.dataLimits}});
 const codeLiteral=JSON.stringify(payload).replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029');
 add('code','import json, subprocess, sys, tempfile\nfrom pathlib import Path\n\nbundle = json.loads('+codeLiteral+')\nworkspace = Path(tempfile.mkdtemp(prefix="feasibility-replay-"))\nfor name, source in bundle["files"].items():\n    (workspace / name).write_text(source, encoding="utf-8")\nassert bundle["config"] is not None, "The saved run configuration is unavailable. Export it from the original run before relaunching; defaults cannot reproduce this run."\n(workspace / "config.json").write_text(json.dumps(bundle["config"]), encoding="utf-8")\n(workspace / "dataset.json").write_text(json.dumps(bundle["dataset"]), encoding="utf-8")\nprint("Requirements file:", workspace / "requirements.txt")\n');
 add('markdown','## 2. Re-run the saved protocol\n\nSet the absolute path if evaluation-dataset.zip is not next to this notebook or has been renamed. This may take several hours on CPU. The runner verifies the snapshot SHA-256 when it was recorded.');
 add('code','dataset = Path("evaluation-dataset.zip").resolve()\nassert dataset.is_file(), "Download the original snapshot as evaluation-dataset.zip first."\noutput = workspace / "results"\nsubprocess.run([sys.executable, str(workspace / "run.py"), str(dataset), "--output", str(output)], cwd=workspace, check=True)\n');
 add('markdown','## 3. Review the metrics and split\n\nCompare the rerun with the recorded observations above. If the original split manifest is available, compare training and holdout paths before treating this as an exact split match. Never select a model or adjust settings using the holdout.');
 add('code','result = json.loads((output / "results.json").read_text())\nprint(json.dumps(result.get("holdoutMetrics", {}), indent=2))\noriginal_manifest = Path("manifest.json")\nif original_manifest.is_file():\n    original = json.loads(original_manifest.read_text())\n    replay = json.loads((output / "manifest.json").read_text())\n    for split in ("train", "holdout"):\n        before = sorted(x["path"] for x in original[split])\n        after = sorted(x["path"] for x in replay[split])\n        print(f"{split}: {len(after)} rows; exact path match: {before == after}")\n');
 const nb={cells,metadata:{kernelspec:{name:'python3',language:'python',display_name:'Python 3'},language_info:{name:'python'}},nbformat:4,nbformat_minor:5};
 return utf8.encode(JSON.stringify(nb,null,2)+'\n');
}
