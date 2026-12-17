"""Private, single-use image research probe transport. No outbound networking."""
import argparse,hashlib,hmac,json,os,re,signal,subprocess,sys,tempfile,threading,time
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
from research_probe import MAX_ARCHIVE
JOB=re.compile(r'(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})')
SHA=re.compile(r'[a-f0-9]{64}')
ROUTE=re.compile(r'/(?:input/(archive|manifest)|artifacts/(results[.]json|predictions[.]csv|split[.]csv))')
ART={'results.json':1_000_000,'predictions.csv':12_000_000,'split.csv':2_000_000}
SIZE={'archive':MAX_ARCHIVE,'manifest':512_000}
class Fault(Exception):
 def __init__(self,code,message):self.code,self.message=code,message
class State:
 def __init__(self,root,token,timeout=180):
  self.root=Path(root);self.token=token;self.timeout=timeout;self.lock=threading.RLock()
  self.job=None;self.files={};self.status='staging';self.error=None;self.proc=None
 def claim(self,job):
  if self.job is None:self.job=job
  if self.job!=job:raise Fault(409,'container_reserved')
 def stage(self,job,name,reader,length,sha):
  if not isinstance(length,int) or not 0<length<=SIZE[name]:raise Fault(413,'input_size')
  if not isinstance(sha,str) or not SHA.fullmatch(sha):raise Fault(400,'expected_sha256')
  with self.lock:
   self.claim(job)
   if self.status!='staging':raise Fault(409,'job_already_started')
   if name in self.files:
    if self.files[name]==sha:return
    raise Fault(409,'input_immutable')
   tgt=self.root/(name+'.partial'); final=self.root/name
   h=hashlib.sha256();left=length;deadline=time.monotonic()+180
   try:
    with open(tgt,'xb') as f:
     while left:
      if time.monotonic()>deadline:raise Fault(408,'upload_deadline')
      try:b=reader(min(left,262144))
      except (TimeoutError,OSError):raise Fault(408,'upload_interrupted') from None
      if not b or len(b)>left:raise Fault(400,'incomplete_input')
      f.write(b);h.update(b);left-=len(b)
    if not hmac.compare_digest(h.hexdigest(),sha):raise Fault(422,'input_digest_mismatch')
    tgt.replace(final);self.files[name]=sha
   finally:tgt.unlink(missing_ok=True)
 def start(self,job,options):
  if type(options) is not dict or set(options)!={'archive_sha256','manifest_sha256','allow_image_split'} or type(options['allow_image_split']) is not bool:raise Fault(400,'run_options')
  with self.lock:
   self.claim(job)
   if self.files!={k:options[k+'_sha256'] for k in SIZE}:raise Fault(409,'inputs_not_pinned')
   if self.status!='staging':return
   self.status='running'
   threading.Thread(target=self.execute,args=(options,),daemon=True).start()
 def execute(self,opts):
  try:
   cmd=[sys.executable,'-I',str(Path(__file__).with_name('worker.py')),str(self.root),opts['archive_sha256'],opts['manifest_sha256']]
   if opts['allow_image_split']:cmd+=['--allow-image-split']
   with open(self.root/'worker.log','xb') as log:
    self.proc=subprocess.Popen(cmd,stdin=subprocess.DEVNULL,stdout=log,stderr=subprocess.STDOUT,start_new_session=True,cwd=self.root,
         env={'PATH':os.defpath,'OPENBLAS_NUM_THREADS':'1','OMP_NUM_THREADS':'1','HOME':str(self.root)})
    try:code=self.proc.wait(timeout=self.timeout)
    except subprocess.TimeoutExpired:
     self.kill()
     raise Fault(408,'execution_timeout')
   if code!=0:raise Fault(422,'probe_rejected_or_failed')
   root=self.root/'output'
   for name,max_size in ART.items():
    q=root/name
    if not q.is_file() or q.is_symlink() or not 0<q.stat().st_size<=max_size:raise Fault(500,'invalid_artifact')
   r=json.loads((root/'results.json').read_text())
   if r['archive_sha256']!=opts['archive_sha256'] or r['manifest_sha256']!=opts['manifest_sha256'] or any(filehash(root/k)!=r['artifacts'][k] for k in ('predictions.csv','split.csv')):raise Fault(500,'invalid_artifact_digest')
   with self.lock:self.status='complete'
  except Exception as e:
   with self.lock:self.status='failed';self.error=e.message if isinstance(e,Fault) else 'execution_fault'
  finally:
   self.kill()
   for k in SIZE:(self.root/k).unlink(missing_ok=True)
 def kill(self):
  p=self.proc
  if p is not None:
   try:os.killpg(p.pid,signal.SIGKILL)
   except ProcessLookupError:pass
   p.wait()
 def snapshot(self,job):
  with self.lock:
   if job is not None and self.job!=job:raise Fault(404,'unknown_job')
   return {'jobId':self.job,'status':self.status if self.job else 'idle','inputs':dict(self.files),'error':self.error}
