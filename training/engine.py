"""Reproducible image feasibility experiment. Holdout is never used for selection."""
from __future__ import annotations
import hashlib, json, math, multiprocessing as mp, os, random, re, shutil, stat, time, zipfile
from multiprocessing.connection import wait
from collections import Counter, defaultdict
from pathlib import Path

IMAGE_EXTENSIONS = {'.jpg','.jpeg','.png','.webp','.bmp','.tif','.tiff','.gif','.ppm','.pgm'}
SPLIT = re.compile(r'^(train(ing)?|test(ing)?|val(id(ation)?)?|holdout|fold[-_ ]?\d+|split[-_ ]?\d+)$', re.I)
MAX_BYTES = 100 * 1024**2
MAX_EXTRACTED_BYTES = 1024**3
MAX_FILES = 100000


def wrapped_source_split(paths):
    """Recognize paired provider wrapper names; require matching class directories."""
    parts=[Path(path).parts for path in paths]
    while parts and all(len(p)>2 for p in parts) and len({p[0] for p in parts})==1:
        parts=[p[1:] for p in parts]
    roots=defaultdict(list)
    for i,p in enumerate(parts):
        roots[p[0]].append((i,p))
    normalized={re.sub(r'[-_ ]+',' ',n.casefold()).strip():n for n in roots}
    marker=re.compile(r'^(?:(.*?) )?(?:test|testing) (dataset|data|set)$')
    pairs=[]
    for n,test in normalized.items():
        hit=marker.fullmatch(n)
        if n in ('test','testing','holdout'):
            for candidate in ('train','training'):
                if candidate in normalized:pairs.append((normalized[candidate],test))
        if not hit:continue
        prefix=(hit[1]+' ') if hit[1] else ''
        for candidate in (prefix+mode+suffix for mode in ('','train ','training ') for suffix in ('dataset','data','set')):
            if candidate in normalized:pairs.append((normalized[candidate],test))
    if not pairs:
        wrapper=re.compile(r'^(?:.* )?(?:train|training|test|testing|val|validation) (?:dataset|data|set)$')
        if len(roots)>1 and any(wrapper.fullmatch(n) and any(len(p)>2 for _,p in roots[root]) for n,root in normalized.items()):
            raise ValueError('Ambiguous source dataset wrappers; choose one labeled dataset subset or provide an explicit classification label manifest')
        return None
    if len(pairs)!=1 or len(roots)!=2:
        raise ValueError('Ambiguous source dataset partitions; choose the labeled train/test subset without additional folders or provide an explicit classification label manifest')
    training,test=pairs[0]
    def class_set(root):
        entries=roots[root]
        if any(len(p)<3 for _,p in entries):return set()
        return {p[1] for _,p in entries}
    labels=class_set(training)
    if len(labels)<2 or labels!=class_set(test) or any(label.casefold() in {'images','image','masks','labels','annotations','test','train'} for label in labels):
        raise ValueError('Source dataset partitions do not have the same class directories; provide an explicit classification label manifest')
    return {'training':training,'excludedTest':test,'excludedTestImages':len(roots[test]),
            'trainingLabels':{paths[i]:p[1] for i,p in roots[training]}}


def validate_data_limits(limits=None):
    limits=limits or {};result={}
    for key,default,low,high in [('maxFiles',MAX_FILES,20,500000),('maxExtractedBytes',MAX_EXTRACTED_BYTES,1024,4*1024**3)]:
        value=limits.get(key,default)
        if isinstance(value,bool) or not isinstance(value,int) or not low<=value<=high:raise ValueError(f'{key} outside supported bounds')
        result[key]=value
    return result


