"""Internal Container service; reachable only through the authenticated Worker binding."""
import json, math, time, os, re, shutil, signal, subprocess, sys, tempfile, threading, urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from runner import send_json, log_failure
from engine import validate_config, validate_data_limits
from fetcher import HARD_BYTES, validate_fetch
STATE={'status':'idle'}
LOCK=threading.Lock()
WORK=Path(tempfile.mkdtemp(prefix='feasibility-'))
ARTIFACTS={'model.pt':'model.pt','manifest.json':'manifest.json','results.json':'results.json','log.jsonl':'events.jsonl','dataset.zip':'dataset.zip','fetch.json':'fetch.json'}

def validate_request(payload):
    run_id=payload.get('runId','')
    if not isinstance(run_id,str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,100}',run_id): raise ValueError('Invalid runId')
    if payload.get('pullMode') is not True:
        token=payload.get('callbackToken','')
        if not isinstance(token,str) or not 32<=len(token)<=4096: raise ValueError('Invalid callback token')
        allowed=os.environ.get('CALLBACK_ALLOWED_HOST','')
        if not allowed: raise ValueError('CALLBACK_ALLOWED_HOST is not configured')
        for key in ('datasetUrl','callbackUrl'):
            url=urllib.parse.urlsplit(payload.get(key,''))
            if url.scheme!='https' or url.hostname!=allowed or url.username or url.password or url.port not in (None,443) or url.fragment:
                raise ValueError(f'{key} must use configured HTTPS Worker host')
    seconds=payload.get('maxRunSeconds',payload.get('config',{}).get('maxRunSeconds',14400))
    payload['config']=validate_config(payload.get('config',{}))
    if isinstance(seconds,bool) or not isinstance(seconds,int) or not 60<=seconds<=14400: raise ValueError('maxRunSeconds must be 60–14400')
    payload['maxRunSeconds']=seconds
    deadline=payload.get('analysisDeadline')
    if deadline is not None and (isinstance(deadline,bool) or not isinstance(deadline,(float,int)) or not math.isfinite(deadline)):raise ValueError('Invalid analysis deadline')
    payload['dataLimits']=validate_data_limits(payload.get('dataLimits'))
    threshold=payload.get('qualityThreshold',.8)
    if isinstance(threshold,bool) or not isinstance(threshold,(int,float)) or not 0<=threshold<=1:raise ValueError('Invalid quality threshold')
    payload['qualityThreshold']=threshold
    return payload

def execute(payload):
    global STATE
    path=WORK/'request.json';path.write_text(json.dumps(payload));path.chmod(0o600)
    try:
        process=subprocess.Popen([sys.executable,str(Path(__file__).with_name('fetch_runner.py' if payload.get('kind')=='fetch' else 'runner.py')),str(path)],stdout=subprocess.DEVNULL,start_new_session=os.name=='posix')
        base_deadline=min(time.time()+payload['maxRunSeconds'],payload.get('analysisDeadline',float('inf')))
        try:
            try:code=process.wait(timeout=max(0,base_deadline-time.time()))
            except subprocess.TimeoutExpired:
                from time_budget import evidence
                events=[]
                log=WORK/'output/events.jsonl'
                if log.exists():
                    for line in log.read_text().splitlines():
                        try:events.append(json.loads(line))
                        except json.JSONDecodeError:break
                eligible=payload.get('kind')!='fetch' and evidence(events,payload.get('config',{}),payload.get('qualityThreshold',.8))
                if not eligible:raise
                # Exactly one extension; a stuck native call is still killed at this hard deadline.
                code=process.wait(timeout=max(0,base_deadline+payload['maxRunSeconds']-time.time()))
        except subprocess.TimeoutExpired:
            if os.name=='posix':
                try:os.killpg(process.pid,signal.SIGKILL)
                except ProcessLookupError:pass
            else:process.kill()
            process.wait();raise TimeoutError('Job exceeded wall-clock limit (including any earned extension)')
        if (WORK/'terminal.json').exists():
            terminal=json.loads((WORK/'terminal.json').read_text())
            with LOCK: STATE=terminal
        elif code: raise RuntimeError('Training failed; inspect stored event log')
        else:
            with LOCK: STATE={'runId':payload['runId'],'status':'completed'}
    except Exception as exc:
        log_failure(WORK, exc)
        terminal={'runId':payload['runId'],'status':'failed','error':str(exc)}
        try: send_json(payload,terminal)
        except Exception: print('Failed to deliver terminal failure callback',file=sys.stderr)
        with LOCK: STATE=terminal

