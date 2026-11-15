import {useEffect,useRef,useState} from 'react';
import {dashboardLabels,dashboardStates,type DashboardData,type DashboardState} from '../../shared/dashboard';
import {useData,title} from './api';
import {Header,Notice} from './common';

type Selection={subject?:string;state?:DashboardState};
const selectionTitle=({subject,state}:Selection)=>[subject??'All categories',state?dashboardLabels[state]:'All states'].join(' · ');

function DatasetList({selection,onClose}:{selection:Selection;onClose:()=>void}){
 const dialog=useRef<HTMLDialogElement>(null),[page,setPage]=useState(1);
 const query=new URLSearchParams({...selection,page:String(page)});
 const {data,error}=useData('/dashboard/datasets?'+query,0,false);
 useEffect(()=>{const trigger=document.activeElement as HTMLElement|null;dialog.current?.showModal();return()=>{dialog.current?.close();trigger?.focus();};},[]);
 return <dialog ref={dialog} className="dataset-modal" aria-labelledby="dashboard-list-title" onCancel={onClose}>
  <header><h2 id="dashboard-list-title">{selectionTitle(selection)}</h2><button onClick={onClose} aria-label="Close dataset list">Close</button></header>
  <Notice error={error}/>
  {!data&&!error?<p role="status">Loading…</p>:data&&<>
   <p>{data.total} datasets</p>
   <div className="table-wrap"><table><thead><tr><th>Dataset</th><th>Category</th><th>Status</th><th>Student</th></tr></thead><tbody>
    {data.datasets.map((dataset:any)=><tr key={dataset.id}><td><a onClick={onClose} href={'#datasets/'+encodeURIComponent(dataset.id)}>{dataset.name}</a>{dataset.error&&<small className="dashboard-error">{dataset.error}</small>}</td><td>{dataset.subject_area}</td><td>{dashboardLabels[dataset.dashboard_state as DashboardState]}{title(dataset.stage)!==dashboardLabels[dataset.dashboard_state as DashboardState]&&<small className="dashboard-stage">{title(dataset.stage)}</small>}</td><td>{dataset.assigned_to??'—'}</td></tr>)}
    {!data.datasets.length&&<tr><td colSpan={4}>No datasets</td></tr>}
   </tbody></table></div>
   <div className="dashboard-pagination"><button disabled={page===1} onClick={()=>setPage(page-1)}>Previous</button><span>Page {page} of {Math.max(1,Math.ceil(data.total/data.pageSize))}</span><button disabled={page*data.pageSize>=data.total} onClick={()=>setPage(page+1)}>Next</button></div>
  </>}
 </dialog>;
}

export function Dashboard(){
 const {data,error}=useData('/dashboard'),[selection,setSelection]=useState<Selection|null>(null);
 const dashboard=data as DashboardData|undefined;
 const count=(value:number,filter:Selection)=><button className="dashboard-count" aria-label={`${selectionTitle(filter)}: ${value} datasets`} onClick={()=>setSelection(filter)}>{value}</button>;
 return <><Header title="Dashboard"/><Notice error={error}/>
  {!dashboard&&!error?<p role="status">Loading…</p>:dashboard&&<div className="table-wrap dashboard-table"><table><caption className="sr-only">Dataset counts by category and state</caption><thead><tr><th scope="col">Category</th>{dashboardStates.map(state=><th scope="col" key={state}>{dashboardLabels[state]}</th>)}<th scope="col">Total</th></tr></thead><tbody>
   {dashboard.rows.map(row=><tr key={row.subject}><th scope="row">{row.subject}</th>{dashboardStates.map(state=><td key={state}>{count(row[state],{subject:row.subject,state})}</td>)}<td className="dashboard-total">{count(row.total,{subject:row.subject})}</td></tr>)}
  </tbody><tfoot><tr><th scope="row">Total</th>{dashboardStates.map(state=><td key={state}>{count(dashboard.totals[state],{state})}</td>)}<td>{count(dashboard.totals.total,{})}</td></tr></tfoot></table></div>}
  {selection&&<DatasetList selection={selection} onClose={()=>setSelection(null)}/>}
 </>;
}
