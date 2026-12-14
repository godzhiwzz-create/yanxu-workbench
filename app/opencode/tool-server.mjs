import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {toolCatalog} from './tool-catalog.mjs';
import {isReviewDiagnostic,isPaperDiagnostic} from '../workflow/tool-diagnostics.mjs';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

export const shortText = z.string().trim().min(1).max(350);

const imageAttachment=Symbol('MCP image');
export function imageToolResult(metadata,mimeType,bytes){
  return {[imageAttachment]:{type:'image',mimeType,data:bytes.toString('base64')},metadata};
}

function toolError(value) {
  return {isError:true, content:[{type:'text', text:typeof value === 'string' ? value : JSON.stringify(value)}]};
}

function argumentIssues(error,inputSchema,args) {
  // Unknown keys, dictionary keys and custom validation messages can contain pasted material.
  // Show the location and constraints using only names from the published tool contract.
  return error.issues.slice(0,8).map(({path,code}) => {
    let schema = inputSchema;
    let value = args;
    const location = [];
    for (const field of path) {
      value=value!=null&&Object.hasOwn(value,field)?value[field]:undefined;
      if (typeof field === 'number' && schema.type === 'array') {
        schema = schema.items || {};
        location.push(field);
      } else if (Object.hasOwn(schema.properties || {},field)) {
        schema = schema.properties[field];
        location.push(field);
      } else {
        location.push('*');
        schema = {};
        break;
      }
    }
    const issue = {path:location.join('.') || '$',code};
    if (code === 'unrecognized_keys') return {...issue,fields:Object.keys(schema.properties || {})};
    if(code==='invalid_type')issue.received=value===undefined?'missing':value===null?'null':Array.isArray(value)?'array':typeof value;
    if ((code==='too_big'||code==='too_small') && (Array.isArray(value)||typeof value==='string'))issue.actualLength=value.length;
    const hints = ['type','enum','pattern','minimum','maximum','minLength','maxLength','minItems','maxItems','description'];
    return {...issue,expected:Object.fromEntries(hints.filter(key=>Object.hasOwn(schema,key)).map(key=>[key,schema[key]]))};
  });
}

function transportFailure(error) {
  for (let cause = error, depth = 0; cause && depth < 4; cause = cause.cause, depth++) {
    if (cause.name === 'TimeoutError' || ['ETIMEDOUT','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT','UND_ERR_CONNECT_TIMEOUT'].includes(cause.code)) return 'transport_timeout';
    if (['ECONNRESET','EPIPE','UND_ERR_SOCKET'].includes(cause.code)) return 'transport_disconnected';
  }
}

