export function toggleSelection(selected:string[],ids:string[],checked:boolean){
 return checked?Array.from(new Set([...selected,...ids])).slice(0,30):selected.filter(id=>!ids.includes(id));
}
export function readShortlist():string[]{try{const value=JSON.parse(sessionStorage.getItem('dataset-shortlist')??'[]');return Array.isArray(value)?value.filter((id:unknown)=>typeof id==='string').slice(0,30):[];}catch{return [];}}
export function percentage(value:unknown){return typeof value==='number'&&Number.isFinite(value)?`${(value*100).toFixed(1)}%`:'—';}
export function datasetView(query:string){const q=new URLSearchParams(query);const filter=q.get('filter')??'good';return {search:'',subject:q.get('subject')??'',filter:['','needs','running','good','weak','poor','failed','unassigned','ready'].includes(filter)?filter:'good',archived:'no',sort:'fetched_at',direction:'desc',page:1};}
