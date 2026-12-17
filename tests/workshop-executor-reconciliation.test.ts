import {expect,it,vi} from 'vitest';
const {finish,reconcile,current,isExpired,finishExpired,expired,claim}=vi.hoisted(()=>({finish:vi.fn(),reconcile:vi.fn(),current:vi.fn(),isExpired:vi.fn(),finishExpired:vi.fn(),expired:vi.fn(),claim:vi.fn()}));
vi.mock('cloudflare:workers',()=>({DurableObject:class{
 constructor(public ctx:unknown,public env:unknown){}
}}));
vi.mock('../src/worker/repositories/workshop-experiment-jobs',()=>({workshopConcurrency:(x:unknown)=>x==='2'?2:1,WorkshopJobs:class{
 finish(...args:unknown[]){return finish(...args);}
 current(...args:unknown[]){return current(...args);}
 isExpired(...args:unknown[]){return isExpired(...args);}
 finishExpired(...args:unknown[]){return finishExpired(...args);}
 expired(){return expired();}
 claim(cap:unknown){return claim(cap);}
}}));
vi.mock('../src/worker/services/workshop-evidence-integration',()=>({reconcileCompletedWorkshopJob:reconcile}));
import {WorkshopExecutor,dispatchWorkshopExperiment} from '../src/worker/services/workshop-executor';
import type {Env} from '../src/worker/types';
const id='1'.repeat(32);
const receipt={resultKey:'workshop/jobs/'+id+'/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/results.json',resultSha256:'a'.repeat(64)};
const job={id,lease_token:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'};
function setup(){
 finish.mockReset().mockResolvedValue({meta:{changes:1}});reconcile.mockReset().mockResolvedValue('recorded');
 const data=new Map<string,unknown>([['active',{job,phase:'reconciling',receipt,deadline:0,failures:0}]]);
 const storage = {
  get:async(k:string)=>data.get(k),
  put:vi.fn(async (k:string,v:unknown)=>void data.set(k,v)),
  delete:vi.fn(async (k:string)=>data.delete(k)),
  setAlarm:vi.fn(async (_:number)=>void 0),
  deleteAlarm:vi.fn(async()=>void 0),
  transaction:async (fn:(tx:unknown)=>Promise<void>)=>fn(storage),
 };
 const container={running:true,start:vi.fn(),destroy:vi.fn(async()=>{container.running=false;}),getTcpPort:vi.fn()};
 const env={WORKSHOP_EXPERIMENTS_ENABLED:'true',WORKSHOP_EXECUTOR:{idFromName:(name:string)=>({equals:(other:string)=>other===name})}} as unknown as Env;
 const doInstance=new WorkshopExecutor({id,storage,container,blockConcurrencyWhile:async(fn:()=>Promise<unknown>)=>fn()} as unknown as DurableObjectState,env);
 return {storage,container,env,doInstance,data};
}
it('commits measurement before calling the bridge, even beyond the training deadline',async()=>{
 const f=setup();await f.doInstance.alarm();
 expect(finish).toHaveBeenCalledWith(job,'completed',expect.any(String),receipt.resultSha256,receipt.resultKey);
 expect(reconcile).toHaveBeenCalledWith(f.env,id,receipt);
 expect(f.container.destroy.mock.invocationCallOrder[0]).toBeLessThan(finish.mock.invocationCallOrder[0]);
 expect(finish.mock.invocationCallOrder[0]).toBeLessThan(reconcile.mock.invocationCallOrder[0]);
 expect(f.container.start).not.toHaveBeenCalled();expect(f.container.getTcpPort).not.toHaveBeenCalled();
 expect(f.data.has('active')).toBe(false);
});
it('keeps measured state intact after transient evidence errors and never retrains',async()=>{
 const f=setup();reconcile.mockRejectedValueOnce(new Error('R2 unavailable'));
 await f.doInstance.alarm();expect(f.data.get('active')).toMatchObject({phase:'reconciling',failures:1,receipt});
 expect(f.storage.setAlarm).toHaveBeenCalledTimes(1);
 finish.mockResolvedValueOnce({meta:{changes:0}}); // prior attempt already finalized D1
 await f.doInstance.alarm();
 expect(finish.mock.calls.map(args=>args[1])).toEqual(['completed','completed']);
 expect(reconcile.mock.calls[0]).toEqual(reconcile.mock.calls[1]);
 expect(f.container.start).not.toHaveBeenCalled();
 expect(f.data.has('active')).toBe(false);
});
it('delegates uncertain D1 completion to alarm retry, not the training error path',async()=>{
 const f=setup();finish.mockRejectedValueOnce(new Error('D1 timeout'));
 await expect(f.doInstance.alarm()).rejects.toThrow('D1 timeout');
 expect(reconcile).not.toHaveBeenCalled();expect(f.data.has('active')).toBe(true);
 await f.doInstance.alarm();expect(finish.mock.calls.map(args=>args[1])).toEqual(['completed','completed']);
 expect(f.container.start).not.toHaveBeenCalled();
 expect(f.data.has('active')).toBe(false);
});
it('bounds repeated evidence storage failures while leaving the report measured',async()=>{
 const f=setup();const warning=vi.spyOn(console,'warn').mockImplementation(()=>{});
 try{
  reconcile.mockRejectedValue(new Error('persistent outage'));
  for(let i=0;i<5;i++)await f.doInstance.alarm();
  expect(finish.mock.calls.map(args=>args[1])).toEqual(Array(4).fill('completed'));
  expect(reconcile).toHaveBeenCalledTimes(4);expect(f.storage.setAlarm).toHaveBeenCalledTimes(3);
  expect(f.container.destroy).toHaveBeenCalledOnce();expect(f.container.start).not.toHaveBeenCalled();
  expect(f.data.has('active')).toBe(false);
 }finally{warning.mockRestore();}
});

it('expired DO retains capacity until teardown succeeds; wrong identity is rejected without consultation',async()=>{
 const f=setup();
 f.data.set('active',{job,phase:'running'});
 isExpired.mockReset().mockResolvedValue(true);finishExpired.mockReset().mockResolvedValue({meta:{changes:1}});
 const request=(id:string)=>new Request('https://workshop.internal/expire',{method:'POST',body:JSON.stringify({...job,id})});
 expect((await f.doInstance.fetch(request('9'.repeat(32)))).status).toBe(400);
 expect(isExpired).not.toHaveBeenCalled();
 f.container.destroy.mockRejectedValueOnce(new Error('provider not reachable'));
 await expect(f.doInstance.fetch(request(id))).rejects.toThrow('provider not reachable');
 expect(finishExpired).not.toHaveBeenCalled();expect(f.data.has('active')).toBe(true);
 expect((await f.doInstance.fetch(request(id))).status).toBe(204);
 expect(finishExpired).toHaveBeenCalledOnce();expect(finishExpired).toHaveBeenCalledWith(id,job.lease_token);
 expect(f.data.has('active')).toBe(false);
});
it('expiry wakes reconciliation without discarding a verified measurement',async()=>{
 const f=setup();isExpired.mockReset().mockResolvedValue(true);finishExpired.mockReset();
 expect((await f.doInstance.fetch(new Request('https://workshop.internal/expire',{method:'POST',body:JSON.stringify(job)}))).status).toBe(202);
 expect(finishExpired).not.toHaveBeenCalled();expect(f.container.destroy).not.toHaveBeenCalled();
 expect(f.storage.setAlarm).toHaveBeenCalledOnce();await f.doInstance.alarm();
 expect(finish).toHaveBeenCalledWith(job,'completed',expect.any(String),receipt.resultSha256,receipt.resultKey);
});
it('dispatcher starts distinct DOs for two claims and keeps an uncertain start leased',async()=>{
 const other={id:'2'.repeat(32),lease_token:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'};
 expired.mockReset().mockResolvedValue([]);claim.mockReset().mockResolvedValueOnce(job).mockResolvedValueOnce(other);
 const fetch=vi.fn().mockRejectedValueOnce(new Error('ambiguous timeout')).mockResolvedValueOnce(new Response(null,{status:202}));
 const getByName=vi.fn().mockReturnValue({fetch});
 const warn=vi.spyOn(console,'warn').mockImplementation(()=>{});
 finish.mockReset();
 try{
  await dispatchWorkshopExperiment({ENVIRONMENT:'production',WORKSHOP_EXPERIMENTS_ENABLED:'true',WORKSHOP_EXPERIMENT_CONCURRENCY:'2',WORKSHOP_EXECUTOR:{getByName}} as unknown as Env);
  expect(claim.mock.calls).toEqual([[2],[2]]);expect(getByName.mock.calls).toEqual([[job.id],[other.id]]);
  expect(finish).not.toHaveBeenCalled();
 }finally{warn.mockRestore();}
});
