import {zipSync,strToU8} from 'fflate';
import sources from '../generated/local-runner.json';
import {parseJSON} from '../../shared/workspace';
import type {Row} from '../repositories/workspace';
export function localKit(dataset:Row,snapshot:Row|undefined,version:string,selectedConfig?:string,qualityThreshold=dataset.quality_threshold??.8){
 const config=parseJSON(selectedConfig??dataset.analysis_config);
 const files:Record<string,Uint8Array>={};for(const [name,text] of Object.entries(sources))files[name]=strToU8(text);
 files['config.json']=strToU8(JSON.stringify(config,null,2));
 files['dataset.json']=strToU8(JSON.stringify({qualityThreshold,id:dataset.id,name:dataset.name,snapshotId:snapshot?.id,sha256:snapshot?.checksum??null,bytes:snapshot?.bytes,version,source:parseJSON(dataset.source_spec),dataLimits:parseJSON<any>(snapshot?.provenance).provenance?.limits?{maxFiles:Math.max(parseJSON<any>(snapshot?.provenance).provenance.limits.maxFiles??100000,(parseJSON<any>(snapshot?.provenance).provenance.limits.maxImages??10000)+1),maxExtractedBytes:parseJSON<any>(snapshot?.provenance).provenance.limits.maxSnapshotBytes}:undefined},null,2));
 files['README.txt']=strToU8(`Feasibility local runner · ${version}\n\nDataset: ${dataset.name}\nSnapshot: ${snapshot?.id??'legacy'}\n\n1. Download this dataset separately from its dataset page. Keep dataset.zip beside run.py.\n2. Install Python 3.11.\n3. python3 -m venv .venv\n4. Activate: source .venv/bin/activate (Windows: .venv\\Scripts\\activate)\n5. python -m pip install -r requirements.txt\n6. python run.py dataset.zip --output results\n\nThe first run downloads official ImageNet model weights. Dataset and results stay on your computer. No app credentials are included and results are not uploaded. Fast screening uses frozen ResNet-18 features and a ridge classifier; full ResNet-152 fine-tuning remains available. The selected protocol is in config.json and results.json. config.json preserves the selected settings and base time limit. With promising-v1, completed validation can earn one extra base budget (eight hours maximum total); holdout results never qualify a run. Exact image duplicates are removed, existing splits are ignored, and results include the same five-fold selection and holdout evaluation as Cloudflare. Platform/library numerical differences can affect scores.\n`);
 return zipSync(files,{level:6});
}
