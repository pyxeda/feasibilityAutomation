"""Reproduce a saved feasibility configuration on a downloaded dataset snapshot."""
import argparse, hashlib, json, os, signal, subprocess, sys, tempfile, time
from pathlib import Path
from engine import safe_extract, run_experiment

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('dataset', type=Path)
    parser.add_argument('--output', type=Path, default=Path('results'))
    parser.add_argument('--config', type=Path, default=Path(__file__).with_name('config.json'))
    parser.add_argument('--worker', action='store_true', help=argparse.SUPPRESS)
    args = parser.parse_args()
    config = json.loads(args.config.read_text())
    if not args.worker:
        command=[sys.executable,__file__,str(args.dataset),'--output',str(args.output),'--config',str(args.config),'--worker']
        timeout=config['maxRunSeconds']*(2 if config.get('timeExtensionPolicy')=='promising-v1' else 1)
        with subprocess.Popen(command,start_new_session=os.name=='posix') as process:
            try:code=process.wait(timeout=timeout)
            except (subprocess.TimeoutExpired,KeyboardInterrupt):
                if os.name=='posix':
                    try:os.killpg(process.pid,signal.SIGKILL)
                    except ProcessLookupError:pass
                else:process.kill()
                process.wait()
                raise
            if code:raise subprocess.CalledProcessError(code,command)
        return
    started=time.monotonic()
    manifest_path=Path(__file__).with_name('dataset.json')
    manifest=json.loads(manifest_path.read_text()) if manifest_path.exists() else {}
    expected=manifest.get('sha256')
    if expected and args.dataset.is_file():
        digest=hashlib.sha256()
        with args.dataset.open('rb') as source:
            for chunk in iter(lambda:source.read(1024*1024),b''):digest.update(chunk)
        if digest.hexdigest()!=expected:raise ValueError('Dataset checksum does not match the selected snapshot')
    def run(root):
        args.output.mkdir(parents=True,exist_ok=True)
        with (args.output/'log.jsonl').open('w') as log:
            def event(e):
                line=json.dumps(e);print(line,flush=True);log.write(line+'\n');log.flush()
            run_experiment(root,args.output,config,event,data_limits=manifest.get('dataLimits'),quality_threshold=manifest.get('qualityThreshold',.8),budget_seconds=config['maxRunSeconds']-(time.monotonic()-started))
    if args.dataset.is_dir():run(args.dataset)
    else:
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);safe_extract(args.dataset,root,manifest.get('dataLimits'));run(root)
if __name__=='__main__':main()
