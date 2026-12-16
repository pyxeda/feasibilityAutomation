import {useState} from 'react';
import {pitchLabels,type PitchStatus as PitchValue} from '../../shared/pitch-status';
import {request} from './api';

export function PitchStatus({id,source,value,onSaved}:{id:string;source:'staff'|'automator';value:PitchValue|null;onSaved:()=>void}){
 const [busy,setBusy]=useState(false),[result,setResult]=useState(''),[error,setError]=useState('');
 async function change(status:PitchValue|null){
  setBusy(true);setResult('');setError('');
  try{
   await request('/pitch-status/'+source+'/'+encodeURIComponent(id),'PATCH',{status});
   setResult('Pitch status saved.');onSaved();
  }catch(e){setError((e as Error).message);}finally{setBusy(false);}
 }
 return <details><summary>Pitch status: {value?pitchLabels[value]:'Not recorded'}</summary>
  <label><span className="sr-only">Pitch status</span><select aria-label="Pitch status" value={value??''} disabled={busy} onChange={e=>void change((e.target.value||null) as PitchValue|null)}>
   <option value="">Not recorded</option>{Object.entries(pitchLabels).map(([key,label])=><option key={key} value={key}>{label}</option>)}
  </select></label><small>Internal tracking only. Does not assign or notify anyone.</small>
  {busy&&<small role="status">Saving…</small>}{result&&<small role="status">{result}</small>}{error&&<small role="alert">{error}</small>}
 </details>;
}
