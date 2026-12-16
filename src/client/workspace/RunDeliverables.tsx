
import {useData} from './api';

export function RunDeliverables({id}:{id:string}){
 const root='/feasibility/runs/'+encodeURIComponent(id)+'/deliverables';
 const {data,error}=useData(root,0,false);
 if(error)return <p className="notice error" role="alert">Couldn’t check exports: {error}</p>;
 if(!data)return <p className="muted" role="status">Checking report and notebook…</p>;
 if(!data.report)return <p className="muted">Report and notebook require a completed analysis with a measured holdout score.</p>;
 const score=(100*data.measuredAccuracy).toFixed(1).replace(/\.0$/,'');
 const cutoff=(100*data.qualityThreshold).toFixed(1).replace(/\.0$/,'');
 return <section className="panel" aria-label="Feasibility deliverables">
  <h3>Feasibility report and notebook</h3>
  {data.projectId&&<p>Project ID: <strong>{data.projectId}</strong></p>}
  <p>{data.notebook?score+'% holdout accuracy met this run’s '+cutoff+'% threshold. The notebook is available automatically.':score+'% holdout accuracy did not meet this run’s '+cutoff+'% threshold. The PDF is available, but no notebook was generated.'}</p>
  <div className="workspace-actions">
   <a className="secondary" href={'/api'+root+'/feasibility-report.pdf'}>Download feasibility report (PDF)</a>
   <a className="secondary" href={'/api'+root+'/feasibility-report.docx'}>Download editable report for Google Docs</a>
   {data.notebook&&<a className="primary" href={'/api'+root+'/feasibility-notebook.ipynb'}>Download reproducibility notebook</a>}
   {data.snapshotAvailable&&<><a className="secondary" href={'/api'+root+'/training-kit.zip'}>Download this run’s training kit</a><a className="secondary" href={'/api'+root+'/evaluation-dataset.zip'}>Download this run’s dataset</a></>}
  </div>
  <p className="muted">The notebook contains no dataset or credentials. Small holdouts can give unstable scores. Changing the dataset’s Good label doesn’t change the measured score or unlock a notebook.</p>
  {data.notebook&&!data.snapshotAvailable&&<p className="notice">The original dataset snapshot is unavailable; this notebook cannot reproduce the run without it.</p>}
 </section>;
}