def safe_extract(source: Path, target: Path, limits=None):
    """Reject traversal, symlinks, zip bombs and duplicate output paths."""
    limits=validate_data_limits(limits)
    total, seen = 0, set()
    with zipfile.ZipFile(source) as archive:
        members = archive.infolist()
        if len(members) > limits['maxFiles']: raise ValueError('Archive has too many files')
        for info in members:
            name = info.filename.replace('\\', '/')
            parts = Path(name).parts
            if not parts or name.startswith('/') or '..' in parts or ':' in name or '\x00' in name:
                raise ValueError('Unsafe archive path')
            if stat.S_ISLNK(info.external_attr >> 16): raise ValueError('Archive symlinks are not allowed')
            if name in seen: raise ValueError('Duplicate archive path')
            seen.add(name)
            total += info.file_size
            if total > limits['maxExtractedBytes'] or info.file_size > 100 * 1024**2: raise ValueError('Archive exceeds extraction limit')
            if info.file_size > 1024**2 and info.file_size > max(1, info.compress_size) * 500:
                raise ValueError('Archive compression ratio exceeds limit')
        target.mkdir(parents=True, exist_ok=True)
        if total>max(0,shutil.disk_usage(target.parent).free-512*1024**2):raise ValueError('Insufficient container disk for extracted dataset')
        archive.extractall(target)


def inspect_dataset(root: Path, limits=None, *, preserve_for_public_normalization=False):
    limits=validate_data_limits(limits)
    from PIL import Image, ImageOps
    Image.MAX_IMAGE_PIXELS = 40_000_000
    root = root.resolve()
    paths = sorted(p for p in root.rglob('*') if p.is_file() and p.suffix.lower() in IMAGE_EXTENSIONS
                   and not any(s.startswith('.') or s == '__MACOSX' for s in p.relative_to(root).parts))
    if len(paths) > limits['maxFiles']: raise ValueError('Dataset has too many images')
    if not paths: raise ValueError('No supported images found')
    if any(p.is_symlink() or not p.resolve().is_relative_to(root) for p in paths): raise ValueError('Dataset symlinks are not allowed')
    names=[p.relative_to(root).as_posix() for p in paths]
    source=wrapped_source_split(names)
    trusted=source.pop('trainingLabels') if source else {}
    if source:paths=[p for p in paths if p.relative_to(root).as_posix() in trusted]
    # Remove only a shared wrapper directory, then split/fold directory names.
    relatives = [list(p.relative_to(root).parts) for p in paths]
    splits = [] if source else sorted({x for rel in relatives for x in rel[:-1] if SPLIT.fullmatch(x)})
    while all(len(x) > 2 for x in relatives) and len({x[0] for x in relatives}) == 1:
        for x in relatives: x.pop(0)
    rows, duplicates, rejected, hashes = [], [], [], {}
    for path, rel in zip(paths, relatives):
        labels = [x for x in rel[:-1] if not SPLIT.fullmatch(x)]
        if not labels: raise ValueError(f'Cannot infer category from {path.relative_to(root)}; use category folders')
        category = trusted.get(path.relative_to(root).as_posix(), labels[0])
        try:
            if path.stat().st_size > 100 * 1024**2: raise ValueError('image exceeds 100 MiB')
            with Image.open(path) as img:
                if getattr(img, 'n_frames', 1) > 1: img.seek(0)
                image = ImageOps.exif_transpose(img).convert('RGB')
                if image.width * image.height > 40_000_000: raise ValueError('image pixel limit')
                digest = hashlib.sha256(str(image.size).encode() + image.tobytes()).hexdigest()
        except Exception as exc:
            rejected.append({'path':str(path.relative_to(root)), 'reason':str(exc)[:200]}); continue
        if digest in hashes and not preserve_for_public_normalization:
            previous = hashes[digest]
            if previous['category'] != category: raise ValueError('Identical decoded image occurs under conflicting category labels')
            duplicates.append(str(path.relative_to(root))); continue
        row = {'path': str(path), 'relativePath': str(path.relative_to(root)), 'category':category, 'sha256':digest}
        hashes[digest] = row; rows.append(row)
    counts = Counter(r['category'] for r in rows)
    if len(counts) < 2: raise ValueError('At least two image categories are required')
    if min(counts.values()) < 10: raise ValueError(f'Each category needs at least 10 unique decodable images; found {dict(counts)}')
    return rows, {'originalCounts':dict(counts), 'existingSplits':splits, 'duplicateCount':len(duplicates),
                  'rejectedImages': rejected, **({'sourcePartition':source} if source else {}), 'warnings':(['Source test partition excluded; only the internal holdout is scored.'] if source else [])+(['WARNING: Existing splits/folds will be ignored: '+', '.join(splits)] if splits else [])}


