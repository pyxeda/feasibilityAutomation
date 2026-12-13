import {Hono} from "hono";
import {z} from "zod";
import {evaluateTabular, parseTabularCsv, TabularInputError, TABULAR_LIMITS} from "../../shared/tabular-feasibility";
import type {AppBindings} from "../types";

const MAX_SETTINGS_BYTES=16_384;
const MAX_REQUEST_BYTES=TABULAR_LIMITS.bytes+MAX_SETTINGS_BYTES+4096;
const optionsSchema=z.strictObject({
 target:z.string().min(1).max(80),
 features:z.array(z.string().min(1).max(80)).min(1).max(TABULAR_LIMITS.features),
 qualityThreshold:z.number().min(0).max(1),
 confirmIndependentRows:z.literal(true),
});

type BodyResult={data:ArrayBuffer}|{status:400|413;error:string};

/** Bound the actual stream as well as the advertised size. No body, CSV, or settings are logged or persisted. */
async function readRequest(request:Request):Promise<BodyResult>{
 const length=request.headers.get("Content-Length");
 if(length!==null&&(!/^\d+$/.test(length)||Number(length)>MAX_REQUEST_BYTES)){
  return {status:413,error:"The uploaded CSV must be no larger than 750 KB."};
 }
 if(!request.body)return {status:400,error:"Attach your CSV file and evaluation settings."};
 const reader=request.body.getReader();
 const output=new Uint8Array(MAX_REQUEST_BYTES);
 let used=0;
 try{
  while(true){
   const {done,value}=await reader.read();
   if(done)break;
   if(value.byteLength>MAX_REQUEST_BYTES-used){
    await reader.cancel().catch(()=>{});
    return {status:413,error:"The uploaded CSV must be no larger than 750 KB."};
   }
   output.set(value,used);
   used+=value.byteLength;
  }
 }catch{
  return {status:400,error:"The upload was interrupted. Select the CSV and try again."};
 }finally{reader.releaseLock();}
 if(!used)return {status:400,error:"Attach your CSV file and evaluation settings."};
 return {data:output.buffer.slice(0,used)};
}

export const tabularRoutes=new Hono<AppBindings>({strict:false});
tabularRoutes.post("/evaluate", async c=>{
 c.header("Cache-Control","no-store");
 const identity=c.get("identity");
 if(!identity?.subject)return c.json({error:"Sign in to run the tabular pilot."},401);
 if(identity.kind==="service")return c.json({error:"User sign-in required."},403);
 const type=c.req.header("Content-Type")??"";
 const encoding=c.req.header("Content-Encoding");
 if(!/^multipart\/form-data\s*;\s*boundary=(?:"[A-Za-z0-9'()+_,.\/:=? -]{1,70}"|[A-Za-z0-9'()+_,.\/:=?-]{1,70})\s*$/i.test(type)||
   (encoding!==undefined&&encoding.toLowerCase()!=="identity")){
  return c.json({error:"Send a plain CSV file using the tabular pilot form."},415);
 }
 const bounded=await readRequest(c.req.raw);
 if("status" in bounded)return c.json({error:bounded.error},bounded.status);
 let form:FormData;
 try{form=await new Response(bounded.data,{headers:{"Content-Type":type}}).formData();}
 catch{return c.json({error:"Could not read the upload. Select a plain CSV file and try again."},400);}
 const file=form.get("csv"),rawSettings=form.get("options");
 if([...form.keys()].length!==2 || form.getAll("csv").length!==1 || form.getAll("options").length!==1 ||
   !(file instanceof Blob) || !file.size || typeof rawSettings!=="string" || new TextEncoder().encode(rawSettings).length>MAX_SETTINGS_BYTES){
  return c.json({error:"Attach one CSV file and valid evaluation settings."},400);
 }
 if(file.size>TABULAR_LIMITS.bytes)return c.json({error:"The uploaded CSV must be no larger than 750 KB."},413);
 let settings:unknown;
 try{settings=JSON.parse(rawSettings);}catch{return c.json({error:"The evaluation settings are not valid."},400);}
 const parsed=optionsSchema.safeParse(settings);
 if(!parsed.success)return c.json({error:"Choose a target, eligible numeric features and a quality threshold, and confirm that the rows are independent."},400);
 const raw=await file.arrayBuffer();
 let csv:string;
 try{csv=new TextDecoder("utf-8",{fatal:true}).decode(raw);}
 catch{return c.json({error:"Choose a valid UTF-8 CSV."},400);}
 try{
  const result=evaluateTabular(parseTabularCsv(csv),parsed.data);
  const digest=await crypto.subtle.digest("SHA-256",raw);
  const sha256=[...new Uint8Array(digest)].map(byte=>byte.toString(16).padStart(2,"0")).join("");
  return c.json({result,sha256});
 }catch(error){
  if(error instanceof TabularInputError)return c.json({error:error.message},400);
  // Only the parent app's generic error handling sees unexpected evaluator failures.
  throw new Error("Tabular evaluation failed.");
 }
});
