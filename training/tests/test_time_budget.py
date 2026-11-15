import sys, unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from time_budget import AnalysisBudget, evidence

CONFIG={'timeExtensionPolicy':'promising-v1','expandSample':False,'trainingProtocol':'resnet152-v1','samplingMode':'adaptive','learningRates':[.001,.0001],'maxRunSeconds':60}
def folds(n=6, score=.75):
    return [{'event':'fold_metrics','stage':'screening','learningRate':rate,'fold':fold,'metrics':{'accuracy':score}} for rate in [.001,.0001] for fold in range(1,6)][:n]

class TimeBudgetTests(unittest.TestCase):
    def test_strict_majority_and_complete_trial_required(self):
        self.assertIsNone(evidence(folds(5),CONFIG,.8))
        self.assertIsNotNone(evidence(folds(),CONFIG,.8))
        partial=[e for e in folds(10) if e['fold']<5]
        self.assertIsNone(evidence(partial,CONFIG,.8))
        self.assertIsNone(evidence(folds(score=.749),CONFIG,.8))
        self.assertIsNone(evidence(folds(),CONFIG,.9))
    def test_duplicates_bad_metrics_and_holdout_cannot_earn_extension(self):
        self.assertIsNone(evidence(folds(5)*4,CONFIG,.8))
        for score in [float('nan'),float('inf'),True,-1,1.1]:
            self.assertIsNone(evidence(folds(score=score),CONFIG,.8))
        self.assertIsNone(evidence([{'event':'holdout_metrics','metrics':{'accuracy':1}}]*10,CONFIG,.8))
        self.assertIsNone(evidence(folds(),{**CONFIG,'expandSample':True},.8))
        self.assertIsNone(evidence(folds(),{**CONFIG,'timeExtensionPolicy':None},.8))
    def test_one_extension_hard_ceiling_and_no_late_revival(self):
        now=[0];b=AnalysisBudget(CONFIG,.8,50,clock=lambda:now[0],wall=lambda:1000)
        events=[b.observe(e) for e in folds()]
        grant=next(e for e in events if e)
        self.assertEqual(grant['deadline'],1110);self.assertEqual(grant['addedSeconds'],60)
        now[0]=51;b.check()
        for e in folds():self.assertIsNone(b.observe(e))
        self.assertEqual(b.deadline,110)
        now[0]=110
        with self.assertRaisesRegex(TimeoutError,'extension'):b.check()
        b=AnalysisBudget(CONFIG,.8,10,clock=lambda:now[0]);now[0]=120
        self.assertTrue(all(b.observe(e) is None for e in folds()))
    def test_feature_protocol_denominator_and_reserve(self):
        from feature_screen import Budget
        c={**CONFIG,'trainingProtocol':'feature-screen-v1'};now=[0]
        runtime=AnalysisBudget(c,.8,60,clock=lambda:now[0]);screen=Budget(60,lambda:now[0],runtime)
        es=[{'event':'fold_metrics','stage':'screening','regularizationAlpha':a,'fold':f,'metrics':{'accuracy':.9}} for a in [1.,10.,100.] for f in range(1,6)]
        for e in es[:7]:self.assertIsNone(runtime.observe(e))
        self.assertIsNotNone(runtime.observe(es[7]))
        now[0]=50;screen.check();self.assertEqual(screen.reserve,18)
        now[0]=103
        with self.assertRaises(TimeoutError):screen.check()
        screen.check(True);now[0]=120
        with self.assertRaises(TimeoutError):screen.check(True)
