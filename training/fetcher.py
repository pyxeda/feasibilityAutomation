"""Bounded public Kaggle/Hugging Face ingestion. Never executes dataset code."""
from __future__ import annotations
import hashlib, io, json, math, random, re, shutil, time, urllib.error, urllib.parse, urllib.request, zipfile
from collections import Counter
from preflight import check_metadata, check_file_sizes
import resource, sys
from public_zip import public_url, download_zip
from archive_sample import sample_zip, folder_labels
from pathlib import Path
from PIL import Image, ImageOps
from engine import IMAGE_EXTENSIONS, MAX_EXTRACTED_BYTES, safe_extract, inspect_dataset, SPLIT

HARD_BYTES=1024**3
MAX_DOWNLOAD_BYTES=100*1024**3
REPOSITORY=re.compile(r'^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}/[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$')
REVISION=re.compile(r'^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$')
ALLOWED_HOSTS={'huggingface.co','hf.co','us.aws.cdn.hf.co','eu.aws.cdn.hf.co','cdn-lfs.huggingface.co','cdn-lfs-us-1.huggingface.co','cdn-lfs-eu-1.huggingface.co','cas-bridge.xethub.hf.co','cas-server.xethub.hf.co','transfer.xethub.hf.co','www.kaggle.com','kaggle.com','storage.googleapis.com'}

def validate_url(url):
    parsed=urllib.parse.urlsplit(url)
    if parsed.scheme!='https' or parsed.hostname not in ALLOWED_HOSTS or parsed.username or parsed.password or parsed.port not in (None,443) or parsed.fragment:
        raise ValueError('Download or redirect does not use an approved public provider HTTPS host')
    return url

class SafeRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,req,fp,code,msg,headers,newurl):
        validate_url(newurl)
        return super().redirect_request(req,fp,code,msg,headers,newurl)


def validate_fetch(payload):
    if payload.get('pullMode') is not True: raise ValueError('Public fetching requires internal pull mode')
    if not re.fullmatch(r'[A-Za-z0-9_-]{1,100}',payload.get('runId','')): raise ValueError('Invalid runId')
    source=payload.get('source',{})
    if source.get('provider') not in ('kaggle','huggingface','zip'): raise ValueError('Unsupported provider')
    if source.get('provider')=='zip':public_url(source.get('repository',''))
    elif not REPOSITORY.fullmatch(source.get('repository','')): raise ValueError('Repository must be owner/name')
    if not REVISION.fullmatch(source.get('revision','main')): raise ValueError('Invalid revision')
    for key in ('subset','imageColumn','labelColumn'):
        value=source.get(key)
        if value is not None and (not isinstance(value,str) or not re.fullmatch(r'[A-Za-z0-9_.-]{1,100}',value)): raise ValueError(f'Invalid {key}')
    limits=payload.get('limits',{})
    for key,default,low,high in [('maxDownloadBytes',20*1024**3,1024,MAX_DOWNLOAD_BYTES),('maxImages',2000,20,100000),('maxSeconds',1800,60,14400),('maxFiles',100000,20,500000),('maxExtractedBytes',1024**3,1024,4*1024**3),('maxSnapshotBytes',1024**3,1024,4*1024**3)]:
        value=limits.get(key,default)
        if isinstance(value,bool) or not isinstance(value,int) or not low<=value<=high: raise ValueError(f'{key} must be {low}–{high}')
        limits[key]=value
    payload['limits']=limits;payload['maxRunSeconds']=limits['maxSeconds'];return payload