def filehash(path):
 with open(path,'rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
class API(BaseHTTPRequestHandler):
 def setup(self):
  self.request.settimeout(8)
  super().setup()
 def log_message(self,*args):pass
 def dispatch(self):
  s=self.server.state
  if self.command=='GET' and self.path=='/health':return self.reply(200,{'ok':True})
  supplied=self.headers.get_all('Authorization',[])
  if len(supplied)!=1 or not hmac.compare_digest(supplied[0].encode('utf-8'),b'Bearer '+s.token.encode('ascii')):raise Fault(401,'unauthorized')
  if self.headers.get('Transfer-Encoding') is not None:raise Fault(400,'transfer_encoding_not_supported')
  m=ROUTE.fullmatch(self.path)
  if self.command=='PUT' and m and m[1] in SIZE:
   ids=self.headers.get_all('X-Job-Id',[])
   if len(ids)!=1 or not JOB.fullmatch(ids[0]):raise Fault(400,'job_id_required')
   sha=self.headers.get_all('X-Content-SHA256',[])
   s.stage(ids[0],m[1],self.rfile.read1,self.length(SIZE[m[1]]),sha[0] if len(sha)==1 else None)
   return self.reply(200,s.snapshot(ids[0]))
  if self.command=='POST' and self.path=='/run':
   l=self.length(1024);remaining=l;data=b'';deadline=time.monotonic()+15
   while remaining:
    if time.monotonic()>deadline:raise Fault(408,'body_deadline')
    b=self.rfile.read1(remaining)
    if not b:raise Fault(400,'bad_body')
    data+=b;remaining-=len(b)
   def pairs(items):
    d={}
    for k,v in items:
     if k in d:raise ValueError('duplicate key')
     d[k]=v
    return d
   try:opt=json.loads(data,object_pairs_hook=pairs)
   except (ValueError,UnicodeError):raise Fault(400,'bad_json') from None
   if type(opt) is not dict or set(opt)!={'jobId','archiveSha256','manifestSha256','allowImageSplit'}:raise Fault(400,'run_options')
   job=opt['jobId']
   if not isinstance(job,str) or not JOB.fullmatch(job):raise Fault(400,'bad_job_id')
   s.start(job,{'archive_sha256':opt['archiveSha256'],'manifest_sha256':opt['manifestSha256'],'allow_image_split':opt['allowImageSplit']})
   return self.reply(202,s.snapshot(job))
  if self.command=='GET' and self.path=='/status':return self.reply(200,s.snapshot(None))
  if self.command=='GET' and m and m[2] in ART:
   act=m[2]
   if s.snapshot(None)['status']!='complete':raise Fault(409,'artifact_not_ready')
   q=s.root/'output'/act
   self.send_response(200);self.send_header('Content-Type','application/json' if act.endswith('.json') else 'text/csv')
   self.send_header('Content-Length',str(q.stat().st_size));self.send_header('Cache-Control','no-store');self.end_headers()
   with open(q,'rb') as f:
    while b:=f.read(262144):self.wfile.write(b)
   return
  raise Fault(404,'not_found')
 def length(self,cap):
  h=self.headers.get_all('Content-Length',[])
  if len(h)!=1 or not re.fullmatch(r'[0-9]{1,10}',h[0]):raise Fault(411,'content_length_required')
  if not 0<int(h[0])<=cap:raise Fault(413,'input_size')
  return int(h[0])
 def reply(self,code,body):
  b=json.dumps(body,separators=(',',':')).encode()
  self.send_response(code);self.send_header('Content-Type','application/json');self.send_header('Cache-Control','no-store')
  self.send_header('Content-Length',str(len(b)));self.end_headers();self.wfile.write(b)
 def handle_method(self):
  self.close_connection=True
  try:self.dispatch()
  except Fault as e:self.reply(e.code,{'error':e.message})
  except (TimeoutError,ConnectionError):pass
  except Exception:self.reply(500,{'error':'internal_fault'})
 do_GET=do_POST=do_PUT=handle_method
class Server(ThreadingHTTPServer):
 request_queue_size=4
 daemon_threads=True
 def __init__(self,addr,state):
  self.state=state
  self.connections=threading.BoundedSemaphore(4)
  super().__init__(addr,API)
 def process_request(self,request,peer):
  if not self.connections.acquire(blocking=False):
   self.shutdown_request(request);return
  try:super().process_request(request,peer)
  except Exception:self.connections.release();raise
 def process_request_thread(self,*args):
  try:super().process_request_thread(*args)
  finally:self.connections.release()

if __name__=='__main__':
 p=argparse.ArgumentParser();p.add_argument('--port',type=int,default=8080);a=p.parse_args()
 token=os.environ.pop('RESEARCH_PROBE_TOKEN','')
 if not re.fullmatch(r'[A-Za-z0-9_-]{32,128}',token):sys.exit('missing strong RESEARCH_PROBE_TOKEN')
 os.umask(0o077)
 with tempfile.TemporaryDirectory(prefix='probe-') as tmp:
  s=State(tmp,token)
  def stop(*_):raise KeyboardInterrupt
  signal.signal(signal.SIGTERM,stop)
  with Server(('0.0.0.0',a.port),s) as server:
   try:server.serve_forever()
   except KeyboardInterrupt:pass
   finally:s.kill()
