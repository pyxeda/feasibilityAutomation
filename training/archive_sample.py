"""Bounded ZIP sampling with explicit CSV labels or class folders; never executes source code."""
import csv, hashlib, io, random, re, shutil, stat, zipfile
from collections import Counter, defaultdict
from pathlib import Path, PurePosixPath
from engine import IMAGE_EXTENSIONS, SPLIT, validate_data_limits, wrapped_source_split

MANIFEST_BYTES=32*1024**2
CSV_HEADER_BYTES=64*1024
CSV_HEADER_SCAN_BYTES=8*1024**2
PATH_FIELDS=('filename','file_name','filepath','file_path','path','image','image_path')
LABEL_FIELDS=('label','class','category','class_id')


def clean_path(value):
    value=value.replace('\\','/')
    parts=PurePosixPath(value).parts
    if not parts or value.startswith('/') or '..' in parts or ':' in value or '\x00' in value:
        raise ValueError('Unsafe archive path')
    return str(PurePosixPath(value))


def folder_labels(names):
    paths=[list(PurePosixPath(n).parts) for n in names]
    while paths and all(len(p)>2 for p in paths) and len({p[0] for p in paths})==1:
        for p in paths:p.pop(0)
    result={}
    for name,parts in zip(names,paths):
        labels=[p for p in parts[:-1] if not SPLIT.fullmatch(p) and p.lower() not in ('images','image','imgs','jpg','jpeg','png')]
        if labels:result[name]=labels[0]
    return result


def csv_labels(archive, members, images):
    labels={};manifests=[];known=set(images);basenames=defaultdict(list)
    for name in images:basenames[PurePosixPath(name).name].append(name)
    total=0;header_bytes=0
    for name,info in members.items():
        if not name.lower().endswith('.csv') or info.is_dir():continue
        # Inspect only a bounded header before charging the label-manifest budget.
        # Unrelated CSV data is not decompressed or parsed in full.
        with archive.open(info) as stream:
            header=stream.readline(CSV_HEADER_BYTES+1)
        header_bytes+=len(header)
        if header_bytes>CSV_HEADER_SCAN_BYTES:raise ValueError('Archive CSV header scan exceeds 8 MiB budget')
        if len(header)>CSV_HEADER_BYTES:continue
        try:
            fields={f.strip().lower():f for f in next(csv.reader([header.decode('utf-8-sig')]),[])}
        except (UnicodeError,csv.Error):
            continue
        path_col=next((fields[k] for k in PATH_FIELDS if k in fields),None)
        label_col=next((fields[k] for k in LABEL_FIELDS if k in fields),None)
        if not path_col or not label_col:continue
        total+=info.file_size
        if total>MANIFEST_BYTES:
            raise ValueError(f'CSV label metadata exceeds {MANIFEST_BYTES//1024**2} MiB budget')
        manifests.append(name)
        try:
            with archive.open(info) as stream,io.TextIOWrapper(stream,encoding='utf-8-sig',newline='') as text:
                for row in csv.DictReader(text):
                    raw=row.get(path_col);label=row.get(label_col)
                    if not isinstance(raw,str) or not isinstance(label,str):raise ValueError('Incomplete CSV classification label')
                    path=clean_path(raw.strip());label=label.strip()
                    if not label or len(label)>200:raise ValueError('Invalid CSV classification label')
                    candidates={p for p in (path,str(PurePosixPath(name).parent/path)) if p in known}
                    if not candidates and '/' not in path:candidates=set(basenames.get(path,[]))
                    if len(candidates)!=1:raise ValueError('CSV image path is missing or ambiguous; use exact relative paths')
                    matched=candidates.pop()
                    if matched in labels and labels[matched]!=label:raise ValueError('Conflicting CSV labels for the same image')
                    labels[matched]=label
        except (UnicodeError,csv.Error) as error:
            raise ValueError('Malformed CSV classification label manifest') from error
    return labels,manifests


