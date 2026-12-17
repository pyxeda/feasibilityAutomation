import http.client,json,tempfile,threading,time,unittest
from pathlib import Path
from research_probe import digest
from server import Server,State
import test_research_probe

J='a'*32; T='z'*32
class HTTP(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory(); self.p=Path(self.tmp.name)
  self.state=State(self.p,T,5)
  self.server=Server(('127.0.0.1',0),self.state)
  self.t=threading.Thread(target=self.server.serve_forever);self.t.start()
 def tearDown(self):
  self.server.shutdown(); self.t.join();self.server.server_close()
  self.state.kill();self.tmp.cleanup()
 def request(self,method,path,data=None,headers=None,auth=True):
  c=http.client.HTTPConnection(*self.server.server_address,timeout=10)
  headers=dict(headers or {})
  if auth:headers['Authorization']='Bearer '+T
  c.request(method,path,body=data,headers=headers)
  r=c.getresponse();b=r.read();c.close()
  return r.status,b
 def stage(self,n,path,job=J,sha=None):
  return self.request('PUT','/input/'+n,path.read_bytes(),{'X-Job-Id':job,'X-Content-SHA256':sha or digest(path)})[0]
 def run_job(self,z,m):
  cfg={'jobId':J,'archiveSha256':digest(z),'manifestSha256':digest(m),'allowImageSplit':False}
  self.assertEqual(202,self.request('POST','/run',json.dumps(cfg).encode())[0])
  deadline=time.monotonic()+8
  while time.monotonic()<deadline:
   result=json.loads(self.request('GET','/status')[1])
   if result['status'] in ('failed','complete'):return result
   time.sleep(.03)
  self.fail('status did not reach terminal')
 def test_roundtrip_and_output_gating(self):
  self.assertEqual(200,self.request('GET','/health',auth=False)[0])
  self.assertEqual(401,self.request('GET','/status',auth=False)[0])
  self.assertEqual('idle',json.loads(self.request('GET','/status')[1])['status'])
  self.assertEqual(409,self.request('GET','/artifacts/results.json')[0])
  self.assertEqual(404,self.request('GET','/artifacts/../worker.log')[0])
  z,m=test_research_probe.Probe().fixture(self.p)
  self.assertEqual(422,self.stage('archive',z,sha='0'*64))
  self.assertFalse((self.p/'archive.partial').exists())
  self.assertEqual(200,self.stage('archive',z))
  self.assertEqual(200,self.stage('archive',z))
  self.assertEqual(409,self.stage('manifest',m,job='c'*32))
  self.assertEqual(200,self.stage('manifest',m))
  r=self.run_job(z,m);self.assertEqual('complete',r['status'],r)
  self.assertEqual(J,r['jobId'])
  body=json.loads(self.request('GET','/artifacts/results.json')[1])
  self.assertEqual(8,body['test_n'])
  self.assertEqual(digest(z),body['archive_sha256'])
  self.assertEqual(200,self.request('GET','/artifacts/predictions.csv')[0])
  self.assertEqual(409,self.stage('archive',z))
 def test_failed_experiment(self):
  z,m=test_research_probe.Probe().fixture(self.p,dupe=True)
  self.assertEqual(200,self.stage('archive',z))
  self.assertEqual(200,self.stage('manifest',m))
  self.assertEqual('probe_rejected_or_failed',self.run_job(z,m)['error'])
  self.assertEqual(409,self.request('GET','/artifacts/results.json')[0])
 def test_hard_timeout(self):
  self.state.timeout=.001
  z,m=test_research_probe.Probe().fixture(self.p)
  self.assertEqual(200,self.stage('archive',z));self.assertEqual(200,self.stage('manifest',m))
  self.assertEqual('execution_timeout',self.run_job(z,m)['error'])
  self.assertIsNotNone(self.state.proc.poll())
if __name__=='__main__':unittest.main()
