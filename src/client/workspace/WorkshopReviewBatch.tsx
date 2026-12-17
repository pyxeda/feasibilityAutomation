import {useEffect,useRef,useState} from 'react';
import {request} from './api';

type BatchCase={projectId:string;runId:string;name?:string;attempted?:boolean;status?:string};
type BatchScope={batchId:string;expiresAt:string;cases:BatchCase[]};
function statusLabel(value:string){return value.replaceAll('_',' ');}

export function WorkshopReviewBatch(){
 const [scope,setScope]=useState<BatchScope|null>(null),[running,setRunning]=useState(false);
 const [state,setState]=useState<Record<string,string>>({}),[problems,setProblems]=useState<Record<string,string>>({});
 const [current,setCurrent]=useState('');
 const lock=useRef(false),stop=useRef(false);
 useEffect(()=>{
  const controller=new AbortController();
  void request('/workshop-publication/batch-scope','GET',undefined,controller.signal).then((s:BatchScope)=>{
   if(controller.signal.aborted||!Array.isArray(s?.cases)||!s.cases.length)return;
   setScope(s);setState(Object.fromEntries(s.cases.filter(c=>c.attempted).map(c=>[c.projectId,c.status??'attempted'])));
  }).catch(()=>{});
  return ()=>{controller.abort();stop.current=true;};
 },[]);
 if(!scope)return null;
 const pending=scope.cases.filter(c=>!state[c.projectId]);
 async function run(batch:BatchScope){
  if(lock.current)return;
  lock.current=true;stop.current=false;setRunning(true);setProblems({});
  try{
   for(const item of pending){
    if(stop.current||Date.now()>=Date.parse(batch.expiresAt))break;
    const label=item.name??item.projectId;
    setCurrent(label);
    try{
     const response=await fetch('/api/workshop-publication/'+encodeURIComponent(item.projectId)+'/review-run/'+encodeURIComponent(item.runId),{
      method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':crypto.randomUUID(),'X-Workshop-Review-Batch':batch.batchId},body:'{}'
     });
     if(response.status===401||response.status===403||response.status===404){
      setProblems(p=>({...p,[item.projectId]:'The authorized review window is no longer available.'}));break;
     }
     const result=await response.json() as {status?:unknown;batchId?:unknown;projectId?:unknown;runId?:unknown};
     const savedStatus=result?.status;
     if(!response.ok||typeof savedStatus!=='string'||result.batchId!==batch.batchId||result.projectId!==item.projectId||result.runId!==item.runId){
      setProblems(p=>({...p,[item.projectId]:response.status===409?'The exact run could not be claimed. Refresh its saved status before retrying.':'The request did not return a verified outcome.'}));
      if(response.status>=500||response.status===429)break;
      continue;
     }
     setState(s=>({...s,[item.projectId]:savedStatus}));
    }catch{
     setProblems(p=>({...p,[item.projectId]:'Connection interrupted. Refresh the saved batch state before retrying.'}));break;
    }
   }
  }finally{setCurrent('');setRunning(false);lock.current=false;}
 }
 const completed=Object.values(state).filter(s=>['needs_review','promising','poor'].includes(s)).length;
 return <section className="panel" aria-label="Scoped publication review">
  <h2>Scoped publication review</h2>
  <p>Review the {scope.cases.length} authorized cases only. This checks sources, workshop ideas, and evidence. It does not start training or change technical results or assignments.</p>
  <p role="status">{completed} / {scope.cases.length} recorded{current?' · Reviewing '+current:''}{Object.keys(problems).length?' · '+Object.keys(problems).length+' unresolved':''}</p>
  <progress aria-label="Publication cases recorded" max={scope.cases.length} value={completed}/>
  <div className="workspace-actions">
   <button className="primary" type="button" disabled={running||!pending.length||Object.keys(problems).length>0} onClick={()=>void run(scope)}>{running?'Reviewing…':'Run the scoped publication reviews'}</button>
   {running&&<button className="secondary" type="button" onClick={()=>{stop.current=true;}}>Stop after the current case</button>}
   {!running&&Object.keys(problems).length>0&&<button className="secondary" type="button" onClick={()=>window.location.reload()}>Refresh saved progress</button>}
  </div>
  <details><summary>Case status</summary><ul className="batch-results">{scope.cases.map(c=><li key={c.projectId}><a href={'#datasets/'+c.projectId}>{c.name??c.projectId}</a><span>{problems[c.projectId]??statusLabel(state[c.projectId]??'pending')}</span></li>)}</ul></details>
 </section>;
}
