"""Offline metadata audit for DOI 10.5281/zenodo.18123918 (no image reads)."""
import argparse
from collections import Counter
import hashlib
import io
import json
from pathlib import Path
import re
import random
from zipfile import ZipFile

IMAGE = re.compile(r'(?:data/)?(?:(?:images/)?(?P<label>legal|illegal)/zoom18/)(?P<year>202[34])/(?P<id>\d+)(?:_group(?P<group>\d+))?\.png')
LIST = re.compile(r'(?:data/)?(?:images/)?list_(legal|illegal)\.txt')

def audit(archive, release=True):
    with ZipFile(archive) as z:
        directories = {x.filename for x in z.infolist() if x.is_dir()}
        members = [x.filename for x in z.infolist() if not x.is_dir()]
        if len(members) != len(set(members)): raise ValueError('duplicate archive paths')
        images = {}
        lists = {}
        for n in members:
            if (m := IMAGE.fullmatch(n)):
                d = m.groupdict()
                if (d['label'] == 'legal') != bool(d['group']): raise ValueError('invalid site group')
                if d['label'] == 'legal' and d['year'] != '2024': raise ValueError('unexpected legal year')
                group = f"{d['label']}:{int(d['group'] or d['id'])}"
                rel = '/'.join(n.split('/')[-2:])
                key = (d['label'], rel)
                if key in images: raise ValueError('duplicate image identity')
                images[key] = (n, group)
            elif (m := LIST.fullmatch(n)):
                label = m[1]
                if label in lists or z.getinfo(n).file_size > 64_000: raise ValueError('invalid lists')
                b = z.read(n)
                lines = [row.strip() for row in b.decode('utf-8-sig').splitlines() if row.strip()]
                if not lines or len(lines) != len(set(lines)): raise ValueError('empty or duplicate list')
                lists[label] = (lines, hashlib.sha256(b).hexdigest())
            elif n.lower().endswith('.png'):
                raise ValueError('unrecognized PNG path')
        if set(lists) != {'legal','illegal'}: raise ValueError('missing official list')
        keys = {(label, row) for label,(lines,_) in lists.items() for row in lines}
        if not keys <= images.keys(): raise ValueError('list references missing image')
        entries = [{'label':label, 'member':images[label,path][0], 'group':images[label,path][1]} for label,path in sorted(keys)]
        sizes = Counter(x['label'] for x in entries)
        groups = {label: len({x['group'] for x in entries if x['label']==label}) for label in lists}
        extras = Counter(label for label,_ in images.keys()-keys)
        if release and (sizes != {'legal':236,'illegal':47} or groups != {'legal':34,'illegal':47} or extras != {'illegal':39}):
            raise ValueError(f'unexpected release census: {sizes}, {groups}, {extras}')
        rng = random.Random(18123918)
        counts = []
        n_test = max(1, round(len(entries)*.20))
        for _ in range(1000):
            test = set(rng.sample(range(len(entries)),n_test))
            tr_groups={x['group'] for i,x in enumerate(entries) if i not in test}
            counts.append(sum(entries[i]['group'] in tr_groups for i in test))
        n = len(entries)
        return {'release':'10.5281/zenodo.18123918' if release else 'synthetic fixture',
                'list_sha256':{label:x[1] for label,x in lists.items()},
                'counts':dict(sizes),'source_groups':groups,'excluded_archive_counts':dict(extras),
                'image_split_counterexample':{'method':'1000 seeded random 80/20 image splits on the official list; not author fold reconstruction or model score',
                    'heldout_images_each':n_test,'splits_with_group_overlap':sum(v>0 for v in counts),
                    'mean_test_images_from_groups_seen_in_train':round(sum(counts)/len(counts),3)},
                'entries':entries}

class ReleaseTail(io.RawIOBase):
    """Seekable view of the last 65,536 bytes of the exact known-length release."""
    total=139_363_701
    def __init__(self, path):
        self.data=path.read_bytes()
        if len(self.data)!=65_536: raise ValueError('unexpected tail length')
        self.position=0
    def tell(self): return self.position
    def seekable(self): return True
    def seek(self,n,whence=0):
        self.position=n+(0 if whence==0 else self.position if whence==1 else self.total)
        return self.position
    def read(self,n=-1):
        start=self.position-(self.total-len(self.data))
        if start<0: raise ValueError('requested bytes outside manifest tail')
        b=self.data[start:] if n<0 else self.data[start:start+n]
        self.position+=len(b)
        return b

def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('archive',type=Path);p.add_argument('--fixture',action='store_true');p.add_argument('--include-members',action='store_true')
    p.add_argument('--release-tail',action='store_true'); args=p.parse_args()
    if args.release_tail and args.fixture: p.error('release tail is not a fixture')
    out=audit(ReleaseTail(args.archive) if args.release_tail else args.archive,not args.fixture)
    if args.release_tail and out['list_sha256'] != {'illegal':'6beda14a41abb6860cade9d4d39b2e11c719204cb35629d6df7ec9d2097eaee7','legal':'d8fef5003ce481ba962a2cd979da86c33d025fdc336bbc9f2bd4da6916f4034d'}:
        raise ValueError('published release list checksum mismatch')
    if not args.include_members: del out['entries']
    print(json.dumps(out,sort_keys=True,indent=2))
if __name__=='__main__': main()
