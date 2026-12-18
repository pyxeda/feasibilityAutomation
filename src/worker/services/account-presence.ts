import type {Context} from 'hono';
import type {AppBindings} from '../types';
import type {Identity} from '../../shared/contracts';

const cooldownMs=5*60*1000;
// This small, expiring per-isolate cache only limits telemetry. It never authenticates users.
const recentlyNoted=new Map<string,number>();
export async function noteAccountPresence(c:Context<AppBindings>, identity:Identity){
 if(identity.kind==='service')return;
 const now=Date.now(),email=identity.email.toLowerCase();
 if((recentlyNoted.get(email)??0)>now)return;
 if(recentlyNoted.size>=512)for(const [key,expiry] of recentlyNoted){if(expiry<=now)recentlyNoted.delete(key);}
 if(recentlyNoted.size>=512)return;
 recentlyNoted.set(email,now+cooldownMs);
 const task=(async()=>{
  try{
   await c.env.DB.prepare("INSERT INTO app_users(email,display_name,last_seen) VALUES(?,?,?) ON CONFLICT(email) DO UPDATE SET display_name=excluded.display_name,last_seen=excluded.last_seen WHERE excluded.display_name!=app_users.display_name OR app_users.last_seen<?")
    .bind(email,identity.displayName,new Date(now).toISOString(),new Date(now-cooldownMs).toISOString()).run();
  }catch(error){
   console.warn(JSON.stringify({event:'account_presence_unavailable',requestId:c.get('requestId'),type:error instanceof Error?error.name:'unknown'}));
  }
 })();
 // Cloudflare keeps the observational write alive without making it a sign-in prerequisite.
 let context:{waitUntil(task:Promise<unknown>):void}|undefined;
 try{context=c.executionCtx;}catch{/* Local request fixtures can omit a Worker context. */}
 if(context)context.waitUntil(task);else await task;
}
