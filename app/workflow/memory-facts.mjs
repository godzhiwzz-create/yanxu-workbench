// Project measured bytes into the same view for tools, saved orders and the browser.
// Never infer available RAM or a per-job allowance from a free-page count.
const pressureLabels={normal:'正常',warning:'警告',critical:'危急'};
const bytes=n=>Number.isSafeInteger(n)&&n>=0?n:null;
const belowPrecision=n=>n>0&&n/2**30<0.01;
const gib=n=>n==null?null:belowPrecision(n)?n/2**30:Number((n/2**30).toFixed(2));
const amount=n=>belowPrecision(n)?'<0.01 GiB':gib(n)+' GiB';

export function memoryFacts(device){
 if(!device||typeof device!=='object')return {};
 const total=bytes(device.totalMemoryBytes)||null;
 const snapshot=['freeMemoryBytes','availableMemoryBytes','memoryPressure'].some(key=>Object.hasOwn(device,key));
 if(!snapshot)return total?{totalMemoryBytes:total,totalMemoryGiB:gib(total),memorySummary:'内存总量 '+amount(total)}:{};

 // Older receipts put os.freemem() under the same key on every platform.
 // On Linux its meaning depended on libuv and kernel support. Keep such samples unclassified.
 const legacy=!Object.hasOwn(device,'availableMemoryBytes');
 const oldFree=bytes(device.freeMemoryBytes);
 const free=legacy&&['linux','win32'].includes(device.platform)?null:oldFree;
 const available=legacy&&device.platform==='win32'?oldFree:bytes(device.availableMemoryBytes);
 const pressure=typeof device.memoryPressure==='string'&&Object.hasOwn(pressureLabels,device.memoryPressure)?device.memoryPressure:null;
 const summary=[total?'内存总量 '+amount(total):null,
  pressure?'内存压力'+pressureLabels[pressure]:'内存压力未知',
  available==null?'系统可用内存未知':'系统可用内存约 '+amount(available),
  free==null?null:'瞬时空闲 '+amount(free)].filter(Boolean).join('，');
 return {memorySummary:summary,
  memoryGuidance:'按 GiB 报告内存。瞬时空闲不代表系统可用量，不得仅凭空闲值判断内存紧张或限制实验。单个任务的内存预算需另查执行环境限制、并发占用和实测峰值。',
  totalMemoryGiB:gib(total),availableMemoryGiB:gib(available),freeMemoryGiB:gib(free),
  totalMemoryBytes:total,availableMemoryBytes:available,freeMemoryBytes:free,
  availableMemorySource:available==null?null:device.platform==='linux'?'/proc/meminfo MemAvailable':
   device.platform==='win32'?'GlobalMemoryStatusEx ullAvailPhys':null,
  memoryPressure:pressure,memoryPressureSource:pressure&&device.platform==='darwin'?'kern.memorystatus_vm_pressure_level':null};
}

export function hardwareView(device){
 return {...device,...memoryFacts(device)};
}
