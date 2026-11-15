"""One bounded continuation earned by completed validation, never by holdout results."""
import math
import time

POLICY = 'promising-v1'

def evidence(events, config, threshold):
    if config.get('timeExtensionPolicy') != POLICY or config.get('expandSample') is not False:
        return None
    feature = config.get('trainingProtocol') == 'feature-screen-v1'
    values = [1., 10., 100.] if feature else list(set(config.get('learningRates', [.001, .0001])))
    key = 'regularizationAlpha' if feature else 'learningRate'
    expected = len(values) * 5
    stage = 'screening' if feature or config.get('samplingMode') == 'adaptive' else 'full'
    folds = {}
    for event in events:
        if event.get('event') != 'fold_metrics' or event.get('stage') != stage:
            continue
        value, fold, score = event.get(key), event.get('fold'), event.get('metrics', {}).get('accuracy')
        if value not in values or type(fold) is not int or not 1 <= fold <= 5:
            continue
        if type(score) not in (int, float) or not math.isfinite(score) or not 0 <= score <= 1:
            continue
        folds.setdefault((value, fold), score)  # Replays cannot inflate progress.
    means = [sum(folds[v, f] for f in range(1, 6)) / 5 for v in values if all((v, f) in folds for f in range(1, 6))]
    cutoff = max(0., threshold - .05)
    if len(folds) <= expected / 2 or not means or max(means) + 1e-12 < cutoff:
        return None
    return {'completedFolds': len(folds), 'totalFolds': expected, 'bestCVAccuracy': max(means), 'promisingThreshold': cutoff}

class AnalysisBudget:
    def __init__(self, config, threshold, seconds=None, clock=time.monotonic, wall=time.time):
        self.config, self.threshold, self.clock = config, threshold, clock
        self.seconds = seconds if seconds is not None else config.get('maxRunSeconds', 14400)
        self.deadline = clock() + self.seconds
        self.wall_deadline = wall() + self.seconds
        self.extension_seconds = 0
        self.events = []

    def observe(self, event):
        if event.get('event') != 'fold_metrics' or self.extension_seconds:
            return None
        self.events.append(event)
        proof = evidence(self.events, self.config, self.threshold)
        # An already expired run cannot revive itself with a late metric.
        if not proof or self.clock() >= self.deadline:
            return None
        self.extension_seconds = min(14400, self.config.get('maxRunSeconds', 14400))
        self.deadline += self.extension_seconds
        self.wall_deadline += self.extension_seconds
        return {'event': 'time_budget_extended', 'policy': POLICY, 'addedSeconds': self.extension_seconds,
                'deadline': self.wall_deadline, **proof}

    def check(self):
        if self.clock() >= self.deadline:
            raise TimeoutError('Analysis time limit reached' + (' after promising-run extension' if self.extension_seconds else ''))
