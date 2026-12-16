import {useState,type FormEvent} from 'react';
import {teacherEvidence,type PrepSource} from './teacher-prep-evidence';
type Project={title:string;project_code:string;domain:string;modality:string;summary:string;report_url:string;dataset_url:string};
const safeUrl=(s:string)=>/^https:\/\/[^/]+|^\/api\/(?!\/)/.test(s)?s:undefined;
const prompts=['What does the dataset measure?','How were training and test sets separated?','Which results were measured, and what is pending?'];
export function TeacherPrep({project}:{project:Project}){
 const [draft,setDraft]=useState(''), [approved,setApproved]=useState(''), [input,setInput]=useState('');
 const [turns,setTurns]=useState<{question:string;evidence:PrepSource[]}[]>([]);
 function ask(question:string){
  const q=question.trim().slice(0,500);
  if(!q)return;
  const sources=[{label:'Approved excerpt for this session',text:approved}];
  setTurns(old=>[...old.slice(-9),{question:q,evidence:teacherEvidence(q,sources,old.slice(-3).map(t=>t.question).join(' '))}]);
  setInput('');
 }
 function submit(e:FormEvent){e.preventDefault();ask(input);}
 return <details className="teacher-prep"><summary>Teacher prep assistant</summary>
  <p>{project.project_code} · {project.domain} · {project.modality}</p>
  <p>Ask about this study. Answers quote your approved source excerpt and do not independently verify the claims. Private links are not read automatically, and nothing typed here is sent or saved.</p>
  <p><a href={safeUrl(project.report_url)} target="_blank" rel="noopener noreferrer">Open source report</a>{' · '}<a href={safeUrl(project.dataset_url)} target="_blank" rel="noopener noreferrer">Open dataset</a></p>
  <details><summary>Prep checklist</summary><ol><li>Review the prediction task and validation split.</li><li>Reproduce the baseline and explain one result and its limitations.</li><li>Inspect extensions and separate tested findings from proposals.</li><li>Rehearse from a fresh environment and prepare a student task and a check for understanding.</li></ol></details>
  <label>Approved project excerpt<textarea rows={4} maxLength={16000} value={draft} placeholder="Paste relevant passages from the report or teacher guide. Leave out personal data and credentials." onChange={e=>setDraft(e.target.value)}/></label>
  <button type="button" onClick={()=>{setApproved(draft.trim());setTurns([]);}} disabled={draft.trim()===approved}>Use excerpt</button>
  <button type="button" className="quiet" onClick={()=>{setDraft('');setApproved('');setTurns([]);setInput('');}}>Clear session</button>
  <p role="status">{approved?'Excerpt ready.':'No approved excerpt loaded.'}</p>
  <div className="toolbar">{prompts.map(q=><button type="button" className="quiet" key={q} onClick={()=>ask(q)}>{q}</button>)}</div>
  <form onSubmit={submit}><label>Question<input value={input} onChange={e=>setInput(e.target.value)} maxLength={500}/></label><button type="submit" disabled={!input.trim()}>Ask</button></form>
  <ol aria-label="Teacher prep conversation" aria-live="polite">{turns.map((t,i)=><li key={i}><strong>{t.question}</strong>{t.evidence.length?<ul>{t.evidence.map(s=><li key={s.text}><blockquote>{s.text}</blockquote><small>{s.label}</small></li>)}</ul>:<p>No matching evidence in the approved excerpt. Open the report or paste the relevant passage before drawing a conclusion.</p>}</li>)}</ol>
 </details>;
}
