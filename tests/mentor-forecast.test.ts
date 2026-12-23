import {expect,it} from 'vitest';
import {evaluateMentorForecast} from '../src/worker/services/mentor-forecast';
const table=(f:(i:number)=>[string,string]=i=>[String(i),String(2*i)])=>({headers:['t','y'],rows:Array.from({length:100},(_,i)=>f(i))});
const plan={target:'y',time:'t'};
it('executes five forward splits and a final disjoint holdout',()=>{
 const out=evaluateMentorForecast(table(),plan);
 expect(out.verdict).toBe('weak');
 expect(out.evidence.crossValidation).toHaveLength(5);
 for(const f of out.evidence.crossValidation)expect(f.trainedThrough).toBeLessThan(f.testFrom);
 expect(out.evidence.crossValidation.at(-1)?.testThrough).toBeLessThan(out.evidence.holdout.testFrom);
 expect(out.evidence.holdout).toMatchObject({trainingObservations:80,testObservations:20,persistenceMAE:2,driftMAE:0});
});
it('does not train on the final 20%',()=>{
 const result=evaluateMentorForecast(table(i=>[String(i),String(i<80?2*i:2*i+1000)]),plan);
 expect(result.evidence.holdout.trainingDrift).toBe(2);
 expect(result.evidence.holdout.driftMAE).toBe(50);
 expect(result.evidence.crossValidation.every(f=>f.driftMAE===0)).toBe(true);
});
it('requires a single regular series with distinct valid timestamps',()=>{
 expect(()=>evaluateMentorForecast(table(i=>[String(Math.floor(i/2)),String(i)]),plan)).toThrow(/Duplicate timestamps/);
 expect(()=>evaluateMentorForecast(table(i=>[String(i<50?i:i+1),String(i)]),plan)).toThrow(/not regularly spaced/);
 expect(()=>evaluateMentorForecast(table(i=>[i===0?'2020-02-31':String(i),String(i)]),plan)).toThrow(/consistent timestamp/);
});
it('sorts unsorted UTC dates before evaluating',()=>{
 const t=table(i=>[new Date(Date.UTC(2024,0,i+1)).toISOString().slice(0,10),String(i)]);
 t.rows.reverse();
 expect(evaluateMentorForecast(t,plan).evidence.holdout.driftMAE).toBe(0);
});

it('removes only repeated timestamps whose observed targets agree',()=>{
 const t=table();
 t.rows.push(['49','98']);
 const result=evaluateMentorForecast(t,plan);
 expect(result.evidence).toMatchObject({observations:100,removedDuplicateTimestamps:1});
 t.rows.push(['49','99']);
 expect(()=>evaluateMentorForecast(t,plan)).toThrow(/conflicting targets/);
});
