"""Frozen ResNet-18 features + cross-validated ridge classifier, with a final-evaluation reserve."""
import json, time
from pathlib import Path
import numpy as np

class Budget:
    def __init__(self, seconds, clock=time.monotonic, analysis_budget=None):
        self.clock=clock;self.start=clock();self.deadline=self.start+seconds;self.analysis_budget=analysis_budget
        self.seconds=seconds;self.reserve=max(15,seconds*.3);self.screen_end=self.deadline-self.reserve
    def sync(self):
        if self.analysis_budget:
            self.analysis_budget.check()
            self.deadline=self.start+self.seconds+self.analysis_budget.extension_seconds
            self.screen_end=self.deadline-self.reserve
    def check(self, final=False):
        self.sync()
        if self.clock()>=(self.deadline if final else self.screen_end):
            raise TimeoutError('Final evaluation time limit reached' if final else 'Screening budget reached before a validated model was ready')
    def fits(self, seconds):
        self.sync()
        return self.clock()+max(1,seconds)<self.screen_end


def run_screen(output,config,inspection,train,expanded_train,holdout,balance,sampling,categories,emit,quality_threshold,feature_factory=None,clock=time.monotonic,seconds=None,analysis_budget=None):
    import torch
    from PIL import Image,ImageOps
    from torchvision import models,transforms
    from sklearn.linear_model import RidgeClassifier
    from sklearn.model_selection import StratifiedKFold
    from engine import metrics,should_expand
    budget=Budget(seconds if seconds is not None else config.get('maxRunSeconds',14400),clock,analysis_budget)
    extractor=feature_factory() if feature_factory else models.resnet18(weights=models.ResNet18_Weights.IMAGENET1K_V1)
    if not feature_factory:extractor.fc=torch.nn.Identity()
    extractor.eval().cpu()
    for parameter in extractor.parameters():parameter.requires_grad_(False)
    transform=transforms.Compose([transforms.Resize(256),transforms.CenterCrop(224),transforms.ToTensor(),transforms.Normalize([.485,.456,.406],[.229,.224,.225])])
    lookup={c:i for i,c in enumerate(categories)};cache={};feature_seconds=0.;feature_count=0
    def features(rows,final=False):
        nonlocal feature_seconds,feature_count
        missing=[r for r in rows if r['sha256'] not in cache]
        for offset in range(0,len(missing),16):
            budget.check(final);chunk=missing[offset:offset+16];start=clock();tensors=[]
            for row in chunk:
                with Image.open(row['path']) as im:tensors.append(transform(ImageOps.exif_transpose(im).convert('RGB')))
            with torch.inference_mode():values=extractor(torch.stack(tensors)).numpy()
            if values.ndim!=2 or not np.isfinite(values).all():raise ValueError('Invalid image features')
            for row,value in zip(chunk,values):cache[row['sha256']]=value
            feature_seconds+=clock()-start;feature_count+=len(chunk)
            emit('features_extracted',images=len(cache),phase='holdout' if final else 'training')
        return np.stack([cache[r['sha256']] for r in rows]),np.array([lookup[r['category']] for r in rows])
    def cv(rows,stage):
        x,y=features(rows);trials=[];last_trial_seconds=0
        folds=list(StratifiedKFold(5,shuffle=True,random_state=config['seed']).split(x,y))
        for alpha in [1.,10.,100.]:
            if trials and not budget.fits(last_trial_seconds*1.5):break
            start=clock();scores=[]
            for fold,(fit_ids,val_ids) in enumerate(folds,1):
                if not budget.fits(1):break
                model=RidgeClassifier(alpha=alpha,solver='lsqr',max_iter=200,tol=1e-4)
                model.fit(x[fit_ids],y[fit_ids]);score=metrics(y[val_ids],model.predict(x[val_ids]),categories);scores.append(score)
                emit('fold_metrics',stage=stage,regularizationAlpha=alpha,fold=fold,metrics=score)
            if len(scores)!=5:break # Never select a partly evaluated trial.
            last_trial_seconds=clock()-start
            trials.append({'regularizationAlpha':alpha,'folds':scores,'meanAccuracy':float(np.mean([s['accuracy'] for s in scores])),'stdAccuracy':float(np.std([s['accuracy'] for s in scores]))})
        if not trials:raise TimeoutError('Screening budget reached before five-fold validation completed')
        return trials
    emit('screening_protocol',protocol='feature-screen-v1',architecture='resnet18',classifier='ridge',finalReserveSeconds=budget.reserve)
    trials=cv(train,'screening');screening_trials=None
    if config.get('expandSample',True) and len(expanded_train)>len(train):
        promising=should_expand(trials,quality_threshold)
        estimate=(feature_seconds/max(1,feature_count))*(len(expanded_train)-len(train))*1.5+10
        expand=promising and budget.fits(estimate)
        emit('sampling_decision',expand=expand,threshold=quality_threshold,reason='Promising cross-validation and sufficient screening time' if expand else 'Retain validated screen; preserve final-evaluation time')
        if expand:
            try:new_trials=cv(expanded_train,'expanded')
            except TimeoutError:emit('screening_stopped',reason='Expansion stopped to preserve final-evaluation reserve')
            else:screening_trials=trials;trials=new_trials;train=expanded_train;sampling['expanded']=True
    best=max(trials,key=lambda t:(t['meanAccuracy'],-t['regularizationAlpha']))
    emit('model_selected',regularizationAlpha=best['regularizationAlpha'],meanCVAccuracy=best['meanAccuracy'],selection='Highest completed five-fold validation accuracy')
    budget.check(True);x,y=features(train,True)
    final=RidgeClassifier(alpha=best['regularizationAlpha'],solver='lsqr',max_iter=200,tol=1e-4).fit(x,y)
    # Holdout pixels/features are used only after model and sample selection.
    test_x,test_y=features(holdout,True);budget.check(True);score=metrics(test_y,final.predict(test_x),categories)
    sampling.update(finalTrainImages=len(train),holdoutImages=len(holdout))
    balance.update(availableBalancedImageCount=balance['balancedImageCount'],balancedImageCount=len(train)+len(holdout),trainCount=len(train),holdoutFraction=len(holdout)/(len(train)+len(holdout)))
    manifest={'seed':config['seed'],'sampling':sampling,'train':[dict(r,path=r['relativePath']) for r in train],'holdout':[dict(r,path=r['relativePath']) for r in holdout]}
    (output/'manifest.json').write_text(json.dumps(manifest,indent=2))
    torch.save({'protocol':'feature-screen-v1','architecture':'resnet18','feature_state_dict':extractor.state_dict(),'coef':torch.tensor(final.coef_),'intercept':torch.tensor(final.intercept_),'classes':torch.tensor(final.classes_),'categories':categories,'config':config,'regularizationAlpha':best['regularizationAlpha']},output/'model.pt')
    result={'protocol':'feature-screen-v1','architecture':'resnet18','pretrainedWeights':'IMAGENET1K_V1','classifier':'ridge on frozen ImageNet features','sampling':sampling,'screeningTrials':screening_trials,'config':config,'inspection':inspection,'balance':balance,'trials':trials,'selectedRegularizationAlpha':best['regularizationAlpha'],'selectionMetric':'meanCVAccuracy','holdoutMetrics':score,'categories':categories,'budget':{'finalReserveSeconds':budget.reserve,'elapsedSeconds':clock()-budget.start},'caveats':['Frozen-feature baseline; not full-network fine-tuning. Compare scores within the same protocol.','Small holdouts give uncertain accuracy estimates.','Exact image duplicates are removed; related subjects and near duplicates may still leak.',('Source test partition excluded; reported holdout is internal, not the provider test set.' if inspection.get('sourcePartition') else 'Existing source splits are merged; subject/group splits require a separate study.')]}
    (output/'results.json').write_text(json.dumps(result,indent=2,allow_nan=False));emit('holdout_metrics',metrics=score)
    return result
