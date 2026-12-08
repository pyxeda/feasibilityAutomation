import {describe,it,expect} from 'vitest';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {progressLabel} from '../src/shared/pipeline';
import {Controls,defaultControls} from '../src/client/workspace/common';
describe('pipeline status and limits',()=>{
 it('distinguishes queued work, startup, validation and final training without inventing an ETA',()=>{
  const run={status:'queued',job_kind:'analysis',completedFolds:0,totalFolds:10};
  expect(progressLabel(run)).toBe('Waiting for analysis capacity');
  expect(progressLabel({...run,trainer_slot:'slot'})).toBe('Starting container');
  expect(progressLabel({...run,status:'running',completedFolds:4,latestEvent:{event:'epoch',phase:'fold-5',epoch:2}})).toBe('4/10 validation folds complete · fold-5, epoch 2');
  expect(progressLabel({...run,status:'running',completedFolds:10,latestEvent:{event:'model_selected'}})).toBe('10/10 validation folds complete · final training');
  expect(progressLabel({...run,job_kind:'fetch'})).toBe('Waiting for download capacity');
 });
 it('makes source extraction and snapshot budgets visible in ordinary advanced controls while preserving defaults',()=>{
  const html=renderToStaticMarkup(createElement(Controls,{value:defaultControls,onChange:()=>{}}));
  expect(html).toContain('Extracted source limit (MiB)');expect(html).toContain('Analysis snapshot limit (MiB)');expect(html).toContain('Archive / source file limit');
  expect(html).toContain('value="20480"');expect(html).toContain('value="2000"');expect(html).toContain('value="30"');expect(html).toContain('value="1024"');expect(html).toContain('max="20"');
 });
});

it('renders useful active-run View content before the first trainer event',async()=>{
 const {RunProgress,elapsedLabel}=await import('../src/client/RunProgress');
 const html=renderToStaticMarkup(createElement(RunProgress,{run:{id:'run',status:'running'}}));
 expect(html).toContain('Run progress');
 expect(html).toContain('Waiting for the first progress update');
 expect(html).toContain('No completed step yet');
 expect(html).not.toContain('Download');
 expect(elapsedLabel('2026-12-08T11:00:00Z','2026-12-08T12:14:00Z')).toBe('1 h 14 min');
});
