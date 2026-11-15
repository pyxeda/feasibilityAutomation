function finite(value:unknown):value is number{return typeof value==='number'&&Number.isFinite(value);}
export function percentage(value:unknown){return finite(value)?`${(value*100).toFixed(1)}%`:'Not available';}
export function summarizeResult(value:unknown){
 const result=value&&typeof value==='object'?value as Record<string,any>:{};
 const holdout=result.holdoutMetrics??{},macro=holdout.macro??holdout;
 const selected=Array.isArray(result.trials)?result.trials.find((trial:any)=>result.protocol==='feature-screen-v1'?trial.regularizationAlpha===result.selectedRegularizationAlpha:trial.learningRate===result.selectedLearningRate):undefined;
 const support=Array.isArray(holdout.perClass)?holdout.perClass.reduce((sum:number,row:any)=>sum+(finite(row.support)?row.support:0),0):null;
 return {accuracy:percentage(holdout.accuracy),precision:percentage(macro.precision),recall:percentage(macro.recall),f1:percentage(macro.f1),method:result.protocol==='feature-screen-v1'?'Frozen ResNet-18 + ridge':'ResNet-152 fine-tuning',parameterLabel:result.protocol==='feature-screen-v1'?'Regularization':'Selected learning rate',parameter:result.protocol==='feature-screen-v1'?String(result.selectedRegularizationAlpha??'Not available'):String(result.selectedLearningRate??'Not available'),learningRate:finite(result.selectedLearningRate)?String(result.selectedLearningRate):'Not available',meanCV:percentage(selected?.meanAccuracy),support};
}
export function RunSummary({raw}:{raw:string}){
 let result:unknown;try{result=JSON.parse(raw);}catch{return <p role="alert" className="notice error">Saved results could not be displayed. Download results.json to inspect them.</p>;}
 const summary=summarizeResult(result);const sampling=(result as any)?.sampling;
 return <section aria-label="Experiment results"><h3>Holdout results</h3>
 <div className="table-wrap"><table><thead><tr><th>Accuracy</th><th>Precision (macro)</th><th>Recall (macro)</th><th>F1 (macro)</th></tr></thead><tbody><tr><td>{summary.accuracy}</td><td>{summary.precision}</td><td>{summary.recall}</td><td>{summary.f1}</td></tr></tbody></table></div>
 <p>{summary.method} · {summary.parameterLabel}: <strong>{summary.parameter}</strong> · Mean five-fold validation accuracy: <strong>{summary.meanCV}</strong>{summary.support!==null&&<> · Holdout: <strong>{summary.support} images</strong></>}</p>
 {sampling?.mode==='adaptive'&&<p>Balanced sample: {sampling.finalTrainImages} training · {sampling.holdoutImages} holdout · {sampling.expanded?'expanded after screening':'screening size retained'}.</p>}
 <details><summary>Full results, per-fold metrics and confusion matrices (JSON)</summary><pre>{JSON.stringify(result,null,2)}</pre></details>
 </section>;
}