export function createToolServer({ role = 'director', reportOnly = false, signal, note, timing, allowedTools, foregroundClosed, onReceiptSent, activeTools }) {
  const definitions = new Map();
  const log = [];
  let tail = Promise.resolve();

  function sharedTool(name, description, inputSchema, execute, legacyFields, options) {
    if (allowedTools && !allowedTools.has(name)) return;
    if (definitions.has(name)||['describe_tool','use_tool'].includes(name)) throw Error('科研工具重复注册：' + name);
    const published = z.strictObject(inputSchema);
    const schema = legacyFields ? published.extend(legacyFields) : published;
    definitions.set(name, {
      schema, execute, options, definition:{name,description,inputSchema:z.toJSONSchema(published,{target:'draft-7',io:'input'})}
    });
  }

  function researchTool(name, description, inputSchema, execute, legacyFields, options) {
    if (!reportOnly) sharedTool(name, description, inputSchema, execute, legacyFields, options);
  }

  function directorTool(name, description, inputSchema, execute, legacyFields, options) {
    if (role === 'director') researchTool(name, description, inputSchema, execute, legacyFields, options);
  }

  // Keep multiple MCP requests on the same project checkpoint in submission order.
  function enqueue(name, tool, args, requestSignal, res) {
    // Only a declared read-only snapshot may inspect a checkpoint during active work.
    const concurrent = tool.options?.inspectWhileBusy?.(args);
    const next = (concurrent ? Promise.resolve() : tail).then(async () => {
      signal.throwIfAborted();
      if (foregroundClosed?.())return toolError({code:'turn_answered',execution:'not_started'});
      if (requestSignal.aborted || res.destroyed) {
        note('tool_call_withdrawn',{tool:name,role,code:'request_withdrawn'});
        log.push(name + ' · 请求在排队时已断开，未执行');
        return toolError({code:'request_withdrawn',execution:'not_started'});
      }
      // Once started, a dropped HTTP response cannot roll back a saved order.
      // Let the project's own cancellation/checkpoint rules finish the operation.
      const receiptId = name === 'read_paper' && args.view !== 'receipt' ? randomUUID() : undefined;
      let reportedLoss = false;
      const reportLoss = code => {
        if (signal.aborted) return;
        reportedLoss = true;
        note('tool_receipt_disconnected',{tool:name,role,code,receiptId,readingStorage:tool.options?.readingStorage});
      };
      const lostReceipt = () => {
        if (res.writableFinished || signal.aborted || reportedLoss) return;
        reportLoss('receipt_disconnected');
        log.push(name + ' · 回执连接中断，重新派单前先核对已有记录');
      };
      res.once('close',lostReceipt);
      if (!concurrent) note(name, {query:args.query, count:name==='queue_papers'?(args.titles?.length||0)+(args.keys?.length||0):args.refs?.length});
      // A saved evidence fragment only becomes available to the model when its HTTP
      // response is written. A disconnected reader can preserve a small recovery index.
      function afterReply(callback) {
        const settle = () => {
          res.off('finish',settle);
          res.off('close',settle);
          const sent = res.writableFinished;
          try {
            const status = callback(sent);
            if (!sent && status) reportLoss(status);
          } catch {
            if (!sent && name === 'read_paper') reportLoss('read_receipt_not_indexed');
          }
        };
        if (res.destroyed || res.writableFinished) settle();
        else { res.once('finish',settle); res.once('close',settle); }
      }
      const finishTiming=timing?.tool(name);
      try {
        const {execute} = tool;
        const value = tool.options?.observeDelivery
          ? await execute(args,{afterReply,receiptId,role})
          : await execute(args);
        if(onReceiptSent&&foregroundClosed?.()){
          // Finish the admitted tool response before releasing the native foreground session.
          const publish=()=>{res.off('finish',publish);res.off('close',publish);onReceiptSent();};
          if(res.destroyed)publish();else{res.once('finish',publish);res.once('close',publish);}
        }
        if (!res.destroyed && !concurrent) note('synthesize');
        log.push(name);
        const attachment=value?.[imageAttachment];
        const content=[{type:'text',text:JSON.stringify(attachment?value.metadata:value)}];
        if(attachment)content.push(attachment);
        return {content};
      } catch (error) {
        if (name === 'read_paper' && args.view !== 'receipt')
          afterReply(sent => sent ? undefined : 'read_incomplete');
        const code = !signal.aborted && transportFailure(error);
        if (code) {
          note('tool_receipt_unconfirmed',{tool:name,role,code});
          log.push(name + ' · ' + code + '，回执未确认');
          return toolError({code,tool:name,execution:'started',receipt:'unconfirmed',
            next:'先核对项目已保存的记录、工单或阅读进度。读取可从缺口接续，已登记的工作沿用原单。'});
        }
        const actionable=(name==='review_direction_requirement'&&isReviewDiagnostic(error?.code))||
          (name==='read_paper'&&isPaperDiagnostic(error?.code));
        const domain=actionable?error.code:['not_found','invalid_request','stale_project','forbidden','storage_error'].includes(error?.code)?error.code:'domain_error';
        note('tool_failed',{tool:name,role,code:domain});
        const message = error instanceof Error ? error.message : String(error);
        log.push(name + ' · ' + domain);
        if(actionable)return toolError({code:domain,tool:name,execution:'not_recorded',message,...error.recovery});
        return toolError(message);
      }finally{finishTiming?.();}
    });
    if (!concurrent) tail = next.catch(() => {});
    return next;
  }

  async function serve(req, res, body) {
    const server = new Server({name:'yanxu-research',version:'1'},{capabilities:{tools:{}}});
    const {tools,deferred}=toolCatalog(definitions,activeTools);
    server.setRequestHandler(ListToolsRequestSchema, () => ({tools}));
    server.setRequestHandler(CallToolRequestSchema, async ({params}, extra) => {
      let {name,arguments:args={}}=params;
      if(deferred&&['describe_tool','use_tool'].includes(name)){
        const describe=name==='describe_tool';
        if(!deferred.has(args.name)||Object.keys(args).some(key=>key!=='name'&&(describe||key!=='args'))||
            (!describe&&(!args.args||typeof args.args!=='object'||Array.isArray(args.args)))){
          note('tool_invalid_arguments',{tool:name,role,code:'invalid_arguments'});
          return toolError({code:'invalid_arguments',execution:'not_started',next:'从 describe_tool 选择扩展名，执行时将参数放入 args 对象。'});
        }
        if(describe)return {content:[{type:'text',text:JSON.stringify(definitions.get(args.name).definition)}]};
        name=args.name;
        args=args.args;
      }
      // Resolve the canonical definition before parsing or scheduling. Both paths
      // share transport diagnostics, serialized writes and post-delivery citations.
      const tool = definitions.get(name);
      if (!tool) {
        note('tool_invalid_arguments',{tool:'tools_call',role,code:'unavailable_tool'});
        return toolError('Tool not found. 请从本岗位的 tools/list 选择工具。');
      }
      const checked = await tool.schema.safeParseAsync(args);
      if (!checked.success) {
        const issues=argumentIssues(checked.error,tool.definition.inputSchema,args);
        note('tool_invalid_arguments',{tool:name,role,code:'invalid_arguments',issues});
        log.push(name + ' · 参数不符合工具说明，未执行');
        return toolError({
          code:'invalid_arguments',execution:'not_started',tool:name,
          fields:Object.keys(tool.definition.inputSchema.properties), issues,
          next:'按本工具的字段名和类型修正列出的问题后重新调用。'
        });
      }
      return enqueue(name,tool,checked.data,extra.signal,res);
    });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true
    });
    res.on('close', () => {
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  }

  return { role, sharedTool, researchTool, directorTool, supplied: new Set(), materialReads: new Set(), note, log, serve };
}
