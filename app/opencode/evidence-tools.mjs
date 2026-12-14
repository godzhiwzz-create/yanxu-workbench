import {modelReceipt} from './scientific-receipt.mjs';
import {hostJobEvidence,decorateProjectJobs} from './workbench-jobs.mjs';
import { keepEvidence, matchesIndexAbstract } from './evidence-cache.mjs';
export { keepEvidence };
import { z } from 'zod';
import { shortText } from './tool-server.mjs';
import { readResearchDetail } from '../workflow/discuss.mjs';
import {searchDiscussion} from '../workflow/research-memory.mjs';
import { readBoardDetail } from '../workflow/board.mjs';
import { readEdition } from '../storage/shared-knowledge.mjs';

export function editionEvidence(edition, scope) {
  const { ref, origin, scope: key, ...data } = readEdition(edition, scope);
  return {
    ref: 'X:library/' + ref + '/' + key,
    kind: 'scope',
    origin: { edition: ref, ...origin, scope: key },
    data
  };
}

export function registerEvidenceTools(
  { directorTool, sharedTool, researchTool },
  { project, save, hostJobs, reportOnly, findArchive, experimentCatalog, searchPendingAttempts, getAttemptProject, refreshBackground, pinProjectEvidence },
  supplied
) {
  researchTool(
    'list_saved_evidence',
    '查本会话已保存的论文原段与实验引用。恢复备份或接续旧讨论时，用标题、原文定位或实验编号找 ref，再用 read_evidence 读内容。空 query 浏览目录，每页十二项。',
    { query: z.string().max(200).optional(), offset: z.number().int().nonnegative().optional() },
    async ({ query = '', offset = 0 }) => {
      refreshBackground?.();
      const terms = query.normalize('NFKC').toLowerCase().trim().split(/\s+/u).filter(Boolean);
      const entries = [];
      for (const [ref, value] of Object.entries(decorateProjectJobs(project,hostJobs,{history:true}).cp.archivedEvidence || {})) {
        const title = value.data?.title || value.origin?.experiment || (value.origin?.resource ? value.origin.resource+' · '+value.origin.status : ''),
          location = value.data?.heading || value.origin?.sourceRef || value.origin?.scope || '';
        const text = [title, location, ref].join(' ').normalize('NFKC').toLowerCase();
        if (terms.every((term) => text.includes(term))) entries.push({ ref, title, location });
      }
      const items = entries.slice(offset, offset + 12);
      return {
        total: entries.length,
        items,
        nextOffset: offset + items.length < entries.length ? offset + items.length : null
      };
    }
  );
  directorTool(
    'search_discussion',
    '按关键词或 Q 编号查讨论、阶段判断 notes 或接续摘录 prior。空查询从最近一轮浏览。用 read_evidence 回读。科研数值应核对原始证据。',
    {query:z.string().max(200).optional(), offset:z.number().int().nonnegative().optional(),scope:z.enum(['all','current','notes','prior']).optional()},
    input=>searchDiscussion(project.cp,input)
  );
  sharedTool(
    'read_evidence',
    '按目录中的完整 ref 回读指定分段、工单或实验原行，可一次读取 1 至 6 项。答复引用这些 ref。',
    { refs: z.array(shortText).min(1).max(6),fullResult:z.boolean().optional().describe('仅在需要完整原始作业回执时使用') },
    async ({ refs,fullResult }, {afterReply}) => {
      refreshBackground?.();
      const values = [],
        additions = {};
      for (const requested of refs) {
        const pinned = /^(?:X:library\/)?([a-f0-9]{64})(?:\/([\w-]+))?$/.exec(requested);
        if (pinned) {
          const edition = pinned[1],
            scope = pinned[2] || 'reading_note',
            ref = 'X:library/' + edition + '/' + scope;
          const stored = project.cp.archivedEvidence?.[ref];
          if (stored) {
            values.push(readResearchDetail(project.cp,ref,fixedEdition=>{
              try{return readEdition(fixedEdition,'reading_note').body?.numericReview?.comparisons;}
              catch{return undefined;} // The cached receipt remains readable when the library is offline.
            }));
            continue;
          }
          const value = editionEvidence(edition, scope);
          additions[ref] = value;
          values.push(value);
          continue;
        }
        if (reportOnly) throw Error('批次汇报请使用共享库的固定版次引用。');
        const jobRef=/^X:host-job\/([^/]+)\/([^/]+)\/([1-9]\d*)$/.exec(requested);
        if(hostJobs&&jobRef?.[1]===project.id){
          const attempt=hostJobs.readReceipt(project.id,jobRef[2],Number(jobRef[3]));
          const order=project.environmentOrders?.find(o=>o.hostJobId===attempt.id);
          const record=hostJobEvidence(project.id,attempt,order);
          values.push(record);additions[record.ref]=record;
        }else{
          const detail=readResearchDetail(project.cp,requested);
          if(requested.startsWith('X:read/index-')&&!matchesIndexAbstract(requested,detail))
            throw Error('这份索引摘要与保存的引用不一致，请重新核对论文来源。');
          const pinned=pinProjectEvidence?.(detail);
          if(pinned)additions[pinned.ref]=pinned;
          values.push(pinned||detail);
        }
      }
      keepEvidence(project, save, additions);
      afterReply(sent => {
        if (sent) for (const value of values) supplied.add(value.ref);
      });
      return fullResult?values:values.map(value=>value?.ref?.startsWith('X:host-job/')&&value.data?.receipt?
       {...value,data:{...value.data,receipt:modelReceipt(value.data.receipt)}}:value);
    },
    undefined,
    {observeDelivery:true}
  );
  researchTool(
    'inspect_experiment_attempt',
    '研究者需要核对已产生实测、尚未科学验收的尝试时，用 query 单独查这些项目工单。再传 projectId 与 resource 查看协议、执行回执、原行目录或指定原行。待验原始值可以引用，须标注当时的验收状态。',
    { query:z.string().max(200).optional(), projectId:shortText.optional(), resource:shortText.optional(),
      ref:shortText.optional(), offset:z.number().int().nonnegative().optional() },
    async ({query='',projectId,resource,ref,offset=0})=>{
      if(!projectId&&!resource&&!ref)return searchPendingAttempts(query,offset);
      if(!projectId||!resource)throw Error('请同时提供尝试目录中的 projectId 和 resource。');
      const source=getAttemptProject(projectId)?.cp;
      const order=source?.database.orders.find(o=>o.id===resource&&o.to==='resources');
      const parent=order&&source.database.orders.find(o=>o.id===order.parentId&&o.to==='experiment');
      const rows=order?.report?.observation?.rows;
      if(!parent||!['delivered','accepted'].includes(order.status)||!order.report.executionReceipt||!Array.isArray(rows))
        throw Error('指定项目没有这张已交回原始观测的资源工单。');
      const archive=source.database.experiments.find(e=>e.orderId===parent.id);
      const status=archive?'已归档 '+archive.id:'待科学验收';
      const base=resource+'/observation/rows/';
      const available=[resource+'/executionReceipt'];
      if(order.report.observation.metrics)available.push(resource+'/observation/metrics');
      if(parent.protocol)available.push(parent.id+'/protocol');
      if(parent.requirements)available.push(parent.id+'/requirements');
      if(order.report.deliverables)available.push(resource+'/report');
      if(parent.report)available.push(parent.id+'/report');
      const raw=ref||resource+'/executionReceipt';
      if(!available.includes(raw)&&!rows.some(row=>raw===base+row.id))throw Error('该引用不属于本次实测工单。');
      const detail=readBoardDetail(source,raw);
      const key='X:attempt/'+projectId+'/'+(archive?archive.id:'pending')+'/'+detail.cursor+'/'+raw;
      const evidence={...detail,ref:key,origin:{projectId,resource,work:parent.id,status,sourceRef:raw}};
      keepEvidence(project,save,{[key]:evidence});
      supplied.add(key);
      const page=rows.slice(offset,offset+40);
      return {status,phase:source.phase,projectId,work:parent.id,resource,planRef:parent.planRef,
        archive:archive?.id??null,rowCount:rows.length,available,evidence,
        rowRefs:page.map(row=>base+row.id),nextOffset:offset+40<rows.length?offset+40:null};
    }
  );
  researchTool(
    'read_archived_experiment',
    '写作或设计新实验时，从 lookup 返回的 run 与 experiment 取已归档结论、冻结协议、资源回执或指定原始行。ref 留空读取结论、当前观测版次及原行目录。观测勘误沿 observationRef 回查。可用回单的原始指标引用；整表每次取 40 行，沿 nextOffset 继续。开放实验先取尝试状态、验收状态和回执，可用 ref=产物名及 startLine、offset、limit 回查文本原行，按 next 续读。完整结果用 read_evidence 的 fullResult。',
    { run: shortText, experiment: shortText, ref: shortText.optional(), offset:z.number().int().nonnegative().optional(),
      startLine:z.number().int().positive().optional(),limit:z.number().int().min(1).max(50).optional() },
    async ({ run, experiment, ref, offset=0, startLine, limit }, {afterReply}) => {
      const open=await experimentCatalog?.read({run,experiment,ref,offset,startLine,limit});
      if(open){
        const {summary,evidence,...record}=open;
        keepEvidence(project,save,{[evidence.ref]:evidence});
        afterReply(sent=>{if(sent)supplied.add(evidence.ref);});
        return {...record,evidence:summary||evidence};
      }
      const source = findArchive(run, experiment),
        record = source?.database.experiments.find((e) => e.id === experiment);
      if (!record) throw Error('找不到已归档的实验。');
      const work = record.orderId,
        resource = source.database.orders.find((o) => o.parentId === work && o.to === 'resources');
      const observation = resource?.report?.observation;
      const root = resource?.id + '/observation/';
      const rows = observation?.rows || [];
      const page = rows.slice(offset, offset + 40);
      const versions = source.database.knowledge.filter(node => node.id === 'OBS-' + experiment);
      const observationRef = versions.at(-1) ? versions.at(-1).id + '@' + versions.at(-1).revision : null;
      const available = [experiment, work + '/protocol', work + '/requirements', work + '/report'];
      if (resource?.report?.executionReceipt) available.push(resource.id + '/executionReceipt');
      if (observation) {
        available.push(root + 'metrics', root + 'rows');
        for (const key of Object.keys(observation.metrics || {})) available.push(root + 'metrics/' + key);
        if (observation.arms) available.push(root + 'arms', ...Object.keys(observation.arms).map(key => root + 'arms/' + key));
      }
      for (const node of versions) available.push(node.id + '@' + node.revision);
      const raw = ref || experiment;
      if (!available.includes(raw) && !rows.some(row => raw === root + 'rows/' + row.id))
        throw Error('该引用不属于这次实验。');
      const detail = readBoardDetail(source, raw);
      const rowPage = raw === root + 'rows';
      const key = 'X:' + run + '/' + detail.cursor + '/' + raw + (rowPage ? '?offset=' + offset : '');
      const evidence = {
        ...detail,
        ref: key,
        origin: { run, experiment, sourceRef: raw, ...(rowPage ? {offset, total: rows.length} : {}) },
        data: rowPage ? detail.data.slice(offset, offset + 40) : detail.data
      };
      keepEvidence(project, save, { [key]: evidence });
      afterReply(sent=>{if(sent)supplied.add(key);});
      return {
        evidence,
        available,
        observationRef,
        better:resource?.report?.observation?.metrics?.better,
        rowIndex:page.map(({id,delta,outcome})=>({id,delta,outcome})),
        rowRefs: page.map((row) => resource.id + '/observation/rows/' + row.id),
        nextOffset:offset+40<rows.length?offset+40:null,
        rowCount: rows.length
      };
    },
    undefined,
    {observeDelivery:true}
  );
}
