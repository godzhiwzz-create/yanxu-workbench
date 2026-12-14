import {createHash} from 'node:crypto';

// A directory abstract is content-addressed, including its provenance and coverage.
export function indexAbstractRef(origin,data){
  return 'X:read/index-'+createHash('sha256').update(JSON.stringify([origin,data])).digest('hex')+'/abstract';
}

export function matchesIndexAbstract(ref,record){
  const {origin,data}=record||{};
  return record?.ref===ref&&record.kind==='scope'&&origin?.scope==='abstract'&&
    data?.sourceKind==='论文索引摘要'&&typeof data.body==='string'&&!!data.body.trim()&&
    !!data.source&&data.source===data.sourceRef&&ref===indexAbstractRef(origin,data);
}

export function keepEvidence(project, save, additions) {
  if (!Object.keys(additions).length) return;
  const previous = project.cp.archivedEvidence;
  const next = { ...previous };
  for (const [ref, value] of Object.entries(additions)) {
    const saved = next[ref];
    if (saved && ref.startsWith('X:read/v2-')) {
      if (saved.data?.original !== value.data.original || saved.origin?.sha256 !== value.origin.sha256 ||
          saved.data?.body !== value.data.body) throw Error('同一固定读页引用已有不同的原件或转录回执。');
      continue;
    }
    next[ref] = value;
  }
  project.cp.archivedEvidence = next;
  try {
    save();
  } catch (error) {
    if (previous) project.cp.archivedEvidence = previous;
    else delete project.cp.archivedEvidence;
    throw error;
  }
}
