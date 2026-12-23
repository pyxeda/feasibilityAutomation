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
    experiment=None
    if config.get('mentorExperiments'):
        def baseline_predict(im):
            with torch.inference_mode():return int(final.predict(extractor(transform(im).unsqueeze(0)).numpy())[0])
        experiment=run_mentor_experiments(output,config,train,holdout,categories,score,final.predict(test_x),baseline_predict,budget,emit,teacher_train=x,teacher_alpha=best['regularizationAlpha'])
    sampling.update(finalTrainImages=len(train),holdoutImages=len(holdout))
    balance.update(availableBalancedImageCount=balance['balancedImageCount'],balancedImageCount=len(train)+len(holdout),trainCount=len(train),holdoutFraction=len(holdout)/(len(train)+len(holdout)))
    manifest={'seed':config['seed'],'sampling':sampling,'train':[dict(r,path=r['relativePath']) for r in train],'holdout':[dict(r,path=r['relativePath']) for r in holdout]}
    (output/'manifest.json').write_text(json.dumps(manifest,indent=2))
    baseline_payload={'protocol':'feature-screen-v1','architecture':'resnet18','feature_state_dict':extractor.state_dict(),'coef':torch.tensor(final.coef_),'intercept':torch.tensor(final.intercept_),'classes':torch.tensor(final.classes_),'categories':categories,'config':config,'regularizationAlpha':best['regularizationAlpha']}
    torch.save(baseline_payload,output/'model.pt')
    if experiment:
        experiment['baseline']['modelBytes']=(output/'model.pt').stat().st_size
        torch.save({**baseline_payload,'mentorVariants':experiment.pop('_weights')},output/'model.pt')
    result={'protocol':'feature-screen-v1','architecture':'resnet18','pretrainedWeights':'IMAGENET1K_V1','classifier':'ridge on frozen ImageNet features','sampling':sampling,'screeningTrials':screening_trials,'config':config,'inspection':inspection,'balance':balance,'trials':trials,'selectedRegularizationAlpha':best['regularizationAlpha'],'selectionMetric':'meanCVAccuracy','holdoutMetrics':score,'categories':categories,'budget':{'finalReserveSeconds':budget.reserve,'elapsedSeconds':clock()-budget.start},'caveats':['Frozen-feature baseline; not full-network fine-tuning. Compare scores within the same protocol.','Small holdouts give uncertain accuracy estimates.','Exact image duplicates are removed; related subjects and near duplicates may still leak.',('Source test partition excluded; reported holdout is internal, not the provider test set.' if inspection.get('sourcePartition') else 'Existing source splits are merged; subject/group splits require a separate study.')]}
    if experiment:
        experiment['combinedArtifactBytes']=(output/'model.pt').stat().st_size
        result['mentorExperiment']=experiment
        manifest['mentorExperiments']=config['mentorExperiments']
        (output/'manifest.json').write_text(json.dumps(manifest,indent=2))
        emit('mentor_experiment_completed',variantCount=len(experiment['variants']))
    (output/'results.json').write_text(json.dumps(result,indent=2,allow_nan=False));emit('holdout_metrics',metrics=score)
    return result


def mentor_image_backbone(name):
    """Use only in-image, official pretrained weights. Never download at runtime."""
    import torch
    from urllib.parse import urlsplit
    from torchvision import models
    entries={
        'mobilenet-v2':(models.mobilenet_v2,models.MobileNet_V2_Weights.IMAGENET1K_V1),
        'mobilenet-v3-small':(models.mobilenet_v3_small,models.MobileNet_V3_Small_Weights.IMAGENET1K_V1),
        'efficientnet-b0':(models.efficientnet_b0,models.EfficientNet_B0_Weights.IMAGENET1K_V1),
    }
    factory,weights=entries[name]
    checkpoint=Path(torch.hub.get_dir())/'checkpoints'/Path(urlsplit(weights.url).path).name
    if not checkpoint.is_file():
        raise FileNotFoundError('Pinned pretrained weights are not available in this runner')
    # Load the local file directly so a missing/corrupt checkpoint cannot cause network access.
    extractor=factory(weights=None)
    extractor.load_state_dict(torch.load(checkpoint,map_location='cpu',weights_only=True))
    extractor.classifier=torch.nn.Identity()
    extractor.eval().cpu()
    for parameter in extractor.parameters():parameter.requires_grad_(False)
    return extractor,weights.transforms(),str(weights)


