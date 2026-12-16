export interface PrepSource {label:string; text:string}
const stop=new Set('the and for from what which when can how does did this that are was with why about show tell use please explain says have any'.split(' '));
const words=(s:string)=>[...new Set(s.toLowerCase().match(/[a-z0-9]{3,}/g)?.filter(x=>!stop.has(x))??[])];
const sensitive=/(?:https?:\/\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b(?:sk-|AIza|ghp_|xox[baprs]-|AKIA)[\w-]+|\b(?:api[ _-]?key|access[ _-]?token|password|secret|credential)\s*[:=])/i;
export function teacherEvidence(question:string,sources:PrepSource[],previous=''):PrepSource[]{
 const follow=/^(and |what about (that|it)|why[?. ]*$|can you elaborate|tell me more)/i.test(question.trim());
 const primary=words(question), fallback=follow?words(previous):[];
 return sources.flatMap(source=>source.text.slice(0,16000).split(/\n+|(?<=[.!?])\s+/).map(line=>({
  label:source.label,text:line.trim()
 })).filter(x=>x.text.length>12&&x.text.length<=1500&&!sensitive.test(x.text))).map(source=>{
  const tokens=words(source.text), score=primary.filter(x=>tokens.includes(x)).length*3+fallback.filter(x=>tokens.includes(x)).length;
  return {source,score};
 }).filter(x=>x.score>0).sort((a,b)=>b.score-a.score).filter((x,i,all)=>all.findIndex(y=>x.source.text===y.source.text)===i).slice(0,3).map(x=>x.source);
}
