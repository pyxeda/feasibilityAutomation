import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
const files={'time_budget.py':'training/time_budget.py','feature_screen.py':'training/feature_screen.py','engine.py':'training/engine.py','run.py':'training/local_cli.py','requirements.txt':'training/requirements.txt'};
mkdirSync('src/worker/generated',{recursive:true});
writeFileSync('src/worker/generated/local-runner.json',JSON.stringify(Object.fromEntries(Object.entries(files).map(([name,path])=>[name,readFileSync(path,'utf8')]))));