def run_mentor_experiments(output,config,train,holdout,categories,baseline_score,baseline_predictions,baseline_predict,budget,emit,teacher_train=None,teacher_alpha=1.):
    import io
    import torch
    from PIL import Image,ImageOps
    from sklearn.linear_model import Ridge,RidgeClassifier
    from sklearn.model_selection import StratifiedKFold
    from engine import metrics
    lookup={c:i for i,c in enumerate(categories)}
    yt=np.array([lookup[r['category']] for r in train])
    yh=np.array([lookup[r['category']] for r in holdout])
    folds=list(StratifiedKFold(5,shuffle=True,random_state=config['seed']).split(np.zeros(len(train)),yt))
    # Reuse the same images for single-image, warmed CPU timing on both variants.
    pool=sorted(holdout,key=lambda r:r['sha256'])
    probe=pool[:min(30,len(pool))]
    def from_path(row,fn):
        with Image.open(row['path']) as image:return fn(ImageOps.exif_transpose(image).convert('RGB'))
    def timing(pred):
        for row in probe[:3]:
            budget.check(True);from_path(row,pred)
        ms=[]
        for row in probe:
            budget.check(True);start=time.perf_counter();from_path(row,pred);ms.append((time.perf_counter()-start)*1000)
        return {'medianMs':float(np.median(ms)),'p95Ms':float(np.percentile(ms,95)),'images':len(ms)}
    baseline_timing=timing(baseline_predict)
    base_correct=np.asarray(baseline_predictions)==yh
    variants=[];model_variants={};unmeasured=[]
    shape={'compact-image':(16,'RGB'),'grayscale-image':(32,'L'),'low-resolution-image':(32,'RGB')}
    composed={'confidence-cascade','distilled-compact','compute-frontier'}
    requested=sorted(config['mentorExperiments'],key=lambda n:n in composed)
    teachers={}
    def ridge(x,y,a):return RidgeClassifier(alpha=a,solver='lsqr',max_iter=200,tol=1e-4).fit(x,y)
    def logits(m,x):
        values=m.decision_function(x)
        return np.column_stack((-values,values)) if values.ndim==1 else values
    def margin(scores):
        top=np.sort(scores,axis=1)
        return top[:,-1]-top[:,-2]
    def compact(im):
        return np.asarray(im.resize((16,16),Image.Resampling.BILINEAR),dtype=np.float32).ravel()/255
    def cached_composed_inputs(check):
        if teachers:return teachers
        if teacher_train is None or len(teacher_train)!=len(yt):
            raise FileNotFoundError('Matched teacher features are unavailable')
        train_small=[];test_small=[]
        for rows,out in ((train,train_small),(holdout,test_small)):
            for row in rows:check();out.append(from_path(row,compact))
        train_small,test_small=np.stack(train_small),np.stack(test_small)
        cheap_oof=np.empty((len(train),len(categories)));teacher_oof=np.empty_like(cheap_oof)
        for fit,val in folds:
            check();cheap_oof[val]=logits(ridge(train_small[fit],yt[fit],10.),train_small[val])
            teacher_oof[val]=logits(ridge(teacher_train[fit],yt[fit],teacher_alpha),teacher_train[val])
        teachers.update(train=train_small,test=test_small,cheap_oof=cheap_oof,teacher_oof=teacher_oof)
        return teachers
    def derived_variant(name,check):
        if name=='compute-frontier':
            if unmeasured or not variants:raise FileNotFoundError('A dependency of the compute comparison has no measured result')
            candidates=[{'id':'resnet-18','accuracy':baseline_score['accuracy'],'ms':baseline_timing['medianMs']},
                        *[{'id':v['id'],'accuracy':v['accuracy'],'ms':v['timing']['medianMs']} for v in variants]]
            frontier=[v for v in candidates if not any((w['accuracy']>=v['accuracy'] and w['ms']<=v['ms']) and
                      (w['accuracy']>v['accuracy'] or w['ms']<v['ms']) for w in candidates)]
            eligible=[v for v in candidates if v['accuracy']>=baseline_score['accuracy']-.025-1e-12]
            chosen=min(eligible,key=lambda v:(v['ms'],-v['accuracy'],v['id']))
            return {'id':name,'experimentDetail':{'method':'Observed accuracy/CPU-latency frontier; the 2.5 pp tolerance is fixed, but this descriptive holdout ranking is not independent model-selection validation. No wattage or energy measured.',
                     'selected':chosen,'frontier':sorted(frontier,key=lambda v:v['ms'])}},None
        c=cached_composed_inputs(check)
        if name=='confidence-cascade':
            cheap=ridge(c['train'],yt,10.)
            cheap_oof=c['cheap_oof'];heavy_oof=c['teacher_oof'];cm=margin(cheap_oof)
            cp=cheap_oof.argmax(1);hp=heavy_oof.argmax(1);target=float(np.mean(hp==yt))-.025
            # Calibrate and freeze exclusively on training-fold predictions. The full teacher
            # is the fallback when no threshold meets the accuracy tolerance in this study.
            candidates=np.unique(np.quantile(cm,np.linspace(0,1,21)))
            choices=[]
            for value in candidates:
                route=cm<value
                score=float(np.mean(np.where(route,hp,cp)==yt))
                if score>=target-1e-12:choices.append((float(route.mean()),-score,float(value)))
            threshold=min(choices)[2] if choices else None
            cheap_test=logits(cheap,c['test'])
            routing=np.ones(len(yh),dtype=bool) if threshold is None else margin(cheap_test)<threshold
            predictions=np.where(routing,baseline_predictions,cheap_test.argmax(1))
            def predict(im):
                check();scores=logits(cheap,compact(im)[None,:])
                return baseline_predict(im) if threshold is None or margin(scores)[0]<threshold else int(scores.argmax(1)[0])
            detail={'method':'Compact RGB first; low-confidence frames go to ResNet-18. Routing threshold frozen from five training folds with a 2.5 pp tolerance versus the teacher.','routed':int(routing.sum()),'total':len(yh),'threshold':threshold,'cheapOnlyAccuracy':float(np.mean(cheap_test.argmax(1)==yh))}
            weights={'protocol':'compact-ridge-cascade','coef':torch.tensor(cheap.coef_),'intercept':torch.tensor(cheap.intercept_),'threshold':threshold,'fallback':'baseline-model','imageSide':16}
        else:
            teacher=c['teacher_oof']/2.
            soft=np.exp(teacher-teacher.max(axis=1,keepdims=True));soft/=soft.sum(axis=1,keepdims=True)
            targets=.5*np.eye(len(categories))[yt]+.5*soft
            student=Ridge(alpha=10.,solver='lsqr',max_iter=200,tol=1e-4).fit(c['train'],targets)
            hard=Ridge(alpha=10.,solver='lsqr',max_iter=200,tol=1e-4).fit(c['train'],np.eye(len(categories))[yt])
            predictions=student.predict(c['test']).argmax(1)
            def predict(im):
                check();return int(student.predict(compact(im)[None,:]).argmax(1)[0])
            detail={'method':'Compact RGB student, fixed ridge strength. Training mixes hard labels equally with temperature-2 probabilities from out-of-fold teacher predictions. Same-architecture hard-label control on the same holdout.',
                    'hardLabelControlAccuracy':float(np.mean(hard.predict(c['test']).argmax(1)==yh))}
            weights={'protocol':'distilled-compact-ridge','coef':torch.tensor(student.coef_),'intercept':torch.tensor(student.intercept_),'imageSide':16}
        score=metrics(yh,predictions,categories);difference=(predictions==yh).astype(np.int8)-base_correct.astype(np.int8)
        rng=np.random.default_rng(config['seed'])
        sampled=sum(np.sum(rng.choice(difference[yh==i],size=(1000,int((yh==i).sum())),replace=True),axis=1) for i in range(len(categories)))/len(yh)
        buf=io.BytesIO();torch.save(weights,buf)
        return {'id':name,'accuracy':score['accuracy'],'macroF1':score['macro']['f1'],'deltaAccuracy':float(np.mean(difference)),
                'deltaAccuracyCI95':[float(i) for i in np.percentile(sampled,[2.5,97.5])],
                'timing':timing(predict),'modelBytes':buf.tell(),'experimentDetail':detail},weights
    for index,name in enumerate(requested):
        # Share the remaining clock across attempts; leave room for persistence rather than
        # risking all completed results by spending the hard deadline on the last alternative.
        try:
            budget.check(True)
            now=budget.clock()
            stop=now+max(0,budget.deadline-now-10)/(len(requested)-index)
            def check_variant():
                budget.check(True)
                if budget.clock()>=stop:raise TimeoutError('Allocated time for this variant expired')
            check_variant()
            if name in composed:
                variant,weights=derived_variant(name,check_variant)
                if weights is not None:model_variants[name]=weights
                variants.append(variant);emit('mentor_variant_measured',variant=name,accuracy=variant.get('accuracy'),detail=variant.get('experimentDetail'))
                continue
            pretrained=None
            if name in shape:
                side,mode=shape[name]
                def descriptor(image):
                    return np.asarray(image.convert(mode).resize((side,side),Image.Resampling.BILINEAR),dtype=np.float32).ravel()/255
                def matrix(rows):
                    out=[]
                    for row in rows:
                        check_variant();out.append(from_path(row,descriptor))
                    return np.stack(out)
                def feature_state():
                    return {'imageSide':side,'colorMode':mode}
            else:
                extractor,prepare,pretrained=mentor_image_backbone(name)
                side=224;mode='RGB'
                def forward(tensors):
                    with torch.inference_mode():values=extractor(torch.stack(tensors)).numpy()
                    if values.ndim!=2 or not np.isfinite(values).all():raise ValueError('Invalid mentor image features')
                    return values
                def descriptor(image):return forward([prepare(image)])[0]
                def matrix(rows):
                    chunks=[]
                    for offset in range(0,len(rows),16):
                        check_variant()
                        chunks.append(forward([from_path(row,prepare) for row in rows[offset:offset+16]]))
                    return np.concatenate(chunks)
                def feature_state():
                    return {'architecture':name,'pretrainedWeights':pretrained,'feature_state_dict':extractor.state_dict()}
            x=matrix(train)
            def train_model(ids,alpha):
                check_variant();return RidgeClassifier(alpha=alpha,solver='lsqr',max_iter=200,tol=1e-4).fit(x[ids],yt[ids])
            cv=[]
            for alpha in (1.,10.,100.):
                values=[float(np.mean(train_model(fit,alpha).predict(x[val])==yt[val])) for fit,val in folds]
                cv.append({'alpha':alpha,'foldAccuracies':values,'meanAccuracy':float(np.mean(values))})
            best=max(cv,key=lambda a:(a['meanAccuracy'],-a['alpha']))
            model=train_model(np.arange(len(yt)),best['alpha'])
            predictions=model.predict(matrix(holdout))
            accuracy=metrics(yh,predictions,categories)
            correct=predictions==yh
            delta=correct.astype(np.int8)-base_correct.astype(np.int8)
            rng=np.random.default_rng(config['seed'])
            by_class=[delta[yh==i] for i in range(len(categories))]
            sampled=sum(np.sum(rng.choice(group,size=(1000,len(group)),replace=True),axis=1) for group in by_class)/len(yh)
            weights={'coef':torch.tensor(model.coef_),'intercept':torch.tensor(model.intercept_),'classes':torch.tensor(model.classes_),'categories':categories,**feature_state()}
            buf=io.BytesIO();torch.save(weights,buf)
            def timed_predict(image):
                check_variant();return int(model.predict(descriptor(image)[None,:])[0])
            less=timing(timed_predict)
            variant={'id':name,'imageSide':side,'colorMode':mode,'accuracy':accuracy['accuracy'],'macroF1':accuracy['macro']['f1'],
              'macroRecall':accuracy['macro']['recall'],'confusionMatrix':accuracy['confusionMatrix'],
              'deltaAccuracy':float(np.mean(delta)),'deltaAccuracyCI95':[float(i) for i in np.percentile(sampled,[2.5,97.5])],
              'crossValidation':cv,'selectedAlpha':best['alpha'],'modelBytes':buf.tell(),'timing':less}
            if pretrained:variant.update(pretrainedWeights=pretrained,model='Frozen pretrained features + ridge')
            model_variants[name]=weights
            variants.append(variant);emit('mentor_variant_measured',variant=name,accuracy=accuracy['accuracy'],medianMs=less['medianMs'])
        except (FileNotFoundError,TimeoutError) as error:
            reason='time_budget' if isinstance(error,TimeoutError) else 'model_or_input_unavailable'
            unmeasured.append({'id':name,'reason':reason})
            emit('mentor_variant_unmeasured',variant=name,reason=reason)
    return {'_weights':model_variants,'protocol':'mentor-matched-image-v1','holdoutImages':len(yh),'trainingImages':len(yt),
      'baseline':{'name':'ResNet-18 frozen features + ridge','accuracy':baseline_score['accuracy'],'macroF1':baseline_score['macro']['f1'],'timing':baseline_timing},
      'variants':variants,'unmeasuredVariants':unmeasured,'allVariantsMeasured':not unmeasured,'measurement':'Warmed batch-one CPU latency includes decoding and preprocessing; model bytes and latency are compute proxies. No electrical power measurement.',
      'splitCaveat':'Exploratory reuse of this project’s internal holdout. Confidence interval is paired and stratified by label, not by source groups. No independent device or source-group validation.'}
