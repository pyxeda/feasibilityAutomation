import {Hono} from 'hono';
import type {AppBindings} from '../types';
import {interpretHostedConfig} from '../../shared/hosted-detection';

export const detection=new Hono<AppBindings>();
detection.all('*',async c=>{
 const identity=c.get('identity');if(!identity||identity.kind==='service')return c.json({error:'User sign-in required.'},403);
 const path=new URL(c.req.url).pathname.replace(/^\/api\/detection/,'');
 if(path==='/config'&&c.req.method==='GET'&&(!c.env.DETECTION_HOST||c.env.DETECTION_HOSTED_ENABLED!=='true'))
  return c.json({enabled:false,models:interpretHostedConfig(c.env.DETECTION_HOSTED_MODELS),maximumConcurrentRuns:1});
 if(!c.env.DETECTION_HOST||c.env.DETECTION_HOSTED_ENABLED!=='true')return c.json({error:'The cloud detection runtime is not enabled yet.'},503);
 const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(identity.email.toLowerCase()));
 const owner=Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
 const method=c.req.method;const headers=new Headers({'X-Detection-Owner':owner});
 for(const key of ['Content-Type','Content-Length']){const v=c.req.header(key);if(v)headers.set(key,v);}
 const ns=c.env.DETECTION_HOST;
 return ns.get(ns.idFromName('single-detection-slot-v1')).fetch(new Request('https://internal'+path,{
  method,headers,body:method==='GET'||method==='HEAD'?null:c.req.raw.body,
 }));
});
