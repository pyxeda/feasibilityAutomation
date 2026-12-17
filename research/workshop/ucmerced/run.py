import collections,csv,hashlib,io,json,os,sys,zipfile
import numpy as np
from PIL import Image
from sklearn.linear_model import RidgeClassifier
from sklearn.preprocessing import StandardScaler
from sklearn.metrics import f1_score
seed=14061
zip_name=sys.argv[1]
raw=open(zip_name,'rb').read()
expected='06c539ef28703a58fb07bd2837991ac7c48b813b00bb12ac197efd813a18daeb'
if hashlib.sha256(raw).hexdigest()!=expected: raise ValueError('Source archive does not match the pinned release')
z=zipfile.ZipFile(io.BytesIO(raw))
names=sorted(n for n in z.namelist() if '/Images/' in n and n.endswith('.tif') and '__MACOSX' not in n)
assert len(names)==2100, len(names)
labels=np.array([n.split('/')[-2] for n in names])
imgs=[Image.open(io.BytesIO(z.read(n))).convert('RGB') for n in names]
def dh(im):
 a=np.asarray(im.convert('L').resize((9,8)))
 return np.packbits(a[:,1:]>a[:,:-1])
hashes=np.array([dh(i) for i in imgs]); lookup=np.array([n.bit_count() for n in range(256)],dtype=np.uint8)
d=lookup[np.bitwise_xor(hashes[:,None,:],hashes[None,:,:])].sum(2)
dup=(d<=4); dup[np.arange(len(names)),np.arange(len(names))]=False
# Conservatively remove every image participating in any near-duplicate pair.
ix=np.flatnonzero(~dup.any(1))
rng=np.random.default_rng(seed)
classes=np.unique(labels)
def split_for_class(c):
 idx=rng.permutation(ix[labels[ix]==c]); assert len(idx)>=75
 return idx[:-25],idx[-25:]
split=[split_for_class(c) for c in classes]
tr=np.concatenate([x[0] for x in split]); te=np.concatenate([x[1] for x in split]); assert np.min(d[np.ix_(tr,te)])>4
def distort(im,c):
 if c=='clean':return im
 if c in ('down2','down4'):
  k={'down2':2,'down4':4}[c]
  return im.resize((im.width//k,im.height//k),Image.Resampling.BOX).resize(im.size,Image.Resampling.BICUBIC)
 f=io.BytesIO();im.save(f,format='jpeg',quality=int(c[1:]));f.seek(0)
 return Image.open(f).convert('RGB')
def feats(im):
 a=np.asarray(im.resize((48,48)),dtype=np.float32)/255
 feat=list(a.reshape(4,12,4,12,3).mean((1,3)).ravel())
 feat+=list(a.reshape(4,12,4,12,3).std((1,3)).ravel())
 for s in (0,1,2):
  feat+=list(np.histogram(a[:,:,s],bins=12,range=(0,1))[0]/2304)
 gray=a.mean(2)
 dy,dx=np.gradient(gray);ang=(np.arctan2(dy,dx)+np.pi) % np.pi;mag=np.hypot(dx,dy)
 for j in range(0,48,12):
  for k in range(0,48,12):
   h=np.histogram(ang[j:j+12,k:k+12],bins=9,range=(0,np.pi),weights=mag[j:j+12,k:k+12])[0]
   feat+=list(h/(h.sum()+1e-5))
 return feat
conds=['clean','q10','q35','down2','down4']
def matrix(ix,c):
 return np.asarray([feats(distort(imgs[i],c)) for i in ix])
clean=matrix(tr,'clean')
sc=StandardScaler().fit(clean)
# Independent image identities; down2 is an in-family condition, q10 and q35 use unseen qualities.
aug=np.concatenate([clean,matrix(tr,'q20'),matrix(tr,'down2')])
mods=[RidgeClassifier(alpha=10).fit(sc.transform(clean),labels[tr]), RidgeClassifier(alpha=30).fit(sc.transform(aug),np.tile(labels[tr],3))]
print('tested',len(te),'train',len(tr),'excluded',len(names)-len(ix),flush=True)
res={}
with open('predictions.csv','w') as fout:
 w=csv.writer(fout);w.writerow(['condition','image','actual','baseline','augmented'])
 for c in conds:
  X=sc.transform(matrix(te,c)); p,q=[m.predict(X) for m in mods];y=labels[te]
  point=[f1_score(y,a,average='macro') for a in (p,q)]
  brng=np.random.default_rng(seed); blocks=[np.flatnonzero(y==k) for k in classes]
  delta=[]
  for _ in range(300):
   b=np.concatenate([brng.choice(block,size=len(block)) for block in blocks])
   delta.append(f1_score(y[b],q[b],average='macro')-f1_score(y[b],p[b],average='macro'))
  res[c]=dict(baseline=point[0],augmented=point[1],delta=point[1]-point[0],image_bootstrap_95=np.percentile(delta,[2.5,97.5]).tolist())
  print(c,res[c],flush=True)
  w.writerows((c,names[i],yt,yp,yq) for i,yt,yp,yq in zip(te,y,p,q))
with open('split.csv','w') as f:
 w=csv.writer(f);w.writerow(['image','label','split']); w.writerows((n,y,'train' if i in set(tr) else 'test' if i in set(te) else 'excluded duplicate') for i,(n,y) in enumerate(zip(names,labels)))
json.dump(dict(revision='9b6b32fa404fe95240f37bcc80bac363568d8437',source_sha256=hashlib.sha256(raw).hexdigest(),train=len(tr),test=len(te),removed=len(names)-len(ix),conditions=res),open('metrics.json','w'),indent=2)
