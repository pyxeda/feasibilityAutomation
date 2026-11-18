import {expect,it} from 'vitest';
import {discoverProjects} from '../src/worker/services/project-discovery';
// Opt-in public metadata smoke: no dataset bytes, training, credentials or mutations.
it.skipIf(process.env.PUBLIC_SOURCE_SMOKE!=='1')('reads a real UCI labeled-image archive',async()=>{
 const r=await discoverProjects('uci','Rice Leaf Diseases',5);expect(r.candidates.some(c=>c.repository==='https://archive.ics.uci.edu/static/public/486/rice+leaf+diseases.zip')).toBe(true);
},20000);
it.skipIf(process.env.PUBLIC_SOURCE_SMOKE!=='1')('reads real Zenodo record metadata',async()=>{
 const r=await discoverProjects('zenodo','image classification',5);expect(Array.isArray(r.candidates)).toBe(true);expect(r.warning).toContain('validation');for(const c of r.candidates)expect(new URL(c.repository).hostname).toBe('zenodo.org');
},20000);
