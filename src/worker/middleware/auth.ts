import {createMiddleware} from 'hono/factory';
import {authenticate} from '../adapters/cloudflareAccess';
import type {AppBindings} from '../types';
export const requireAuth=createMiddleware<AppBindings>(async(c,next)=>{c.set('identity',await authenticate(c.req.raw,c.env));if(!['GET','HEAD','OPTIONS'].includes(c.req.method)){const origin=c.req.header('Origin');const allowed=c.env.ENVIRONMENT==='local'?[c.env.APP_URL,'http://127.0.0.1:5186','http://localhost:5186']: [c.env.APP_URL];if(origin&&!allowed.includes(origin))return c.json({error:'invalid_origin'},403);}await next();});
