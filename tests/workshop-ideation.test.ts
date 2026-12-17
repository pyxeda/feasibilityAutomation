import {expect,it,vi} from 'vitest';
import {generateWorkshopIdeas,ideaCoverage} from '../src/worker/services/workshop-ideation';
import type {Env} from '../src/worker/types';
import type {ResearchPaper} from '../src/shared/research';
const sourceUrl='https://zenodo.org/records/100';
const paper:ResearchPaper={id:'P1',title:'Synthetic fixture',year:2025,url:'https://doi.org/10.1000/test',abstract:'',venue:'',basis:'source_citation',evidence:'An exact-source fixture reference.',sourceUrl};
const context={dataset:'Test Dataset',sourceUrl,membership:'verified_file',license:null,searchIncomplete:true,metrics:'{}',papers:[paper]};
const idea={title:'Measure parent-group leakage',contribution:'Quantify split sensitivity under a publication protocol, conditional on exact parent IDs.',experiment:'Freeze a minimum practical change, then score a fixed baseline on the same held-out cases by parent group.',closestPriorIds:['P1']};
it('requests exactly the missing ideas and gives the model no new data or human-input option',async()=>{
 const run=vi.fn(async(_model:unknown, _args:unknown)=>({response:{ideas:[idea,idea,idea]}}));
 const env={AI:{run}} as unknown as Pick<Env,'AI'>;
 const result=await generateWorkshopIdeas(env,context,[idea]);
 expect(result).toHaveLength(2);
 const args=run.mock.calls[0][1] as {messages:{content:string}[];response_format:{json_schema:{properties:{ideas:unknown}}}};
 const [system,input]=args.messages;
 expect(args.response_format.json_schema.properties.ideas).toMatchObject({minItems:2,maxItems:2});
 expect(system.content).toContain('no additional human input');
 expect(system.content).toContain('no additional datasets');
 expect(system.content).toContain('Raspberry Pi/ESP32');
 expect(JSON.parse(input.content)).toMatchObject({countRequested:2,establishedIdeasToAvoidRepeating:[idea]});
});
it('does not ask the model for speculative ideas when no exact source or use reference is verified',async()=>{
 const run=vi.fn();
 const env={AI:{run}} as unknown as Pick<Env,'AI'>;
 expect(await generateWorkshopIdeas(env,{...context,papers:[{...paper,basis:'mention'}]},[])).toEqual([]);
 expect(run).not.toHaveBeenCalled();
 expect(ideaCoverage(0)).toEqual({target:3,count:0,status:'incomplete'});
 expect(ideaCoverage(3)).toEqual({target:3,count:3,status:'complete'});
});

it('independently checks exact DOI references without promoting look-alikes or mentions',async()=>{
 const {verifySameDatasetUses}=await import('../src/worker/adapters/research');
 const use={...paper,sourceUrl:undefined,basis:'use_evidence' as const,evidence:'We use the exact dataset for evaluation.'};
 const mention={...use,id:'P2',basis:'mention' as const};
 const fetcher=vi.fn(async(_url:unknown)=>Response.json({message:{DOI:'10.1000/test',reference:[{DOI:'10.5281/zenodo.100'}]}}));
 expect(await verifySameDatasetUses([use,mention],sourceUrl,fetcher as unknown as typeof fetch)).toEqual([
  {...use,sourceUrl,evidence:expect.stringContaining('exact dataset source')},mention]);
 expect(fetcher).toHaveBeenCalledTimes(1);
 const mismatch=vi.fn(async()=>Response.json({message:{DOI:'10.1000/test',reference:[{unstructured:'https://zenodo.org/records/1000'}]}}));
 expect(await verifySameDatasetUses([use],sourceUrl,mismatch as unknown as typeof fetch)).toEqual([use]);
});

it('retains individually valid ideas even when a provider returns a malformed neighbor',async()=>{
 const run=vi.fn(async()=>({response:{ideas:[{...idea,experiment:''},idea]}}));
 const env={AI:{run}} as unknown as Pick<Env,'AI'>;
 expect(await generateWorkshopIdeas(env,context,[])).toEqual([idea]);
});