class Downloader:
    def __init__(self,limits):
        self.limits=limits;self.total=0;self.started=time.monotonic();self.opener=urllib.request.build_opener(SafeRedirect)
    def check_time(self):
        if time.monotonic()-self.started>self.limits['maxSeconds']: raise ValueError('Public download time limit exceeded')
    def download(self,url,path,max_file=None):
        validate_url(url);self.check_time()
        request=urllib.request.Request(url,headers={'User-Agent':'Schovia-Feasibility/1.0','Accept-Encoding':'identity'})
        try:
            with self.opener.open(request,timeout=60) as response, Path(path).open('wb') as dest:
                length=response.headers.get('Content-Length')
                if length and int(length)>min(max_file or MAX_DOWNLOAD_BYTES,self.limits['maxDownloadBytes']-self.total): raise ValueError('Download byte budget exceeded; increase configured limit or choose a smaller dataset')
                if length and int(length)>max(0,shutil.disk_usage(Path(path).parent).free-512*1024**2): raise ValueError('Insufficient container disk for source archive; choose a smaller source or subset')
                count=0
                while chunk:=response.read(1024**2):
                    self.check_time();self.total+=len(chunk);count+=len(chunk)
                    if self.total>self.limits['maxDownloadBytes'] or count>(max_file or MAX_DOWNLOAD_BYTES): raise ValueError('Download byte budget exceeded; no partial dataset will be reported as complete')
                    if shutil.disk_usage(Path(path).parent).free<len(chunk)+512*1024**2: raise ValueError('Insufficient container disk for source archive; choose a smaller source or subset')
                    dest.write(chunk)
                return count
        except urllib.error.HTTPError as exc:
            if exc.code in (401,403): raise ValueError('Dataset is gated/private or requires credentials/terms acceptance; public-only ingestion cannot continue') from None
            if exc.code==404: raise ValueError('Public dataset or requested revision was not found') from None
            raise ValueError(f'Provider returned HTTP {exc.code}') from None
    def json(self,url,path):
        self.download(url,path,8*1024**2)
        try:return json.loads(Path(path).read_text())
        except (UnicodeError,json.JSONDecodeError):raise ValueError('Provider did not return public JSON metadata; authentication or unsupported source') from None


