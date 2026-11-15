import {describe,expect,it,vi} from 'vitest';
import {loadIdentity,signInUrl} from '../src/client/sign-in';

describe('staff API sign-in handoff',()=>{
 it('uses same-origin credentials and retains the current view through Access',async()=>{
  const request=vi.fn(async()=>new Response(null,{status:401})),navigate=vi.fn();
  await loadIdentity(new URL('https://feasibility.schovia.work/#datasets/example'),request as typeof fetch,navigate);
  expect(request).toHaveBeenCalledWith('/api/me',{credentials:'same-origin',redirect:'manual'});
  expect(navigate).toHaveBeenCalledWith('/api/auth/complete?view=%23datasets%2Fexample');
  expect(signInUrl('')).toBe('/api/auth/complete?view=%23dashboard');
  expect(signInUrl('#get?interest=one&two')).toBe('/api/auth/complete?view=%23get%3Finterest%3Done%26two');
 });
 it('handles blocked fetch redirects and refuses a sign-in redirect loop',async()=>{
  const request=vi.fn(async()=>{throw new TypeError('Failed to fetch');}),navigate=vi.fn();
  await loadIdentity(new URL('https://feasibility.schovia.work/#get'),request as typeof fetch,navigate);
  expect(navigate).toHaveBeenCalledOnce();navigate.mockClear();
  await expect(loadIdentity(new URL('https://feasibility.schovia.work/?api_signin=complete#get'),request as typeof fetch,navigate)).rejects.toThrow();
  expect(navigate).not.toHaveBeenCalled();
 });
 it('recognizes opaque Access redirects without following them in fetch',async()=>{
  const navigate=vi.fn(),request=vi.fn(async()=>({type:'opaqueredirect',status:0,ok:false} as Response));
  await loadIdentity(new URL('https://feasibility.schovia.work/'),request as typeof fetch,navigate);
  expect(navigate).toHaveBeenCalledOnce();
 });
 it('accepts JSON identity and does not disguise server or authorization errors',async()=>{
  const navigate=vi.fn(),url=new URL('https://feasibility.schovia.work/');
  const identity={email:'staff@example.com'};
  expect(await loadIdentity(url,vi.fn(async()=>Response.json(identity)) as typeof fetch,navigate)).toEqual(identity);
  for(const status of [403,500])await expect(loadIdentity(url,vi.fn(async()=>new Response(null,{status})) as typeof fetch,navigate)).rejects.toThrow(String(status));
  expect(navigate).not.toHaveBeenCalled();
 });
});
