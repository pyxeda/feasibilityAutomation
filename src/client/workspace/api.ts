import {useEffect,useState} from 'react';
function retryableRead(error:unknown){
 return error instanceof RequestError&&(error.status===429||[500,502,503,504].includes(error.status));
}
export class RequestError extends Error{constructor(message:string,readonly status:number,readonly code?:string){super(message);}}
const retryDelay=(signal:AbortSignal)=>new Promise<void>(resolve=>{
 if(signal.aborted){resolve();return;}
 const finish=()=>{clearTimeout(timer);signal.removeEventListener('abort',finish);resolve();};
 const timer=setTimeout(finish,650+Math.floor(Math.random()*300));signal.addEventListener('abort',finish,{once:true});
});
export type RecordData=Record<string,any>;
export async function request(path:string,method='GET',body?:unknown,signal?:AbortSignal,idempotencyKey?:string):Promise<any>{const response=await fetch('/api'+path,{method,signal,headers:{'Content-Type':'application/json',...(method==='POST'?{'Idempotency-Key':idempotencyKey??crypto.randomUUID()}:{})},body:body===undefined?undefined:JSON.stringify(body)});let result:any;try{result=await response.json();}catch{}if(!response.ok)throw new RequestError((result?.error??`Request failed (${response.status})`)+(response.status>=500&&result?.requestId?` · Request ${result.requestId}`:''),response.status,result?.code);return result;}
export function useData(path:string,refresh=0,poll:boolean|number=true){const [data,setData]=useState<any>(),[error,setError]=useState('');useEffect(()=>{const controller=new AbortController();let timer:ReturnType<typeof setTimeout>;setData(undefined);setError('');async function load(){try{let value;try{value=await request(path,'GET',undefined,controller.signal);}catch(error){if(!retryableRead(error)||controller.signal.aborted)throw error;await retryDelay(controller.signal);if(controller.signal.aborted)return;value=await request(path,'GET',undefined,controller.signal);}if(!controller.signal.aborted){setData(value);setError('');}}catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:'Could not load this page');}finally{if(poll&&!controller.signal.aborted)timer=setTimeout(load,typeof poll==='number'?poll:5000);}}void load();return()=>{controller.abort();clearTimeout(timer);};},[path,refresh,poll]);return {data,error};}
export const date=(value:string|null)=>value?new Date(value).toLocaleString(): '—';
export const title=(value:string)=>value.replaceAll('_',' ').replace(/^./,s=>s.toUpperCase());
export const read=(value:any,fallback:any={})=>{try{return typeof value==='string'?JSON.parse(value):value??fallback;}catch{return fallback;}};
export function clean(row:RecordData){const {id,nextRun,...rest}=row;return rest;}
