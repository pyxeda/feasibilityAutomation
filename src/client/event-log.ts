export type RunEvent={sequence:number;payload:string};
/** Drain bounded pages without ever re-reading the first page on subsequent polls. */
export async function pollEventPages(
 readPage:(after:number)=>Promise<RunEvent[]>,
 after:number,
 onPage:(events:RunEvent[],cursor:number)=>void,
 signal?:AbortSignal,
 maxPages=10,
):Promise<{cursor:number;more:boolean}>{
 let cursor=after;
 for(let page=0;page<maxPages;page++){
  if(signal?.aborted)return {cursor,more:false};
  const rows=await readPage(cursor);
  if(signal?.aborted)return {cursor,more:false};
  if(!Array.isArray(rows)||rows.some(row=>!Number.isSafeInteger(row.sequence)||typeof row.payload!=='string'))throw new Error('Invalid experiment log response');
  const fresh=rows.filter(row=>row.sequence>cursor).sort((a,b)=>a.sequence-b.sequence);
  const unique=fresh.filter((row,i)=>i===0||row.sequence!==fresh[i-1].sequence);
  if(!unique.length)return {cursor,more:false};
  cursor=unique[unique.length-1].sequence;
  onPage(unique,cursor);
  if(rows.length<500)return {cursor,more:false};
 }
 return {cursor,more:true};
}
