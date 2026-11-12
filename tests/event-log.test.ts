import {describe,it,expect,vi} from 'vitest';
import {pollEventPages,type RunEvent} from '../src/client/event-log';
const rows=(from:number,to:number):RunEvent[]=>Array.from({length:to-from+1},(_,i)=>({sequence:from+i,payload:JSON.stringify({epoch:from+i})}));
describe('live event log cursor paging',()=>{
 it('drains more than 500 events and subsequent polls begin after newest saved cursor',async()=>{
  let records=rows(1,1205);const read=vi.fn(async(after:number)=>records.filter(r=>r.sequence>after).slice(0,500));const shown:RunEvent[]=[];
  const first=await pollEventPages(read,-1,page=>shown.push(...page));expect(first).toEqual({cursor:1205,more:false});expect(shown).toHaveLength(1205);expect(read.mock.calls.map(x=>x[0])).toEqual([-1,500,1000]);
  records=rows(1,1220);await pollEventPages(read,first.cursor,page=>shown.push(...page));expect(shown).toHaveLength(1220);expect(new Set(shown.map(e=>e.sequence)).size).toBe(1220);expect(read.mock.calls.at(-1)).toEqual([1205]);
 });
 it('bounded catch-up preserves cursor for continuation rather than freezing at first page',async()=>{
  const records=rows(1,1100),read=async(after:number)=>records.filter(r=>r.sequence>after).slice(0,500);const one=await pollEventPages(read,-1,()=>{},undefined,1);expect(one).toEqual({cursor:500,more:true});const rest=await pollEventPages(read,one.cursor,()=>{});expect(rest.cursor).toBe(1100);
 });
 it('does not deliver a stale page after switching runs or unmounting',async()=>{
  const abort=new AbortController(),show=vi.fn();await pollEventPages(async()=>{abort.abort();return rows(1,500);},-1,show,abort.signal);expect(show).not.toHaveBeenCalled();
 });
 it('deduplicates repeated sequences and will not loop on a stale server page',async()=>{
  const show=vi.fn(),read=vi.fn(async()=>[{sequence:1,payload:'{}'},{sequence:1,payload:'{}'},{sequence:2,payload:'{}'}]);const result=await pollEventPages(read,0,show);expect(result.cursor).toBe(2);expect(show.mock.calls[0][0]).toHaveLength(2);expect((await pollEventPages(read,2,show)).more).toBe(false);
 });
 it('retains delivered progress when a later page fails so the caller can retry from its cursor',async()=>{
  let cursor=-1;const read=vi.fn(async(after:number)=>{if(after>=500)throw new Error('network');return rows(1,500);});await expect(pollEventPages(read,cursor,(_page,next)=>{cursor=next;})).rejects.toThrow('network');expect(cursor).toBe(500);
 });
});
