import json,os,sys,tempfile,threading,unittest,urllib.request,urllib.error
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import server
class ServerTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();server.WORK=Path(self.tmp.name);server.STATE={'status':'idle'}
        self.http=server.ThreadingHTTPServer(('127.0.0.1',0),server.Handler)
        self.thread=threading.Thread(target=self.http.serve_forever,daemon=True);self.thread.start()
        self.base=f'http://127.0.0.1:{self.http.server_port}'
    def tearDown(self):self.http.shutdown();self.http.server_close();self.tmp.cleanup()
    def request(self,path,data=None,method=None):
        req=urllib.request.Request(self.base+path,data=data,method=method)
        with urllib.request.urlopen(req) as r:return r.status,json.load(r)
    def test_staging_and_idempotent_run(self):
        self.assertEqual(self.request('/dataset',b'zip','PUT')[1]['status'],'staged')
        payload={'runId':'abc','pullMode':True,'config':{'epochs':1,'maxRunSeconds':120}}
        with patch.object(server,'execute'):
            status,result=self.request('/run',json.dumps(payload).encode(),'POST')
            self.assertEqual(status,202)
            self.assertEqual(self.request('/run',json.dumps(payload).encode(),'POST')[0],200)
        self.assertEqual(server.validate_request(payload)['maxRunSeconds'],120)
    def test_events_cursor_and_incomplete_line(self):
        out=server.WORK/'output';out.mkdir();(out/'events.jsonl').write_text('{"event":"a"}\n{"event":"b"}\n{')
        result=self.request('/events?after=1')[1]
        self.assertEqual(result,{'events':[{'sequence':2,'event':{'event':'b'}}],'nextCursor':2})
    def test_reject_start_without_dataset(self):
        with self.assertRaises(urllib.error.HTTPError) as ctx:self.request('/run',json.dumps({'runId':'abc','pullMode':True}).encode(),'POST')
        self.assertEqual(ctx.exception.code,400)
    def test_reject_host(self):
        with patch.dict(os.environ,{'CALLBACK_ALLOWED_HOST':'example.com'}):
            with self.assertRaises(ValueError):server.validate_request({'runId':'a','callbackToken':'x'*32,'datasetUrl':'https://evil.com/x','callbackUrl':'https://example.com/y'})
if __name__=='__main__':unittest.main()
