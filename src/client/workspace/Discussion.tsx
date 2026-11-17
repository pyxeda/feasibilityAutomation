import {useEffect,useRef,useState} from 'react';
import {useData,request,date,type RecordData} from './api';
import {Notice} from './common';
import {Research} from './Research';
const prompts=['Find a research gap','Suggest a novel experiment','Draft a Codex training-code brief'];
export function Discussion({id,initial=''}:{id:string;initial?:string}){
 const [message,setMessage]=useState(initial),[revision,setRevision]=useState(0),[busy,setBusy]=useState(false),[error,setError]=useState(''),[older,setOlder]=useState<RecordData[]>([]),[more,setMore]=useState<boolean|null>(null);
 const pending=useRef<{message:string;key:string}|null>(null),input=useRef<HTMLTextAreaElement>(null),history=useRef<HTMLDivElement>(null);
 const {data,error:loadError}=useData('/datasets/'+id+'/discussion',revision);
 useEffect(()=>{if(data?.turns)setOlder(previous=>[...previous,...data.turns].filter((t,i,all)=>all.findIndex(x=>x.id===t.id)===i).sort((a,b)=>a.id-b.id));},[data]);
 useEffect(()=>{if(history.current)history.current.scrollTop=history.current.scrollHeight;},[data?.turns?.at(-1)?.id]);
 const turns=[...older,...(data?.turns??[])].filter((t,i,all)=>all.findIndex(x=>x.id===t.id)===i);
 async function send(){if(!message.trim()||busy)return;setBusy(true);setError('');const text=message.trim();if(pending.current?.message!==text)pending.current={message:text,key:crypto.randomUUID()};try{await request('/datasets/'+id+'/discussion','POST',{message:text,requestKey:pending.current.key});setMessage('');pending.current=null;setRevision(n=>n+1);input.current?.focus();}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 async function earlier(){setBusy(true);setError('');try{const page=await request('/datasets/'+id+'/discussion?before='+turns[0].id);setOlder([...page.turns,...older]);setMore(page.hasMore);}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 return <><Research id={id} onDiscuss={text=>{setMessage(text);input.current?.focus();input.current?.scrollIntoView({block:'center',behavior:'smooth'});}}/><section className="discussion" aria-label="Project discussion"><div className="section-title"><h2>Discuss with AI</h2><span className="muted">Shared · saved research context</span></div><Notice error={error||loadError}/>
 {(more??data?.hasMore)&&<button className="quiet" disabled={busy} onClick={earlier}>Earlier messages</button>}
 <div ref={history} className="discussion-history" aria-live="polite" aria-busy={busy}>{turns.map((t:RecordData)=><article key={t.id} className="discussion-turn"><div className="question"><small>{t.actor} · {date(t.created_at)}</small><p>{t.question}</p></div><div className="answer"><strong>AI</strong><p>{t.answer}</p></div></article>)}</div>
 {!turns.length&&<div className="prompt-options">{prompts.map(p=><button className="secondary" disabled={busy} key={p} onClick={()=>{setMessage(p);input.current?.focus();}}>{p}</button>)}</div>}
 <form onSubmit={e=>{e.preventDefault();void send();}}><label className="field"><span className="sr-only">Message</span><textarea disabled={busy} ref={input} value={message} onChange={e=>setMessage(e.target.value)} maxLength={3000} rows={3} placeholder="Ask about hypotheses, methods, or project scope…" onKeyDown={e=>{if((e.metaKey||e.ctrlKey)&&e.key==='Enter'){e.preventDefault();void send();}}}/></label><div className="workspace-actions"><button className="primary" disabled={busy||!message.trim()}>{busy?'Thinking…':error?'Retry message':'Send'}</button><small className="muted">AI suggestions require verification.</small></div></form></section></>;
}
