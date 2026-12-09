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
