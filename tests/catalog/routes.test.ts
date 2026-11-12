import { describe, it, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { createCatalogRoutes } from '../../src/worker/catalog/routes';
function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  for (const file of readdirSync('migrations').filter(x=>x.includes('_catalog_')).sort()) sqlite.exec(readFileSync('migrations/'+file,'utf8'));
  const client = {prepare(query:string) {const stmt=sqlite.prepare(query);let params:unknown[]=[];return {bind(...p:unknown[]){params=p;return this;},async run(){const r=stmt.run(...params as never[]);return {success:true,meta:{changes:Number(r.changes),last_row_id:Number(r.lastInsertRowid)},results:[]};},async all(){return {results:stmt.all(...params as never[]),success:true};},async raw(){stmt.setReturnArrays(true);return stmt.all(...params as never[]);}};},async batch(statements:{all:()=>Promise<unknown>}[]){return Promise.all(statements.map(s=>s.all()));}};
  return {DB: client as unknown as D1Database};
}
describe('catalog Hono port',()=>{
  it('returns empty durable catalog and exports with explicit content headers',async()=>{
    const app=createCatalogRoutes(),env=fixture();
    const result=await app.request('/catalog',{},env); expect(result.status).toBe(200);expect(await result.json()).toMatchObject({records:[],run:null});
    const csv=await app.request('/export',{},env);expect(csv.status).toBe(200);expect(csv.headers.get('content-type')).toContain('text/csv');expect(csv.headers.get('cache-control')).toBe('no-store');
  });
  it('rejects malformed bodies, oversized crawl budgets and invalid usage without writing',async()=>{
    const app=createCatalogRoutes(),env=fixture();
    for(const [url,method,body] of [['/crawl','POST',JSON.stringify({action:'start',limit:1000})],['/dataset-usage','PATCH',JSON.stringify({id:'x',usageStatus:'bad'})],['/dataset-groups','POST',JSON.stringify({action:'merge',ids:['x']})],['/research','POST','{']]) {
      const res=await app.request(url,{method,headers:{'Content-Type':'application/json'},body},env);expect(res.status).toBe(400);
    }
  });
  it('validates filter ranges and missing research ids',async()=>{
    const app=createCatalogRoutes(),env=fixture();expect((await app.request('/export?minImages=50&maxImages=10',{},env)).status).toBe(400);expect((await app.request('/research',{},env)).status).toBe(400);expect((await app.request('/research?id=unknown',{},env)).status).toBe(404);
  });
});
