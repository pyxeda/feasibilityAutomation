import {describe,expect,it,vi} from 'vitest';
import {mentorPublicCsv,runMentorTabular} from '../src/worker/services/mentor-tabular';
const url='https://raw.githubusercontent.com/acme/open-data/main/bench.csv';
const proposal='Compare classifiers.\nTarget: class\nFeatures: height,width\nIndependent rows: yes';
describe('mentor public CSV runner',()=>{
 it('rejects arbitrary destinations and non-public URL forms before fetching',async()=>{
  for(const value of ['https://127.0.0.1/a.csv','https://raw.githubusercontent.com.evil.test/a/b/c/a.csv',url+'?token=secret',url+'#x','http://raw.githubusercontent.com/a/b/c/a.csv'])expect(mentorPublicCsv(value)).toBeNull();
  const fetcher=vi.fn();
  expect((await runMentorTabular('https://127.0.0.1/a.csv',proposal,fetcher)).verdict).toBe('failed');
  expect(fetcher).not.toHaveBeenCalled();
 });
 it('inspects first and runs a five-block chronological evaluation without a target field wizard',async()=>{
  const csv='date,flow\n'+Array.from({length:120},(_,i)=>[new Date(Date.UTC(2024,0,i+1)).toISOString().slice(0,10),2*i].join(',')).reverse().join('\n');
  const fetcher=vi.fn(async()=>new Response(csv,{headers:{'Content-Type':'text/csv'}}));
  const result=await runMentorTabular(url,'Forecast this regularly sampled time series.',fetcher);
  expect(result).toMatchObject({verdict:'weak',evidence:{target:'flow',time:'date',holdout:{testObservations:24,driftMAE:0},inspection:{rows:120,columns:2}}});
  if(!('evidence' in result)||!result.evidence)throw Error('Expected measured evidence');
  expect(result.evidence.crossValidation).toHaveLength(5);
  expect(fetcher).toHaveBeenCalledTimes(1);
 });
 it('inspects and cleans a bounded number of bad rows before exploratory classification',async()=>{
  const rows=Array.from({length:180},(_,i)=>[i<90?'A':'B',i,i%7].join(','));
  const csv=['category,height,width',...rows,'B,1,1','A,2,2',',44,4','B,,'].join('\n');
  const result=await runMentorTabular(url,'Find a classification benchmark for this dataset.',async()=>new Response(csv,{headers:{'Content-Type':'text/csv'}}));
  expect(result).toMatchObject({verdict:'weak',evidence:{target:'category',features:['height','width'],rows:184,removedDuplicates:1,repair:{removedConflicting:2,removedInvalid:2},inspection:{rows:184},splitAssumption:expect.stringMatching(/unverified/)}});
 });
 it('inspects but does not quietly switch to a row split for grouped data',async()=>{
  const csv='class,height,station_id\n'+Array.from({length:60},(_,i)=>[i<30?'A':'B',i,i%3].join(',')).join('\n');
  const result=await runMentorTabular(url,proposal,async()=>new Response(csv,{headers:{'Content-Type':'text/csv'}}));
  expect(result).toMatchObject({verdict:'weak',reason:expect.stringMatching(/group/),inspection:{rows:60}});
  expect(result).not.toHaveProperty('evidence');
 });
 it('does not infer a random split from an observed date column',async()=>{
  const csv='class,height,date\n'+Array.from({length:60},(_,i)=>[i<30?'A':'B',i,'2024-01-01'].join(',')).join('\n');
  const result=await runMentorTabular(url,'Try a classifier',async()=>new Response(csv,{headers:{'Content-Type':'text/csv'}}));
  expect(result).toMatchObject({verdict:'weak',reason:expect.stringMatching(/temporal/)});
  expect(result).not.toHaveProperty('evidence');
 });
 it('withholds evidence for sensitive values even when the column name is generic',async()=>{
  const result=await runMentorTabular(url,proposal,async()=>new Response('item,x\nexample@example.com,3',{headers:{'Content-Type':'text/csv'}}));
  expect(result).toMatchObject({verdict:'weak',reason:expect.stringMatching(/identifying/)});
  expect(result).not.toHaveProperty('inspection');
 });
 it('executes reproducible five-fold and holdout evidence but never claims novelty',async()=>{
  const csv='class,height,width\n'+Array.from({length:180},(_,i)=>[i<90?'A':'B',i,i%7].join(',')).join('\n');
  const fetcher=vi.fn(async()=>new Response(csv,{headers:{'Content-Type':'text/csv'}}));
  const outcome=await runMentorTabular(url,proposal,fetcher);
  expect(outcome).toMatchObject({verdict:'weak',evidence:{rows:180,holdoutRows:36,sha256:expect.stringMatching(/^[a-f0-9]{64}$/),crossValidation:expect.any(Array)}});
  expect('evidence' in outcome&&outcome.evidence?.crossValidation).toHaveLength(5);
  expect(fetcher).toHaveBeenCalledWith(url,expect.objectContaining({redirect:'error'}));
 });
});
