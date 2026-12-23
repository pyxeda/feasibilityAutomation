import hashlib,io,json,sys,tempfile,unittest,zipfile
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from PIL import Image
from archive_sample import sample_zip
from fetcher import parquet_rows,normalize_rows,folder_rows
from engine import safe_extract
import pyarrow as pa
import pyarrow.parquet as pq

def png(i):
    b=io.BytesIO();Image.new('RGB',(12,12),(i%256,i//256,10)).save(b,format='PNG');return b.getvalue()
class ArchiveSamplingTests(unittest.TestCase):
    def fixture(self,root,csv=False):
        source=root/'source.zip'
        with zipfile.ZipFile(source,'w') as z:
            labels=[]
            for c in range(2):
                for i in range(40):
                    name=f'images/{c}-{i}.png' if csv else f'dataset/train/class{c}/{i}.png'
                    z.writestr(name,png(c*100+i));labels.append(f'{name},class{c}')
            if csv:z.writestr('labels.csv','filename,label\n'+'\n'.join(labels))
            z.writestr('irrelevant.bin',b'x'*100000)
        return source
    def test_sampling_precedes_extraction_and_is_balanced_reproducible(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);src=self.fixture(root);limits={'maxImages':20,'maxFiles':1000,'maxExtractedBytes':4096}
            with self.assertRaisesRegex(ValueError,'extraction limit'):safe_extract(src,root/'old',limits)
            identities=[]
            for n in range(2):
                p={};rows,splits=sample_zip(src,root/str(n),limits,p,lambda *a,**k:None)
                self.assertEqual(len(rows),20);self.assertEqual(splits,['train']);self.assertLess(p['archiveSampling']['extractedBytes'],4096)
                self.assertFalse((root/str(n)/'irrelevant.bin').exists())
                identities.append([(r['category'],Path(r['path']).read_bytes()) for r in rows])
            self.assertEqual(*identities)
    def build_split_manifest(self,root, *, bad_hash=False, narrow=False, no_train=False):
        archive=root/'wrapped.zip'
        manifest=['relative_path,canonical_label,split,sha256']
        with zipfile.ZipFile(archive,'w') as z:
            def add(path,label,split,data,checksum=None):
                z.writestr(path,data)
                manifest.append(f'{path},{label},{split},{checksum or hashlib.sha256(data).hexdigest()}')
            for c in range(2):
                for i in range(12):
                    add(f'images_target_part{(i%2)+1}/{c}-{i}.png',f'leaf_{c}',
                        'external_primary' if no_train else 'target_train',png(120*c+i),'0'*64 if bad_hash and c==0 else None)
            add('images_e1_part1/repeated.png','leaf_0','external_primary',png(0))
            add('images_e1_part1/test.png','leaf_0','external_primary',png(850))
            add('images_target_part1/dev.png','leaf_0','target_development',png(851))
            add('samples/figure.png','leaf_1','sample',png(852))
            if narrow:add('images_target_part1/rare.png','rare','target_train',png(999))
            z.writestr('samples/unlisted_preview.png',png(900))
            z.writestr('image_manifest.csv','\n'.join(manifest))
            z.writestr('results/historical.csv','filename,label\nnot-in-the-archive.png,irrelevant\n')
        return archive

    def test_author_manifest_recovers_classes_and_preserves_partitions(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);p=self.build_split_manifest(root,narrow=True);data={}
            rows,splits=sample_zip(p,root/'sample',{'maxImages':24},data,lambda *a,**k:None)
            self.assertEqual(splits,[])
            self.assertEqual(len(rows),22)
            self.assertEqual({r['category'] for r in rows},{'leaf_0','leaf_1'})
            scope=data['sourcePartition']
            self.assertEqual(scope['crossSplitHashRowsQuarantined'],1)
            self.assertEqual(scope['excludedSmallClasses'],{'rare':1})
            self.assertEqual(scope['excludedTestImages'],4)
            self.assertEqual(scope['unlistedImagesExcluded'],1)
            self.assertNotIn(png(0),[Path(r['path']).read_bytes() for r in rows])

    def test_manifest_checksum_or_missing_train_never_falls_back_to_folders(self):
        for options,error in [({'bad_hash':True},'does not match the author manifest checksum'),
                              ({'no_train':True},'evaluation-only audit')]:
            with tempfile.TemporaryDirectory() as tmp:
                root=Path(tmp);p=self.build_split_manifest(root,**options)
                with self.assertRaisesRegex(ValueError,error):
                    sample_zip(p,root/'sample',{'maxImages':24},{},lambda *a,**k:None)

    def test_csv_budget_counts_only_manifests_and_streams_above_old_cap(self):
        from archive_sample import csv_labels
        with tempfile.TemporaryDirectory() as temp:
            archive_path=Path(temp)/'metadata.zip'
            with zipfile.ZipFile(archive_path,'w') as z:
                z.writestr('report.csv','metric,text\n'+('stage,'+'x'*1000+'\n')*33000)
                z.writestr('labels.csv','filename,label,notes\n'+('a.png,ripe,'+'n'*1000+'\n')*9000)
            with zipfile.ZipFile(archive_path) as z:
                labels,manifests=csv_labels(z,{i.filename:i for i in z.infolist()},['a.png'])
            self.assertEqual((labels,manifests),({'a.png':'ripe'},['labels.csv']))

    def test_recognized_manifests_share_an_explicit_budget(self):
        from archive_sample import csv_labels
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as temp:
            archive_path=Path(temp)/'metadata.zip'
            with zipfile.ZipFile(archive_path,'w') as z:
                z.writestr('first.csv','filename,label\na.png,ripe\n')
                z.writestr('second.csv','filename,label\na.png,ripe\n')
            with patch('archive_sample.MANIFEST_BYTES',40),zipfile.ZipFile(archive_path) as z:
                with self.assertRaisesRegex(ValueError,'CSV label metadata exceeds'):
                    csv_labels(z,{i.filename:i for i in z.infolist()},['a.png'])

    def test_csv_labels_skip_unlabeled_files_and_survive_snapshot(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);src=self.fixture(root,True)
            with zipfile.ZipFile(src,'a') as z:z.writestr('test/unlabeled.png',png(200))
            provenance={};rows,_=sample_zip(src,root/'raw',{'maxImages':20},provenance,lambda *a,**k:None)
            self.assertEqual(provenance['archiveSampling']['unlabeledImagesSkipped'],1)
            result=normalize_rows(rows,root/'out',{'maxImages':20},provenance,lambda *a,**k:None)
            self.assertEqual(result['imageCount'],20);self.assertEqual(result['provenance']['archiveSampling']['labelManifests'],['labels.csv'])
    def test_unselected_unsafe_entries_and_duplicate_pixels_still_fail(self):
        for bad in ['../escape.bin','/absolute.bin','x/../../bad.bin']:
            with tempfile.TemporaryDirectory() as d:
                root=Path(d);src=self.fixture(root)
                with zipfile.ZipFile(src,'a') as z:z.writestr(bad,b'x')
                with self.assertRaisesRegex(ValueError,'Unsafe'):sample_zip(src,root/'out',{'maxImages':20},{},lambda *a,**k:None)
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);src=root/'duplicate.zip'
            with zipfile.ZipFile(src,'w') as z:
                for c in ['a','b']:
                    for i in range(10):z.writestr(f'{c}/{i}.png',png(i))
            with self.assertRaisesRegex(ValueError,'conflicting'):sample_zip(src,root/'out',{'maxImages':20},{},lambda *a,**k:None)
    def test_conflicting_pixels_are_quarantined_refilled_and_reported(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);src=root/'mixed.zip'
            with zipfile.ZipFile(src,'w') as z:
                for c,base in [('a',10),('b',50)]:
                    z.writestr(f'{c}/a-conflict.png',png(8))
                    z.writestr(f'{c}/b-conflict.png',png(8))
                    for i in range(10):z.writestr(f'{c}/unique-{i}.png',png(base+i))
            p={};events=[]
            rows,_=sample_zip(src,root/'sample',{'maxImages':20},p,lambda x,**kw:events.append((x,kw)))
            self.assertEqual(len(rows),20)
            self.assertEqual(p['conflictingLabelRepair']['groups'],1)
            self.assertGreaterEqual(p['conflictingLabelRepair']['samplesExcluded'],2)
            self.assertEqual(set(p['conflictingLabelRepair']['excludedByCategory']),{'a','b'})
            self.assertTrue(all(Path(r['path']).read_bytes()!=png(8) for r in rows))
            self.assertTrue(any(k=='warning' and 'labels were not guessed' in v['message'] for k,v in events))
            r=normalize_rows(rows,root/'out',{'maxImages':20},p,lambda *a,**k:None)
            with zipfile.ZipFile(root/'out'/'dataset.zip') as z:
                self.assertEqual(json.loads(z.read('_feasibility_source.json'))['conflictingLabelRepair']['groups'],1)
            self.assertEqual(r['imageCount'],20)

    def test_public_folder_uses_the_same_cleanup(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d)
            for c,base in [('a',10),('b',50)]:
                (root/c).mkdir()
                (root/c/'conflict.png').write_bytes(png(9))
                for i in range(10):(root/c/f'{i}.png').write_bytes(png(base+i))
            rows,_=folder_rows(root,{'maxImages':22})
            self.assertEqual(len(rows),22)
            result=normalize_rows(rows,root/'out',{'maxImages':22},{},lambda *a,**k:None)
            self.assertEqual(result['imageCount'],20)
            self.assertEqual(result['provenance']['conflictingLabelRepair']['samplesExcluded'],2)

    def test_csv_conflicts_ambiguity_and_symlinks_are_rejected(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);src=self.fixture(root,True)
            with zipfile.ZipFile(src,'a') as z:z.writestr('other.csv','filename,label\nimages/0-0.png,wrong')
            with self.assertRaisesRegex(ValueError,'Conflicting CSV'):sample_zip(src,root/'out',{'maxImages':20},{},lambda *a,**k:None)
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);src=self.fixture(root);link=zipfile.ZipInfo('unselected-link');link.external_attr=0o120777<<16
            with zipfile.ZipFile(src,'a') as z:z.writestr(link,'/etc/passwd')
            with self.assertRaisesRegex(ValueError,'symlinks'):sample_zip(src,root/'out',{'maxImages':20},{},lambda *a,**k:None)
    def test_selected_byte_cap_is_enforced(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);src=self.fixture(root)
            with self.assertRaisesRegex(ValueError,'extraction limit'):sample_zip(src,root/'out',{'maxImages':80,'maxExtractedBytes':1024},{},lambda *a,**k:None)
    def test_ambiguous_manifest_and_unselected_zip_bomb_are_rejected(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);src=self.fixture(root)
            with zipfile.ZipFile(src,'a') as z:z.writestr('labels.csv','filename,label\n0.png,class0')
            with self.assertRaisesRegex(ValueError,'ambiguous'):sample_zip(src,root/'out',{'maxImages':20},{},lambda *a,**k:None)
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);src=self.fixture(root)
            with zipfile.ZipFile(src,'a',compression=zipfile.ZIP_DEFLATED) as z:z.writestr('unused.bin',b'x'*(2*1024**2))
            with self.assertRaisesRegex(ValueError,'compression ratio'):sample_zip(src,root/'out',{'maxImages':20},{},lambda *a,**k:None)
    def test_parquet_samples_before_materializing_all_images(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);raw=root/'raw';raw.mkdir();src=root/'train.parquet';p={}
            pq.write_table(pa.Table.from_pylist([{'image':{'bytes':png(i)},'category':str(i//40)} for i in range(80)]),src,row_group_size=8)
            rows,_=parquet_rows([src],raw,{}, {'maxImages':20,'maxFiles':20,'maxExtractedBytes':4096},p)
            self.assertEqual(len(rows),20);self.assertEqual(p['parquetSampling']['sourceRows'],80)
            self.assertLess(sum(Path(r['path']).stat().st_size for r in rows),4096)

class WrappedPartitionRegressionTests(unittest.TestCase):
    def test_kaggle_wrappers_are_not_labels_and_sources_test_images_stay_out(self):
        from engine import inspect_dataset
        with tempfile.TemporaryDirectory() as d:
            root=Path(d); source=root/'source.zip'
            with zipfile.ZipFile(source,'w') as z:
                for partition,base in [('RESIZED_DATASET',0),('RESIZED_TESTING_DATA',500)]:
                    for label in range(10):
                        for j in range(10):
                            z.writestr(f'provider/{partition}/Class {label}/{j}.png',png(base+label*10+j))
            with zipfile.ZipFile(source) as z: z.extractall(root/'local')
            provenance={}
            rows,_=sample_zip(source,root/'sample',{'maxImages':100},provenance,lambda *a,**k:None)
            local_rows,inspection=inspect_dataset(root/'local')
            self.assertEqual({row['category'] for row in rows},{f'Class {i}' for i in range(10)})
            self.assertEqual({row['category'] for row in local_rows},{f'Class {i}' for i in range(10)})
            self.assertEqual(provenance['sourcePartition']['excludedTestImages'],100)
            self.assertEqual(inspection['sourcePartition']['excludedTestImages'],100)
            self.assertEqual(len(rows),100)
            self.assertEqual(len(local_rows),100)
            self.assertTrue(all(Path(row['path']).read_bytes() in {png(i) for i in range(100)} for row in rows))

    def test_mismatched_wrapped_partitions_fail_closed(self):
        from engine import wrapped_source_split
        with self.assertRaisesRegex(ValueError,'same class directories'):
            wrapped_source_split(['Resized Dataset/a/a.png','Resized Dataset/b/b.png','Resized Testing Dataset/a/a.png','Resized Testing Dataset/c/c.png'])
        self.assertIsNone(wrapped_source_split(['cats/day/a.png','dogs/day/b.png']))

    def test_unpaired_nested_wrappers_and_third_partition_require_subset(self):
        from engine import wrapped_source_split
        with self.assertRaisesRegex(ValueError,'choose one labeled dataset subset'):
            wrapped_source_split(['Training Dataset/Training Dataset/Fire/fire1.jpg','fire-dataset/Not Fire/other.jpg'])
        training=['train/Fire/a.jpg','train/Not Fire/b.jpg']
        testing=['test/Fire/c.jpg','test/Not Fire/d.jpg']
        result=wrapped_source_split(training+testing)
        self.assertEqual(result['trainingLabels'],dict(zip(training,['Fire','Not Fire'])))
        self.assertEqual(result['excludedTestImages'],2)
        with self.assertRaisesRegex(ValueError,'without additional folders'):
            wrapped_source_split(training+testing+['validation/Fire/e.jpg'])
