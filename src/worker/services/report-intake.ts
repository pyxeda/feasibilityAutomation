import {modalities} from '../../shared/feasibility-library';

export async function fetchReportText(reportUrl:string):Promise<string> {
 const id=/^https:\/\/docs\.google\.com\/document\/d\/([\w-]{12,})\/edit(?:\?|$)/.exec(reportUrl)?.[1];
 if(!id)throw new Error('To read a Google Drive PDF, choose a local PDF or paste its text. The app does not fetch the PDF link.');
 const url=new URL('https://docs.google.com/document/d/'+id+'/export?format=txt');
 const key=new URL(reportUrl).searchParams.get('resourcekey');
 if(key)url.searchParams.set('resourcekey',key);
 const res=await fetch(url,{redirect:'manual',signal:AbortSignal.timeout(8000)});
 if(!res.ok||!res.headers.get('content-type')?.toLowerCase().startsWith('text/plain')||!res.body)throw new Error('Report cannot be read without sign-in. Paste report text to continue without changing sharing.');
 const reader=res.body.getReader(),decoder=new TextDecoder();let result='',bytes=0;
 try {
  while(bytes<64000){const {done,value}=await reader.read();if(done)break;bytes+=value.length;result+=decoder.decode(value.subarray(0,Math.max(0,value.length-(bytes-64000>0?bytes-64000:0))),{stream:true});}
 }finally{await reader.cancel().catch(()=>{});}
 return (result+decoder.decode()).trim().slice(0,16000);
}
export function reportDraft(content:string,domains:string[]){
 const source=content.replace(/^\uFEFF/,'').replace(/\r/g,'').trim();
 const paragraphs=source.split(/\n\s*\n/).map(p=>p.trim()).filter(Boolean);
 const label=(re:RegExp)=>source.split('\n').map(l=>re.exec(l.trim())?.[1]).find(Boolean)?.trim()??'';
 const cover=(paragraphs.find(p=>p.length>120&&!/^https?:\/\//.test(p))??'').replace(/\s+/g,' ').slice(0,1600);
 const title=(label(/^(?:project title|title)\s*:\s*(.+)$/i)||source.split('\n').find(l=>l.trim())||'').replace(/^#+\s*/,'').trim().slice(0,160);
 const evidence=source.slice(0,4000).toLowerCase();
 const explicit=label(/^(?:domain|category)\s*:\s*(.+)$/i);
 const hints:Record<string,RegExp>={
 astronomy:/\b(astronomy|astronomical|lunar|craters?|galax(?:y|ies))\b/,
 biology:/\b(biology|biofilm|microscop\w*|phenotyp\w*)\b/,
 healthcare:/\b(healthcare|retinal|histopathology|medical imaging)\b/,
 agriculture:/\b(agriculture|crop|plant disease)\b/,
 climate:/\b(climate|wildfire|biodiversity|landfill)\b/,
 clean:/\b(solar panel|textile defect|recycl\w*)\b/,
 transportation:/\b(potholes?|traffic signs?|road damage)\b/,
 accessibility:/\b(braille|sign language|assistive)\b/,
 education:/\b(handwritten character|educational diagram)\b/,
 arts:/\b(musical instrument|sports action|painting style)\b/,
 };
 const exact=domains.find(d=>d.toLowerCase()===explicit.toLowerCase());
 const candidates=domains.filter(d=>hints[d.toLowerCase().split(/[^a-z]+/)[0]]?.test(evidence));
 const domain=exact??(candidates.length===1?candidates[0]:'');
 const listed=label(/^modalit(?:y|ies)\s*:\s*(.+)$/i);
 const recognized=modalities.filter(m=>listed.split(/[,;]/).some(s=>s.trim().toLowerCase()===m.toLowerCase()));
 const selected=recognized.length?recognized:/\b(images?|imaging|pixels?|tiff)\b/.test(evidence)?['Image']:[];
 const performedBy=label(/^(?:performed by|prepared by|author)\s*:\s*(.+)$/i).slice(0,120);
 return {title,domain,domains,modalities:selected,summary:cover,performedBy,outcome:'not_assessed' as const,
  review:['Confirm the proposed domain and modality.','Publication readiness, outcome and TIE are not inferred from a report alone.',...(!performedBy?['No named author was found.']:[])]};
}
