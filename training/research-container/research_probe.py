"""Bounded offline image corruption probe; never downloads or extracts an archive."""
import argparse,csv,hashlib,io,json,os,stat,zipfile
from pathlib import Path, PurePosixPath
import numpy as np
from PIL import Image
from sklearn.linear_model import RidgeClassifier
from sklearn.metrics import f1_score
from sklearn.preprocessing import StandardScaler
from sklearn.model_selection import GroupShuffleSplit

VERSION=1
MAX_ROWS=2400
MAX_FILE=8*1024*1024
MAX_ARCHIVE=800*1024*1024
MAX_PIXELS=2_000_000
CONDS=('clean','jpeg10','jpeg35','half','quarter')
TRAIN_AUG=('jpeg20','half')

def digest(path):
    with open(path,'rb') as f:
        return hashlib.file_digest(f,'sha256').hexdigest()

def manifest(path):
    if Path(path).stat().st_size>512_000: raise ValueError('manifest too large')
    with open(path,newline='',encoding='utf-8') as f:
        reader=csv.DictReader(f)
        if reader.fieldnames!=['member','label','group','split']: raise ValueError('invalid manifest columns')
        rows=list(reader)
    if not 16<=len(rows)<=MAX_ROWS: raise ValueError('manifest row limit')
    seen=set()
    for r in rows:
        if None in r or any(v is None or any(ord(c)<32 for c in v) for v in r.values()): raise ValueError('invalid manifest row')
        n,l,g,s=(r[k] for k in ('member','label','group','split'))
        p=PurePosixPath(n)
        if set(n)&{'\\',':'} or p.is_absolute() or '..' in p.parts or n!=p.as_posix() or n in seen or len(n)>240: raise ValueError('unsafe or duplicate member')
        if not l.strip() or len(l)>80 or len(g)>120 or s not in ('','train','test'): raise ValueError('invalid label/group/split')
        seen.add(n)
    if not 2<=len(set(r['label'] for r in rows))<=50: raise ValueError('class limit')
    return sorted(rows,key=lambda r:r['member'])

def split_rows(rows,seed,allow_image_split=False):
    y=np.array([r['label'] for r in rows])
    g=np.array([r['group'] for r in rows])
    split=np.array([r['split'] for r in rows]); explicit=bool(np.any(split!=''))
    if np.any(g!='') and np.any(g==''): raise ValueError('mixed missing group IDs')
    grouped=bool(np.all(g!=''))
    if not grouped and not allow_image_split: raise ValueError('group IDs required unless image-level limitation explicitly accepted')
    if not grouped: g=np.array([r['member'] for r in rows])
    labels=np.unique(y)
    def valid(tr,te):
        return (not set(g[tr])&set(g[te]) and all(sum(y[tr]==c)>=4 and sum(y[te]==c)>=4 for c in labels)
                and (not grouped or all(len(set(g[tr][y[tr]==c]))>=2 and len(set(g[te][y[te]==c]))>=2 for c in labels)))
    if explicit:
        if np.any(split==''): raise ValueError('mixed unset and explicit split')
        tr,te=np.flatnonzero(split=='train'),np.flatnonzero(split=='test')
        if valid(tr,te): return tr,te,y,g,grouped
    else:
        for tr,te in GroupShuffleSplit(n_splits=48,test_size=.30,random_state=seed).split(y,groups=g):
            if valid(tr,te): return tr,te,y,g,grouped
    raise ValueError('split requires disjoint groups and enough examples per class')

