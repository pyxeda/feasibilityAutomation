import {read} from './api';
import {percentage} from './selection';
// This release's pipeline validates image classification; ZIP/Parquet are containers,
// not separate dataset modalities. Unvalidated sources remain explicitly unknown.
export function datasetType(p:Record<string,any>){return p.dataset_key?'Images':'Unverified';}
export function datasetSource(p:Record<string,any>,snapshots:Record<string,any>[]=[]){
 const spec=read(p.source_spec),provider=spec.provider??p.source_provider,repository=spec.repository??p.source_repository;
 let url=provider==='kaggle'?'https://www.kaggle.com/datasets/'+repository:provider==='huggingface'?'https://huggingface.co/datasets/'+repository:provider==='zip'?repository:null;
 if(provider==='upload'){const provenance=read(snapshots.find(s=>s.dataset_key===p.dataset_key)?.provenance);url=provenance.sourceUrl??provenance.provenance?.sourceUrl??null;}
 try{const parsed=new URL(url);return parsed.protocol==='https:'&&!parsed.username&&!parsed.password?parsed.href:null;}catch{return null;}
}
export function PrimaryMetric({dataset:p,onClick}:{dataset:Record<string,any>;onClick?:()=>void}){
 return typeof p.accuracy==='number'&&Number.isFinite(p.accuracy)?<a onClick={onClick} href={'#datasets/'+encodeURIComponent(p.id)+'?tab=results'} aria-label={`Accuracy ${percentage(p.accuracy)}; view all metrics`}>Accuracy {percentage(p.accuracy)}</a>:<span className="muted">—</span>;
}
