import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const tests = ['workflow-check','research-home-check','model-providers-check','agent-check','start-check','run-lock-check','role-policy-check','library-reading-check','text-readings-check','paired-values-check','project-cli-check','shared-knowledge-check','research-graph-check','agent-widgets-check'];
for (const test of tests) {
  const directory=mkdtempSync(join(tmpdir(),'yanxu-test-library-'));
  const args = test==='shared-knowledge-check' ? ['--synthetic'] : [];
  try{execFileSync(process.execPath,[fileURLToPath(new URL(test+'.mjs',import.meta.url)), ...args],
    {stdio:'inherit',env:{...process.env,YANXU_LIBRARY_DIR:directory}});}
  finally{rmSync(directory,{recursive:true,force:true});}
}
