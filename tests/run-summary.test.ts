import {describe,it,expect} from 'vitest';
import {summarizeResult,percentage} from '../src/client/run-summary';
describe('experiment results summary',()=>{
 it('summarizes holdout macro metrics and CV score for the selected learning rate, not another trial',()=>{
  expect(summarizeResult({selectedLearningRate:.0001,trials:[{learningRate:.001,meanAccuracy:.5},{learningRate:.0001,meanAccuracy:.95}],holdoutMetrics:{accuracy:.9,macro:{precision:.8,recall:.7,f1:.75},weighted:{precision:.99},perClass:[{support:4},{support:6}]}})).toEqual({accuracy:'90.0%',precision:'80.0%',recall:'70.0%',f1:'75.0%',method:'ResNet-152 fine-tuning',parameterLabel:'Selected learning rate',parameter:'0.0001',learningRate:'0.0001',meanCV:'95.0%',support:10});
 });
 it('preserves genuine zeros and labels unavailable values instead of inventing scores',()=>{expect(percentage(0)).toBe('0.0%');expect(percentage(undefined)).toBe('Not available');expect(percentage(NaN)).toBe('Not available');expect(summarizeResult(null).meanCV).toBe('Not available');});
});

it('uses the selected feature-screen regularization trial and labels the new method',()=>{
 expect(summarizeResult({protocol:'feature-screen-v1',selectedRegularizationAlpha:10,trials:[{regularizationAlpha:1,meanAccuracy:.2},{regularizationAlpha:10,meanAccuracy:.9}]})).toMatchObject({method:'Frozen ResNet-18 + ridge',parameter:'10',parameterLabel:'Regularization',meanCV:'90.0%'});
});
