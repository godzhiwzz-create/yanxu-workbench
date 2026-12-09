import {closeSync,fstatSync,lstatSync,openSync,readFileSync,unlinkSync,writeFileSync} from 'node:fs';

const held = new Set();
function releaseOnExit() {
  for (const release of held) {
    try {release();} catch { /* A stale lock is safer than removing another writer's lock. */ }
  }
}
const interrupt = () => process.exit(130), terminate = () => process.exit(143);

function conflict(path) {
  let owner = '';
  try {
    const st = lstatSync(path);
    if (st.isFile() && st.size <= 512) {
      const {pid,createdAt} = JSON.parse(readFileSync(path,'utf8'));
      if (Number.isSafeInteger(pid) && pid>0 && typeof createdAt === 'string' &&
          /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(createdAt)) {
        owner = '，登记 PID '+pid+'，创建于 '+createdAt;
      }
    }
  } catch { /* An older lock can legitimately be empty. */ }
  return Error('运行文件已加锁'+owner+'。请检查是否还有进程在写入该运行。确认原进程已结束后，手工移除 '+path+'，再用 --resume 恢复最后保存的步骤。');
}

export function lockRun(path) {
  let fd;
  try {fd=openSync(path,'wx',0o600);}
  catch (e) {if(e.code==='EEXIST')throw conflict(path);throw e;}
  const own = fstatSync(fd,{bigint:true});
  function release() {
    if (!held.delete(release)) return;
    try {
      // A user might have moved this lock to recover another job.
      const now = lstatSync(path,{bigint:true,throwIfNoEntry:false});
      if (now && now.dev===own.dev && now.ino===own.ino) unlinkSync(path);
    } finally {
      closeSync(fd);
      if (!held.size) {
        process.off('exit',releaseOnExit);
        process.off('SIGINT',interrupt);
        process.off('SIGTERM',terminate);
      }
    }
  }
  if (!held.size) {
    process.once('exit',releaseOnExit);
    process.once('SIGINT',interrupt);
    process.once('SIGTERM',terminate);
  }
  held.add(release);
  try {writeFileSync(fd,JSON.stringify({pid:process.pid,createdAt:new Date().toISOString()})+'\n');}
  catch (e) {release();throw e;}
  return release;
}
