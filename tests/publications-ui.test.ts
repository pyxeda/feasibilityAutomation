import {beforeEach,it,expect,vi} from 'vitest';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {Research} from '../src/client/workspace/Research';
import {DatasetDetail} from '../src/client/workspace/DatasetDetail';
import {useData} from '../src/client/workspace/api';
vi.mock('../src/client/workspace/api',async importOriginal=>({...await importOriginal<object>(),useData:vi.fn()}));
const report={summary:'Summary text',covered:'Prior work',futureWork:'Future work',limitations:'Bounded search.',ideas:[],fromDate:'2023-11-17',searchedAt:'2026-11-17T18:00:00Z',provider:'Crossref',examined:100,queries:['Test dataset'],papers:[
 {id:'P1',title:'Dataset experiment',url:'https://doi.org/10.1234/use',year:2025,venue:'Journal',basis:'use_evidence',evidence:'Evaluated this dataset'},
 {id:'P2',title:'Dataset mention',url:'https://doi.org/10.1234/mention',year:2024,venue:'Journal',basis:'mention',evidence:''},
 {id:'P3',title:'Related experiment',url:'https://doi.org/10.1234/related',year:2026,venue:'Conference',basis:'related',evidence:''}
]};
let research:any;
beforeEach(()=>{research={eligible:true,research:{status:'completed',report}};vi.mocked(useData).mockImplementation(path=>({error:'',data:path.endsWith('/research')?research:{dataset:{id:'p',name:'Dataset',feasibility:'good',stage:'completed',subject_area:'Space',source_provider:'upload'},runs:[],snapshots:[],runCount:0}}));});
const publications=()=>renderToStaticMarkup(createElement(Research,{id:'p',view:'publications'}));
it('opens a dedicated publications tab directly while preserving existing tabs',()=>{
 const html=renderToStaticMarkup(createElement(DatasetDetail,{id:'p',query:'tab=publications'}));
 expect(html).toContain('aria-pressed="true" class="selected">Publications');expect(html).toContain('Dataset experiment');
 for(const label of ['Project ideas','Discuss with AI','Results &amp; logs','Settings'])expect(html).toContain(label);
 const results=renderToStaticMarkup(createElement(DatasetDetail,{id:'p',query:'tab=results'}));expect(results).toContain('Run history');expect(results).not.toContain('Dataset experiment');
});
it('shows publication summaries, saved papers, evidence groups and search coverage',()=>{
 const html=publications();expect(html).toContain('3 publications');expect(html).toContain('Possible dataset use');expect(html).toContain('Name matches');expect(html).toContain('Related work');expect(html).toContain('https://doi.org/10.1234/use');expect(html).toContain('Evaluated this dataset');expect(html).toContain('100 search results examined');expect(html).toContain('coverage is not exhaustive');expect(html).toContain('Summary text');expect(html).toContain('Covered so far');expect(html).toContain('Prior work');expect(html).toContain('Reported future work');
});
it('retains the research summary and links to publications from discussion',()=>{
 const html=renderToStaticMarkup(createElement(Research,{id:'p',onDiscuss:()=>{}}));expect(html).toContain('Summary text');expect(html).toContain('Candidate gaps');expect(html).toContain('#datasets/p?tab=publications');expect(html).toContain('Publications found (3)');expect(html).not.toContain('Dataset experiment');
});
it('distinguishes an empty completed search from queued, running, failed and ineligible research',()=>{
 research={eligible:true,research:{status:'completed',report:{...report,papers:[]}}};expect(publications()).toContain('No matching publications found in this search.');
 for(const [status,text] of [['queued','Research queued'],['running','Reviewing publications'],['failed','Retry research']]){research={eligible:true,research:{status}};const html=publications();expect(html).toContain(text);expect(html).not.toContain('0 publications');}
 research={eligible:false,research:null};expect(publications()).toContain('Available after a Good result.');
});
