import json, multiprocessing, os, sys, tempfile, unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import engine
from PIL import Image


def tiny_model(categories):
    import torch
    return torch.nn.Sequential(torch.nn.AdaptiveAvgPool2d(1),torch.nn.Flatten(),torch.nn.Linear(3,categories))


def broken_model(categories):
    raise ValueError('simulated fold model failure')


class ParallelFoldTests(unittest.TestCase):
    def test_capacity_gate_and_bounds(self):
        gib=1024**3
        self.assertEqual(engine.fold_execution('99',4,12*gib),(2,2))
        self.assertEqual(engine.fold_execution('invalid',4,12*gib),(1,4))
        self.assertEqual(engine.fold_execution('2',4,9*gib-1),(1,4))
        self.assertEqual(engine.fold_execution('2',2,12*gib),(1,2))
        self.assertEqual(engine.fold_execution('1',4,12*gib),(1,4))
        fs={'/sys/fs/cgroup/cpu.max':'100000 100000','/sys/fs/cgroup/memory.max':str(12*gib),'/sys/fs/cgroup/memory.current':str(4*gib),'/proc/meminfo':'MemAvailable: 10000000 kB\n'}
        self.assertEqual(engine._cpu_capacity(lambda p:fs.get(p,'')),1)
        self.assertEqual(engine._memory_headroom(lambda p:fs.get(p,'')),8*gib)

    def _fixture(self,root):
        for category,tone in (('cats',25),('dogs',150)):
            dest=root/category;dest.mkdir(parents=True)
            for i in range(10):Image.new('RGB',(16,16),(tone+i,i,0)).save(dest/f'{i}.png')

    def test_real_spawn_with_same_results_and_holdout_as_serial(self):
        config={'epochs':1,'learningRates':[.001,.01],'seed':42,'maxRunSeconds':120}
        with tempfile.TemporaryDirectory() as d:
            root=Path(d); self._fixture(root/'images')
            captures=[]
            for mode in ((1,4),(2,2)):
                events=[];out=root/str(mode[0])
                with patch.object(engine,'fold_execution',return_value=mode):
                    result=engine.run_experiment(root/'images',out,config,events.append,tiny_model)
                captures.append((result,json.loads((out/'manifest.json').read_text())))
                self.assertTrue((out/'model.pt').exists())
                self.assertEqual(len([e for e in events if e['event']=='holdout_metrics']),1)
                self.assertEqual(len([e for e in events if e['event']=='fold_metrics']),10)
                self.assertEqual(len([e for e in events if e['event']=='fold_started']),10)
                concurrency=0;peak=0
                for e in events:
                    if e['event']=='fold_started':concurrency+=1;peak=max(peak,concurrency)
                    if e['event']=='fold_metrics':
                        concurrency-=1;self.assertGreaterEqual(e['durationSeconds'],0)
                    if e['event'] in ('trial_completed','holdout_metrics'):self.assertEqual(concurrency,0)
                self.assertEqual(peak,mode[0])
            (serial,sp),(parallel,pp)=captures
            self.assertEqual(sp,pp)
            self.assertEqual(serial['trials'],parallel['trials'])
            self.assertEqual(serial['selectedLearningRate'],parallel['selectedLearningRate'])
            self.assertEqual(serial['holdoutMetrics'],parallel['holdoutMetrics'])
            self.assertFalse({r['sha256'] for r in pp['train']}&{r['sha256'] for r in pp['holdout']})

    def test_failed_fold_leaves_no_partial_result_or_children(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);self._fixture(root/'images');out=root/'out'
            existing={p.pid for p in multiprocessing.active_children()}
            config={'epochs':1,'learningRates':[.001],'seed':42,'maxRunSeconds':120}
            with patch.object(engine,'fold_execution',return_value=(2,2)):
                with self.assertRaisesRegex(RuntimeError,'simulated fold model failure'):
                    engine.run_experiment(root/'images',out,config,model_factory=broken_model)
            self.assertFalse((out/'model.pt').exists());self.assertFalse((out/'results.json').exists())
            self.assertEqual({p.pid for p in multiprocessing.active_children()},existing)


if __name__=='__main__':unittest.main()
