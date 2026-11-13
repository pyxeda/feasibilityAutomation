import {describe,it,expect} from 'vitest';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ProjectForm} from '../src/client/projects/ProjectForm';
import {defaults,discoveryForm,catalogForm,formPayload,sourceFromURL,projectForm,feasibilityLabel,qualityLabel} from '../src/client/projects/model';
describe('dataset project controls',()=>{
 it('configures provider discovery without downloading or carrying a catalog identity',()=>{
  const candidate={name:'Plant images',provider:'kaggle' as const,repository:'team/plants',url:'https://www.kaggle.com/datasets/team/plants',description:'Images',license:'CC0',bytes:100};
  expect(discoveryForm(candidate,'  agriculture  ')).toMatchObject({name:'Plant images',subjectArea:'agriculture',provider:'kaggle',repository:'team/plants',maxMiB:'20480'});
  expect(discoveryForm(candidate,'').subjectArea).toBe('General');
  expect(discoveryForm(candidate,'x'.repeat(200)).subjectArea).toHaveLength(80);
  expect(discoveryForm(candidate,'agriculture').catalogDatasetId).toBeUndefined();
 });
 it('extracts only official HTTPS dataset repositories, including a supported grouped listing',()=>{
  expect(sourceFromURL('https://huggingface.co/datasets/team/images/tree/main')).toEqual({provider:'huggingface',repository:'team/images'});
  expect(sourceFromURL('https://www.kaggle.com/datasets/team/images')).toEqual({provider:'kaggle',repository:'team/images'});
  for(const url of ['http://huggingface.co/datasets/team/images','https://huggingface.co.evil.example/datasets/team/images','https://secret@huggingface.co/datasets/team/images','javascript:alert(1)','not-a-url'])expect(sourceFromURL(url)).toBeNull();
  expect(catalogForm({id:'catalog1',name:'Cells',subject:'Microscopy',url:'https://example.org/dataset',sources:[{url:'https://huggingface.co/datasets/team/cells'}]})).toMatchObject({catalogDatasetId:'catalog1',provider:'huggingface',repository:'team/cells',name:'Cells',subjectArea:'Microscopy'});
 });
 it('keeps assignment independent of quality',()=>{
  expect(feasibilityLabel({assigned_to:'staff@example.com',feasibility:'poor'})).toBe('Assigned');expect(qualityLabel('poor')).toBe('Poor');expect(feasibilityLabel({feasibility:'unknown'})).toBe('Unknown / Not processed');
 });
 it('validates override guardrails and sends the server contract',()=>{
  const form={...defaults,name:'Cells',repository:'team/cells',maxMiB:'1024',analysisMinutes:'240',fetchMinutes:'2',qualityPercent:'75',catalogDatasetId:'catalog1'};
  expect(formPayload(form)).toMatchObject({catalogDatasetId:'catalog1',fetchLimits:{maxDownloadBytes:1073741824,maxSeconds:120,maxImages:10000},analysisConfig:{maxRunSeconds:14400,epochs:3,seed:42},qualityThreshold:.75});
  for(const change of [{maxMiB:'102401'},{maxImages:'100001'},{analysisMinutes:'241'},{fetchMinutes:'0'},{rates:'0.001,'},{epochs:'1.5'},{repository:'../cells'},{repository:'https://huggingface.co/datasets/a/b'},{name:''},{qualityPercent:'101'}])expect(()=>formPayload({...form,...change})).toThrow();
 });
 it('round trips existing project controls without resetting saved limits',()=>{
  const form=projectForm({name:'Existing',subject_area:'Food',source_spec:JSON.stringify({provider:'huggingface',repository:'team/images',revision:'abc',imageColumn:'photo'}),fetch_limits:JSON.stringify({maxDownloadBytes:209715200,maxImages:500,maxSeconds:600}),analysis_config:JSON.stringify({epochs:4,learningRates:[.01],maxRunSeconds:3600}),quality_threshold:.9});
  expect(formPayload(form)).toMatchObject({source:{revision:'abc',imageColumn:'photo'},fetchLimits:{maxDownloadBytes:209715200,maxSeconds:600,maxImages:500},analysisConfig:{epochs:4,learningRates:[.01],maxRunSeconds:3600},qualityThreshold:.9});
 });
 it('preserves saved seed and whole-percent thresholds when editing results',()=>{
  const form=projectForm({name:'Existing',subject_area:'Food',source_spec:{provider:'kaggle',repository:'team/images'},analysis_config:{seed:123,epochs:3,learningRates:[.001,.0001],maxRunSeconds:14400},quality_threshold:.29});
  expect(form.qualityPercent).toBe('29');
  expect(formPayload(form)).toMatchObject({qualityThreshold:.29,analysisConfig:{seed:123}});
  expect(discoveryForm({name:'x'.repeat(200),provider:'kaggle',repository:'team/images',url:'',description:'',license:''},'Food').name).toHaveLength(150);
 });
 it('renders labelled limits, source review and explicit evaluation semantics',()=>{
  const html=renderToStaticMarkup(createElement(ProjectForm,{initial:{...defaults,name:'Images',repository:'team/images'},onSave:async()=>{},onCancel:()=>{}}));
  for(const label of ['Subject area / area of interest','Download limit (MiB)','Analysis time limit (minutes)','Good threshold: holdout accuracy (%)','Review source dataset and license','four hours','100 MiB'])expect(html).toContain(label);
  expect(html).toContain('https://huggingface.co/datasets/team/images');expect(html).toContain('max="20480"');
 });
});
