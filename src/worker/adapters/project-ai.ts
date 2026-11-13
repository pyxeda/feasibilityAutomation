import {z} from 'zod';
import type {Env} from '../types';
import {AppError} from '../lib/errors';
export const discussionModel='@cf/meta/llama-3.3-70b-instruct-fp8-fast';
export type ChatMessage={role:'system'|'user'|'assistant';content:string};
export async function discussProject(env:Env,messages:ChatMessage[]){
 let timer:ReturnType<typeof setTimeout>|undefined;
 try{
  const output=await Promise.race([
   env.AI.run(discussionModel,{messages,max_tokens:1000,temperature:.4}),
   new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('AI timeout')),45000);})
  ]);
  return z.object({response:z.string().trim().min(1).max(16000)}).parse(output).response;
 }catch(error){
  console.error(JSON.stringify({event:'project_ai_failed',type:error instanceof Error?error.name:'unknown'}));
  throw new AppError(503,'ai_unavailable','AI unavailable. Retry your message.');
 }finally{if(timer)clearTimeout(timer);}
}
