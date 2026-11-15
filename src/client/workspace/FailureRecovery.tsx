import {useEffect,useRef,useState} from 'react';
import {importFailureReason} from '../../shared/import-failures';
import {Controls,defaultControls} from './common';
import {read,request,type RecordData} from './api';

export function recoveryAction(p:RecordData){
 if(p.archived_at||p.stage!=='failed'||p.current_run_status!=='failed'||!p.current_run_id)return null;
 if(p.current_run_kind==='analysis'&&p.dataset_key)return 'Retry analysis';
 if(p.current_run_kind==='fetch'&&importFailureReason(p.error))return 'Adjust limits & retry';
 return null;
}
export function FailureRecoveryEditor({dataset:p,onSaved,onCancel}:{dataset:RecordData;onSaved:()=>void;onCancel:()=>void}){
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),heading=useRef<HTMLHeadingElement>(null);
 useEffect(()=>{heading.current?.focus();},[]);
 const input=read(p.input_spec),[value,setValue]=useState<RecordData>(()=>({fetchLimits:{...defaultControls.fetchLimits,...input.limits},analysisConfig:{...defaultControls.analysisConfig,...read(p.config),expandSample:false},qualityThreshold:input.qualityThreshold??.8}));
 const action=recoveryAction(p),analysis=p.current_run_kind==='analysis';
 async function retry(){setBusy(true);setError('');try{await request(analysis?'/failures/'+encodeURIComponent(p.current_run_id)+'/retry-analysis':'/failed-imports/'+encodeURIComponent(p.current_run_id)+'/retry','POST',analysis?{analysisConfig:value.analysisConfig,qualityThreshold:value.qualityThreshold}:value);onSaved();}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 if(!action)return <a href={'#datasets/'+encodeURIComponent(p.id)+'?tab=settings'}>Inspect dataset</a>;
 return <section className="retry-editor"><h3 tabIndex={-1} ref={heading}>Retry: {p.name}</h3><p className="notice error">{p.error}</p><form onSubmit={e=>{e.preventDefault();void retry();}}><Controls analysisOnly={analysis} recovery={!analysis} value={value} onChange={setValue}/>{error&&<p role="alert">{error}</p>}<button className="primary" disabled={busy}>{busy?'Starting…':'Start retry'}</button><button type="button" disabled={busy} onClick={onCancel}>Cancel</button></form></section>;
}
