"""Metadata-only classification checks before fetching provider dataset bytes."""
from pathlib import Path
import re
from engine import IMAGE_EXTENSIONS

def check_metadata(provider,metadata,source,limits,emit):
    if not isinstance(metadata,dict):raise ValueError('Provider metadata must be an object')
    if metadata.get('private') is True or metadata.get('isPrivate') is True or metadata.get('gated') not in (None,False,'false'):
        raise ValueError('Dataset is gated/private')
    size=metadata.get('totalBytes') if provider=='kaggle' else None
    card=metadata.get('cardData') or {};info=card.get('dataset_info')
    configs=info if isinstance(info,list) else [info] if isinstance(info,dict) else []
    for config in configs:
        if source.get('subset') and config.get('config_name')!=source['subset']:continue
        features=config.get('features')
        if not isinstance(features,list):continue
        image=next((f for f in features if isinstance(f,dict) and (f.get('name')==source['imageColumn'] if source.get('imageColumn') else f.get('dtype')=='image')),None)
        label=next((f for f in features if isinstance(f,dict) and (f.get('name')==source['labelColumn'] if source.get('labelColumn') else (isinstance(f.get('dtype'),dict) and 'class_label' in f['dtype']) or (f.get('name') in ('label','category','class') and f.get('dtype') in ('string','int64','int32')))),None)
        if not image or not label:raise ValueError('Metadata has no image and single classification label columns')
        names=label.get('dtype',{}).get('class_label',{}).get('names') if isinstance(label.get('dtype'),dict) else None
        if names is not None and len(names)<2:raise ValueError('Classification requires at least two labels')
    tasks=card.get('task_categories') or [t[16:] for t in metadata.get('tags',[]) if isinstance(t,str) and t.startswith('task_categories:')]
    if isinstance(tasks,str):tasks=[tasks]
    if tasks and 'image-classification' not in tasks:raise ValueError('Provider task metadata does not support image classification')
    title=str(metadata.get('title') or card.get('pretty_name') or source.get('repository','')).replace('_',' ').replace('-',' ')
    if 'image-classification' not in tasks and not re.search('classification',title,re.I) and re.search(r'\b(yolo[v\d]*|segmentation|object detection|captioning|text.to.image|image.to.text)\b',title,re.I):raise ValueError('Source describes a non-classification task; supply a labeled classification subset')
    if provider=='kaggle':
        files=metadata.get('resources')
        # Only reject a complete, nonempty listing. Missing metadata is not proof of absence.
        if isinstance(files,list) and files and all(isinstance(f,dict) and isinstance(f.get('name'),str) for f in files):
            supported=[f for f in files if Path(f['name']).suffix.lower() in IMAGE_EXTENSIONS|{'.zip','.parquet'}]
            if not supported:raise ValueError('Provider file listing has no supported images, ZIP or Parquet')
    if isinstance(size,int) and not isinstance(size,bool) and size>limits['maxDownloadBytes']:
        raise ValueError(f'Provider reports {size} bytes; download byte budget is {limits["maxDownloadBytes"]}')
    emit('metadata_checked',provider=provider,reportedBytes=size,classificationSchema=bool(configs))


def check_file_sizes(siblings,chosen,limits,emit):
    lookup={f.get('rfilename'):f for f in siblings if isinstance(f,dict)}
    sizes=[lookup.get(name,{}).get('size',lookup.get(name,{}).get('lfs',{}).get('size')) for name in chosen]
    if sizes and all(isinstance(n,int) and not isinstance(n,bool) and n>=0 for n in sizes):
        total=sum(sizes)
        if total>limits['maxDownloadBytes']:raise ValueError(f'Provider reports {total} bytes; download byte budget is {limits["maxDownloadBytes"]}')
        emit('source_size_checked',reportedBytes=total)
