import io,json,os,sys,tempfile,unittest,zipfile
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from engine import safe_extract,inspect_dataset,partition,validate_config,metrics,run_experiment
from PIL import Image

class EngineTests(unittest.TestCase):
    def dataset(self,root,n=10):
        for c,color in [('cats',20),('dogs',130)]:
            for i in range(n+2):
                path=root/'wrapper'/('train' if i<n else 'test')/c/f'{i}.png';path.parent.mkdir(parents=True,exist_ok=True)
                Image.new('RGB',(16,16),(color+i,i,10)).save(path)
    def test_inspect_balance_split(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);self.dataset(root)
            rows,info=inspect_dataset(root);self.assertEqual(info['originalCounts'],{'cats':10,'dogs':10});self.assertTrue(info['warnings']);self.assertEqual(info['sourcePartition']['excludedTestImages'],4)
            train,hold,report=partition(rows,42);self.assertEqual((len(train),len(hold)),(18,2))
            self.assertFalse({r['sha256'] for r in train}&{r['sha256'] for r in hold})
            self.assertEqual(partition(rows,42),(train,hold,report))
    def test_duplicate_labels_fail(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);self.dataset(root)
            (root/'wrapper/train/dogs/0.png').write_bytes((root/'wrapper/train/cats/0.png').read_bytes())
            with self.assertRaisesRegex(ValueError,'conflicting'):inspect_dataset(root)
    def test_unique_minimum(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);self.dataset(root,9)
            with self.assertRaisesRegex(ValueError,'at least 10'):inspect_dataset(root)
    def test_zip_traversal(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);archive=root/'a.zip'
            with zipfile.ZipFile(archive,'w') as z:z.writestr('../escape.txt','bad')
            with self.assertRaisesRegex(ValueError,'Unsafe'):safe_extract(archive,root/'out')
            self.assertFalse((root/'escape.txt').exists())
    def test_zip_symlink(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);info=zipfile.ZipInfo('link');info.external_attr=0o120777<<16
            with zipfile.ZipFile(root/'a.zip','w') as z:z.writestr(info,'/etc/passwd')
            with self.assertRaisesRegex(ValueError,'symlinks'):safe_extract(root/'a.zip',root/'out')
    def test_config(self):
        for config in [{'learningRates':[float('nan')]},{'epochs':0},{'epochs':True},{'seed':-1}]:
            with self.assertRaises(ValueError):validate_config(config)
    def test_metrics(self):
        result=metrics([0,0,1,1],[0,1,1,1],['a','b']);self.assertEqual(result['accuracy'],.75);self.assertEqual(result['confusionMatrix'],[[1,1],[0,2]])
    def test_full_protocol_tiny_model(self):
        import torch
        class Tiny(torch.nn.Module):
            def __init__(self,n):super().__init__();self.net=torch.nn.Sequential(torch.nn.AdaptiveAvgPool2d(1),torch.nn.Flatten(),torch.nn.Linear(3,n))
            def forward(self,x):return self.net(x)
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);self.dataset(root/'data');events=[]
            (root/'data/_feasibility_source.json').write_text(json.dumps({'originalSplits':['original-fold-1'],'categoryDirectoryMapping':{'cats':'felines','dogs':'canines'}}))
            result=run_experiment(root/'data',root/'out',{'epochs':1,'learningRates':[.001,.01],'seed':42},events.append,Tiny)
            self.assertEqual(len(result['trials']),2);self.assertTrue(all(len(t['folds'])==5 for t in result['trials']))
            self.assertEqual(len([e for e in events if e['event']=='holdout_metrics']),1)
            self.assertTrue((root/'out/model.pt').exists());self.assertTrue((root/'out/manifest.json').exists())
            self.assertEqual(result['balance']['holdoutCount'],2)
            self.assertEqual(result['categories'],['canines','felines'])
            self.assertTrue(any('Source test' in e.get('message','') for e in events))
    def test_resnet152_forward_backward(self):
        import torch
        from torchvision.models import resnet152
        torch.set_num_threads(2);model=resnet152(weights=None);model.fc=torch.nn.Linear(model.fc.in_features,2);model.eval()
        output=model(torch.randn(1,3,32,32));loss=torch.nn.functional.cross_entropy(output,torch.tensor([1]));loss.backward()
        self.assertTrue(torch.isfinite(loss));self.assertIsNotNone(model.fc.weight.grad)

