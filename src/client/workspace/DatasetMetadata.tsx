import {read} from './api';
import {percentage} from './selection';
// This release's pipeline validates image classification; ZIP/Parquet are containers,
// not separate dataset modalities. Unvalidated sources remain explicitly unknown.
export function datasetType(p:Record<string,any>){return p.dataset_key?'Images':'Unverified';}
export function datasetSource(p:Record<string,any>,snapshots:Record<string,any>[]=[]){
 const spec=read(p.source_spec),provider=spec.provider??p.source_provider,repository=spec.repository??p.source_repository;
 let url=provider==='kaggle'?'https://www.kaggle.com/datasets/'+repository:provider==='huggingface'?'https://huggingface.co/datasets/'+repository:provider==='zip'?repository:null;
 if(provider==='upload'){const provenance=read(snapshots.find(s=>s.dataset_key===p.dataset_key)?.provenance);url=provenance.sourceUrl??provenance.provenance?.sourceUrl??null;}
 if(provider==='zip'){try{const u=new URL(repository);const zenodo=u.hostname==='zenodo.org'&&u.pathname.match(/^\/(?:api\/)?records\/(\d+)\/files\//);const uci=u.hostname==='archive.ics.uci.edu'&&u.pathname.match(/^\/static\/public\/(\d+)\/(.+)\.zip$/);if(zenodo)url='https://zenodo.org/records/'+zenodo[1];else if(uci)url='https://archive.ics.uci.edu/dataset/'+uci[1]+'/'+uci[2];}catch{}}
 try{const parsed=new URL(url);return parsed.protocol==='https:'&&!parsed.username&&!parsed.password?parsed.href:null;}catch{return null;}
}
export function PrimaryMetric({dataset:p,onClick}:{dataset:Record<string,any>;onClick?:import('react').MouseEventHandler<HTMLAnchorElement>}){
 return typeof p.accuracy==='number'&&Number.isFinite(p.accuracy)?<a onClick={onClick} href={'#datasets/'+encodeURIComponent(p.id)+'?tab=results'} aria-label={`Accuracy ${percentage(p.accuracy)}; view all metrics`}>Accuracy {percentage(p.accuracy)}</a>:<span className="muted">—</span>;
}
export function datasetSize(p:Record<string,any>){
 const count=typeof p.sample_count==='number'&&Number.isSafeInteger(p.sample_count)&&p.sample_count>=0?p.sample_count.toLocaleString()+' samples':'Samples unknown';
 const bytes=p.dataset_bytes;
 const size=typeof bytes==='number'&&Number.isFinite(bytes)&&bytes>=0?(bytes>=1e9?(bytes/1e9).toFixed(2)+' GB':(bytes/1e6).toFixed(2)+' MB'):'Size unknown';
 return `${count} · ${size}`;
}
export function DatasetSize({dataset}:{dataset:Record<string,any>}){return <span title="Validated image count · downloadable ZIP size (decimal MB/GB). May be a sample of the source dataset.">{dataset.dataset_key?datasetSize(dataset):'—'}</span>;}
export function sourceLabel(p:Record<string,any>){
 try{const url=new URL(p.source_repository);if(url.hostname==='zenodo.org')return 'Zenodo';if(url.hostname==='archive.ics.uci.edu')return 'UCI';}catch{}
 return p.source_provider==='huggingface'?'Hugging Face':p.source_provider==='kaggle'?'Kaggle':p.source_provider==='zip'?'Public ZIP':'Uploaded file';
}
