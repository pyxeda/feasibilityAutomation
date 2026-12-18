type CatalogRow={catalog_decision?:string,catalog_report_url?:unknown,catalog_dataset_url?:unknown,catalog_target_name?:unknown,catalog_target_url?:unknown};
function urlOf(value:unknown,host?:string,path?:RegExp){
 if(typeof value!=='string')return null;
 try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password&&(!host||u.host===host)&&(!path||path.test(u.pathname))?u.href:null;}catch{return null;}
}
export function catalogReport(row:CatalogRow){return row.catalog_decision==='good'?urlOf(row.catalog_report_url,'docs.google.com',/^\/document\/d\/[a-z0-9_-]+(?:\/|$)/i):null;}
export function CatalogLinks({row,showReport=true}:{row:CatalogRow;showReport?:boolean}){
 if(row.catalog_decision!=='good')return null;
 const report=catalogReport(row),dataset=urlOf(row.catalog_dataset_url,'drive.google.com',/^\/drive\/folders\/[a-z0-9_-]+(?:\/|$)/i),target=urlOf(row.catalog_target_url),targetName=typeof row.catalog_target_name==='string'?row.catalog_target_name:'Publication target';
 return <span className="catalog-links" style={{display:"flex",flexWrap:"wrap",gap:".25rem .65rem",marginTop:".35rem"}}>{showReport&&report&&<a href={report} target="_blank" rel="noopener noreferrer">Feasibility report ↗</a>}{dataset&&<a href={dataset} target="_blank" rel="noopener noreferrer">Dataset folder ↗</a>}{target&&<a href={target} target="_blank" rel="noopener noreferrer">{targetName} ↗</a>}</span>;
}
