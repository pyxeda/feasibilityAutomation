import json,sys,time
from pathlib import Path
from fetcher import fetch_dataset
from runner import send_json,log_failure

def main(path):
    payload=json.loads(path.read_text());work=path.parent;output=work/'output';output.mkdir(exist_ok=True)
    def emit(kind,**data):
        event={'timestamp':time.time(),'phase':'fetch','event':kind,**data}
        with (output/'events.jsonl').open('a') as stream:stream.write(json.dumps(event,allow_nan=False)+'\n')
    try:
        result=fetch_dataset(payload,work,emit)
        send_json(payload,{'runId':payload['runId'],'status':'completed','result':result})
    except Exception as exc:
        log_failure(work,exc)
        send_json(payload,{'runId':payload['runId'],'status':'failed','error':str(exc)[:1000]})
        raise
if __name__=='__main__':main(Path(sys.argv[1]))
