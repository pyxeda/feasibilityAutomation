import json,sys,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from PIL import Image
from engine import inspect_dataset,partition,validate_config,run_experiment
from feature_screen import run_screen,Budget
import torch
class Features(torch.nn.Module):
    def __init__(self):super().__init__();self.fc=torch.nn.Identity()
    def forward(self,x):return x.mean(dim=(2,3))
class ScreenTests(unittest.TestCase):
    def data(self,root):
        for c,base in [('a',10),('b',150)]:
            (root/c).mkdir(parents=True)
            for i in range(30):Image.new('RGB',(16,16),(base+i,i,10)).save(root/c/f'{i}.png')
        rows,info=inspect_dataset(root);train,hold,balance=partition(rows,42)
        return info,train,hold,balance
    def test_reproducible_screen_and_saved_classifier_holdout_once(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);info,train,hold,balance=self.data(root/'data');results=[]
            for i in range(2):
                out=root/str(i);out.mkdir();events=[]
                result=run_screen(out,{'seed':42,'maxRunSeconds':60},info,train,train,hold,dict(balance),{'mode':'adaptive','expanded':False},['a','b'],lambda event,**kw:events.append({'event':event,**kw}),.8,feature_factory=Features)
                self.assertEqual(result['holdoutMetrics']['accuracy'],1)
                self.assertEqual(len(result['trials']),3);self.assertTrue(all(len(t['folds'])==5 for t in result['trials']))
                self.assertEqual(sum(e['event']=='holdout_metrics' for e in events),1)
                selected=next(i for i,e in enumerate(events) if e['event']=='model_selected')
                self.assertTrue(all(i>selected for i,e in enumerate(events) if e.get('phase')=='holdout'))
                manifest=json.loads((out/'manifest.json').read_text());self.assertFalse({r['sha256'] for r in manifest['train']}&{r['sha256'] for r in manifest['holdout']})
                checkpoint=torch.load(out/'model.pt',weights_only=True);self.assertEqual(checkpoint['protocol'],'feature-screen-v1');results.append(result['holdoutMetrics'])
            self.assertEqual(*results)
    def test_mentor_variants_execute_on_same_folds_and_instrument_latency(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);info,train,hold,balance=self.data(root/'data');out=root/'out';out.mkdir();events=[]
            cfg={'seed':42,'maxRunSeconds':70,'expandSample':False,'trainingProtocol':'feature-screen-v1','mentorExperiments':['compact-image','grayscale-image','low-resolution-image']}
            self.assertEqual(validate_config(cfg)['mentorExperiments'],cfg['mentorExperiments'])
            result=run_screen(out,cfg,info,train,train,hold,balance,{},['a','b'],lambda event,**kw:events.append(event),.8,feature_factory=Features)
            experiment=result['mentorExperiment']
            self.assertEqual(experiment['holdoutImages'],len(hold))
            self.assertEqual(experiment['trainingImages'],len(train))
            self.assertEqual(experiment['baseline']['accuracy'],1)
            self.assertEqual([v['id'] for v in experiment['variants']],cfg['mentorExperiments'])
            self.assertEqual(events.count('mentor_variant_measured'),3)
            for v in experiment['variants']:
                self.assertEqual(v['accuracy'],1)
                self.assertEqual(v['deltaAccuracyCI95'],[0,0])
                self.assertGreater(v['timing']['medianMs'],0)
                self.assertTrue(all(len(t['foldAccuracies'])==5 for t in v['crossValidation']))
            self.assertEqual(set(torch.load(out/'model.pt',weights_only=True)['mentorVariants']),set(cfg['mentorExperiments']))
            with self.assertRaises(ValueError):validate_config({**cfg,'mentorExperiments':['shell']})

    def test_composed_mentor_requests_return_real_measurements_and_scope(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);info,train,hold,balance=self.data(root/'data');out=root/'out';out.mkdir()
            cfg=validate_config({'seed':42,'maxRunSeconds':85,'trainingProtocol':'feature-screen-v1','expandSample':False,
                'mentorExperiments':['compact-image','confidence-cascade','distilled-compact','compute-frontier']})
            result=run_screen(out,cfg,info,train,train,hold,balance,{},['a','b'],lambda *a,**k:None,.8,feature_factory=Features)
            exp=result['mentorExperiment']
            self.assertTrue(exp['allVariantsMeasured'])
            values={v['id']:v for v in exp['variants']}
            self.assertEqual(set(values),set(cfg['mentorExperiments']))
            self.assertEqual(values['confidence-cascade']['experimentDetail']['total'],len(hold))
            self.assertLessEqual(values['confidence-cascade']['experimentDetail']['routed'],len(hold))
            self.assertIn('hardLabelControlAccuracy',values['distilled-compact']['experimentDetail'])
            self.assertTrue(values['compute-frontier']['experimentDetail']['frontier'])
            self.assertNotIn('accuracy',values['compute-frontier'])

    def test_learned_mentor_models_use_identical_splits_and_explicit_missing_results(self):
        from torchvision.transforms import ToTensor
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);info,train,hold,balance=self.data(root/'data');out=root/'out';out.mkdir();events=[]
            cfg=validate_config({'seed':42,'maxRunSeconds':70,'expandSample':False,'trainingProtocol':'feature-screen-v1',
                'mentorExperiments':['mobilenet-v3-small','efficientnet-b0','mobilenet-v2']})
            def backbone(name):
                if name=='efficientnet-b0':raise FileNotFoundError()
                return Features(),ToTensor(),'fixture-weights'
            with patch('feature_screen.mentor_image_backbone',side_effect=backbone):
                result=run_screen(out,cfg,info,train,train,hold,balance,{},['a','b'],lambda event,**kw:events.append(event),.8,feature_factory=Features)
            experiment=result['mentorExperiment']
            self.assertEqual([v['id'] for v in experiment['variants']],['mobilenet-v3-small','mobilenet-v2'])
            self.assertEqual(experiment['unmeasuredVariants'],[{'id':'efficientnet-b0','reason':'model_or_input_unavailable'}])
            self.assertFalse(experiment['allVariantsMeasured'])
            self.assertEqual(events.count('mentor_variant_measured'),2)
            self.assertEqual(events.count('mentor_variant_unmeasured'),1)
            for v in experiment['variants']:
                self.assertEqual(v['pretrainedWeights'],'fixture-weights')
                self.assertTrue(all(len(t['foldAccuracies'])==5 for t in v['crossValidation']))
                self.assertEqual(sum(sum(row) for row in v['confusionMatrix']),len(hold))
            self.assertEqual(set(torch.load(out/'model.pt',weights_only=True)['mentorVariants']),{'mobilenet-v3-small','mobilenet-v2'})

    def test_single_pass_selects_best_trial_and_refits_without_expansion(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);info,train,hold,balance=self.data(root/'data');out=root/'out';out.mkdir();events=[]
            screened=train[:10]+train[27:37]
            with patch('engine.should_expand',side_effect=AssertionError('No expansion decision')):
                result=run_screen(out,{'seed':42,'maxRunSeconds':100,'expandSample':False},info,screened,train,hold,balance,{'mode':'adaptive','expanded':False},['a','b'],lambda event,**kw:events.append({'event':event,**kw}),.8,feature_factory=Features)
            self.assertEqual(sum(e['event']=='fold_metrics' for e in events),15)
            self.assertFalse(any(e.get('stage')=='expanded' or e['event']=='sampling_decision' for e in events))
            best=max(result['trials'],key=lambda t:(t['meanAccuracy'],-t['regularizationAlpha']))
            self.assertEqual(result['selectedRegularizationAlpha'],best['regularizationAlpha'])
            checkpoint=torch.load(out/'model.pt',weights_only=True)
            self.assertEqual(checkpoint['regularizationAlpha'],best['regularizationAlpha'])
            self.assertEqual(result['sampling']['finalTrainImages'],20)
            self.assertEqual(sum(e['event']=='holdout_metrics' for e in events),1)
            manifest=json.loads((out/'manifest.json').read_text())
            self.assertFalse({r['sha256'] for r in manifest['train']}&{r['sha256'] for r in manifest['holdout']})
    def test_time_reserve_keeps_completed_trial_and_prevents_expansion(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);info,train,hold,balance=self.data(root/'data');out=root/'out';out.mkdir();now=[0];events=[]
            def emit(event,**kw):
                events.append({'event':event,**kw})
                if event=='fold_metrics' and kw['fold']==5:now[0]=71
            result=run_screen(out,{'seed':42,'maxRunSeconds':100},info,train[:10]+train[27:37],train,hold,balance,{'mode':'adaptive','expanded':False},['a','b'],emit,.8,feature_factory=Features,clock=lambda:now[0])
            self.assertEqual(len(result['trials']),1);self.assertFalse(result['sampling']['expanded']);self.assertEqual(result['holdoutMetrics']['accuracy'],1)
            self.assertEqual(result['budget']['finalReserveSeconds'],30)
    def test_incomplete_validation_never_produces_success(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);info,train,hold,balance=self.data(root/'data');out=root/'out';out.mkdir();now=[0]
            def emit(event,**kw):
                if event=='fold_metrics':now[0]=71
            with self.assertRaisesRegex(TimeoutError,'five-fold'):
                run_screen(out,{'seed':42,'maxRunSeconds':100},info,train,train,hold,balance,{},['a','b'],emit,.8,feature_factory=Features,clock=lambda:now[0])
            self.assertFalse((out/'results.json').exists())
    def test_engine_protocol_and_legacy_default(self):
        self.assertNotIn('trainingProtocol',validate_config({}))
        for config in [{'trainingProtocol':'other'},{'maxRunSeconds':False},{'maxRunSeconds':59},{'expandSample':'false'}]:
            with self.assertRaises(ValueError):validate_config(config)
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);self.data(root/'data')
            with patch('torchvision.models.resnet18',return_value=Features()):
                result=run_experiment(root/'data',root/'out',{'trainingProtocol':'feature-screen-v1','samplingMode':'adaptive','maxAnalysisImages':2000,'maxRunSeconds':60,'timeExtensionPolicy':'promising-v1','expandSample':False})
            self.assertEqual(result['protocol'],'feature-screen-v1')
            logged=[json.loads(line) for line in (root/'out/events.jsonl').read_text().splitlines()]
            extensions=[e for e in logged if e['event']=='time_budget_extended']
            self.assertEqual(len(extensions),1);self.assertEqual(extensions[0]['completedFolds'],8)
            self.assertEqual(extensions[0]['addedSeconds'],60)
    def test_final_deadline_remains_hard(self):
        now=[0];b=Budget(60,lambda:now[0]);now[0]=43
        with self.assertRaises(TimeoutError):b.check()
        b.check(True);now[0]=60
        with self.assertRaises(TimeoutError):b.check(True)
    def test_inspection_time_is_charged_to_analysis_budget(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);self.data(root/'data')
            with patch('engine.time.monotonic',side_effect=[0,0,50]),patch('feature_screen.run_screen') as screen:
                with self.assertRaisesRegex(TimeoutError,'inspection exhausted'):
                    run_experiment(root/'data',root/'out',{'trainingProtocol':'feature-screen-v1','maxRunSeconds':60})
                screen.assert_not_called()
