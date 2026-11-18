import type {RecordData} from './api';
export function ExtensionIdea({kind,ideas,good}:{kind:'app'|'hardware';ideas:RecordData|null;good:boolean}){
 if(!good)return <p className="muted">Available after a Good result.</p>;
 const idea=ideas?.[kind];if(!idea)return <p role="status">Preparing ideas…</p>;
 if(kind==='hardware'&&!idea.applicable)return <section><h2>Hardware applicability</h2><p>{idea.reason}</p></section>;
 return <section aria-label={kind==='app'?'App idea':'Hardware idea'}><h2>{idea.title}</h2>{idea.reason&&<p className="muted">{idea.reason}</p>}<p>{idea.question}</p><h3>Plan</h3><p>{idea.method}</p><h3>Deliverable</h3><p>{idea.deliverable}</p><small className="muted">Concept only; implementation and suitability require validation.</small></section>;
}
