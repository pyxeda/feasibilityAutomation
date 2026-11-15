import {afterEach,expect,it,vi} from 'vitest';
import {relevanceReason,inspectMetadata,preflightSource,downloadInstance} from '../src/worker/services/dataset-preflight';
afterEach(()=>vi.unstubAllGlobals());
const astronomy={name:'Astronomy & space science',terms:['galaxy morphology','solar flare images','star classification images']};
it('requires subject evidence, not generic image classification terms',()=>{
 expect(relevanceReason({name:'Noisy Medical Document Images (OCR)',repository:'owner/medical-ocr'},astronomy)).toContain('No subject evidence');
 for(const name of ['Galaxy10 DECaLS','Solar flare classification','Star images'])expect(relevanceReason({name},astronomy)).toBeUndefined();
 expect(relevanceReason({name:'Unrelated',description:'Spiral galaxies'},astronomy)).toBeUndefined();
});
it('rejects incompatible tasks, absent labels, single-class data and ambiguous archives',()=>{
 expect(inspectMetadata('huggingface',{tags:['task_categories:text-classification']}).reason).toContain('image classification');
 expect(inspectMetadata('huggingface',{cardData:{dataset_info:{features:[{name:'image',dtype:'image'},{name:'caption',dtype:'string'}]}}}).reason).toContain('label columns');
 expect(inspectMetadata('huggingface',{cardData:{dataset_info:{features:[{name:'image',dtype:'image'},{name:'label',dtype:{class_label:{names:['only']}}}]}}}).reason).toContain('two labels');
 expect(inspectMetadata('huggingface',{siblings:[{rfilename:'one.zip'},{rfilename:'two.zip'}]}).reason).toContain('subset');
});
it('handles explicit column overrides and missing metadata without claiming suitability',()=>{
 expect(inspectMetadata('huggingface',{cardData:{dataset_info:{features:[{name:'picture',dtype:'image'},{name:'target',dtype:'int64'}]}}},{imageColumn:'picture',labelColumn:'target'}).reason).toBeUndefined();
 expect(inspectMetadata('kaggle',{})).toMatchObject({warnings:expect.arrayContaining(['Source size unknown; use large container'])});
});
it('uses only known selected file sizes and respects budgets and subsets',()=>{
 const metadata={siblings:[{rfilename:'a/data.parquet',size:100},{rfilename:'b/data.parquet',lfs:{size:200}},{rfilename:'README.md',size:1000}]};
 expect(inspectMetadata('huggingface',metadata,{},250)).toMatchObject({bytes:300,reason:expect.stringContaining('budget')});
 expect(inspectMetadata('huggingface',metadata,{subset:'a'},250)).toMatchObject({bytes:100});
 expect(inspectMetadata('huggingface',{siblings:[{rfilename:'data.parquet'}]}).bytes).toBeUndefined();
});
it('does not follow redirects and falls back conservatively on unavailable metadata',async()=>{
 const f=vi.fn(async()=>new Response(null,{status:302,headers:{Location:'https://127.0.0.1'}}));vi.stubGlobal('fetch',f);
 expect((await preflightSource({provider:'kaggle',repository:'a/b'},1024)).warnings[0]).toContain('302');
 expect(f).toHaveBeenCalledOnce();expect(f.mock.calls[0]).toEqual([expect.stringContaining('www.kaggle.com/api/'),expect.objectContaining({redirect:'manual'})]);
});
it('keeps large, unknown and heavy-extraction jobs large while admitting known small downloads',()=>{
 expect(downloadInstance({maxImages:2000},{bytes:1024,warnings:[]})).toBe('standard-2');
 for(const [limits,report] of [[{},{}],[{maxImages:10000},{bytes:1024}],[{maxExtractedBytes:2*1024**3},{bytes:1024}],[{maxSnapshotBytes:2*1024**3},{bytes:1024}],[{}, {bytes:3*1024**3}]] as any)expect(downloadInstance(limits,{warnings:[],...report})).toBe('standard-4');
});

it('rejects explicitly unsuitable task titles and tabular files but accepts classification labels',()=>{
 expect(inspectMetadata('kaggle',{title:'Road issues YOLOv8'}).reason).toContain('non-classification');
 expect(inspectMetadata('kaggle',{title:'Economic trends',resources:[{name:'data.csv'}]}).reason).toContain('no supported images');
 expect(inspectMetadata('huggingface',{cardData:{dataset_info:{features:[{name:'image',dtype:'image'},{name:'category',dtype:'string'}]}}}).reason).toBeUndefined();
 expect(inspectMetadata('huggingface',{title:'Segmentation and classification',tags:['task_categories:image-classification']}).reason).toBeUndefined();
});
