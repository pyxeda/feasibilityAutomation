#!/usr/bin/env python3
"""Generate only synthetic images, then ZIP for pipeline execution smoke tests."""
import argparse, io, zipfile
from pathlib import Path
from PIL import Image
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--output',type=Path,default=Path('/tmp/feasibility-smoke.zip'))
a=parser.parse_args();a.output.parent.mkdir(parents=True,exist_ok=True)
with zipfile.ZipFile(a.output,'w',zipfile.ZIP_DEFLATED) as archive:
    for category,base in [('red',20),('blue',130)]:
        for i in range(10):
            buffer=io.BytesIO();Image.new('RGB',(32,32),(base+i,i,10)).save(buffer,format='PNG')
            split='train' if i<8 else 'test'
            archive.writestr(f'synthetic/{split}/{category}/{i:02}.png',buffer.getvalue())
print(f'{a.output}: 20 unique synthetic images, two classes, original splits to test warnings')
