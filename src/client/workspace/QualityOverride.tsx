import {useState} from 'react';
import {request,read,type RecordData} from './api';
import {percentage} from './selection';

export function canMarkGood(p:RecordData){return p.feasibility==='poor'&&p.stage==='completed'&&!p.archived_at&&!!p.dataset_key&&!!p.current_run_id&&typeof p.accuracy==='number'&&Number.isFinite(p.accuracy)&&p.accuracy>=0&&p.accuracy<=1;}
export function QualityOverride({dataset:p,onSaved}:{dataset:RecordData;onSaved:()=>void}){
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const override=read(p.quality_override,null),undo=override?.runId===p.current_run_id&&p.feasibility==='good'&&p.stage==='completed'&&!p.archived_at;
 if(!undo&&!canMarkGood(p))return null;
 async function save(){setBusy(true);setError('');try{await request('/datasets/'+encodeURIComponent(p.id)+'/'+(undo?'undo-quality-override':'mark-good'),'POST',{runId:p.current_run_id});onSaved();}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 return <span className="quality-override-action"><button className="secondary" disabled={busy} onClick={()=>void save()} title={undo?'Restore the measured Poor result.':`Accept as Good; measured accuracy remains ${percentage(p.accuracy)}. Your override is recorded.`}>{busy?'Saving…':undo?'Undo override':'Mark Good'}</button>{error&&<small role="alert">{error}</small>}</span>;
}
