import io,json,sys,tempfile,unittest,zipfile
from pathlib import Path
from unittest.mock import patch, MagicMock
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from PIL import Image
import pyarrow as pa
import pyarrow.parquet as pq
from fetcher import validate_fetch,validate_url,normalize_rows,parquet_rows,fetch_dataset,Downloader
from engine import safe_extract,inspect_dataset

def image_bytes(color):
    out=io.BytesIO();Image.new('RGB',(16,16),color).save(out,format='PNG');return out.getvalue()

def request():return {'runId':'test','pullMode':True,'source':{'provider':'huggingface','repository':'owner/data'},'limits':{'maxImages':20,'maxDownloadBytes':10000000,'maxSeconds':60}}

class FetchTests(unittest.TestCase):
    def test_source_and_budget_validation(self):
        self.assertEqual(validate_fetch(request())['maxRunSeconds'],60)
        for source in [{'provider':'other','repository':'o/d'},{'provider':'kaggle','repository':'../local'},{'provider':'huggingface','repository':'o/d','revision':'../main'}]:
            with self.assertRaises(ValueError):validate_fetch({**request(),'source':source})
        for key,value in [('maxDownloadBytes',101*1024**3),('maxImages',100001),('maxSeconds',14401)]:
            p=request();p['limits'][key]=value
            with self.assertRaises(ValueError):validate_fetch(p)
    def test_new_fetch_defaults(self):
        p=validate_fetch({'runId':'test','pullMode':True,'source':{'provider':'kaggle','repository':'owner/data'}})
        self.assertEqual(p['limits'],{'maxDownloadBytes':20*1024**3,'maxImages':2000,'maxSeconds':1800,'maxFiles':100000,'maxExtractedBytes':1024**3,'maxSnapshotBytes':1024**3})
    def test_large_transfer_budget_and_disk_guard(self):
        response=MagicMock();response.headers={'Content-Length':str(2*1024**3)};response.read.side_effect=[b'123',b''];response.__enter__.return_value=response
        fetch=Downloader({'maxDownloadBytes':20*1024**3,'maxSeconds':1800,'maxFiles':100000,'maxExtractedBytes':1024**3,'maxSnapshotBytes':1024**3})
        fetch.opener=MagicMock();fetch.opener.open.return_value=response
        with tempfile.TemporaryDirectory() as root,patch('fetcher.shutil.disk_usage',return_value=MagicMock(free=30*1024**3)):
            self.assertEqual(fetch.download('https://www.kaggle.com/data',Path(root)/'data'),3)
        with tempfile.TemporaryDirectory() as root,patch('fetcher.shutil.disk_usage',return_value=MagicMock(free=1024**3)):
            with self.assertRaisesRegex(ValueError,'Insufficient container disk'):fetch.download('https://www.kaggle.com/data',Path(root)/'data')
    def test_recovery_archive_limits_remain_bounded_and_safe(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);archive=root/'source.zip'
            with zipfile.ZipFile(archive,'w') as z:
                for i in range(21):z.writestr(f'class/{i}.txt',b'x'*100)
            with self.assertRaisesRegex(ValueError,'too many files'):safe_extract(archive,root/'bad',{'maxFiles':20})
            with self.assertRaisesRegex(ValueError,'extraction limit'):safe_extract(archive,root/'bad',{'maxFiles':30,'maxExtractedBytes':1024})
            safe_extract(archive,root/'ok',{'maxFiles':30,'maxExtractedBytes':4096})
            self.assertEqual(len(list((root/'ok/class').iterdir())),21)
            with zipfile.ZipFile(archive,'w') as z:z.writestr('../escape.png',b'x')
            with self.assertRaisesRegex(ValueError,'Unsafe archive path'):safe_extract(archive,root/'unsafe',{'maxFiles':500000,'maxExtractedBytes':4*1024**3})
        for key,value in [('maxFiles',500001),('maxExtractedBytes',4*1024**3+1),('maxSnapshotBytes',True)]:
            p=request();p['limits'][key]=value
            with self.assertRaises(ValueError):validate_fetch(p)

    def test_host_allowlist(self):
        for url in ['http://huggingface.co/a','https://127.0.0.1/a','https://huggingface.co.evil.test/a','https://user:pass@huggingface.co/a','https://localhost/a','https://storage.googleapis.com:444/a']:
            with self.assertRaises(ValueError):validate_url(url)
        validate_url('https://cas-bridge.xethub.hf.co/x')
    def test_sampling_is_per_class_and_provenance_preserved(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);rows=[]
            for category,base in [('first',10),('second',100)]:
                for i in range(20):
                    path=root/f'{category}{i}.png';path.write_bytes(image_bytes((base+i,0,0)));rows.append({'path':str(path),'category':category})
            events=[];result=normalize_rows(rows,root/'output',request()['limits'],{'originalSplits':['train','test']},lambda *args,**kwargs:events.append((args,kwargs)))
            self.assertEqual(result['imageCount'],20);self.assertEqual(result['provenance']['selectedCategoryCounts'],{'first':10,'second':10});self.assertTrue(result['provenance']['sampling'])
            safe_extract(root/'output/dataset.zip',root/'extracted')
            self.assertTrue((root/'extracted/_feasibility_source.json').exists())
            self.assertEqual(len(inspect_dataset(root/'extracted')[0]),20)
    def test_normalized_snapshot_budget_can_be_overridden(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);rows=[]
            for c,base in [('a',10),('b',100)]:
                for i in range(10):
                    path=root/f'{c}{i}.png';path.write_bytes(image_bytes((base+i,i,0)));rows.append({'path':str(path),'category':c})
            limits={**request()['limits'],'maxSnapshotBytes':1024,'maxExtractedBytes':65536}
            with self.assertRaisesRegex(ValueError,'snapshot byte budget'):normalize_rows(rows,root/'limited',limits,{},lambda *a,**k:None)
            limits['maxSnapshotBytes']=65536
            result=normalize_rows(rows,root/'recovered',limits,{},lambda *a,**k:None)
            self.assertEqual(result['imageCount'],20)

    def test_parquet_embedded_images_and_labels(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);raw=root/'raw';raw.mkdir()
            rows=[{'image':{'bytes':image_bytes((i+20,0,0)),'path':None},'label':i//10} for i in range(20)]
            table=pa.Table.from_pylist(rows).replace_schema_metadata({b'huggingface':json.dumps({'info':{'features':{'image':{'_type':'Image'},'label':{'_type':'ClassLabel','names':['cats','dogs']}}}}).encode()})
            path=root/'train-00000.parquet';pq.write_table(table,path)
            data,splits=parquet_rows([path],raw,{})
            self.assertEqual(len(data),20);self.assertEqual({r['category'] for r in data},{'cats','dogs'});self.assertEqual(splits,['train'])
    def test_external_parquet_urls_rejected(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);path=root/'data.parquet';pq.write_table(pa.Table.from_pylist([{'image':{'bytes':None,'path':'https://evil.test/a.png'},'label':0}]),path)
            with self.assertRaisesRegex(ValueError,'external image'):parquet_rows([path],root,{})
    def test_kaggle_zip_end_to_end_without_network(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);work=root/'work';work.mkdir();archive=root/'source.zip'
            with zipfile.ZipFile(archive,'w') as z:
                for category,base in [('cats',10),('dogs',100)]:
                    for i in range(12):z.writestr(f'{"train" if i<10 else "test"}/{category}/{i}.png',image_bytes((base+i,0,0)))
            def download(self,url,path,max_file=None):Path(path).write_bytes(archive.read_bytes());self.total+=archive.stat().st_size
            payload=request();payload['source']={'provider':'kaggle','repository':'owner/data'}
            with patch.object(Downloader,'json',return_value={'licenseName':'CC0','currentVersionNumber':1}),patch.object(Downloader,'download',download):
                result=fetch_dataset(payload,work,lambda *a,**kw:None)
            self.assertEqual(result['kind'],'fetch');self.assertEqual(result['imageCount'],20);self.assertEqual(result['provenance']['license'],'CC0');self.assertEqual(result['provenance']['originalSplits'],[]);self.assertEqual(result['provenance']['sourcePartition']['training'],'train');self.assertEqual(result['provenance']['sourcePartition']['excludedTest'],'test');self.assertEqual(result['provenance']['sourcePartition']['excludedTestImages'],4)
    def test_converted_parquet_rejects_unverifiable_custom_revision(self):
        payload=request();payload['source']['revision']='custom'
        with tempfile.TemporaryDirectory() as d,patch.object(Downloader,'json',return_value={'siblings':[],'sha':'a'*40}) as metadata,patch.object(Downloader,'download') as download:
            with self.assertRaisesRegex(ValueError,'custom revision'):fetch_dataset(payload,Path(d),lambda *a,**kw:None)
            self.assertEqual(metadata.call_count,1);download.assert_not_called()
    def test_multiple_archives_rejected_before_download(self):
        with tempfile.TemporaryDirectory() as d,patch.object(Downloader,'json',return_value={'siblings':[{'rfilename':'train.zip'},{'rfilename':'test.zip'}]}),patch.object(Downloader,'download') as download:
            with self.assertRaisesRegex(ValueError,'Multiple ZIP'):fetch_dataset(request(),Path(d),lambda *a,**kw:None)
            download.assert_not_called()
    def test_hf_gated_fails_before_download(self):
        with tempfile.TemporaryDirectory() as d,patch.object(Downloader,'json',return_value={'gated':True}),patch.object(Downloader,'download') as download:
            with self.assertRaisesRegex(ValueError,'gated'):fetch_dataset(request(),Path(d),lambda *a,**kw:None)
            download.assert_not_called()
if __name__=='__main__':unittest.main()

class PreflightTests(unittest.TestCase):
    def test_unsupported_schema_and_over_budget_sources_never_download(self):
        cases=[('huggingface',{'cardData':{'dataset_info':{'features':[{'name':'image','dtype':'image'},{'name':'caption','dtype':'string'}]}}},'classification label'),('huggingface',{'tags':['task_categories:text-classification']},'image classification'),('kaggle',{'totalBytes':20000000},'byte budget'),('kaggle',{'resources':[{'name':'data.csv'}]},'supported images')]
        for provider,metadata,message in cases:
            payload=request();payload['source']['provider']=provider
            with tempfile.TemporaryDirectory() as d,patch.object(Downloader,'json',return_value=metadata),patch.object(Downloader,'download') as download:
                with self.assertRaisesRegex(ValueError,message):fetch_dataset(payload,Path(d),lambda *a,**kw:None)
                download.assert_not_called()
    def test_shard_sizes_checked_before_any_shard_download(self):
        metadata={'siblings':[{'rfilename':'data/train.parquet','size':20000000}]}
        with tempfile.TemporaryDirectory() as d,patch.object(Downloader,'json',return_value=metadata),patch.object(Downloader,'download') as download:
            with self.assertRaisesRegex(ValueError,'byte budget'):fetch_dataset(request(),Path(d),lambda *a,**kw:None)
            download.assert_not_called()