def normalize_rows(rows,output,limits,provenance,emit):
    """Validate pixels, deduplicate, then sample equally by category if requested cap binds."""
    unique={}; observed={}; conflicts=set(); rejected=0;expanded=0
    Image.MAX_IMAGE_PIXELS=40_000_000
    for row in rows:
        try:
            with Image.open(row['path']) as image:
                if image.width*image.height>40_000_000: raise ValueError('Image pixel limit exceeded')
                image=ImageOps.exif_transpose(image).convert('RGB')
                digest=hashlib.sha256(str(image.size).encode()+image.tobytes()).hexdigest()
        except Exception:rejected+=1;continue
        label=row['category'];observed.setdefault(digest,Counter())[label]+=1
        if digest in conflicts:continue
        if digest in unique:
            if unique[digest]['category']!=label:
                conflicts.add(digest);unique.pop(digest)
            continue
        expanded+=Path(row['path']).stat().st_size
        if expanded>limits.get('maxExtractedBytes',MAX_EXTRACTED_BYTES):raise ValueError('Decoded dataset file budget exceeds configured extracted-byte limit')
        unique[digest]={**row,'sha256':digest}
    if conflicts:
        excluded=Counter()
        for digest in conflicts:excluded.update(observed[digest])
        repair={'policy':'exclude all observed copies of exact decoded images with inconsistent labels','groups':len(conflicts),'samplesExcluded':sum(excluded.values()),'excludedByCategory':dict(sorted(excluded.items()))}
        provenance['conflictingLabelRepair']=repair
        emit('warning',message='Excluded exact decoded-image groups with conflicting category labels; labels were not guessed',**repair)
    groups={}
    for row in unique.values():groups.setdefault(row['category'],[]).append(row)
    counts={c:len(v) for c,v in groups.items()}
    if len(groups)<2 or (conflicts and any(c not in groups for v in observed.values() for c in v)) or min(counts.values(),default=0)<10:raise ValueError('Fetched dataset requires at least two categories and ten unique decodable images per category after label cleanup')
    if len(groups)>1000:raise ValueError('V1 supports at most 1000 categories to bound cross-validation metric size')
    selected=list(unique.values());sampling=None
    if len(selected)>limits['maxImages']:
        quota=limits['maxImages']//len(groups)
        if quota<10:raise ValueError('Image limit cannot retain ten images per category; increase maxImages')
        selected=[];rng=random.Random(42)
        for category in sorted(groups):
            group=sorted(groups[category],key=lambda r:r['sha256']);rng.shuffle(group);selected.extend(group[:quota])
        sampling={'method':'deterministic per-class random sample','seed':42,'maxPerCategory':quota,'before':len(unique),'after':len(selected)}
        emit('warning',message='Image cap applied by per-class random sampling, not first-N rows',sampling=sampling)
    output.mkdir(parents=True,exist_ok=True)
    archive=output/'dataset.zip';mapping={c:f'class_{i:04d}' for i,c in enumerate(sorted(groups))}
    provenance.update(originalCategoryCounts=counts,selectedCategoryCounts=dict(Counter(r['category'] for r in selected)),categoryDirectoryMapping={v:k for k,v in mapping.items()},sampling=sampling,rejectedImages=rejected)
    normalized_bytes=0
    with zipfile.ZipFile(archive,'w',zipfile.ZIP_DEFLATED) as z:
        for index,row in enumerate(selected):
            # Normalize through Pillow to avoid carrying arbitrary non-image archive data.
            buffer=io.BytesIO()
            with Image.open(row['path']) as img:ImageOps.exif_transpose(img).convert('RGB').save(buffer,format='PNG')
            if buffer.tell()>100*1024**2:raise ValueError('Normalized image exceeds 100 MiB per-file limit')
            normalized_bytes+=buffer.tell()
            if normalized_bytes>limits.get('maxSnapshotBytes',HARD_BYTES):raise ValueError('Normalized dataset extracted images exceed configured snapshot byte budget')
            if shutil.disk_usage(output).free<buffer.tell()+512*1024**2:raise ValueError('Insufficient container disk for normalized snapshot')
            z.writestr(f"{mapping[row['category']]}/{index:06d}.png",buffer.getvalue())
            if archive.stat().st_size>limits.get('maxSnapshotBytes',HARD_BYTES):raise ValueError('Normalized dataset ZIP exceeds configured snapshot byte budget')
        z.writestr('_feasibility_source.json',json.dumps(provenance,ensure_ascii=False))
    if archive.stat().st_size>limits.get('maxSnapshotBytes',HARD_BYTES):raise ValueError('Normalized dataset ZIP exceeds configured snapshot byte budget')
    digest=hashlib.sha256()
    with archive.open('rb') as stream:
        for chunk in iter(lambda:stream.read(1024**2),b''):digest.update(chunk)
    return {'sha256':digest.hexdigest(),'kind':'fetch','imageCount':len(selected),'categoryCount':len(groups),'zipBytes':archive.stat().st_size,'provenance':provenance,'warnings':(['Image limit applied; see sampling details'] if sampling else [])+(['Source test partition excluded and not scored; internal holdout only'] if provenance.get('sourcePartition') else [])+(['Existing source splits/folds will be ignored by training'] if provenance.get('originalSplits') else [])}


def folder_rows(root,limits=None):
    rows,info=inspect_dataset(root,limits,preserve_for_public_normalization=True)
    return rows,info['existingSplits']


