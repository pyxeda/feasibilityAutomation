import {expect,it,vi} from 'vitest';
import {inferDatasetTask,inspectDatasetTask} from '../src/worker/services/dataset-task';
it('distinguishes boxes from masks and does not force mixed or generic tags into one runner',()=>{
 expect(inferDatasetTask(['task_categories:image-classification'])).toBe('classification');
 expect(inferDatasetTask(['object-detection'])).toBe('detection');
 expect(inferDatasetTask(['segmentation-masks'])).toBe('segmentation');
 expect(inferDatasetTask(['object-detection','instance-segmentation'])).toBe('review');
 expect(inferDatasetTask(['image','image-labeling','image-to-text'])).toBe('review');
});
it('does not trust mismatched, gated or redirecting repository metadata',async()=>{
 const get=vi.spyOn(globalThis,'fetch');
 const input='https://huggingface.co/datasets/org/id';
 try{
  for(const body of [{id:'org/wrong'},{id:'org/id',gated:'auto'}]){
   get.mockResolvedValueOnce(new Response(JSON.stringify({...body,tags:['image-classification']}),{headers:{'content-type':'application/json'}}));
   expect(await inspectDatasetTask(input)).toMatchObject({task:'review'});
  }
  get.mockResolvedValueOnce(new Response(null,{status:302,headers:{Location:'http://127.0.0.1/'}}));
  expect(await inspectDatasetTask(input)).toMatchObject({task:'review'});
  expect(get).toHaveBeenCalledTimes(3);
 }finally{get.mockRestore();}
});
