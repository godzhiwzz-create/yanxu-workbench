import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { maxPassagesPerCall } from '../workflow/text-readings.mjs';
import { pendingReading } from './paper-queue.mjs';

const maxReceipts = 16;

// Only the directory of a disconnected read is duplicated. Source bytes, page text,
// evidence and full reading drafts already have their own project stores.
function receiptFor(args, result, refs, receiptId, role, storage) {
  let mode = args.view || 'draft';
  if (result.pages) mode = 'passages';
  else if (!args.view && (result.edition || result.sections)) mode = 'directory';
  const receipt = {
    key: args.key, receiptId, role, storage, at: new Date().toISOString(), mode,
    offset: args.offset || 0, nextOffset: result.nextOffset ?? null,
    refs: refs.slice(0,maxPassagesPerCall), refCount: refs.length
  };
  if (result.edition) receipt.edition = result.edition;
  if (result.nextArguments) receipt.nextArguments = result.nextArguments;
  if (result.registration) receipt.draftRunId = result.registration.runId;
  if (result.pages?.length) receipt.pages = result.pages;
  if (args.scopes) receipt.scopes = args.scopes;
  if (result.sections) {
    receipt.sections = result.sections.slice(0,maxPassagesPerCall).map(section => section.scope);
    receipt.sectionCount = result.sections.length;
  }
  return receipt;
}

export function trackReadingDelivery(readPaper, {project,home,save,supplied,readingStorage}) {
  const active = new Map();
  let sessionReceipts = [];
  async function inspect({key,pages,scopes,offset,receiptId}) {
    if (pages || scopes || offset) throw Error('查断线回执只需 key 和 view。');
    const saved = [...(project.cp.detachedReadings || []), ...sessionReceipts];
    const receipts = saved.filter(row => row.key === key && (!receiptId || row.receiptId === receiptId)).reverse();
    const draft = pendingReading(project,key,receiptId ? receipts[0]?.draftRunId : undefined);
    const local = project.papers.find(p => p.id === key);
    const candidate = project.cp.paperCandidates?.find(p => p.id === key);
    const original = draft?.paper.original || local?.original || candidate?.openedPdf?.original;
    let originalSaved = false;
    if (/^[a-f0-9]{64}$/.test(original)) {
      try { originalSaved = (await stat(join(home,'originals',original+'.pdf'))).isFile(); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    return {
      key, view:'receipt', storage:readingStorage, activeInThisSession:receiptId ? active.get(key) === receiptId : active.has(key),
      originalSaved, draftSaved:Boolean(draft),
      receipts,
      next:'用 read_evidence 回读引用。精读稿用原 key 取回，可按 draftRunId 查 project_state 的 paperQueue。原段按 nextArguments 接续，保留 pages 或 scopes。'
    };
  }

  return async (args, {afterReply,receiptId,role}) => {
    if (args.view === 'receipt') return inspect(args);
    if (args.receiptId) throw Error('receiptId 只能用于 view=receipt。');
    active.set(args.key,receiptId);
    let result;
    try { result = await readPaper(args); }
    finally { active.delete(args.key); }
    afterReply(sent => {
      const evidence = result.evidence || [];
      if (sent) {
        // Directories give positions. Only actual text returned can count as supplied evidence.
        if (result.evidenceRef) supplied.add(result.evidenceRef);
        for (const row of evidence) if (typeof row.body === 'string') supplied.add(row.ref);
        return;
      }
      const refs = result.evidenceRef ? [result.evidenceRef] : evidence.map(row => row.ref);
      const row = receiptFor(args,result,refs,receiptId,role,readingStorage);
      if (readingStorage === 'session') {
        sessionReceipts = [...sessionReceipts.slice(1 - maxReceipts),row];
        return 'read_receipt_session';
      }
      const previous = project.cp.detachedReadings;
      project.cp.detachedReadings = [...(previous || []).slice(1 - maxReceipts), row];
      try { save(); }
      catch (error) {
        if (previous) project.cp.detachedReadings = previous;
        else delete project.cp.detachedReadings;
        throw error;
      }
      return 'read_receipt_saved';
    });
    return result;
  };
}