if __name__=='__main__':unittest.main()

class AdaptiveTests(unittest.TestCase):
    def test_balanced_nested_sample_and_bounds(self):
        from engine import balanced_sample,should_expand
        rows=[{'category':c,'sha256':str(i)} for c in ['a','b'] for i in range(1200)]
        small=balanced_sample(rows,1000,42);large=balanced_sample(rows,2000,42)
        self.assertEqual([sum(r['category']==c for r in small) for c in ['a','b']],[500,500])
        self.assertTrue({(r['category'],r['sha256']) for r in small}<={(r['category'],r['sha256']) for r in large})
        self.assertFalse(should_expand([{'meanAccuracy':.5,'stdAccuracy':.01}],.8))
        self.assertTrue(should_expand([{'meanAccuracy':.77,'stdAccuracy':.01}],.8))
        self.assertTrue(should_expand([{'meanAccuracy':.6,'stdAccuracy':.15}],.8))
        self.assertTrue(should_expand([{'meanAccuracy':.9,'stdAccuracy':.01}],.8))
        self.assertFalse(should_expand([{'meanAccuracy':.8,'stdAccuracy':.01}],.95))
        for config in [{'samplingMode':'bad'},{'maxAnalysisImages':999},{'maxAnalysisImages':True}]:
            with self.assertRaises(ValueError):validate_config(config)
        self.assertNotIn('samplingMode',validate_config({}))
    def test_adaptive_stages_keep_holdout_untouched_and_reproducible(self):
        import torch
        from unittest.mock import patch
        class Tiny(torch.nn.Module):
            def __init__(self,n):super().__init__();self.net=torch.nn.Sequential(torch.nn.AdaptiveAvgPool2d(1),torch.nn.Flatten(),torch.nn.Linear(3,n))
            def forward(self,x):return self.net(x)
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);data=root/'data';data.mkdir();Image.new('RGB',(4,4)).save(data/'x.png')
            rows=[{'path':str(data/'x.png'),'relativePath':f'{c}/{i}.png','sha256':f'{c}-{i}','category':c} for c in ['a','b'] for i in range(600)]
            for expand,policy in [(False,{}),(True,{}),(False,{'expandSample':False})]:
                events=[];out=root/(str(expand)+str(bool(policy)))
                with patch('engine.inspect_dataset',return_value=(rows,{'warnings':[]})),patch('engine.should_expand',return_value=expand,side_effect=AssertionError('Expansion must not be considered') if policy else None),patch('torchvision.transforms.Compose',return_value=lambda image:torch.zeros(3,4,4)):
                    result=run_experiment(data,out,{'epochs':1,'learningRates':[.001],'samplingMode':'adaptive','maxAnalysisImages':2000,**policy},events.append,Tiny)
                manifest=json.loads((out/'manifest.json').read_text())
                self.assertEqual(len(manifest['holdout']),120)
                self.assertFalse({r['sha256'] for r in manifest['train']}&{r['sha256'] for r in manifest['holdout']})
                self.assertEqual(len(manifest['train']),1080 if expand else 1000)
                self.assertEqual(result['sampling']['expanded'],expand)
                self.assertEqual(result['selectedLearningRate'],.001)
                if policy:self.assertFalse(any(e['event']=='sampling_decision' for e in events))
                self.assertEqual(len([e for e in events if e['event']=='fold_metrics']),10 if expand else 5)
                self.assertEqual(len([e for e in events if e['event']=='holdout_metrics']),1)
                if not expand:holdout=manifest['holdout']
                else:self.assertEqual(holdout,manifest['holdout'])