def partition(rows, seed):
    rng = random.Random(seed)
    groups = {c:[r for r in rows if r['category']==c] for c in sorted({r['category'] for r in rows})}
    minimum = min(map(len, groups.values()))
    smallest = [c for c, items in groups.items() if len(items) == minimum]
    train, holdout = [], []
    for category, items in groups.items():
        rng.shuffle(items); selected=items[:minimum]
        n = max(1, math.ceil(minimum * .1))
        holdout.extend(selected[:n]); train.extend(selected[n:])
    return train, holdout, {'smallestCategories':smallest, 'smallestCategoryCount':minimum,
        'balancedImageCount':minimum*len(groups), 'trainCount':len(train), 'holdoutCount':len(holdout),
        'holdoutFraction':len(holdout)/(len(train)+len(holdout)),
        'rounding':'10% per class rounded up to a whole image; remainder is training', 'downsamplingApplied':True}


def metrics(actual, predicted, categories):
    from sklearn.metrics import accuracy_score, precision_recall_fscore_support, confusion_matrix
    labels=list(range(len(categories)))
    p,r,f,s=precision_recall_fscore_support(actual,predicted,labels=labels,zero_division=0)
    result={'accuracy':float(accuracy_score(actual,predicted)), 'perClass':[
        {'category':c,'precision':float(p[i]),'recall':float(r[i]),'f1':float(f[i]),'support':int(s[i])} for i,c in enumerate(categories)],
        'confusionMatrix':confusion_matrix(actual,predicted,labels=labels).tolist()}
    for average in ('macro','weighted','micro'):
        pp,rr,ff,_=precision_recall_fscore_support(actual,predicted,labels=labels,average=average,zero_division=0)
        result[average]={'precision':float(pp),'recall':float(rr),'f1':float(ff)}
    result.update(precision=result['macro']['precision'],recall=result['macro']['recall'],f1=result['macro']['f1'])
    return result