def transformed(im,condition):
    if condition=='clean': return im
    if condition in ('half','quarter'):
        k=2 if condition=='half' else 4
        return im.resize((max(1,im.width//k),max(1,im.height//k)),Image.Resampling.BOX).resize(im.size,Image.Resampling.BICUBIC)
    f=io.BytesIO(); im.save(f,format='JPEG',quality=int(condition[4:])); f.seek(0)
    with Image.open(f) as q: return q.convert('RGB')

def features(im):
    a=np.asarray(im.resize((48,48)),dtype=np.float32)/255
    cells=a.reshape(4,12,4,12,3)
    out=[*cells.mean((1,3)).ravel(),*cells.std((1,3)).ravel()]
    for i in range(3):out.extend(np.histogram(a[:,:,i],bins=12,range=(0,1))[0]/2304)
    dy,dx=np.gradient(a.mean(2));angle=(np.arctan2(dy,dx)+np.pi)%np.pi;mag=np.hypot(dx,dy)
    for j in range(0,48,12):
        for k in range(0,48,12):
            h=np.histogram(angle[j:j+12,k:k+12],bins=9,range=(0,np.pi),weights=mag[j:j+12,k:k+12])[0]
            out.extend(h/(h.sum()+1e-5))
    return out

def run(archive,manifest_path,out,*,seed=14061,archive_sha256,allow_image_split=False):
    if Path(archive).stat().st_size>MAX_ARCHIVE:raise ValueError('archive too large')
    a_sha=digest(archive)
    if a_sha!=archive_sha256: raise ValueError('archive digest mismatch')
    rows=manifest(manifest_path)
    tr,te,y,g,grouped=split_rows(rows,seed,allow_image_split)
    hashes=[]; images=[]
    with zipfile.ZipFile(archive) as z:
        infos=z.infolist()
        if len(infos)>12_000 or len(set(i.filename for i in infos))!=len(infos): raise ValueError('too many or duplicate archive members')
        for r in rows:
            i=z.getinfo(r['member'])
            if i.is_dir() or stat.S_ISLNK(i.external_attr>>16) or i.flag_bits&1 or i.file_size>MAX_FILE: raise ValueError('unsafe archive member')
            with Image.open(io.BytesIO(z.read(i))) as im:
                if im.format not in ('PNG','JPEG','TIFF','WEBP') or im.width*im.height>MAX_PIXELS or getattr(im,'n_frames',1)!=1: raise ValueError('unsupported or excessive image')
                rgb=im.convert('RGB')
                small=np.asarray(rgb.convert('L').resize((9,8)))
                hashes.append(np.packbits(small[:,1:]>small[:,:-1]))
                # Bound storage, and apply all policies to the same normalized input.
                rgb.thumbnail((256,256),Image.Resampling.LANCZOS); images.append(rgb)
    h=np.asarray(hashes); lut=np.array([i.bit_count() for i in range(256)])
    for start in range(0,len(tr),64):
        dist=lut[np.bitwise_xor(h[tr[start:start+64],None,:],h[te][None,:,:])].sum(2)
        if np.any(dist<=4): raise ValueError('cross-split near-duplicate at dHash distance <=4')
    def matrix(idx,cond):return np.asarray([features(transformed(images[i],cond)) for i in idx])
    clean=matrix(tr,'clean');sc=StandardScaler().fit(clean)
    base=RidgeClassifier(alpha=10).fit(sc.transform(clean),y[tr])
    augmented=RidgeClassifier(alpha=30).fit(sc.transform(np.concatenate([clean,*[matrix(tr,c) for c in TRAIN_AUG]])),np.tile(y[tr],3))
    metrics={}; preds=[]; labels=np.unique(y)
    for c in CONDS:
        X=sc.transform(matrix(te,c));p,q=(m.predict(X) for m in (base,augmented))
        b,a=(f1_score(y[te],v,average='macro',labels=labels,zero_division=0) for v in (p,q))
        metrics[c]={'baseline_macro_f1':b,'augmented_macro_f1':a,'delta_macro_f1':a-b,'n':len(te),
                    'by_class':{l:{'baseline_f1':float(bc),'augmented_f1':float(ac),'n':int(sum(y[te]==l))}
                        for l,bc,ac in zip(labels,*[f1_score(y[te],v,average=None,labels=labels,zero_division=0) for v in (p,q)])}}
        preds.extend((c,rows[j]['member'],y[j],p[k],q[k]) for k,j in enumerate(te))
    result={'version':VERSION,'seed':seed,'archive_sha256':a_sha,'manifest_sha256':digest(manifest_path),
        'train_n':len(tr),'test_n':len(te),'grouped':grouped,'train_groups':len(set(g[tr])),'test_groups':len(set(g[te])),
        'splits_disjoint':True,'near_duplicate_guard':'dHash <=4 aborts across train/test; does not prove no leaks',
        'metric':'paired image macro-F1','train_augmentations':TRAIN_AUG,'metrics':metrics,
        'limitations':['No license, novelty, or assignment verdict.','No geographic claim unless supplied groups actually represent geography.','Half resolution is an in-family test condition.','Point estimates only.']}
    out=Path(out);out.mkdir(parents=False,exist_ok=False,mode=0o700)
    def write_csv(name,header,records):
        def safe(v):return "'"+v if isinstance(v,str) and v.startswith(('=','+','-','@')) else v
        with open(out/name,'x',newline='',encoding='utf-8') as f:
            w=csv.writer(f);w.writerow(header);w.writerows(tuple(safe(v) for v in row) for row in records)
    write_csv('predictions.csv',('condition','member','label','baseline','augmented'),preds)
    train=set(tr)
    write_csv('split.csv',('member','label','group','split'),((r['member'],r['label'],r['group'],'train' if j in train else 'test') for j,r in enumerate(rows)))
    result['artifacts']={name:digest(out/name) for name in ('predictions.csv','split.csv')}
    with open(out/'results.json','x') as f:json.dump(result,f,indent=2,sort_keys=True,allow_nan=False)
    return result

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('archive');p.add_argument('manifest');p.add_argument('output')
    p.add_argument('--archive-sha256',required=True);p.add_argument('--seed',type=int,default=14061)
    p.add_argument('--allow-image-split',action='store_true')
    a=p.parse_args();print(json.dumps(run(a.archive,a.manifest,a.output,seed=a.seed,archive_sha256=a.archive_sha256,allow_image_split=a.allow_image_split)))
