export function DatasetOrigin({row}:{row:Record<string,any>}){
 if(row.automator_project_code)return <small className="dataset-origin">Automator-created · <code>{row.automator_project_code}</code></small>;
 if(row.dataset_origin==='staff_upload')return <small className="dataset-origin">Staff upload</small>;
 if(row.dataset_origin==='dot_reviewed')return <small className="dataset-origin">Reviewed and added by Dot</small>;
 if(row.dataset_origin==='unverified')return <small className="dataset-origin">Origin not verified</small>;
 return null;
}