def validate_config(config):
    rates=config.get('learningRates',[.0001,.001,.01]); epochs=config.get('epochs',3); seed=config.get('seed',42)
    if not isinstance(rates,list) or not 1<=len(rates)<=5 or any(isinstance(r,bool) or not isinstance(r,(int,float)) or not math.isfinite(r) or not 0<r<=1 for r in rates): raise ValueError('Provide 1–5 learning rates in (0, 1]')
    if isinstance(epochs,bool) or not isinstance(epochs,int) or not 1<=epochs<=20: raise ValueError('epochs must be 1–20')
    if isinstance(seed,bool) or not isinstance(seed,int) or not 0<=seed<2**32: raise ValueError('seed must be a nonnegative 32-bit integer')
    result={'learningRates':list(dict.fromkeys(rates)), 'epochs':epochs,'seed':seed}
    # Missing fields retain the historical protocol for old runs and local kits.
    mode=config.get('samplingMode','full');cap=config.get('maxAnalysisImages',2000)
    if mode not in ('adaptive','full'):raise ValueError('Invalid sampling mode')
    if isinstance(cap,bool) or not isinstance(cap,int) or not 1000<=cap<=100000:raise ValueError('maxAnalysisImages must be 1000–100000')
    if 'samplingMode' in config or 'maxAnalysisImages' in config:result.update(samplingMode=mode,maxAnalysisImages=cap)
    protocol=config.get('trainingProtocol','resnet152-v1')
    if protocol not in ('resnet152-v1','feature-screen-v1'):raise ValueError('Invalid training protocol')
    seconds=config.get('maxRunSeconds',14400)
    if isinstance(seconds,bool) or not isinstance(seconds,int) or not 60<=seconds<=14400:raise ValueError('maxRunSeconds must be 60–14400')
    if 'trainingProtocol' in config:result['trainingProtocol']=protocol
    if 'mentorExperiments' in config:
        variants=config['mentorExperiments']
        allowed=('compact-image','grayscale-image','low-resolution-image','mobilenet-v2','mobilenet-v3-small','efficientnet-b0','confidence-cascade','distilled-compact','compute-frontier')
        if protocol!='feature-screen-v1' or not isinstance(variants,list) or not 1<=len(variants)<=7 or any(v not in allowed for v in variants) or len(set(variants))!=len(variants):
            raise ValueError('Invalid mentor image experiment list')
        result['mentorExperiments']=variants

    if 'expandSample' in config:
        if not isinstance(config['expandSample'],bool):raise ValueError('expandSample must be boolean')
        result['expandSample']=config['expandSample']
    if 'timeExtensionPolicy' in config:
        if config['timeExtensionPolicy'] != 'promising-v1':raise ValueError('Invalid time extension policy')
        result['timeExtensionPolicy']=config['timeExtensionPolicy']
    result['maxRunSeconds']=seconds
    return result