def parquet_rows(files,root,source,limits=None,provenance=None):
    """Scan bounded label columns, then materialize only a seeded class-balanced sample."""
    limits=limits or {}
    import pyarrow.parquet as pq
    metadata=[];groups={};splits=set();total_rows=0
    for file in files:
        pf=pq.ParquetFile(file);total_rows+=pf.metadata.num_rows
        if total_rows>500000:raise ValueError('Parquet label scan exceeds 500000-row safety budget; choose a subset')
        if any(pf.metadata.row_group(i).total_byte_size>limits.get('maxExtractedBytes',HARD_BYTES) for i in range(pf.metadata.num_row_groups)):
            raise ValueError('Parquet row-group expansion exceeds safety budget')
        features={};meta=pf.schema_arrow.metadata or {}
        if b'huggingface' in meta:
            try:features=json.loads(meta[b'huggingface']).get('info',{}).get('features',{})
            except (json.JSONDecodeError,UnicodeError):pass
        image_col=source.get('imageColumn') or next((k for k,v in features.items() if v.get('_type')=='Image'),None) or 'image'
        label_col=source.get('labelColumn') or next((k for k,v in features.items() if v.get('_type')=='ClassLabel'),None) or next((k for k in ('label','category','class') if k in pf.schema_arrow.names),'label')
        if image_col not in pf.schema_arrow.names or label_col not in pf.schema_arrow.names:raise ValueError('Parquet needs explicit image and classification label columns')
        names=features.get(label_col,{}).get('names',[])
        def label_value(value):
            if isinstance(value,bool) or not isinstance(value,(int,str)):raise ValueError('Only single-label classification datasets are supported')
            if isinstance(value,int) and names:
                if not 0<=value<len(names):raise ValueError('ClassLabel index out of range')
                value=names[value]
            value=str(value)
            if not value or len(value)>200:raise ValueError('Invalid category label')
            return value
        file_index=len(metadata);offset=0
        for batch in pf.iter_batches(batch_size=1024,columns=[label_col]):
            for record in batch.to_pylist():
                label=label_value(record[label_col]);groups.setdefault(label,[]).append((file_index,offset));offset+=1
                if len(groups)>1000:raise ValueError('V1 supports at most 1000 categories')
        metadata.append((pf,image_col,label_col))
        match=re.search(r'(train|test|validation|val)(?:[-_/]|$)',file.name,re.I)
        if match:splits.add(match.group(1))
    if not groups:raise ValueError('No labeled Parquet images found')
    quota=min(limits.get('maxImages',2000)//len(groups),min(map(len,groups.values())))
    if quota<1:raise ValueError('Image limit cannot retain every category')
    selected={};rng=random.Random(42)
    for label in sorted(groups):
        entries=groups[label];rng.shuffle(entries)
        for key in entries[:quota]:selected[key]=label
    rows=[];written=0
    for file_index,(pf,image_col,label_col) in enumerate(metadata):
        offset=0
        for group in range(pf.metadata.num_row_groups):
            group_rows=pf.metadata.row_group(group).num_rows
            if not any((file_index,i) in selected for i in range(offset,offset+group_rows)):
                offset+=group_rows;continue
            for batch in pf.iter_batches(batch_size=8,columns=[image_col],row_groups=[group]):
                for record in batch.to_pylist():
                    label=selected.get((file_index,offset));offset+=1
                    if label is None:continue
                    value=record[image_col];content=value.get('bytes') if isinstance(value,dict) else value
                    if not isinstance(content,bytes):raise ValueError('Parquet contains external image paths/URLs, unsupported by public safe ingestion')
                    written+=len(content)
                    if len(content)>100*1024**2 or written>limits.get('maxExtractedBytes',HARD_BYTES):raise ValueError('Selected Parquet image bytes exceed extraction limit')
                    if len(content)>max(0,shutil.disk_usage(root).free-512*1024**2):raise ValueError('Insufficient container disk for selected Parquet images')
                    target=root/f'{len(rows):08d}.image';target.write_bytes(content);rows.append({'path':str(target),'category':label})
    if provenance is not None:provenance['parquetSampling']={'method':'seeded per-class sampling before image materialization','seed':42,'sourceRows':total_rows,'sourceCategoryCounts':{c:len(v) for c,v in groups.items()},'selectedImages':len(rows),'extractedBytes':written,'validationScope':'Selected image sample; label scan covers all bounded source rows'}
    return rows,sorted(splits)


def fetch_dataset(payload,work,emit):
    payload=validate_fetch(payload);source=payload['source'];limits=payload['limits'];provider=source['provider'];repo=source['repository']
    work=Path(work);downloads=work/'downloads';downloads.mkdir();raw=work/'raw';raw.mkdir();output=work/'output';output.mkdir(exist_ok=True)
    fetch=Downloader(limits);emit('fetch_started',source=source,limits=limits)
    provenance={'provider':provider,'repository':repo,'fetchedAt':time.time(),'license':None,'licenseVerified':False,'publicOnly':True,'executedDatasetCode':False,'originalSplits':[]}
    if provider=='kaggle':
        metadata=fetch.json(f'https://www.kaggle.com/api/v1/datasets/view/{repo}',downloads/'metadata.json')
        check_metadata(provider,metadata,source,limits,emit)
        provenance['sourceUrl']=f'https://www.kaggle.com/datasets/{repo}'
        provenance['license']=metadata.get('licenseName') or metadata.get('licenses')
        provenance['version']=metadata.get('currentVersionNumber')
        version=metadata.get('currentVersionNumber')
        suffix=f'?datasetVersionNumber={version}' if isinstance(version,int) and version>0 else ''
        fetch.download(f'https://www.kaggle.com/api/v1/datasets/download/{repo}{suffix}',downloads/'dataset.zip')
        rows,splits=sample_zip(downloads/'dataset.zip',raw,limits,provenance,emit)
    elif provider=='zip':
        provenance['sourceUrl']=repo
        provenance['resolvedUrl']=download_zip(repo,downloads/'dataset.zip',fetch)
        rows,splits=sample_zip(downloads/'dataset.zip',raw,limits,provenance,emit)
    else:
        revision=source.get('revision','main');encoded=urllib.parse.quote(revision,safe='')
        metadata=fetch.json(f'https://huggingface.co/api/datasets/{repo}/revision/{encoded}?blobs=true',downloads/'metadata.json')
        check_metadata(provider,metadata,source,limits,emit)
        provenance.update(sourceUrl=f'https://huggingface.co/datasets/{repo}',revision=metadata.get('sha') or revision,license=(metadata.get('cardData') or {}).get('license'))
        if isinstance(metadata.get('sha'),str) and re.fullmatch(r'[a-fA-F0-9]{40,64}',metadata['sha']):encoded=metadata['sha']
        # The public repository metadata gives the complete sibling list without executing a loader.
        siblings=metadata.get('siblings',[])
        if not isinstance(siblings,list) or len(siblings)>limits['maxFiles']:raise ValueError('Repository listing exceeds safety limit')
        names=[x.get('rfilename','') for x in siblings if isinstance(x,dict)]
        if any(not isinstance(n,str) or n.startswith('/') or '..' in Path(n).parts or '\\' in n for n in names):raise ValueError('Unsafe repository file path')
        subset=source.get('subset')
        if subset:names=[n for n in names if n.startswith(subset+'/') or n.startswith('data/'+subset+'/')]
        parquet=sorted(n for n in names if n.endswith('.parquet'))
        images=sorted(n for n in names if Path(n).suffix.lower() in IMAGE_EXTENSIONS)
        archives=sorted(n for n in names if n.lower().endswith('.zip'))
        chosen=parquet or images or archives
        if images and not parquet:
            inferred=folder_labels(images);groups={}
            if len(inferred)!=len(images):raise ValueError('Repository images need class folders or a labeled Parquet/ZIP source')
            for name,label in inferred.items():groups.setdefault(label,[]).append(name)
            if len(groups)<2:raise ValueError('At least two image categories are required')
            quota=min(limits['maxImages']//len(groups),min(map(len,groups.values())))
            if quota<10:raise ValueError('Each category needs ten images within the sample cap')
            chosen=[];rng=random.Random(42)
            for label in sorted(groups):
                names_for_label=sorted(groups[label]);rng.shuffle(names_for_label);chosen.extend(names_for_label[:quota])
            provenance['repositorySampling']={'seed':42,'method':'per-class sampling before download','sourceImageCount':len(images),'selectedImages':len(chosen),'validationScope':'Selected image sample'}

        if not parquet and not images and len(archives)>1:raise ValueError('Multiple ZIP archives require an unambiguous subset; select a repository folder containing one archive')
        converted=None
        if not chosen:
            if source.get('revision','main')!='main':raise ValueError('Auto-converted Parquet cannot verify a custom revision; choose raw files or default main')
            provenance.update(convertedParquet=True,sourceMetadataRevision=metadata.get('sha'),revision=None,convertedRevision='refs/convert/parquet',versionWarning='Auto-converted Parquet is mutable and not verified against the source repository commit',conversionIndexUrl=f'https://huggingface.co/api/datasets/{repo}/parquet')
            converted=fetch.json(f'https://huggingface.co/api/datasets/{repo}/parquet',downloads/'parquet-index.json')
            if not isinstance(converted,dict) or not converted:raise ValueError('No supported public dataset files or converted Parquet found')
            config=subset or (next(iter(converted)) if len(converted)==1 else None)
            if not config or config not in converted:raise ValueError('Multiple dataset configurations; specify subset')
            provenance['subset']=config
            split_files=converted[config]
            if not isinstance(split_files,dict):raise ValueError('Unsupported Parquet index')
            chosen=[]
            for split,urls in split_files.items():
                if not isinstance(urls,list):raise ValueError('Unsupported Parquet index')
                for url in urls:
                    validate_url(url)
                    chosen.append((str(split),url))
            if len(chosen)>limits['maxFiles']:raise ValueError('Too many Parquet shards')
            parquet=True
        if not converted:check_file_sizes(siblings,chosen,limits,emit)
        downloaded=[]
        for index,name in enumerate(chosen):
            if converted:
                split,url=name;name=f'{index:05d}-{split}.parquet'
                if not re.fullmatch(r'[A-Za-z0-9_.-]+',name):raise ValueError('Unsafe split name')
            else:url=f'https://huggingface.co/datasets/{repo}/resolve/{encoded}/{urllib.parse.quote(name,safe="/")}'
            target=(raw/name) if images and not parquet else downloads/f'{index:05d}-{Path(name).name}'
            target.parent.mkdir(parents=True,exist_ok=True)
            fetch.download(url,target)
            downloaded.append(target);emit('file_downloaded',index=index+1,totalFiles=len(chosen),bytesDownloaded=fetch.total)
        if parquet:rows,splits=parquet_rows(downloaded,raw,source,limits,provenance)
        else:
            if not images:
                if len(downloaded)>1:raise ValueError('Multiple ZIP archives require an unambiguous subset; select a repository folder containing one archive')
                rows,splits=sample_zip(downloaded[0],raw,limits,provenance,emit)
            else:rows,splits=folder_rows(raw,limits)
    provenance['limits']=dict(limits)
    provenance['originalSplits']=splits
    if splits:emit('warning',message='Existing source splits/folds were merged for ingestion; training will ignore them',splits=splits)
    result=normalize_rows(rows,output,limits,provenance,emit)
    if any(provenance.get(k) for k in ('archiveSampling','parquetSampling','repositorySampling')):
        result['warnings'].append('Only selected image pixels are validated; source sampling and label provenance are recorded')
    if repair:=provenance.get('conflictingLabelRepair'):
        result['warnings'].append(f"Excluded {repair['samplesExcluded']} observed samples in {repair['groups']} contradictory-label groups before train/test splitting; no labels were guessed")
    result['downloadBytes']=fetch.total;result['elapsedSeconds']=time.monotonic()-fetch.started
    usage=resource.getrusage(resource.RUSAGE_SELF)
    result['resourceUsage']={'cpuSeconds':usage.ru_utime+usage.ru_stime,'peakMemoryBytes':usage.ru_maxrss*(1 if sys.platform=='darwin' else 1024)}
    if provenance.get('versionWarning'):result['warnings'].append(provenance['versionWarning'])
    result['warnings'].append('Provider license metadata is informational; confirm permitted use before using the dataset')
    (output/'fetch.json').write_text(json.dumps(result,indent=2,ensure_ascii=False))
    emit('fetch_completed',imageCount=result['imageCount'],categoryCount=result['categoryCount'],downloadBytes=fetch.total)
    return result
