import {describe,it,expect} from 'vitest';
import {estimateRunEta} from '../src/worker/services/progress-eta';
import {etaLabel} from '../src/shared/pipeline';
const run={status:'running',job_kind:'analysis',trainer_claimed_at:new Date(100000).toISOString(),config:{trainingProtocol:'resnet152-v1',expandSample:false,samplingMode:'adaptive',epochs:3,learningRates:[.001,.0001],maxRunSeconds:14400}};
const start=[{event:'downsampled',timestamp:100,trainCount:1800,holdoutCount:200},{event:'sampling_started',timestamp:100,screeningTrainImages:1000}];
const epochs=[{event:'epoch',phase:'screening-fold-1',epoch:1,timestamp:200},{event:'epoch',phase:'screening-fold-1',epoch:2,timestamp:300}];
describe('operation ETA',()=>{
 it('waits for evidence and never predicts queue wait or unsupported download phases',()=>{
  expect(estimateRunEta({...run,status:'queued'},[],300000).state).toBe('waiting');
  expect(estimateRunEta({...run,status:'queued',trainer_slot:'slot'},[],300000).state).toBe('estimating');
  expect(estimateRunEta(run,start,300000).state).toBe('estimating');
  expect(estimateRunEta({...run,job_kind:'fetch'},[{event:'file_downloaded',timestamp:200}],300000).state).toBe('estimating');
  expect(estimateRunEta({...run,status:'completed'},[],300000).state).toBe('unavailable');
 });
 it('includes remaining folds, final refit and holdout, and counts down between events',()=>{
  const a=estimateRunEta(run,[...start,...epochs],300000),b=estimateRunEta(run,[...start,...epochs],330000);
  expect(a.state).toBe('estimated');expect(a.remainingSeconds).toBeGreaterThan(28*100);expect(a.budgetRisk).toBe(false);expect(a.upperSeconds).toBeUndefined();
  expect(b.remainingSeconds).toBe(a.remainingSeconds!-30);expect(b.finishAt).toBe(a.finishAt);
  expect(estimateRunEta(run,[...start,...epochs],10000000).state).toBe('overdue');
 });
 it('revises the rate with new epochs and warns instead of clamping to the job deadline',()=>{
  const events=[...start,...epochs,{event:'epoch',phase:'screening-fold-1',epoch:3,timestamp:500}];
  const eta=estimateRunEta({...run,config:{...run.config,maxRunSeconds:600}},events,500000);
  expect(eta.remainingSeconds).toBeGreaterThan(3000);expect(eta.budgetRisk).toBe(true);
 });
 it('gives a range for undecided historical expansion and recalibrates after expansion',()=>{
  const legacy={...run,config:{...run.config,expandSample:undefined}};
  expect(estimateRunEta(legacy,[...start,...epochs],300000).upperSeconds).toBeGreaterThan(6000);
  const expanded=[...start,...epochs,{event:'sampling_decision',expand:true,timestamp:400}];
  expect(estimateRunEta(legacy,expanded,500000).state).toBe('estimating');
  const eta=estimateRunEta(legacy,[...expanded,{event:'epoch',phase:'expanded-fold-1',epoch:1,timestamp:600},{event:'epoch',phase:'expanded-fold-1',epoch:2,timestamp:800}],800000);
  expect(eta.state).toBe('estimated');expect(eta.upperSeconds).toBeUndefined();
 });
 it('estimates final training separately and switches to finishing after evaluation',()=>{
  const events=[...start,...epochs,{event:'model_selected',timestamp:500},{event:'epoch',phase:'refit-all-training',epoch:1,timestamp:625}];
  const eta=estimateRunEta(run,events,625000);expect(eta.remainingSeconds).toBeLessThan(300);expect(eta.remainingSeconds).toBeGreaterThan(250);
  expect(estimateRunEta(run,[...events,{event:'holdout_metrics',timestamp:900}],900000).state).toBe('finishing');
  expect(estimateRunEta({...run,job_kind:'fetch'},[{event:'fetch_completed',timestamp:900}],900000).state).toBe('finishing');
 });
 it('supports one-epoch runs through completed fold timings',()=>{
  const eta=estimateRunEta({...run,config:{...run.config,epochs:1}},[...start,{event:'fold_metrics',stage:'screening',timestamp:200},{event:'fold_metrics',stage:'screening',timestamp:315}],315000);
  expect(eta.state).toBe('estimated');expect(eta.remainingSeconds).toBeGreaterThan(900);
 });
 it('estimates cached feature work including holdout without multiplying extraction by CV folds',()=>{
  const events=[...start,{event:'features_extracted',images:16,timestamp:101},{event:'features_extracted',images:32,timestamp:102}];
  const eta=estimateRunEta({...run,config:{...run.config,trainingProtocol:'feature-screen-v1'}},events,102000);
  expect(eta.remainingSeconds).toBe(93);expect(eta.upperSeconds).toBeUndefined();
  expect(estimateRunEta(run,[...start,{...epochs[0],timestamp:NaN},{...epochs[1],timestamp:999999}],300000).state).toBe('estimating');
 });
 it('renders approximate durations and honest unknown/overdue states',()=>{
  expect(etaLabel({state:'estimated',remainingSeconds:80,basis:''})).toBe('~2 min');
  expect(etaLabel({state:'estimated',remainingSeconds:80,upperSeconds:200,basis:''})).toBe('~2 min–4 min');
  expect(etaLabel({state:'overdue',basis:''})).toBe('Re-estimating');expect(etaLabel({state:'waiting',basis:''})).toBe('—');
 });
});

it('uses the earned extended deadline for ETA budget warnings',()=>{
 const events=[{event:'epoch',timestamp:200,phase:'screening-fold-1',epoch:1},{event:'epoch',timestamp:210,phase:'screening-fold-1',epoch:2},{event:'time_budget_extended',timestamp:215,deadline:1000}];
 const r={...run,config:{...run.config,maxRunSeconds:250}};
 expect(estimateRunEta(r,events.slice(0,2),220000).budgetRisk).toBe(true);
 expect(estimateRunEta(r,events,220000).budgetRisk).toBe(false);
});
