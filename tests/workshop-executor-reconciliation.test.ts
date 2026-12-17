import {expect,it,vi} from 'vitest';
const {finish,reconcile}=vi.hoisted(()=>({finish:vi.fn(),reconcile:vi.fn()}));
vi.mock('cloudflare:workers',()=>({DurableObject:class{
 constructor(public ctx:unknown,public env:unknown){}
}}));
vi.mock('../src/worker/repositories/workshop-experiment-jobs',()=>({WorkshopJobs:class{
 finish(...args:unknown[]){return finish(...args);}
}}));
vi.mock('../src/worker/services/workshop-evidence-integration',()=>({reconcileCompletedWorkshopJob:reconcile}));
import {WorkshopExecutor} from '../src/worker/services/workshop-executor';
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
 const container={running:true,start:vi.fn(),destroy:vi.fn(async()=>void 0),getTcpPort:vi.fn()};
 const env={} as Env, doInstance=new WorkshopExecutor({storage,container} as unknown as DurableObjectState,env);
 return {storage,container,env,doInstance,data};
}
it('commits measurement before calling the bridge, even beyond the training deadline',async()=>{
 const f=setup();await f.doInstance.alarm();
 expect(finish).toHaveBeenCalledWith(job,'completed',expect.any(String),receipt.resultSha256,receipt.resultKey);
 expect(reconcile).toHaveBeenCalledWith(f.env,id,receipt);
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
