import json, sys, time, urllib.request, urllib.parse, uuid
from pathlib import Path
from engine import MAX_BYTES, safe_extract, run_experiment

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs): raise ValueError('Redirects are not allowed')
OPENER=urllib.request.build_opener(NoRedirect)

def log_failure(work, error):
    """Keep terminal failures visible even before dataset inspection creates a log."""
    output=Path(work)/'output';output.mkdir(parents=True,exist_ok=True)
    log=output/'events.jsonl'
    # A killed subprocess can leave a partial last line. Preserve complete events.
    if log.exists():
        data=log.read_bytes()
        if data and not data.endswith(b'\n'):
            log.write_bytes(data[:data.rfind(b'\n')+1])
    entry={'timestamp':time.time(),'event':'failed','error':str(error)[:1000]}
    with log.open('a') as stream: stream.write(json.dumps(entry,allow_nan=False)+'\n')
    return entry

def send_json(payload,data):
    if payload.get('pullMode'):
        if data.get('status') in ('completed','failed'):
            (Path(payload['workDirectory'])/'terminal.json').write_text(json.dumps(data,allow_nan=False))
        return
    data.setdefault('eventId',str(uuid.uuid4()))
    request=urllib.request.Request(payload['callbackUrl'],data=json.dumps(data,allow_nan=False).encode(),method='POST',headers={'Authorization':'Bearer '+payload['callbackToken'],'Content-Type':'application/json'})
    for attempt in range(4):
        try:
            with OPENER.open(request,timeout=30) as response:
                if not 200<=response.status<300: raise RuntimeError('Callback rejected')
            return
        except Exception:
            if attempt==3: raise
            time.sleep(2**attempt)

def upload_artifact(payload,path,name):
    if payload.get('pullMode'): return
    origin=urllib.parse.urlsplit(payload['callbackUrl'])
    url=urllib.parse.urlunsplit((origin.scheme,origin.netloc,f'/internal/runs/{payload["runId"]}/artifacts/{name}','',''))
    # urllib streams a file object with explicit Content-Length rather than copying a checkpoint into RAM.
    for attempt in range(4):
        try:
            with path.open('rb') as content:
                request=urllib.request.Request(url,data=content,method='PUT',headers={'Authorization':'Bearer '+payload['callbackToken'],'Content-Type':'application/octet-stream','Content-Length':str(path.stat().st_size)})
                with OPENER.open(request,timeout=180) as response:
                    if not 200<=response.status<300: raise RuntimeError('Artifact upload rejected')
            return
        except Exception:
            if attempt==3: raise
            time.sleep(2**attempt)

def main(path):
    started=time.monotonic()
    payload=json.loads(path.read_text());work=path.parent;output=work/'output';output.mkdir()
    try:
        request=None if payload.get('pullMode') else urllib.request.Request(payload['datasetUrl'],headers={'Authorization':'Bearer '+payload['callbackToken']})
        if not payload.get('pullMode'):
            with OPENER.open(request,timeout=120) as response, (work/'dataset.zip').open('wb') as dest:
                count=0
                while chunk:=response.read(1024**2):
                    count+=len(chunk)
                    if count>MAX_BYTES: raise ValueError('Dataset archive exceeds 100 MiB')
                    dest.write(chunk)
        safe_extract(work/'dataset.zip',work/'dataset',payload.get('dataLimits'))
        def event(item):
            send_json(payload,{'runId':payload['runId'],'status':'running','event':item})
            upload_artifact(payload,output/'events.jsonl','log.jsonl')
        remaining=min(payload.get('maxRunSeconds',14400)-(time.monotonic()-started),payload.get('analysisDeadline',time.time()+14400)-time.time())-10
        if remaining<15:raise TimeoutError('Insufficient time remains for analysis and artifact persistence')
        result=run_experiment(work/'dataset',output,payload['config'],event,data_limits=payload.get('dataLimits'),quality_threshold=payload.get('qualityThreshold',.8),budget_seconds=remaining)
        for name in ('model.pt','manifest.json','results.json'): upload_artifact(payload,output/name,name)
        upload_artifact(payload,output/'events.jsonl','log.jsonl')
        send_json(payload,{'runId':payload['runId'],'status':'completed','result':result})
    except Exception as exc:
        log_failure(work, exc)
        if (output/'events.jsonl').exists():
            try: upload_artifact(payload,output/'events.jsonl','log.jsonl')
            except Exception: pass
        send_json(payload,{'runId':payload['runId'],'status':'failed','error':str(exc)[:1000]})
        raise

if __name__=='__main__': main(Path(sys.argv[1]))
