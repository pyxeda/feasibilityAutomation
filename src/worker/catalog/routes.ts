import { Hono } from 'hono';
import { drizzle } from 'drizzle-orm/d1';
import { z } from 'zod';
import * as schema from './schema';
import { createCatalogService } from './crawl-service.mjs';
import { createResearchService } from './research-service.mjs';
import { csv, filterDatasets, filterError, searchParams } from './catalog-search.mjs';

export type CatalogBindings = { DB: D1Database };
const startSchema = z.object({ action: z.literal('start'), urls: z.array(z.string().max(2048)).max(20).default([]), limit: z.number().int().min(1).max(40).default(20), mode: z.enum(['discover','refresh','dates']).default('discover') });
const stepSchema = z.object({ action: z.literal('step'), id: z.string().min(1).max(200) });
const crawlSchema = z.discriminatedUnion('action', [startSchema, stepSchema]);
const groupSchema = z.discriminatedUnion('action', [z.object({action:z.literal('merge'),ids:z.array(z.string().min(1).max(200)).min(2).max(50)}),z.object({action:z.literal('separate'),id:z.string().min(1).max(200)})]);
const usageSchema = z.object({id:z.string().min(1).max(200),usageStatus:z.enum(['new','partially_used','used'])});
const researchSchema = z.object({id:z.string().min(1).max(200),term:z.string().trim().min(1).max(300).optional()});
function services(env: CatalogBindings) {
  const db = drizzle(env.DB);
  const catalog = createCatalogService(db, schema);
  const research = createResearchService(db, schema);
  return { catalog, research, records: async () => research.attach(await catalog.groupedCatalog()) };
}

/** Mounted under /api AFTER the app's Access auth and origin middleware. */
export function createCatalogRoutes() {
  const app = new Hono<{Bindings:CatalogBindings}>();
  app.onError((error,c) => {
      if(error instanceof z.ZodError) return c.json({error:'Invalid request.',details:error.flatten()},400);
      if(error instanceof SyntaxError) return c.json({error:'Invalid JSON request.'},400);
      const status = Number((error as {status?:number}).status);
      if([400,404,409,429].includes(status)) return new Response(JSON.stringify({error:(error as Error).message}),{status,headers:{'Content-Type':'application/json'}});
      console.error(JSON.stringify({event:'catalog_error',path:c.req.path,error:error instanceof Error?error.message:'Unknown failure'}));
      return c.json({error:'Catalog operation failed. Please try again.'},503);
  });
  app.get('/catalog', async c => { const s=services(c.env); return c.json({records:await s.records(),run:await s.catalog.latestRun(),discovery:await s.catalog.discoveryStats()}); });
  app.post('/crawl', async c => {
    const body=crawlSchema.parse(await c.req.json()),s=services(c.env);
    const run=body.action==='start'?await s.catalog.startRun(body.urls,body.limit,body.mode):await s.catalog.stepRun(body.id);
    return c.json({run});
  });
  app.post('/dataset-groups',async c=>{const body=groupSchema.parse(await c.req.json()),s=services(c.env);if(body.action==='merge')await s.catalog.mergeDatasets(body.ids);else await s.catalog.separateSource(body.id);return c.json({records:await s.records()});});
  app.patch('/dataset-usage',async c=>{const body=usageSchema.parse(await c.req.json());return c.json({record:await services(c.env).catalog.updateUsage(body.id,body.usageStatus)});});
  app.get('/research',async c=>{const id=z.string().min(1).max(200).parse(c.req.query('id')),s=services(c.env),group=(await s.catalog.groupedCatalog()).find((r:{id:string})=>r.id===id);if(!group)return c.json({error:'Dataset not found.'},404);return c.json(await s.research.details(group));});
  app.post('/research',async c=>{const body=researchSchema.parse(await c.req.json()),s=services(c.env),group=(await s.catalog.groupedCatalog()).find((r:{id:string})=>r.id===body.id);if(!group)return c.json({error:'Dataset not found.'},404);return c.json(await s.research.search(group,body.term));});
  app.get('/export',async c=>{const params=new URL(c.req.url).searchParams,filters=searchParams(params),error=filterError(filters);if(error)return c.json({error},400);const rows=filterDatasets(await services(c.env).records(),filters),json=params.get('format')==='json';return new Response(json?JSON.stringify(rows,null,2):csv(rows),{headers:{'Content-Type':json?'application/json':'text/csv; charset=utf-8','Content-Disposition':`attachment; filename="image-datasets.${json?'json':'csv'}"`,'Cache-Control':'no-store'}});});
  return app;
}
