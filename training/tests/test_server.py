import json,os,sys,tempfile,threading,unittest,urllib.request,urllib.error
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import server, runner, subprocess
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
    def test_fetch_starts_without_upload_and_uses_budget(self):
        payload={'runId':'fetch-1','pullMode':True,'source':{'provider':'huggingface','repository':'owner/data'},'limits':{'maxSeconds':120}}
        with patch.object(server,'execute') as execute:
            status,result=self.request('/fetch',json.dumps(payload).encode(),'POST')
            self.assertEqual(status,202)
            for _ in range(20):
                if execute.called:break
                import time;time.sleep(.01)
            called=execute.call_args.args[0]
            self.assertEqual(called['kind'],'fetch');self.assertEqual(called['maxRunSeconds'],120)
    def test_events_cursor_and_incomplete_line(self):
        out=server.WORK/'output';out.mkdir();(out/'events.jsonl').write_text('{"event":"a"}\n{"event":"b"}\n{')
        result=self.request('/events?after=1')[1]
        self.assertEqual(result,{'events':[{'sequence':2,'event':{'event':'b'}}],'nextCursor':2})
    def test_reject_start_without_dataset(self):
        with self.assertRaises(urllib.error.HTTPError) as ctx:self.request('/run',json.dumps({'runId':'abc','pullMode':True}).encode(),'POST')
        self.assertEqual(ctx.exception.code,400)
    def test_extraction_failure_is_logged(self):
        payload={'runId':'bad','pullMode':True,'workDirectory':str(server.WORK),'config':{}}
        request=server.WORK/'request.json';request.write_text(json.dumps(payload))
        (server.WORK/'dataset.zip').write_bytes(b'not a zip')
        with self.assertRaises(Exception):runner.main(request)
        event=json.loads((server.WORK/'output/events.jsonl').read_text().strip())
        self.assertEqual(event['event'],'failed')
        self.assertEqual(json.loads((server.WORK/'terminal.json').read_text())['status'],'failed')
    def test_watchdog_failure_is_logged_and_partial_line_repaired(self):
        out=server.WORK/'output';out.mkdir();(out/'events.jsonl').write_text('{"event":"prior"}\n{"incomplete":')
        payload={'runId':'timeout','pullMode':True,'workDirectory':str(server.WORK),'maxRunSeconds':60,'config':{}}
        with patch.object(server.subprocess,'Popen') as popen,patch.object(server.os,'killpg') as killpg:
            popen.return_value.wait.side_effect=[subprocess.TimeoutExpired('runner',60),0]
            server.execute(payload)
            if os.name=='posix':
                killpg.assert_called_once_with(popen.return_value.pid,server.signal.SIGKILL)
                self.assertTrue(popen.call_args.kwargs['start_new_session'])
            else:popen.return_value.kill.assert_called_once()
        events=[json.loads(x) for x in (out/'events.jsonl').read_text().splitlines()]
        self.assertEqual([e['event'] for e in events],['prior','failed'])
        self.assertEqual(server.STATE['status'],'failed')
    def test_watchdog_continues_only_promising_majority_once(self):
        from test_time_budget import CONFIG,folds
        for count,score,terminal in [(6,.8,True),(5,.9,False),(6,.74,False),(6,.8,False)]:
            with self.subTest(count=count,score=score,terminal=terminal):
                out=server.WORK/'output';out.mkdir(exist_ok=True)
                (out/'events.jsonl').write_text(''.join(json.dumps(e)+'\n' for e in folds(count,score)))
                payload={'runId':'continue','pullMode':True,'workDirectory':str(server.WORK),'maxRunSeconds':60,'analysisDeadline':1060,'config':CONFIG,'qualityThreshold':.8}
                eligible=count>5 and score>=.75
                waits=[subprocess.TimeoutExpired('runner',60),0] if terminal or not eligible else [subprocess.TimeoutExpired('runner',60),subprocess.TimeoutExpired('runner',60),0]
                with patch.object(server.subprocess,'Popen') as popen,patch.object(server.time,'time',return_value=1000),patch.object(server.os,'killpg') as killpg:
                    popen.return_value.wait.side_effect=waits
                    server.execute(payload)
                    self.assertEqual((killpg if os.name=='posix' else popen.return_value.kill).called,not terminal)
                    self.assertEqual(server.STATE['status'],'completed' if terminal else 'failed')
                    if eligible:self.assertEqual(popen.return_value.wait.call_args_list[1].kwargs['timeout'],120)
                (server.WORK/'terminal.json').unlink(missing_ok=True)
    def test_reject_host(self):
        with patch.dict(os.environ,{'CALLBACK_ALLOWED_HOST':'example.com'}):
            with self.assertRaises(ValueError):server.validate_request({'runId':'a','callbackToken':'x'*32,'datasetUrl':'https://evil.com/x','callbackUrl':'https://example.com/y'})
    def test_analysis_deadline_requires_a_finite_timestamp(self):
        for deadline in [True,'tomorrow',float('nan'),float('inf')]:
            with self.assertRaisesRegex(ValueError,'analysis deadline'):
                server.validate_request({'runId':'a','pullMode':True,'config':{},'analysisDeadline':deadline})
        self.assertEqual(server.validate_request({'runId':'a','pullMode':True,'config':{},'analysisDeadline':123.5})['analysisDeadline'],123.5)
if __name__=='__main__':unittest.main()
