import {useEffect,useState,type FormEvent} from 'react';
import {request,useData} from './api';
type Provenance={method:string;holdout:{fingerprint:string;count:number}|null};
export function RunComparison({id}:{id:string}){
 const path=(x:string)=>'/feasibility/runs/'+encodeURIComponent(x)+'/comparison';
 const {data,error}=useData(path(id),0,false);
 const [other,setOther]=useState(''),[peer,setPeer]=useState<Provenance|null>(null),[fault,setFault]=useState(''),[busy,setBusy]=useState(false);
 const [compareId,setCompareId]=useState('');
 useEffect(()=>{
  if(!compareId)return;
  const ctl=new AbortController();
  setBusy(true);
  void request(path(compareId),'GET',undefined,ctl.signal).then(r=>{if(!ctl.signal.aborted)setPeer(r);})
   .catch(()=>{if(!ctl.signal.aborted)setFault('That run could not be verified. Check the run ID and your access.');})
   .finally(()=>{if(!ctl.signal.aborted)setBusy(false);});
  return()=>ctl.abort();
 },[compareId]);
 function compare(e:FormEvent){e.preventDefault();const target=other.trim();if(!target||target===id)return;setPeer(null);setFault('');setCompareId(target);}
 const thisRun=data as Provenance|undefined;
 const status=!thisRun?.holdout||peer&&!peer.holdout?'Holdout unverified. Do not compare scores as if they used the same test set.':
  peer?.holdout?(thisRun.holdout.fingerprint===peer.holdout.fingerprint?'The saved holdout images and labels match. Check training data and site grouping before drawing conclusions.':'Different holdout images or labels. These scores are not an apples-to-apples comparison.'):'Compare fingerprints before treating scores as directly comparable.';
 return <details className="panel"><summary>{thisRun?.method??'Evaluation method'} · Test-set comparison</summary>
 {!thisRun&&<p>{error?'Evaluation provenance could not be loaded.':'Checking evaluation provenance…'}</p>}
 {thisRun?.holdout&&<p>{thisRun.holdout.count} holdout images · Fingerprint <code style={{overflowWrap:'anywhere'}}>{thisRun.holdout.fingerprint}</code></p>}
 <p role="status">{status}</p>
 <p className="muted">Current run ID: <code style={{overflowWrap:'anywhere'}}>{id}</code></p>
 <form onSubmit={compare}><label>Other run ID<input value={other} maxLength={180} onChange={e=>{setOther(e.target.value);setPeer(null);setFault('');setCompareId('');setBusy(false);}} required/></label>
 <button className="secondary" disabled={busy||!other.trim()||other.trim()===id||compareId===other.trim()}>{busy?'Checking…':'Compare test sets'}</button></form>
 {fault&&<p role="alert">{fault}</p>}
 {peer&&<p>Other run: {peer.method}{peer.holdout?' · '+peer.holdout.count+' holdout images':''}</p>}
 </details>;
}
