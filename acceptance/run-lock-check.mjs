import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {mkdtemp,readFile,rename,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {lockRun} from '../bin/run-lock.mjs';

const dir=await mkdtemp(join(tmpdir(),'research-lock-')), path=join(dir,'run.json.lock');
const mod=new URL('../bin/run-lock.mjs',import.meta.url).href;
const code='import {lockRun} from '+JSON.stringify(mod)+';lockRun(process.argv[1]); process.send("ready");setInterval(()=>{},99999);';
try {
  const release=lockRun(path);
  assert.equal(JSON.parse(await readFile(path,'utf8')).pid,process.pid);
  assert.throws(()=>lockRun(path),/PID/);
  await rename(path,path+'.moved');
  await writeFile(path,'');
  release();
  assert.equal(await readFile(path,'utf8'),'');
  assert.throws(()=>lockRun(path),/手工移除/);
  await rm(path);
  if(process.platform!=='win32'){
    for (const signal of ['SIGINT','SIGTERM','SIGKILL']) {
      const child=spawn(process.execPath,['--input-type=module','-e',code,path],{stdio:['ignore','ignore','inherit','ipc']});
      try {
        await once(child,'message');
        assert.equal(JSON.parse(await readFile(path,'utf8')).pid,child.pid);
        const exiting=once(child,'exit');
        child.kill(signal);
        const [code,bySignal]=await exiting;
        if(signal==='SIGKILL'){
          assert.equal(bySignal,signal);
          assert.throws(()=>lockRun(path),/PID.*手工移除/);
          assert.ok(existsSync(path));
        }else{
          assert.equal(code,signal==='SIGINT'?130:143);
          assert.ok(!existsSync(path));
        }
      }finally{if(child.exitCode===null && !child.signalCode)child.kill('SIGKILL');}
    }
  }
  console.log('通过 · 锁记录进程与时间、并发互斥、中断清理、强制终止和旧空锁人工恢复，保留后来写入者的锁。');
}finally{await rm(dir,{recursive:true,force:true});}
