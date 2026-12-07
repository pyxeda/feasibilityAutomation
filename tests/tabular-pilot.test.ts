import {describe,expect,it} from "vitest";
import {evaluateTabular,numericTabularColumns,parseTabularCsv} from "../src/shared/tabular-feasibility";
import {makeTabularNotebook} from "../src/client/workspace/TabularPilot";

const generate=(n=90,separated=true)=>parseTabularCsv("sample_id,left,right,label\n"+
 Array.from({length:n*2},(_,i)=>{const j=i%n,g=Math.floor(i/n);return [i,separated?j/1000+g*20:j/1000,j/1000+(g%2)/100_000,i<n?"Basic":"Other"].join(",");}).join("\n"));
const opt={target:"label",features:["left","right"]};
describe("bounded tabular pilot",()=>{
 it("parses escaped quoted records and rejects malformed structure or oversize",()=>{
  expect(parseTabularCsv('\ufeffx,"a,b"\r\n1,"A ""quote"""\r\n2,"C\nD"').rows).toEqual([["1",'A "quote"'],["2","C\nD"]]);
  expect(()=>parseTabularCsv("x,y\n1\n")).toThrow(/same number/);
  expect(()=>parseTabularCsv('x,y\n1,"x"oops')).toThrow(/closing quote/);
  expect(()=>parseTabularCsv("a,a\n1,2")).toThrow(/distinct/);
  expect(()=>parseTabularCsv("q".repeat(750_001))).toThrow(/750/);
 });
 it("screens exact duplicates, blocks conflicting labels, and never offers obvious identifiers",()=>{
  const table=generate();
  expect(numericTabularColumns(table,"label")).toEqual(["left","right"]);
  table.rows.push(["D",...table.rows[0].slice(1)]);
  expect(evaluateTabular(table,opt).removedDuplicates).toBe(1);
  table.rows.push(["D2",...table.rows[0].slice(1,3),"Other"]);
  expect(()=>evaluateTabular(table,opt)).toThrow(/conflicting labels/);
 });
 it("leaves the holdout out of every fold, beats a majority baseline, and is reproducible",()=>{
  const table=generate();
  const a=evaluateTabular(table,opt);
  expect(a).toEqual(evaluateTabular(table,opt));
  const h=new Set(a.manifest.holdoutRows);
  expect(h.size).toBe(36);
  expect(a.holdoutSupport.map(x=>x.count)).toEqual([18,18]);
  expect(a.manifest.trainRows.some(x=>h.has(x))).toBe(false);
  expect(a.manifest.foldValidationRows).toHaveLength(5);
  expect(new Set(a.manifest.foldValidationRows.flat())).toEqual(new Set(a.manifest.trainRows));
  expect(a.metrics.accuracy).toBe(1);
  expect(a.baseline.balancedAccuracy).toBe(.5);
  expect(a.gate).toEqual({passed:true,reasons:[]});
 });
 it("does not release a notebook for small or low-performing holdouts",()=>{
  const small=evaluateTabular(generate(20),opt);
  expect(small.metrics.accuracy).toBe(1);
  expect(small.gate.passed).toBe(false);
  expect(small.gate.reasons.join(" ")).toMatch(/too small/);
  expect(makeTabularNotebook(small,"a".repeat(64))).toBeNull();
  const weak=evaluateTabular(generate(90,false),{...opt,features:["left","right"],qualityThreshold:1});
  expect(weak.gate.passed).toBe(false);
 });
 it("releases a fixed-template notebook for passing results without raw data",()=>{
  const a=evaluateTabular(generate(),opt), nb=makeTabularNotebook(a,"a".repeat(64));
  expect(nb?.nbformat).toBe(4);
  expect(nb?.cells[1].source.join("")).toContain("settings = json.loads");
  expect(nb?.cells[2].source.join("")).toContain("hashlib.sha256");
  expect(JSON.stringify(nb)).not.toContain("sample_id");
  expect(makeTabularNotebook(a,"invalid")).toBeNull();
 });
});
