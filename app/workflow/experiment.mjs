import '../experiment.js';

const paired = globalThis.ResearchPairedExperiment;
const rounds = new Map([[1, 1], [2, 2], ['A', 1], ['B', 2]]);

function unitInterval(value) {
  return Number.isFinite(value) && value >= 0 && value <= 1;
}

export function inspectBatch(batch) {
  const round = rounds.get(batch);
  const errors = [];
  let rows = [];
  if (round) {
    try {
      rows = paired.readRows(round);
    } catch (error) {
      errors.push(error.message);
    }
  } else {
    errors.push('未知批次。');
  }

  if (rows.length !== 6) errors.push('批次须含六个标注对象。');
  const fields = ['bBox', 'eBox', 'bScore', 'eScore'];
  for (const row of rows) {
    if (!['轻雾', '浓雾'].includes(row.fog) || !fields.every(key => unitInterval(row[key]))) {
      errors.push(row.id + ' 的雾分组、IoU 或分数字段无效。');
    }
  }
  const backgrounds = paired.background;
  if (backgrounds.length !== 2 || !backgrounds.every(p => p.correct === false && unitInterval(p.score))) {
    errors.push('须提供两个带有效分数的背景候选。');
  }
  const ids = [...rows, ...backgrounds].map(candidate => candidate.id);
  if (!ids.every(id => typeof id === 'string' && id.trim()) || new Set(ids).size !== ids.length) {
    errors.push('候选标识缺失或重复。');
  }
  if (paired.iouMin !== 0.5 || paired.falsePositiveBudget !== 1) {
    errors.push('执行器的 IoU 或误报预算与冻结协议不符。');
  }
  return {
    ready: errors.length === 0,
    batch: round ? ['A', 'B'][round - 1] : null,
    objectCount: rows.length,
    backgroundCount: backgrounds.length,
    iouMin: paired.iouMin,
    falsePositiveBudget: paired.falsePositiveBudget,
    candidateIds: ids,
    errors
  };
}

function change(previous, current) {
  return {
    delta: current.length - previous.length,
    gained: current.filter(id => !previous.includes(id)),
    lost: previous.filter(id => !current.includes(id))
  };
}

export function runExperiment(batch) {
  const round = rounds.get(batch);
  if (!round) throw new RangeError('批次须为 1、2、A 或 B。');

  const {base, box, both, rows, light, dense} = paired.observe(round);
  return {
    batch: round === 1 ? 'A' : 'B',
    source: '本机复算的合成配对样例，每批六个标注对象、两个背景候选。每个对象对应一个候选，框与标注的 IoU 达标时记为定位正确。按分数降序累计，在下一个误报将超预算时截止。',
    arms: {base, box, both},
    metrics: {
      counts: {base: base.length, box: box.length, both: both.length},
      boxChange: change(base, box),
      scoreChange: change(box, both),
      netChange: change(base, both),
      light, dense,
      iouMin: paired.iouMin,
      falsePositiveBudget: paired.falsePositiveBudget,
      backgroundCandidates: paired.background.map(({id, score}) => ({id, score}))
    },
    rows: rows.map(row => ({
      ...row,
      base: base.includes(row.id),
      box: box.includes(row.id),
      both: both.includes(row.id)
    }))
  };
}
