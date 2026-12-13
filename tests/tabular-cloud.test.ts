import {Hono} from "hono";
import {describe,expect,it,vi} from "vitest";
import {tabularRoutes} from "../src/worker/routes/tabular";
import {requireAuth} from "../src/worker/middleware/auth";
import type {AppBindings,Env} from "../src/worker/types";
import {evaluateTabular,parseTabularCsv,TABULAR_LIMITS} from "../src/shared/tabular-feasibility";

const options={target:"label",features:["left","right"],qualityThreshold:.82,confirmIndependentRows:true};
const csv="\uFEFFleft,right,label\n"+Array.from({length:180},(_,i)=>[i,i<90?i%9:i%9+20,i<90?"A":"B"].join(",")).join("\n");
const endpoint="http://127.0.0.1/api/tabular/evaluate";
const customAuth = () => {
 const instance=new Hono<AppBindings>();
 instance.use("*",async(c,next)=>{
  const kind=c.req.header("test-kind");
  if(kind)c.set("identity",{email:"test@schovia.work",displayName:"Test account",subject:"fixture",kind:kind==="service"?"service":undefined});
  await next();
 });
 instance.route("/api/tabular",tabularRoutes);
 return instance;
};
const localEnv={ENVIRONMENT:"local",ALLOW_DEV_AUTH:"true",APP_URL:"http://127.0.0.1"} as Env;
const prodEnv={ENVIRONMENT:"production",CF_ACCESS_AUD:"fixture",CF_ACCESS_TEAM_DOMAIN:"fixture.cloudflareaccess.com"} as Env;
const actualAuth=()=>{
 const instance=new Hono<AppBindings>();
 instance.onError((e,c)=>c.json({error:e.name},("status" in e?e.status:500) as 400));
 instance.use("*",requireAuth);
 instance.route("/api/tabular",tabularRoutes);
 return instance;
};

function form(data:Blob|string=csv,setting:unknown=options){
 const body=new FormData();
 body.append("csv",typeof data==="string"?new Blob([data],{type:"text/csv"}):data,"private-name.csv");
 body.append("options",JSON.stringify(setting));
 return body;
}

describe("cloud tabular route",()=>{
 it("returns the original evaluator's scores and manifest with a raw-byte fingerprint, without touching storage",async()=>{
  const DB={prepare:vi.fn(()=>{throw new Error("Must not persist")})};
  const ARTIFACTS={put:vi.fn(()=>{throw new Error("Must not persist")})};
  const r=await actualAuth().request(endpoint,{method:"POST",body:form()},{...localEnv,DB,ARTIFACTS});
  expect(r.status).toBe(200);
  expect(r.headers.get("Cache-Control")).toBe("no-store");
  const {result,sha256}=await r.json() as {result:unknown;sha256:string};
  expect(result).toEqual(evaluateTabular(parseTabularCsv(csv),options));
  const {createHash}=await import("node:crypto");
  expect(sha256).toBe(createHash("sha256").update(csv).digest("hex"));
  expect(DB.prepare).not.toHaveBeenCalled();
  expect(ARTIFACTS.put).not.toHaveBeenCalled();
 });
 it("rejects anonymous, service and untrusted-origin calls without reading the CSV",async()=>{
  const app=customAuth(), real=actualAuth();
  expect((await app.request(endpoint,{method:"POST",body:form()})).status).toBe(401);
  expect((await app.request(endpoint,{method:"POST",headers:{"test-kind":"service"},body:form()})).status).toBe(403);
  expect((await real.request(endpoint,{method:"POST",body:form()},prodEnv)).status).toBe(401);
  expect((await real.request(endpoint,{method:"POST",headers:{origin:"https://not-schovia.invalid"},body:form()},localEnv)).status).toBe(403);
 });
 it("rejects mismatched input, missing confirmation and duplicate parts without reflecting private content",async()=>{
  const app=actualAuth();
  const run=(body:FormData)=>app.request(endpoint,{method:"POST",body},localEnv);
  const unconfirmed=await run(form(csv,{...options,confirmIndependentRows:false}));
  expect(unconfirmed.status).toBe(400);
  const duplicate=form();
  duplicate.append("options","{}");
  expect((await run(duplicate)).status).toBe(400);
  const bad=await run(form("PRIVATE_DATA,label\n1,\x00"));
  expect(bad.status).toBe(400);
  expect(await bad.text()).not.toContain("PRIVATE_DATA");
  expect((await run(form(new Blob([Uint8Array.of(255,253)])))).status).toBe(400);
  expect((await app.request(endpoint,{method:"POST",body:csv},localEnv)).status).toBe(415);
 });
 it("enforces file, advertised and actual streaming limits",async()=>{
  const app=actualAuth();
  expect((await app.request(endpoint,{method:"POST",body:form("x".repeat(TABULAR_LIMITS.bytes+1))},localEnv)).status).toBe(413);
  expect((await app.request(endpoint,{method:"POST",body:form(),headers:{"Content-Length":"9999999"}},localEnv)).status).toBe(413);
  const source=new Request(endpoint,{method:"POST",body:form("x".repeat(TABULAR_LIMITS.bytes+25_000))});
  expect(source.headers.get("Content-Length")).toBeNull();
  expect((await app.fetch(source,localEnv)).status).toBe(413);
 });
});
