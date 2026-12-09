import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { storeOriginal } from './backup.mjs';
import { pdfPageCache } from './pdf-page-cache.mjs';
import { trackReadingDelivery } from './reading-delivery.mjs';
import { candidateSourceKey } from './batch-updates.mjs';
import { editionEvidence, keepEvidence } from './evidence-tools.mjs';
import {digest,paperPageImage} from './visual-reading.mjs';
import { imageToolResult, shortText } from './tool-server.mjs';
import { queuePapers, syncRegisteredPaper, workPaperQueue } from './paper-queue.mjs';
import { searchPapers, openPaper } from '../research/literature.mjs';
import { hasRegisteredPaper, sameReadingMaterial } from '../workflow/library-intake.mjs';
import { citedPages, maxPassagesPerCall, readingDocument, storedPassages, textKind } from '../workflow/text-readings.mjs';
import { paperScopes } from '../workflow/paper-evidence.mjs';
import { numericReview } from '../workflow/numeric-evidence.mjs';
import { completeReaderNotes } from '../workflow/reader-article.mjs';
import { createWorkflow } from '../workflow/engine.mjs';
import {
  readEdition,
  searchQuestions,
  matchingEditions,
  publishKnowledge,
  searchExperiments,
  searchLibrary,
  paperDirectory,
  sharedMaterial
} from '../storage/shared-knowledge.mjs';

