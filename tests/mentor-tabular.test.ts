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
 it('keeps classification-only applicability separate from a result',async()=>{
  const fetcher=vi.fn();
  expect(await runMentorTabular(url,'Forecast a time series',fetcher)).toMatchObject({verdict:'weak'});
  expect(fetcher).not.toHaveBeenCalled();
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
