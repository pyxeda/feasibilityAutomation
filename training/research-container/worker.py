"""Fixed internal entry point; run under isolated Python mode."""
import os,resource,sys
from pathlib import Path
p=Path(__file__).resolve().parent
sys.path.insert(0,str(p))
from research_probe import run,digest
root=Path(sys.argv[1]); a,m=sys.argv[2:4]
resource.setrlimit(resource.RLIMIT_FSIZE,(16_777_216,16_777_216))
resource.setrlimit(resource.RLIMIT_CPU,(175,175))
if digest(root/'manifest')!=m:sys.exit('manifest digest mismatch')
run(root/'archive',root/'manifest',root/'output',archive_sha256=a,allow_image_split=sys.argv[4:]==['--allow-image-split'])