TRAIN_SPLITS={'train','training','target_train','target_training'}
CANONICAL_FIELDS={'relative_path','canonical_label','split','sha256'}
CANONICAL_NAMES={'image_manifest.csv','dataset_manifest.csv','annotation_manifest.csv','manifest.csv'}


def canonical_archive_labels(archive,members,images):
    # A root manifest (or one outer packaging directory) is authoritative only
    # with the full split-aware schema and exact archive-relative image paths.
    found=[]
    candidates=[(name,info) for name,info in members.items()
                if len(PurePosixPath(name).parts)<=2 and PurePosixPath(name).name.casefold() in CANONICAL_NAMES]
    if len(candidates)>32:raise ValueError('Too many candidate image manifests; select one documented image collection')
    for name,info in candidates:
        with archive.open(info) as stream:header=stream.readline(CSV_HEADER_BYTES+1)
        if len(header)>CSV_HEADER_BYTES:raise ValueError('Author image manifest header exceeds 64 KiB budget')
        try:fields=set(next(csv.reader([header.decode('utf-8-sig')]),[]))
        except (UnicodeError,csv.Error):continue
        if CANONICAL_FIELDS<=fields:found.append((name,info))
    if not found:return None
    if len(found)!=1:raise ValueError('Multiple split-aware image manifests are present; select one documented collection')
    name,info=found[0]
    if info.file_size>MANIFEST_BYTES:raise ValueError('Author image manifest exceeds 32 MiB budget')
    known=set(images);records={};split_counts=Counter();heldout_hashes=set()
    parent=PurePosixPath(name).parent
    try:
        with archive.open(info) as stream,io.TextIOWrapper(stream,encoding='utf-8-sig',newline='') as text:
            for row in csv.DictReader(text):
                path=clean_path(row.get('relative_path') or '')
                label=(row.get('canonical_label') or '').strip()
                split=(row.get('split') or '').strip().lower().replace('-','_').replace(' ','_')
                digest=(row.get('sha256') or '').strip().lower()
                if not label or len(label)>200 or not re.fullmatch(r'[a-z0-9_]{1,100}',split) or not re.fullmatch(r'[a-f0-9]{64}',digest):
                    raise ValueError('Author image manifest contains an invalid label, split, or checksum')
                matches={p for p in (path,str(parent/path)) if p in known}
                if len(matches)!=1:raise ValueError('Author image manifest paths do not match the archive uniquely; no folder labels were guessed')
                path=matches.pop()
                if path in records:raise ValueError('Author image manifest repeats an archive path')
                records[path]=(label,split,digest);split_counts[split]+=1
                if split not in TRAIN_SPLITS:heldout_hashes.add(digest)
    except (UnicodeError,csv.Error) as error:
        raise ValueError('Malformed author image manifest') from error
    label_by_hash=defaultdict(set)
    for label,split,digest in records.values():
        if split in TRAIN_SPLITS:label_by_hash[digest].add(label)
    conflicts={digest for digest,labels in label_by_hash.items() if len(labels)>1}
    train={path:(label,digest) for path,(label,split,digest) in records.items()
           if split in TRAIN_SPLITS and digest not in heldout_hashes and digest not in conflicts}
    excluded=sum(n for split,n in split_counts.items() if split not in TRAIN_SPLITS)
    quarantined=sum(split in TRAIN_SPLITS and digest in heldout_hashes for _,split,digest in records.values())
    ambiguous=sum(split in TRAIN_SPLITS and digest not in heldout_hashes and digest in conflicts for _,split,digest in records.values())
    counts=Counter(label for label,_ in train.values())
    eligible={label for label,n in counts.items() if n>=10}
    if len(eligible)<2:
        raise ValueError('Author manifest has fewer than two usable training classes after preserving reserved splits; an evaluation-only audit is needed')
    selection={path:(label,digest) for path,(label,digest) in train.items() if label in eligible}
    provenance={'method':'author manifest; exact image paths; selected file SHA-256 verified',
                'manifest':name,'training':', '.join(sorted(TRAIN_SPLITS&set(split_counts))),
                'excludedTest':'all non-training splits and unlisted images','excludedTestImages':excluded,
                'splitCounts':dict(sorted(split_counts.items())),'trainingRowsBeforeCleanup':len(train)+quarantined+ambiguous,
                'crossSplitHashRowsQuarantined':quarantined,'conflictingManifestHashRowsQuarantined':ambiguous,'unlistedImagesExcluded':len(images)-len(records),
                'excludedSmallClasses':{label:counts[label] for label in sorted(counts.keys()-eligible)},
                'evaluation':'Exploratory internal holdout within the author training split only; development, diagnostic, external and sample images are not evaluated here.'}
    return selection,provenance