export function registerReadingTools(
  { role, directorTool, sharedTool, researchTool },
  { project, home, save, signal, note, invoke, question, findReading, imageInput, readImage, readingStorage = 'project' },
  supplied,
  openedSources = new Map()
) {
  const worker = role !== 'director';
  const directoryPageSize = 24;
  const shared = new Map();
  const candidate = id => project.cp.paperCandidates?.find(paper => paper.id === id);
  let requested = false;
  sharedTool(
    'lookup',
    '查共享库中的问题单元、论文及实验目录。空 query 浏览论文，未命中可换关键词或在线检索。每页最多 20 篇。nextOffset 非空时，沿用 query 并传 offset 继续取论文，实验每次最多五项，nextExperimentOffset 非空时原 query 配 experimentOffset 单独续查实验；也可按 run 查询。用 read_evidence 回读固定版本。实验目录线索须沿 run、experiment 回查 read_archived_experiment。查工单及提案用 project_state。',
    { query: z.string().max(200), offset: z.number().int().nonnegative().optional(), experimentOffset:z.number().int().nonnegative().optional() },
    async ({ query, offset = 0, experimentOffset }) => {
      const units = searchQuestions(query).map((u) => ({
        ...u,
        refs: u.refs.map((ref) => 'X:library/' + ref)
      }));
      const pageSize = 20;
      const matches = searchLibrary(query, pageSize + 1, {
        offset:experimentOffset===undefined?offset:0,
        includeRefs: units.map((u) => u.edition)
      });
      const editions = matches.slice(0, pageSize).map((row) => row.ref);
      const papers = paperDirectory(editions);
      for (const row of papers) {
        if (!shared.has(row.id) || row.sourceKind === 'PDF 原文文本') shared.set(row.id, row.ref);
      }
      const experiments =
        offset === 0 || experimentOffset!==undefined
          ? searchExperiments(query, {
              paperRefs: [...editions, ...units.map((u) => u.edition)],
              limit: 6,offset:experimentOffset??0
            }).map(({ run, experiment, project, question, match }) => ({
              run,
              experiment,
              project,
              question,
              match
            }))
          : [];
      const page = {
        units: offset === 0 && experimentOffset===undefined ? units : [],
        papers: experimentOffset!==undefined?[]:papers.map((row) => ({ ...row, readRef: 'X:library/' + row.ref + '/reading_note' })),
        experiments:experiments.slice(0,5),
        nextExperimentOffset:experiments.length>5?(experimentOffset??0)+5:null,
        nextOffset: experimentOffset===undefined && matches.length > pageSize ? offset + pageSize : null,
        project: { phase: project.cp.phase, round: project.cp.round }
      };
      note('lookup_result', {papers:page.papers.length, units:page.units.length, experiments:page.experiments.length});
      return page;
    }
  );
  function saveCandidates(candidates) {
    const previous = project.cp.paperCandidates;
    project.cp.paperCandidates = candidates;
    try {
      save();
    } catch (error) {
      if (previous) project.cp.paperCandidates = previous;
      else delete project.cp.paperCandidates;
      throw error;
    }
  }
  async function findCandidates(query, accept) {
    const hits = await searchPapers(query, accept, signal, source => note('search_papers', {query,source}));
    // Other roles can finish searches while this request is in flight.
    if (hits.length) {
      const latest = new Map((project.cp.paperCandidates || []).map(paper => [paper.id, paper]));
      for (const hit of hits) {
        const previous = latest.get(hit.id);
        const attached = previous?.openedPdf && candidateSourceKey(previous) === candidateSourceKey(hit) ? {openedPdf: previous.openedPdf} : {};
        latest.set(hit.id, {...hit, ...attached});
      }
      saveCandidates([...latest.values()]);
    }
    note('search_result', {count:hits.length});
    return hits;
  }
  researchTool(
    'search_papers',
    '用英文主题词或完整题名检索学术论文，返回候选 id、来源和摘要预览。需判断相关性时，read_paper 的 view=overview 可查看已有题录和摘要；核实方法、数值或比较条件时，再取原页或精读。',
    { query: shortText },
    async ({ query }) => {
      const hits = await findCandidates(query);
      return hits.map((p) => ({
        id: p.id,
        title: p.title,
        year: p.year,
        url: p.url,
        source: p.source,
        hasOpenPdf: !!p.pdf,
        abstract: p.abstract.slice(0, 220)
      }));
    }
  );
  function scopes(run, index) {
    return run.database.knowledge.flatMap((n) => [
      {
        id: n.id,
        title: n.title,
        source: n.source,
        coverage: n.coverage,
        scopes: Object.entries(n.scopes || {}).map(([key, v]) => ({
          ref: 'L' + (index + 1) + ':' + n.id + '@' + n.revision + '/' + key,
          heading: v.heading || key
        }))
      }
    ]);
  }
  async function openSource(paper, pages) {
    // A later turn or knowledge worker can extract the verified local PDF even when offline.
    const found = candidate(paper.id);
    const copy = found && candidateSourceKey(found) === candidateSourceKey(paper) ? found.openedPdf : null;
    let cached;
    if (copy && /^[a-f0-9]{64}$/.test(copy.original)) {
      let bytes;
      try {
        bytes = await readFile(join(home, 'originals', copy.original + '.pdf'), {signal});
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      if (bytes && createHash('sha256').update(bytes).digest('hex') === copy.original) {
        cached = { ...copy, bytes: new Uint8Array(bytes) };
      }
    }
    function shareDownload(pdf,acquire){
      const key='download:'+JSON.stringify([candidateSourceKey(paper),pdf]);
      if(!openedSources.has(key)){
        openedSources.set(key,acquire().finally(()=>openedSources.delete(key)));
      }
      return openedSources.get(key);
    }
    return openPaper(paper, async (bytes, pdf) => {
      const original = await storeOriginal(home, bytes);
      const current = candidate(paper.id);
      const openedPdf = {original, pdf};
      if (current && candidateSourceKey(current) === candidateSourceKey(paper)) {
        saveCandidates(project.cp.paperCandidates.map(row => row === current ? {...row, openedPdf} : row));
      } else if (!current) {
        const {id,title,url,source,abstract,pdf:primary,alternatePdfs}=paper;
        saveCandidates([...(project.cp.paperCandidates || []),{id,title,url,source,abstract,pdf:primary,alternatePdfs,openedPdf}]);
      }
      return original;
    }, signal, {cached, pages, shareDownload, pageCache: (original, version) => pdfPageCache(home, original, version)});
  }
  function fetchReading(paper, retryAbstract = false, requestedPages) {
    note('open_paper', {title: paper.title});
    const pages=requestedPages?.length ? [...new Set(requestedPages)].sort((a,b)=>a-b) : undefined;
    const key = candidateSourceKey(paper)+(pages?'#pages='+pages.join(','):'');
    let entry = openedSources.get(key);
    if (!entry || (retryAbstract && entry.abstractOnly)) {
      entry = {};
      entry.result = openSource(paper,pages).then(result => {
        entry.abstractOnly = !result.original;
        return result;
      }).catch(error => {
        openedSources.delete(key);
        throw error;
      });
      openedSources.set(key, entry);
    }
    return entry.result;
  }
  async function resolveReading(key, { downloadFullText = false, pages } = {}) {
    const pinned = /^[a-f0-9]{64}$/.test(key);
    const pending = project.cp.pendingReadings || [];
    let saved = pending.find((d) => d.key === key || (!pinned && d.paper.id === key));
    const local = project.papers.find((p) => p.id === key);
    if (saved && local && !sameReadingMaterial(saved.paper, local)) {
      const savedFullText = saved.paper.original && local.sourceKind === '论文索引摘要' &&
        local.title === saved.paper.title && local.url === saved.paper.url;
      if (!savedFullText) saved = null;
    }
    let paper = saved?.paper || (pinned ? sharedMaterial(key) : local);
    if (!paper && shared.has(key)) paper = sharedMaterial(shared.get(key));
    const hit = candidate(key);
    if (!paper && hit) paper = await fetchReading(hit, downloadFullText, pages);
    if (!paper) throw Error('请先检索，在返回的目录里选择材料。');
    if(paper.sourceKind==='PDF 原页'&&paper.original){
      const observations=Object.values(project.cp.archivedEvidence||{}).filter(e=>
        e.origin?.paper===paper.id&&e.origin.original===paper.original&&e.origin.visionModel&&
        Number.isInteger(e.origin.page)&&e.data?.body&&e.ref?.startsWith('X:read/figure-'));
      if(observations.length){
        const pages=[...new Set(observations.map(e=>e.origin.page))].sort((a,b)=>a-b);
        paper={...paper,sourceKind:'PDF 原页读图观察',
          abstract:observations.map(e=>'# PDF 第 '+e.origin.page+' 页\n'+e.data.body+' ['+e.ref+']').join('\n\n'),
          coverage:'已按问题核对物理页 '+pages.join('、')+' 的画面，共 '+(paper.pageCount||'未知')+' 页。内容为局部视觉观察。'};
      }
    }
    const match = (source) => matchingEditions([source], pinned ? { [source.id]: key } : {}, { requireChoice: true });
    let library = match(paper);
    if (!pinned && (saved ? downloadFullText : local || shared.has(key)) && paper.sourceKind === '论文索引摘要' &&
        (downloadFullText || !library.length) && (paper.pdf || hit)) {
      const full = await fetchReading(hit || paper, downloadFullText, pages);
      if (full.original) {
        paper = full;
        saved = null;
        library = match(paper);
      } else paper = { ...paper, coverage: full.coverage };
    }
    return { key, paper, library, saved };
  }
  function paperOverview(key) {
    const local = project.papers.find(paper => paper.id === key);
    const edition = /^[a-f0-9]{64}$/.test(key) ? key : (!local && shared.get(key));
    const hit = candidate(key);
    const paper = edition ? sharedMaterial(edition) : local || hit ||
      project.cp.pendingReadings?.find(draft => draft.key === key || draft.paper.id === key)?.paper;
    if (!paper) throw Error('请先检索，在返回的目录里选择材料。');
    const overview = {
      view: 'overview', id: paper.id, title: paper.title, url: paper.url, source: paper.source,
      year: paper.year, sourceKind: paper.sourceKind || '论文题录', materialCoverage: paper.coverage,
      ...(edition ? {edition, readingRef: 'X:library/' + edition + '/reading_note'} : {}),
      coverage: '仅查看题录，本次未读正文。'
    };
    // Uploaded PDFs and text documents store their transcription in the same field as an index abstract.
    const indexAbstract = (paper === hit && !paper.sourceKind) || paper.sourceKind === '论文索引摘要';
    if (!indexAbstract || !paper.abstract?.trim()) return overview;
    const limit = 3200;
    const abstract = paper.abstract.slice(0,limit);
    const truncated = abstract.length < paper.abstract.length;
    const coverage = truncated ? '题录与已有索引摘要的开头节选。' : '题录与已有索引摘要。';
    Object.assign(overview,{sourceKind:'论文索引摘要',abstract,truncated,coverage});
    if (!paper.url) return overview;
    const data = {title:paper.title,source:paper.url,sourceRef:paper.url,sourceKind:overview.sourceKind,
      heading:'索引摘要',body:abstract,coverage,anchor:'索引摘要起始位置，共展示 '+abstract.length+' 个 UTF-16 单元。'};
    const origin = {paper:paper.id,scope:'abstract',...(paper.source?{provider:paper.source}:{}),...(edition?{edition}:{})};
    const hash = createHash('sha256').update(JSON.stringify([origin,data])).digest('hex');
    const ref = 'X:read/index-' + hash + '/abstract';
    if (!project.cp.archivedEvidence?.[ref]) keepEvidence(project,save,{[ref]:{ref,kind:'scope',origin,data}});
    return {...overview,evidenceRef:ref};
  }
  async function prepareReading({ key, paper, library, saved }) {
    if(paper.sourceKind==='PDF 原页'&&!paper.abstract)throw Error('该原件缺少文本层。请先用 read_paper_figure 核对与问题相关的物理页，再据已保存的观察登记。');
    const edition = library[0];
    function matches(run) {
      if (!edition) return true;
      const order = run.database.orders.find((o) => o.id === 'K1');
      const entry = order?.report?.materials?.find((e) => e.id === paper.id);
      const origin = entry?.reusedFrom || order?.reused?.find((e) => e.id === paper.id)?.origin ||
        (entry && { run: run.runId || run.audit?.[0]?.at, id: entry.id, revision: entry.revision });
      return origin?.id === edition.origin.id && origin.run === edition.origin.run && origin.revision === edition.origin.revision;
    }
    if (saved && matches(saved.cp)) return saved;
    const existing = (project.cp.readingRuns || []).find((r) => matches(r) && hasRegisteredPaper(r, paper));
    if (existing) return { paper, cp: existing };
    if (edition && !paper.original) {
      const original = sharedMaterial(edition.ref).original;
      if (original) paper = { ...paper, original };
    }
    if (!edition || (!paper.original && paper.sourceKind === 'PDF 原文文本')) {
      const legacy = findReading?.(paper, edition?.origin);
      if (legacy && (!edition || (legacy.entry.origin.run === edition.origin.run &&
          legacy.entry.origin.revision === edition.origin.revision))) {
        if (!edition) library = [legacy.entry];
        if (!paper.original && legacy.original) paper = { ...paper, original: legacy.original };
      }
    }
    const flow = createWorkflow({ experiment: null, invoke });
    await flow.step({ goal: question, papers: [paper], library });
    if (flow.phase !== 'catalog') throw Error(flow.snapshot().handoff?.reason || '论文阅读尚未交付');
    signal.throwIfAborted();
    const draft = { key, paper, cp: flow.snapshot() };
    const previous = project.cp.pendingReadings;
    project.cp.pendingReadings = [...(previous || []).filter(d => d.paper.id !== paper.id), draft];
    try { save(); } catch (error) {
      if (previous) project.cp.pendingReadings = previous;
      else delete project.cp.pendingReadings;
      throw error;
    }
    return draft;
  }
  async function originalText(paper) {
    const document = await readingDocument(paper);
    // A worker may need the attached index abstract before a knowledge edition exists.
    if (document || !worker || !paper.abstract) return document;
    return readingDocument({ ...paper, sourceKind: textKind });
  }
  async function readPassages({ paper, edition, pages, names, offset }) {
    const doc = edition ? null : await originalText(paper);
    const directory = edition?.directory || (doc?.sections || []).map(s => ({ key: s.name, heading: s.heading }));
    const wanted = new Set(names);
    for (const page of pages) {
      const ranges = directory.filter(s => s.heading === 'PDF 第 ' + page + ' 页');
      if (!ranges.length) throw Error('本份已提取材料中找不到 PDF 第 ' + page + ' 页。' +
        (paper?.sourceKind === '论文索引摘要' ? paper.coverage : '请核对原件与实际提取页数。'));
      for (const range of ranges) wanted.add(range.key);
    }
    for (const name of names) {
      if (!directory.some(s => s.key === name)) throw Error('材料中没有这个原文分段：' + name);
    }
    const selected = directory.filter(s => wanted.has(s.key)).slice(offset, offset + maxPassagesPerCall);
    if (!selected.length) throw Error('指定的原文范围没有更多分段。');
    const keys = new Set(selected.map(s => s.key));
    const passages = doc && storedPassages(paper, doc, 0, doc.sections.filter(s => keys.has(s.name)));
    // Two PDFs can have identical extracted text and opposite figures. Bind both the
    // source bytes and transcription, including the location reported in the receipt.
    const version = doc && createHash('sha256').update(JSON.stringify([
      doc.sha256, paper.original || null, paper.title, paper.url, paper.coverage, paper.sourceKind
    ])).digest('hex');
    const additions = {};
    const evidence = selected.map(({ key, heading }) => {
      let value;
      if (edition) value = editionEvidence(edition.ref, key);
      else {
        const range = passages[key];
        const ref = 'X:read/v2-' + version + '/' + encodeURIComponent(paper.id) + '/' + key;
        const data = { ...range, title: paper.title, source: paper.url, original: paper.original,
          sourceRef: paper.url + '#chars=' + range.start + ':' + range.end };
        if(paper.extractedPages){
          const page=Number(heading.match(/^PDF 第 (\d+) 页$/u)?.[1]);
          data.sourceRef=(paper.pdf||paper.url)+'#page='+page;
          data.anchor='PDF 第 '+page+' 页；当前选段文本的'+range.anchor;
        }
        value = { ref, kind: 'scope', origin: { paper: paper.id, sha256: doc.sha256, ...(paper.original ? { original: paper.original } : {}), scope: key }, data };
      }
      additions[value.ref] = value;
      return { ref: value.ref, heading, anchor: value.data.anchor, body: value.data.body };
    });
    keepEvidence(project, save, additions);
    const next = offset + selected.length;
    return { question, coverage: '定向回读所选原文分段', pages, evidence,
      total: wanted.size, nextOffset: next < wanted.size ? next : null };
  }
  if(imageInput)researchTool('read_paper_figure','核对论文图表或页面布局。用材料 ID 或共享库版号、PDF 物理页码和具体问题读取一页画面。',
    {key:shortText,page:z.number().int().positive(),question:z.string().trim().min(1).max(500)},
    async ({key,page,question:focus})=>{
      const {paper}=await resolveReading(key,{downloadFullText:true,pages:[page]});
      const hit=candidate(paper.id);
      const cached=hit&&candidateSourceKey(hit)===candidateSourceKey(paper)?hit.openedPdf?.original:undefined;
      const original=paper.original||(!/^[a-f0-9]{64}$/.test(key)&&cached);
      const bytes=await paperPageImage(home,original,page,signal);
      const vision=readImage?await readImage('image/jpeg',bytes,focus):null;
      const origin={paper:paper.id,original,page,imageSha256:digest(bytes),...(vision?{visionModel:vision.model}:{})};
      const data={title:paper.title,heading:'PDF 第 '+page+' 页',original,anchor:'PDF 第 '+page+' 页',
        body:vision?.observation||'已定位原页画面。',coverage:vision?'读图模型观察':'原页画面定位'};
      const ref='X:read/figure-'+digest(JSON.stringify([origin,data]))+'/page-'+page;
      const evidence={ref,kind:'scope',origin,data};
      keepEvidence(project,save,{[ref]:evidence});supplied.add(ref);
      return vision?{read:'visual_observation',evidence}:imageToolResult({read:'image_attachment',evidence},'image/jpeg',bytes);
    });
  researchTool(
    'read_paper',
    (imageInput?'本工具读文字。需要判断图表画面时用 read_paper_figure 指定物理页。':'本工具读文字。本次调用没有图像输入通道，可回读文字或记录图表待核范围。')+'响应中断后用原 key、view=receipt 查阅读范围；有 receiptId 时传入以定位本次调用。取得固定引用后，再用 read_evidence 回读；这一步只查本地记录。快速浏览传 view=overview，仅返回题录、已有索引摘要与阅读范围。' + (worker ? '读取工单材料、共享库版号或在线检索返回的候选 id。先按 nextOffset 翻目录，再按 pages 或 scopes 回读原文，检查来源和覆盖范围。' : '按材料 ID 读当前有效版，按共享版号读指定版。查原表数字或条件可传 pages 或 scopes，直接回读原行；每次最多六段，按 nextOffset 续取。本轮点名页码时默认读该页。未登记材料只传 key 会同步精读。勘误见 correction.evidenceRefs，历史版见 supersededBy。'),
    { key: shortText, view: z.enum(['overview','receipt']).optional().describe('概览或本地断线回执。'), receiptId:z.uuidv4().optional().describe('仅 view=receipt 可传。查询指定断线回执。'), pages: z.array(z.number().int().positive()).min(1).max(6).optional(),
      scopes: z.array(z.string().regex(/^passage_\d{3,}$/)).min(1).max(6).optional(),
      offset: z.number().int().nonnegative().optional() },
    trackReadingDelivery(async ({ key, view, pages, scopes: names = [], offset = 0 }) => {
      if (view === 'overview') {
        if (pages || names.length || offset) throw Error('快速浏览只需 key 和 view；按页或分段阅读请传 pages 或 scopes。');
        return paperOverview(key);
      }
      const pinned = /^[a-f0-9]{64}$/.test(key);
      const targetPages = pages || (names.length ? [] : citedPages(question));
      const reading = pinned ? null : await resolveReading(key, {downloadFullText: !!targetPages.length, pages:names.length?undefined:targetPages});
      const ref = pinned ? key : reading.library[0]?.ref;
      const edition = ref ? readEdition(ref, null, { directory: true }) : null;
      const refFor = (scope) => 'X:library/' + ref + '/' + scope;
      const identity = { id: edition?.id || reading.paper.id, title: edition?.title || reading.paper.title };
      if (worker && reading) {
        identity.sourceKind = reading.paper.sourceKind;
        identity.sourceCoverage = reading.paper.coverage;
      }
      if (edition) {
        identity.edition = ref;
        identity.note = { id: edition.id, claim: edition.claim, limit: edition.limit, numericReview: edition.numericReview };
        if (edition.supersededBy) identity.supersededBy = edition.supersededBy;
        if (edition.correction) identity.correction = {
          previous: edition.correction.previous, reason: edition.correction.reason,
          evidenceRefs: JSON.parse(edition.correction.evidence).map(refFor)
        };
      }
      note('read_paper', {title:identity.title, pages:targetPages, abstractOnly:reading?.paper.sourceKind === '论文索引摘要'});
      if (names.length || targetPages.length) {
        const ranges = await readPassages({ paper: reading?.paper, edition, pages: targetPages, names, offset });
        note('paper_result', {title:identity.title});
        return { ...identity, ...ranges };
      }
      if (edition) {
        note('paper_result', {title:identity.title});
        const end = offset + directoryPageSize;
        const directory = worker ? edition.directory.slice(offset, end) : edition.directory;
        return {
          ...identity,
          coverage: edition.coverage,
          units: edition.questionUnits.map((u) => ({ ...u, refs: u.refs.map(refFor) })),
          evidence: directory.map((s) => ({ ref: refFor(s.key), heading: s.heading })),
          ...(worker ? {nextOffset: end < edition.directory.length ? end : null} : {})
        };
      }
      if (worker) {
        const doc = await originalText(reading.paper);
        const sections = doc?.sections || [];
        const page = sections.slice(offset, offset + directoryPageSize);
        note('paper_result', {title: identity.title});
        return { ...identity, coverage: reading.paper.coverage, sourceKind: reading.paper.sourceKind,
          sections: page.map(({name, heading}) => ({scope:name, heading: heading || '正文'})),
          nextOffset: offset + page.length < sections.length ? offset + page.length : null };
      }
      const { paper, cp } = await prepareReading(reading);
      const order = cp.database.orders.find((o) => o.id === 'K1');
      const node = cp.database.knowledge.find((n) => n.id === paper.id);
      const receipt = order.readingCoverage?.find((r) => r.id === paper.id);
      const scopes = node?.scopes || {
        ...(receipt
          ? storedPassages(paper, receipt, 0)
          : { abstract_paraphrase: { body: paper.abstract, coverage: paper.coverage } }),
        ...(paper.paperReading ? paperScopes(paper.id, paper.paperReading) : {})
      };
      const handoff = cp.reusableArticles?.find((r) => r.id === paper.id);
      const article =
        handoff?.article || node?.humanAnnotations?.find((a) => a.kind === 'knowledge-reader-article');
      const units = handoff?.units || node?.questionUnits || [];
      const draftNote=order.notes.find(n=>n.id===paper.id);
      const review=draftNote?.numericReview || handoff?.note?.numericReview || node?.scopes?.reading_note?.body?.numericReview || numericReview();
      const requested = cp.outputs?.read?.scopeRequests?.find(entry => entry.id === paper.id)?.scopes || [];
      const keys = [...new Set([...requested, ...review.comparisons.map(c=>c.key), ...(article?.refs || []), ...units.flatMap((u) => u.refs)])];
      if (!keys.length)
        keys.push(
          ...Object.keys(scopes)
            .filter((k) => k !== 'reading_note')
            .slice(0, 3)
        );
      const additions = {};
      const evidence = keys.map((key) => {
        const data = { ...scopes[key], title: paper.title, source: paper.url, ...(paper.original ? { original: paper.original } : {}) };
        const ref = 'X:read/' + cp.runId + '/' + encodeURIComponent(paper.id) + '/' + key;
        additions[ref] = { ref, kind: 'scope', data };
        return { ref, heading: data.heading || key };
      });
      keepEvidence(project, save, additions);
      note('paper_result', {title:paper.title});
      return {
        id: paper.id,
        title: paper.title,
        coverage: paper.coverage,
        note: { ...draftNote, numericReview: review },
        units: units.map((u) => ({ ...u, refs: u.refs.map((key) => evidence[keys.indexOf(key)].ref) })),
        evidence
      };
    }, {project,home,save,supplied,readingStorage}),
    undefined,
    {observeDelivery:true, readingStorage, inspectWhileBusy:args => args.view === 'receipt'}
  );
  async function importPaper(key) {
    const reading = await resolveReading(key, { downloadFullText: true });
    note('import_paper', {title:reading.paper.title});
    let { paper, cp } = await prepareReading(reading);
    const runs = project.cp.readingRuns || [],
      index = runs.findIndex((r) => r.runId === cp.runId && hasRegisteredPaper(r, paper));
    if (index >= 0) {
      const updated = await completeReaderNotes(runs[index], [paper.id], invoke, reading.library);
      if (updated) publishKnowledge(runs[index], project.id);
      if (syncRegisteredPaper(project, paper) || updated) save();
      return scopes(runs[index], index);
    }
    if (cp.phase === 'catalog') {
      const flow = createWorkflow({ checkpoint: cp, invoke });
      try {
        await flow.step();
      } catch (error) {
        signal.throwIfAborted();
        throw Error('阅读交付已保存，知识登记未完成：' + error.message);
      }
      cp = flow.snapshot();
    } else await completeReaderNotes(cp, [paper.id], invoke, reading.library);
    if (!cp.database.orders.some((o) => o.id === 'K1' && o.status === 'accepted'))
      throw Error(cp.handoff?.reason || '知识主管尚未验收读本。');
    signal.throwIfAborted();
    publishKnowledge(cp, project.id);
    project.cp = {
      ...project.cp,
      pendingReadings: (project.cp.pendingReadings || []).filter((d) => d.paper.id !== paper.id),
      readingRuns: [...runs, cp]
    };
    project.papers = [...project.papers.filter((p) => p.id !== paper.id), paper];
    syncRegisteredPaper(project, paper);
    save();
    note('registered', {title:paper.title});
    return scopes(cp, runs.length);
  }
  directorTool(
    'import_paper',
    '登记已完成的阅读成果。若尚未阅读，先由负责人阅读再交知识主管。key 来自候选、共享版本或项目材料。',
    { key: shortText },
    ({ key }) => importPaper(key)
  );
  directorTool(
    'queue_papers',
    '批量入库或继续未完成清单。可用已查到的候选或项目材料编号 keys 指定论文，也可用 titles 提供完整题名。同名时按来源选编号，传空数组可接续。工作台在后台逐项办理，负责人可以继续对话。',
    { titles: z.array(shortText).max(50).optional(), keys: z.array(shortText).max(50).optional() },
    async ({ titles = [], keys = [] }) => {
      if(project.cp.researchDirection?.mode==='paused')throw Error('项目已暂停。恢复研究方向后可接续原清单。');
      const rows = queuePapers(project, titles, save, keys);
      if (!rows.length) throw Error('尚无批次，请先提供目标题名。');
      requested = true;
      return rows;
    }
  );
  return {
    get batchRequested() {
      return requested;
    },
    runBatch: () =>
      workPaperQueue({ project, signal, save, note, delay, search: findCandidates, importPaper })
  };
}
