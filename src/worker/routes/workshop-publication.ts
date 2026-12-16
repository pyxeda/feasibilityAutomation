import {Hono} from 'hono';
import type {AppBindings} from '../types';
import {WorkshopPublicationRepository} from '../repositories/workshop-publication';
export const workshopPublication=new Hono<AppBindings>();
workshopPublication.get('/',async c=>c.json({enabled:c.env.WORKSHOP_REVIEW_ENABLED==='true',counts:await new WorkshopPublicationRepository(c.env).counts()}));
workshopPublication.get('/:id',async c=>{
 const data=await new WorkshopPublicationRepository(c.env).get(c.req.param('id'));
 return data?c.json({...data,enabled:c.env.WORKSHOP_REVIEW_ENABLED==='true'}):c.json({error:'Project not found.'},404);
});