class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def respond(self,status,data):
        body=json.dumps(data).encode();self.send_response(status);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(body)));self.end_headers();self.wfile.write(body)
    def do_GET(self):
        path=urllib.parse.urlsplit(self.path)
        if path.path=='/health': return self.respond(200,{'ok':True})
        if path.path=='/status': return self.respond(200,STATE)
        if path.path=='/events':
            try: after=max(0,int(urllib.parse.parse_qs(path.query).get('after',['0'])[0]))
            except ValueError: return self.respond(400,{'error':'Invalid cursor'})
            log=WORK/'output/events.jsonl'; events=[]
            if log.exists():
                for sequence,line in enumerate(log.read_text().splitlines(),1):
                    if sequence<=after: continue
                    try: item=json.loads(line)
                    except json.JSONDecodeError: break # Concurrent writer; retry next poll.
                    events.append({'sequence':sequence,'event':item})
                    if len(events)>=100: break
            return self.respond(200,{'events':events,'nextCursor':events[-1]['sequence'] if events else after})
        if path.path.startswith('/artifacts/'):
            name=path.path.removeprefix('/artifacts/')
            if name not in ARTIFACTS: return self.respond(404,{'error':'Unknown artifact'})
            artifact=WORK/'output'/ARTIFACTS[name]
            if not artifact.is_file(): return self.respond(404,{'error':'Artifact not ready'})
            self.send_response(200);self.send_header('Content-Type','application/octet-stream');self.send_header('Content-Length',str(artifact.stat().st_size));self.end_headers()
            with artifact.open('rb') as stream: shutil.copyfileobj(stream,self.wfile,1024**2)
            return
        self.respond(404,{'error':'Not found'})
    def do_PUT(self):
        global STATE
        if self.path!='/dataset': return self.respond(404,{'error':'Not found'})
        try:
            size=int(self.headers.get('Content-Length','0'))
            if not 0<size<=4*1024**3: raise ValueError('Dataset ZIP must be 1 byte–4 GiB')
            with LOCK:
                if STATE['status'] in ('running','uploading'): return self.respond(409,{'error':'Container is busy'})
                STATE={'status':'uploading'}
            # A new upload explicitly replaces the completed run's ephemeral staging.
            for item in WORK.iterdir():
                if item.is_dir(): shutil.rmtree(item)
                else: item.unlink()
            with (WORK/'dataset.zip.part').open('wb') as dest:
                remaining=size
                while remaining:
                    chunk=self.rfile.read(min(1024**2,remaining))
                    if not chunk: raise ValueError('Incomplete upload')
                    dest.write(chunk);remaining-=len(chunk)
            (WORK/'dataset.zip.part').rename(WORK/'dataset.zip')
            with LOCK: STATE={'status':'staged'}
            self.respond(200,{'status':'staged','bytes':size})
        except (ValueError,OSError) as exc:
            with LOCK: STATE={'status':'failed','error':str(exc)}
            self.respond(400,{'error':str(exc)})
    def do_POST(self):
        global STATE
        if self.path not in ('/run','/fetch'): return self.respond(404,{'error':'Not found'})
        try:
            size=int(self.headers.get('Content-Length','0'))
            if not 0<size<=65536: raise ValueError('Invalid request size')
            raw=json.loads(self.rfile.read(size))
            fetching=self.path=='/fetch'
            payload=validate_fetch(raw) if fetching else validate_request(raw)
            with LOCK:
                if STATE.get('runId')==payload['runId']: return self.respond(200,STATE)
                if STATE['status'] in ('running','uploading'): return self.respond(409,{'error':'Container is busy'})
                if not fetching and payload.get('pullMode') and STATE['status']!='staged': raise ValueError('Upload dataset first')
                if fetching:
                    for item in WORK.iterdir():
                        if item.is_dir():shutil.rmtree(item)
                        else:item.unlink()
                    payload['kind']='fetch'
                payload['workDirectory']=str(WORK)
                STATE={'runId':payload['runId'],'status':'running'}
            threading.Thread(target=execute,args=(payload,),daemon=True).start()
            self.respond(202,{'runId':payload['runId'],'status':'running'})
        except (ValueError,TypeError,KeyError) as exc: self.respond(400,{'error':str(exc)})

if __name__=='__main__': ThreadingHTTPServer(('0.0.0.0',8080),Handler).serve_forever()
