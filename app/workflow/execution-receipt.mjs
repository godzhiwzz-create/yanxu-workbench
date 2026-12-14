import {memoryFacts} from './memory-facts.mjs';

export async function runExperimentWithReceipt(batch) {
  const {runExperiment}=await import('./experiment.mjs');
  return recordExecution('local-paired-v1',()=>runExperiment(batch),'runExperiment(batch)');
}
export async function recordExecution(executor,execute,timingScope='adapter.run(frozenProtocol)') {
  const runtime = globalThis.process;
  const nodeVersion = runtime?.release?.name === 'node' ? runtime.versions.node : null;
  const device = {
    backend: nodeVersion ? 'Node.js' : '浏览器 JavaScript',
    source: nodeVersion ? '执行进程的 process 与 node:os' : '执行页面，仅记录 JavaScript 后端',
    runtimeVersion: nodeVersion,
    platform: nodeVersion ? runtime.platform : null,
    architecture: nodeVersion ? runtime.arch : null,
    cpuModel: null,
    totalMemoryBytes: null
  };
  if (nodeVersion) {
    try {
      const os = await import('node:os');
      device.cpuModel = os.cpus()[0]?.model?.trim() || null;
      const bytes = os.totalmem();
      Object.assign(device,memoryFacts({totalMemoryBytes:bytes}));
    } catch {
      // Some hosts restrict OS queries. Keep any unavailable hardware fields null.
    }
  }

  const startedAt = new Date().toISOString();
  const start = performance.now();
  const observation = await execute();
  const durationMs = performance.now() - start;
  const finishedAt = new Date().toISOString();
  return {
    observation,
    executionReceipt: {
      executor, batch: observation.batch, device,
      startedAt, finishedAt, durationMs, timingScope
    }
  };
}
