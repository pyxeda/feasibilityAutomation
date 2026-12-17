import csv,io,json,tempfile,unittest,zipfile
from pathlib import Path
import numpy as np
from PIL import Image
from research_probe import digest,manifest,run,split_rows
class Probe(unittest.TestCase):
 def fixture(self,path,dupe=False,group_leak=False):
  z=path/'assets.zip'; m=path/'manifest.csv'
  rng=np.random.default_rng(3)
  with zipfile.ZipFile(z,'w') as out,open(m,'w') as f:
   w=csv.writer(f);w.writerow(['member','label','group','split'])
   for i in range(20):
    col=i//10; group=i%10//2
    split='train' if group<3 else 'test'
    n=f'{i}.png'
    s=io.BytesIO()
    Image.fromarray(rng.integers(0,256,(40,40,3),dtype=np.uint8)).save(s,format='PNG')
    if i==0:first=s.getvalue()
    out.writestr(n,first if dupe and i==6 else s.getvalue())
    w.writerow([n,str(col),f'{col}-{group if not(group_leak and i==6) else 0}',split])
  return z,m
 def test_success(self):
  with tempfile.TemporaryDirectory() as d:
   p=Path(d);z,m=self.fixture(p)
   r=run(z,m,p/'out',archive_sha256=digest(z))
   self.assertEqual((12,8),(r['train_n'],r['test_n']))
   self.assertEqual(5,len(r['metrics']))
   self.assertEqual(41,len((p/'out/predictions.csv').read_text().splitlines()))
   self.assertEqual(digest(p/'out/split.csv'),r['artifacts']['split.csv'])
   self.assertEqual(r['archive_sha256'],digest(z))
   self.assertEqual(r['manifest_sha256'],digest(m))
   self.assertEqual(r,json.loads((p/'out/results.json').read_text()) | {'train_augmentations':r['train_augmentations']})
 def test_leak(self):
  with tempfile.TemporaryDirectory() as d:
   p=Path(d);z,m=self.fixture(p,dupe=True)
   with self.assertRaisesRegex(ValueError,'near-duplicate'):run(z,m,p/'out',archive_sha256=digest(z))
   self.assertFalse((p/'out').exists())
 def test_group_overlap(self):
  with tempfile.TemporaryDirectory() as d:
   p=Path(d);z,m=self.fixture(p,group_leak=True)
   with self.assertRaisesRegex(ValueError,'disjoint groups'):run(z,m,p/'out',archive_sha256=digest(z))
 def test_group_required(self):
  with tempfile.TemporaryDirectory() as d:
   p=Path(d);z,m=self.fixture(p)
   rows=manifest(m)
   for r in rows:r['group']=''
   with self.assertRaisesRegex(ValueError,'group IDs required'):split_rows(rows,1)
 def test_digest_mismatch(self):
  with tempfile.TemporaryDirectory() as d:
   p=Path(d);z,m=self.fixture(p)
   with self.assertRaisesRegex(ValueError,'digest mismatch'):run(z,m,p/'out',archive_sha256='0'*64)
if __name__=='__main__':unittest.main()
