import {expect,it} from 'vitest';
import {organizationalReference} from '../src/worker/adapters/dataset-citations';
import {provenanceDecision} from '../src/worker/services/workshop-publication';
it('distinguishes verified provenance, confirmed absence and incomplete checks',()=>{
 const base={sourceUrl:null,papers:[],status:'no_match' as const,descriptionChecked:true};
 expect(provenanceDecision(base)).toBe('rejected');
 expect(provenanceDecision({...base,descriptionChecked:false})).toBe('incomplete');
 expect(provenanceDecision({...base,status:'unavailable'})).toBe('incomplete');
 expect(provenanceDecision({...base,declarationUnverified:true})).toBe('incomplete');
 expect(provenanceDecision({...base,declaredOrganization:'https://archive.ics.uci.edu/dataset/1'})).toBe('rejected');
 const originalInstitution={...base,verifiedOrganization:'https://archive.ics.uci.edu/dataset/1'};
 expect(provenanceDecision(originalInstitution)).toBe('verified');
 expect(provenanceDecision({...originalInstitution,verifiedOrganization:'https://archive.ics.uci.edu/'})).toBe('rejected');
});
it('accepts explicitly sourced institutional dataset pages, not uploader names or bare homepages',()=>{
 expect(organizationalReference('Data source: https://archive.ics.uci.edu/dataset/53/iris')).toBe('https://archive.ics.uci.edu/dataset/53/iris');
 expect(organizationalReference('Kaggle uploader: NASA')).toBeUndefined();
 expect(organizationalReference('Data source: https://www.cdc.gov/')).toBeUndefined();
});