def sample_zip(source, target, limits, provenance, emit):
    from PIL import Image, ImageOps
    safety=validate_data_limits(limits);target.mkdir(parents=True,exist_ok=True)
    with zipfile.ZipFile(source) as archive:
        entries=archive.infolist()
        if len(entries)>safety['maxFiles']:raise ValueError('Archive has too many files')
        members={}
        for info in entries:
            name=clean_path(info.filename)
            if stat.S_ISLNK(info.external_attr>>16):raise ValueError('Archive symlinks are not allowed')
            if name in members:raise ValueError('Duplicate archive path')
            if info.file_size>1024**2 and info.file_size>max(1,info.compress_size)*500:raise ValueError('Archive compression ratio exceeds limit')
            members[name]=info
        images=sorted(n for n,i in members.items() if not i.is_dir() and PurePosixPath(n).suffix.lower() in IMAGE_EXTENSIONS and not any(p.startswith('.') or p=='__MACOSX' for p in PurePosixPath(n).parts))
        if not images:raise ValueError('No supported images found')
        expected={};canonical=canonical_archive_labels(archive,members,images)
        if canonical is not None:
            selection,scope=canonical
            labels={p:label for p,(label,_) in selection.items()}
            expected={p:digest for p,(_,digest) in selection.items()}
            manifests=[scope['manifest']]
            provenance['sourcePartition']=scope
            emit('source_layout_recovered',**scope)
        else:labels,manifests=csv_labels(archive,members,images)
        if not manifests:
            if any(n.lower().endswith(('.yaml','.yml')) for n in members) and any('/labels/' in '/'+n.lower() for n in members):
                raise ValueError('Object-detection annotations require a classification label manifest')
            partition=wrapped_source_split(images)
            if partition:
                labels=partition.pop('trainingLabels')
                provenance['sourcePartition']={**partition,'evaluation':'Source test excluded from sampled snapshot and not scored; internal holdout only'}
                emit('warning',message='Source test partition excluded and not scored; internal holdout only',**partition)
            else:labels=folder_labels(images)
            if partition is None and len(labels)!=len(images):raise ValueError('Images need class folders or a CSV filename,label manifest')
            if partition is None and any(re.search(r'(?:^|[_ -])(?:part|shard)[_ -]?\d+$',label,re.I) for label in labels.values()):
                raise ValueError('Archive appears split into storage parts, not class folders; no verified image-label manifest could be matched')
        # Explicit manifests may deliberately omit unlabeled test images or report graphics.
        groups=defaultdict(list)
        for name,label in labels.items():groups[label].append(name)
        if len(groups)<2:raise ValueError('At least two image categories are required')
        if len(groups)>1000:raise ValueError('V1 supports at most 1000 categories')
        quota=min(limits['maxImages']//len(groups),min(map(len,groups.values())))
        if quota<10:raise ValueError('Each category needs ten images within the configured sample cap')
        rng=random.Random(42);rows={};hashes={};written=0;read_bytes=0;rejected=0;scanned=0
        kept=Counter()
        conflicts=set();conflict_samples=Counter();observed=defaultdict(Counter)
        queues={}
        for label in sorted(groups):
            names=sorted(groups[label]);rng.shuffle(names);queues[label]=iter(names)
        Image.MAX_IMAGE_PIXELS=40_000_000
        while True:
            progressed=False
            for label,names in queues.items():
                for name in names if kept[label]<quota else ():
                    progressed=True
                    info=members[name];scanned+=1
                    if info.file_size>100*1024**2:raise ValueError('Image exceeds 100 MiB per-file limit')
                    read_bytes+=info.file_size
                    if read_bytes>safety['maxExtractedBytes']:raise ValueError('Selected images exceed extraction limit')
                    if info.file_size>max(0,shutil.disk_usage(target).free-512*1024**2):raise ValueError('Insufficient container disk for selected images')
                    data=archive.read(info)
                    if name in expected and hashlib.sha256(data).hexdigest()!=expected[name]:
                        raise ValueError('A selected training image does not match the author manifest checksum')
                    try:
                        with Image.open(io.BytesIO(data)) as im:
                            if im.width*im.height>40_000_000:raise ValueError('Image pixel limit exceeded')
                            im=ImageOps.exif_transpose(im).convert('RGB');digest=hashlib.sha256(str(im.size).encode()+im.tobytes()).hexdigest()
                    except Exception:rejected+=1;continue
                    observed[digest][label]+=1
                    if digest in conflicts:
                        conflict_samples[label]+=1;continue
                    if digest in hashes:
                        earlier=hashes[digest]
                        if earlier==label:continue
                        conflicts.add(digest);conflict_samples.update(observed[digest])
                        if previous:=rows.pop(digest,None):
                            previous_path=Path(previous['path']);written-=previous_path.stat().st_size
                            previous_path.unlink();kept[earlier]-=1
                        continue
                    hashes[digest]=label
                    path=target/f'{scanned:08d}.image';path.write_bytes(data);written+=len(data);kept[label]+=1
                    rows[digest]={'path':str(path),'category':label}
                    if kept[label]>=quota:break
            if not progressed:break
        if conflicts:
            repair={'policy':'exclude all observed copies of exact decoded images with inconsistent labels','groups':len(conflicts),'samplesExcluded':sum(conflict_samples.values()),'excludedByCategory':dict(sorted(conflict_samples.items()))}
            provenance['conflictingLabelRepair']=repair
            emit('warning',message='Excluded exact decoded-image groups with conflicting category labels; labels were not guessed',**repair)
        short={label:kept[label] for label in queues if kept[label]<10}
        if short:
            if canonical is None or len(queues)-len(short)<2:
                label=next(iter(short))
                raise ValueError(f'Each category needs ten unique decodable images after conflicting-label repair; {label} has {kept[label]}')
            for row in rows.values():
                if row['category'] in short:Path(row['path']).unlink()
            rows={digest:row for digest,row in rows.items() if row['category'] not in short}
            written=sum(Path(row['path']).stat().st_size for row in rows.values())
            provenance['sourcePartition']['excludedAfterImageValidation']=short
            emit('warning',message='Narrowed the study to verified classes with sufficient unique images',excludedClasses=short)
        rows=list(rows.values())
        splits=[] if provenance.get("sourcePartition") else sorted({p for n in images for p in PurePosixPath(n).parts[:-1] if SPLIT.fullmatch(p)})
        provenance['archiveSampling']={'method':'seeded per-class sampling before extraction','seed':42,'sourceImageCount':len(images),'sourceCategoryCounts':{c:len(v) for c,v in groups.items()},'selectedImages':len(rows),'decodedCandidates':scanned,'extractedBytes':written,'labelManifests':manifests,'unlabeledImagesSkipped':len(images)-len(labels),'rejectedImages':rejected,'duplicatesRemoved':sum(sum(v.values())-1 for d,v in observed.items() if d not in conflicts),'validationScope':'Selected sample; unselected image pixels are not validated'}
        emit('archive_sampled',**provenance['archiveSampling'])
        return rows,splits