def balanced_sample(rows, cap, seed, minimum=10):
    groups={c:sorted([r for r in rows if r['category']==c],key=lambda r:r['sha256']) for c in sorted({r['category'] for r in rows})}
    quota=min(min(map(len,groups.values())),cap//len(groups))
    if quota<minimum:raise ValueError('Analysis image cap cannot retain enough images per category; increase the cap or use full sampling')
    rng=random.Random(seed);selected=[]
    for group in groups.values():
        rng.shuffle(group);selected.extend(group[:quota])
    return selected


def should_expand(trials, threshold):
    # A deliberately conservative heuristic, not a confidence interval. CV only;
    # the holdout is never used for sample-size or model selection.
    best=max(trials,key=lambda t:t['meanAccuracy'])
    return best['meanAccuracy']+max(.05,2*best['stdAccuracy'])>=threshold



# Independent CPU models need private RNG and optimizer state. Keep the two
# processes under one existing container/run, rather than adding billed jobs.
_GIB = 1024**3
_MAX_FOLD_WORKERS = 2
_MIN_TWO_FOLD_HEADROOM = 9 * _GIB

def _resource_text(path):
    try:
        return Path(path).read_text().strip()
    except OSError:
        return ''

def _cpu_capacity(read=_resource_text):
    cpus=os.cpu_count() or 1
    if hasattr(os,'sched_getaffinity'):
        try:cpus=min(cpus,len(os.sched_getaffinity(0)))
        except OSError:pass
    try:
        quota,period=read('/sys/fs/cgroup/cpu.max').split()
        if quota!='max':cpus=min(cpus,max(1,int(quota)//int(period)))
    except (TypeError,ValueError,ZeroDivisionError):
        for prefix in ('/sys/fs/cgroup/cpu/','/sys/fs/cgroup/cpu,cpuacct/'):
            try:
                quota=int(read(prefix+'cpu.cfs_quota_us'));period=int(read(prefix+'cpu.cfs_period_us'))
                if quota>0:cpus=min(cpus,max(1,quota//period))
            except (TypeError,ValueError,ZeroDivisionError):pass
    return max(1,min(4,cpus))

def _memory_headroom(read=_resource_text):
    bounds=[]
    for limit,used in [('/sys/fs/cgroup/memory.max','/sys/fs/cgroup/memory.current'),
                       ('/sys/fs/cgroup/memory/memory.limit_in_bytes','/sys/fs/cgroup/memory/memory.usage_in_bytes')]:
        try:bounds.append(max(0,int(read(limit))-int(read(used))))
        except (TypeError,ValueError):pass
    m=re.search(r'^MemAvailable:\s+(\d+) kB',read('/proc/meminfo'),re.M)
    if m:bounds.append(int(m[1])*1024)
    return min(bounds) if bounds else None

def fold_execution(requested=None,cpu=None,memory=None):
    # Local kits and old images default to serial. Never assume free capacity on
    # a platform whose memory limit we cannot observe.
    if requested is None:requested=os.environ.get('FEASIBILITY_FOLD_WORKERS','1')
    try:requested=max(1,min(_MAX_FOLD_WORKERS,int(requested)))
    except (TypeError,ValueError):requested=1
    cpu=_cpu_capacity() if cpu is None else cpu
    if requested>1 and memory is None:memory=_memory_headroom()
    workers=2 if requested==2 and cpu>=4 and memory is not None and memory>=_MIN_TWO_FOLD_HEADROOM else 1
    return workers,max(1,cpu//workers)

def _cpu_model(config,categories,model_factory=None):
    import torch
    from torch.utils.data import Dataset,DataLoader
    from torchvision import models,transforms
    from PIL import Image,ImageOps
    seed=config['seed'];lookup={c:i for i,c in enumerate(categories)}
    transform=transforms.Compose([transforms.Resize(256),transforms.CenterCrop(224),transforms.ToTensor(),transforms.Normalize([.485,.456,.406],[.229,.224,.225])])
    class Images(Dataset):
        def __init__(self,data):self.data=data
        def __len__(self):return len(self.data)
        def __getitem__(self,index):
            row=self.data[index]
            with Image.open(row['path']) as image:x=transform(ImageOps.exif_transpose(image).convert('RGB'))
            return x,lookup[row['category']]
    def factory():
        if model_factory:return model_factory(len(categories))
        model=models.resnet152(weights=models.ResNet152_Weights.IMAGENET1K_V2)
        model.fc=torch.nn.Linear(model.fc.in_features,len(categories))
        return model
    def fit(data,rate,tag,check,emit):
        torch.manual_seed(seed);model=factory().cpu();optimizer=torch.optim.Adam(model.parameters(),lr=rate)
        loader=DataLoader(Images(data),batch_size=min(4,len(data)),shuffle=True,generator=torch.Generator().manual_seed(seed),num_workers=0)
        for epoch in range(config['epochs']):
            model.train();loss_sum=0
            for module in model.modules():
                if isinstance(module,torch.nn.modules.batchnorm._BatchNorm):module.eval()
            for x,y in loader:
                check();optimizer.zero_grad();loss=torch.nn.functional.cross_entropy(model(x),y)
                if not torch.isfinite(loss):raise ValueError('Non-finite training loss')
                loss.backward();optimizer.step();loss_sum+=float(loss.detach())*len(y)
            emit('epoch',phase=tag,learningRate=rate,epoch=epoch+1,loss=loss_sum/len(data))
        return model
    def evaluate(model,data,check):
        model.eval();actual=[];predicted=[]
        with torch.no_grad():
            for x,y in DataLoader(Images(data),batch_size=4,num_workers=0):
                check();predicted.extend(model(x).argmax(1).tolist());actual.extend(y.tolist())
        return metrics(actual,predicted,categories)
    return fit,evaluate

def _fold_worker(pipe,config,categories,threads,deadline,model_factory):
    # Set native libraries' thread caps before importing numpy / sklearn / Torch.
    for name in ('OMP_NUM_THREADS','MKL_NUM_THREADS','OPENBLAS_NUM_THREADS','VECLIB_MAXIMUM_THREADS'):
        os.environ[name]=str(threads)
    fold=None
    try:
        import numpy as np
        import torch
        torch.set_num_threads(threads);torch.set_num_interop_threads(1);torch.use_deterministic_algorithms(True)
        fit,evaluate=_cpu_model(config,categories,model_factory)
        def check():
            if time.monotonic()>=deadline.value:raise TimeoutError('Analysis time limit reached')
        def emit(kind,**data):pipe.send((kind,data))
        while True:
            task=pipe.recv()
            if task is None:break
            fold,train,validation,rate,stage=task
            check()
            random.seed(config['seed']);np.random.seed(config['seed'])
            model=fit(train,rate,f'{stage}-fold-{fold}',check,emit)
            score=evaluate(model,validation,check)
            del model
            pipe.send(('result',(fold,score)))
    except EOFError:
        pass
    except Exception as exc:
        pipe.send(('error',(fold,type(exc).__name__,str(exc)[:500])))
    finally:
        pipe.close()

class _ParallelFolds:
    def __init__(self,workers,threads,config,categories,runtime,emit,model_factory):
        self.context=mp.get_context('spawn')
        self.deadline=self.context.Value('d',runtime.deadline,lock=False)
        self.workers=workers;self.threads=threads;self.config=config;self.categories=categories
        self.runtime=runtime;self.emit=emit;self.factory=model_factory;self.entries={}
    def __enter__(self):
        try:
            for _ in range(self.workers):
                end,child=self.context.Pipe()
                proc=self.context.Process(target=_fold_worker,args=(child,self.config,self.categories,self.threads,self.deadline,self.factory),daemon=True)
                try:proc.start()
                except BaseException:
                    end.close();raise
                finally:child.close()
                self.entries[end]=proc
        except BaseException:
            self.__exit__(None,None,None);raise
        return self
    def __exit__(self,exc_type,exc,tb):
        for pipe,proc in self.entries.items():
            if proc.is_alive():
                if exc_type is not None:proc.terminate()
                else:
                    try:pipe.send(None)
                    except (OSError,EOFError):pass
            pipe.close()
        for proc in self.entries.values():
            proc.join(timeout=2)
            if proc.is_alive():proc.kill();proc.join(timeout=2)
            if not proc.is_alive():proc.close()
    def trial(self,data,folds,rate,stage):
        pending=iter(enumerate(folds,1));active={};results={}
        def assign(pipe):
            task=next(pending,None)
            if task:
                fold,(a,b)=task
                # Nothing outside the training partition is dispatched.
                self.runtime.check()
                self.emit('fold_started',stage=stage,learningRate=rate,fold=fold)
                active[pipe]=(fold,time.monotonic())
                pipe.send((fold,[data[i] for i in a],[data[i] for i in b],rate,stage))
        for pipe in self.entries:assign(pipe)
        while active:
            self.runtime.check()
            ready=wait(list(active),timeout=.25)
            if not ready:
                if any(not self.entries[p].is_alive() for p in active):
                    raise RuntimeError('A fold process stopped unexpectedly; retry with serial folds or check container memory')
                continue
            for pipe in ready:
                try:kind,detail=pipe.recv()
                except (EOFError,OSError) as exc:raise RuntimeError('A fold process stopped unexpectedly; retry with serial folds or check container memory') from exc
                if kind=='error':
                    fold,error,message=detail
                    if error=='TimeoutError':raise TimeoutError(message)
                    raise RuntimeError(f'Fold {fold or "startup"} failed: {message}')
                if kind=='epoch':
                    self.emit(kind,**detail);continue
                fold,score=detail
                expected,started=active.pop(pipe)
                if expected!=fold or fold in results:raise RuntimeError('Invalid fold result')
                results[fold]=score
                self.emit('fold_metrics',stage=stage,learningRate=rate,fold=fold,metrics=score,durationSeconds=time.monotonic()-started)
                self.deadline.value=self.runtime.deadline
                assign(pipe)
        return [results[fold] for fold in range(1,len(folds)+1)]


def run_experiment(root: Path, output: Path, config: dict, event=None, model_factory=None, data_limits=None, quality_threshold=.8, budget_seconds=None):
    analysis_started=time.monotonic()
    import numpy as np
    import torch
    from sklearn.model_selection import StratifiedKFold
    config=validate_config(config); output.mkdir(parents=True,exist_ok=True)
    from time_budget import AnalysisBudget
    runtime=AnalysisBudget(config,quality_threshold,(budget_seconds if budget_seconds is not None else config['maxRunSeconds'])-(time.monotonic()-analysis_started))
    def emit(kind, **data):
        entry={'timestamp':time.time(),'event':kind,**data}
        with (output/'events.jsonl').open('a') as stream: stream.write(json.dumps(entry,allow_nan=False)+'\n')
        if event: event(entry)
        extension=runtime.observe(entry)
        if extension:
            extension['timestamp']=time.time()
            with (output/'events.jsonl').open('a') as stream:stream.write(json.dumps(extension,allow_nan=False)+'\n')
            if event:event(extension)
    seed=config['seed']; random.seed(seed); np.random.seed(seed); torch.manual_seed(seed)
    torch.set_num_threads(_cpu_capacity())
    torch.use_deterministic_algorithms(True)
    rows,inspection=inspect_dataset(root,data_limits)
    source_file=root/'_feasibility_source.json'
    if source_file.is_file() and source_file.stat().st_size<1024**2:
        provenance=json.loads(source_file.read_text())
        if provenance.get('sourcePartition'):
            inspection['sourcePartition']=provenance['sourcePartition']
            inspection['warnings'].append('Source test partition excluded; only the internal holdout is scored.')
        if provenance.get('originalSplits'):
            inspection['warnings'].append('WARNING: Original source splits/folds will be ignored: '+', '.join(provenance['originalSplits']))
        inspection['sourceProvenance']=provenance
        mapping=provenance.get('categoryDirectoryMapping',{})
        if isinstance(mapping,dict) and all(isinstance(v,str) and len(v)<=200 for v in mapping.values()):
            for row in rows:row['category']=mapping.get(row['category'],row['category'])
            inspection['originalCounts']=dict(Counter(r['category'] for r in rows))
    for warning in inspection['warnings']: emit('warning',message=warning)
    available_count=len(rows)
    adaptive=config.get('samplingMode')=='adaptive'
    if adaptive:rows=balanced_sample(rows,config['maxAnalysisImages'],seed)
    train,holdout,balance=partition(rows,seed)
    expanded_train=train
    # Split once before screening. Both stages share an untouched holdout.
    if adaptive and len(train)>1000:train=balanced_sample(train,1000,seed,minimum=5)
    sampling={'mode':config.get('samplingMode','full'),'availableImages':available_count,'snapshotSampleImages':len(rows),'screeningTrainImages':len(train),'expanded':False}
    if adaptive:emit('sampling_started',**sampling)

    emit('dataset_inspected',**inspection); emit('downsampled',message='Dataset balanced by downsampling to smallest category',**balance)
    categories=sorted({r['category'] for r in rows}); lookup={c:i for i,c in enumerate(categories)}
    if config.get('trainingProtocol')=='feature-screen-v1':
        from feature_screen import run_screen
        remaining=(budget_seconds if budget_seconds is not None else config['maxRunSeconds'])-(time.monotonic()-analysis_started)
        if remaining<15:raise TimeoutError('Dataset inspection exhausted the analysis budget')
        return run_screen(output,config,inspection,train,expanded_train,holdout,balance,sampling,categories,emit,quality_threshold,seconds=remaining,analysis_budget=runtime)
    fit,evaluate=_cpu_model(config,categories,model_factory)
    workers,cpu_threads=fold_execution()
    def cross_validate(data,stage):
        from contextlib import nullcontext
        folds=list(StratifiedKFold(5,shuffle=True,random_state=seed).split(data,[lookup[r['category']] for r in data]))
        trials=[]
        emit('fold_parallelism',stage=stage,workers=workers,cpuThreads=cpu_threads)
        manager=_ParallelFolds(workers,cpu_threads,config,categories,runtime,emit,model_factory) if workers>1 else nullcontext()
        with manager as pool:
            for rate in config['learningRates']:
                if pool:
                    scores=pool.trial(data,folds,rate,stage)
                else:
                    scores=[]
                    for fold,(fit_ids,val_ids) in enumerate(folds,1):
                        emit('fold_started',stage=stage,learningRate=rate,fold=fold)
                        started=time.monotonic()
                        model=fit([data[i] for i in fit_ids],rate,f'{stage}-fold-{fold}',runtime.check,emit)
                        score=evaluate(model,[data[i] for i in val_ids],runtime.check);scores.append(score)
                        emit('fold_metrics',stage=stage,learningRate=rate,fold=fold,metrics=score,durationSeconds=time.monotonic()-started)
                        del model
                trial={'learningRate':rate,'folds':scores,'meanAccuracy':float(np.mean([s['accuracy'] for s in scores])), 'stdAccuracy':float(np.std([s['accuracy'] for s in scores]))}
                trials.append(trial);emit('trial_completed',stage=stage,**trial)
        return trials
    trials=cross_validate(train,'screening' if adaptive else 'full');screening_trials=None
    if adaptive and config.get('expandSample',True) and len(expanded_train)>len(train):
        expand=should_expand(trials,quality_threshold)
        emit('sampling_decision',expand=expand,threshold=quality_threshold,reason='CV mean plus max(5 percentage points, 2 fold standard deviations) reaches threshold' if expand else 'CV remains below expansion threshold')
        if expand:
            screening_trials=trials;train=expanded_train;sampling['expanded']=True
            trials=cross_validate(train,'expanded')
    sampling.update(finalTrainImages=len(train),holdoutImages=len(holdout))
    balance.update(availableBalancedImageCount=balance['balancedImageCount'],balancedImageCount=len(train)+len(holdout),trainCount=len(train),holdoutFraction=len(holdout)/(len(train)+len(holdout)))
    manifest={'seed':seed,'sampling':sampling,'train':[dict(r,path=r['relativePath']) for r in train], 'holdout':[dict(r,path=r['relativePath']) for r in holdout]}
    (output/'manifest.json').write_text(json.dumps(manifest,indent=2))
    best=max(trials,key=lambda x:(x['meanAccuracy'],-x['learningRate']))
    emit('model_selected',learningRate=best['learningRate'],meanCVAccuracy=best['meanAccuracy'],selection='Highest mean five-fold validation accuracy; ties prefer lower learning rate')
    final=fit(train,best['learningRate'],'refit-all-training',runtime.check,emit)
    score=evaluate(final,holdout,runtime.check)
    runtime.check()
    torch.save({'state_dict':final.state_dict(),'categories':categories,'learningRate':best['learningRate'],'config':config,'architecture':'resnet152','weights':'IMAGENET1K_V2'},output/'model.pt')
    result={'sampling':sampling,'screeningTrials':screening_trials,'architecture':'resnet152','pretrainedWeights':'IMAGENET1K_V2','config':config,'inspection':inspection,'balance':balance,'trials':trials,'selectedLearningRate':best['learningRate'],'selectionMetric':'meanCVAccuracy','holdoutMetrics':score,'categories':categories,'caveats':['Small holdouts give uncertain accuracy estimates.','Exact decoded-image duplicates removed before splitting; near duplicates and related subjects may still leak.','Existing folds ignored as requested; original group/subject boundaries are not preserved.']}
    (output/'results.json').write_text(json.dumps(result,indent=2,allow_nan=False)); emit('holdout_metrics',metrics=score)
    return result
