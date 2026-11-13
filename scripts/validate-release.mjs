import {existsSync} from 'node:fs';
import {spawnSync} from 'node:child_process';

const localPython=process.platform==='win32'?'training/.venv/Scripts/python.exe':'training/.venv/bin/python';
const python=process.env.FEASIBILITY_PYTHON||(existsSync(localPython)?localPython:'python3');
for(const [command,args] of [
 [process.platform==='win32'?'npm.cmd':'npm',['run','validate']],
 [python,['-m','unittest','discover','-s','training/tests','-v']],
]){
 const result=spawnSync(command,args,{stdio:'inherit'});
 if(result.error){console.error(result.error.message);process.exit(1);}
 if(result.status!==0)process.exit(result.status??1);
}
