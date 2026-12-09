import {createHash} from 'node:crypto';
import {open} from 'node:fs/promises';
import {createServer} from 'node:http';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {projectBoard, readBoardDetail} from '../app/workflow/board.mjs';

const errors = {
  BAD_REQUEST: [400,'请求的参数或路径无效。'],
  ORIGIN_DENIED: [403,'此请求来源未获准读取本机看板。'],
  NOT_FOUND: [404,'没有该接口或运行编号。'],
  METHOD_NOT_ALLOWED: [405,'此接口只接受读取请求。'],
  REF_NOT_FOUND: [404,'该时点没有可读取的这份原件。'],
  CURSOR_NOT_FOUND: [404,'运行记录没有这个提交游标。'],
  HISTORY_UNAVAILABLE: [409,'该记录没有保存重建这一时点所需的历史。'],
  NO_CHECKPOINT: [422,'这份会话导出未包含正式科研运行记录。'],
  INVALID_INPUT: [422,'指定文件不是可用的科研运行记录或工作台导出。'],
  SOURCE_UNAVAILABLE: [503,'已登记的运行文件当前不可读取。'],
  INTERNAL_ERROR: [500,'看板暂时无法生成该响应。']
};
const failure = code => Object.assign(new Error(errors[code][1]), {code});
const loopback = new Set(['127.0.0.1','localhost','[::1]']);
const runId = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;

function localOrigin(value) {
  const url = new URL(value);
  if (!['http:','https:'].includes(url.protocol) || !loopback.has(url.hostname) ||
      url.username || url.password || url.search || url.hash || url.pathname!=='/') {
    throw Error('--origin 需要一个本机 HTTP(S) 来源，例如 http://localhost:5173。');
  }
  return url.origin;
}

function fileReader(file) {
  let cached;
  return async () => {
    let handle;
    try {
      handle = await open(file,'r');
      const st = await handle.stat({bigint:true});
      if (!st.isFile()) throw failure('SOURCE_UNAVAILABLE');
      const stamp = [st.dev,st.ino,st.size,st.mtimeNs,st.ctimeNs].join('/');
      if (cached?.stamp===stamp) return cached;
      let input;
      try {
        input = JSON.parse(await handle.readFile('utf8'));
      } catch (error) {
        throw failure(error instanceof SyntaxError?'INVALID_INPUT':'SOURCE_UNAVAILABLE');
      }
      if (input?.format==='yanxu-research/2' && Array.isArray(input.actions) &&
          !input.actions.some(a=>a?.type==='run' && a.checkpoint?.format==='research-flow/1')) {
        throw failure('NO_CHECKPOINT');
      }
      if (!['yanxu-research/2','research-flow/1'].includes(input?.format)) throw failure('INVALID_INPUT');
      cached = {stamp,input};
      return cached;
    } catch (error) {
      if (Object.hasOwn(errors,error.code)) throw error;
      throw failure('SOURCE_UNAVAILABLE');
    } finally {
      await handle?.close();
    }
  };
}

function readParams(url, allowed) {
  const params = {};
  for (const [key,value] of url.searchParams) {
    if (!allowed.includes(key) || Object.hasOwn(params,key) || !value) throw failure('BAD_REQUEST');
    params[key] = value;
  }
  return params;
}

function json(req, res, status, data) {
  const body = JSON.stringify(data);
  res.setHeader('Content-Type','application/json; charset=utf-8');
  if (status===200) {
    const etag = '"' + createHash('sha256').update(body).digest('base64url') + '"';
    res.setHeader('ETag',etag);
    if (req.headers['if-none-match']===etag) { res.writeHead(304); res.end(); return; }
  }
  res.writeHead(status);
  res.end(req.method==='HEAD'?undefined:body);
}

/** files is an explicit Map of public aliases to locally authorized files. */
export function createBoardServer({files, origins=[]}) {
  const readers = new Map();
  for (const [id,file] of files) {
    if (!runId.test(id) || !file || readers.has(id)) throw Error('运行编号须唯一，并使用字母、数字、短横线或下划线。');
    readers.set(id,fileReader(resolve(file)));
  }
  if (!readers.size) throw Error('需要至少一个运行文件。');
  const allowed = new Set(['http://127.0.0.1:8794','http://localhost:8794', ...origins.map(localOrigin)]);
  const server = createServer(async (req,res) => {
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Vary','Origin');
    try {
      const port = server.address().port;
      const ownOrigins = [...loopback].map(host=>'http://' +host+ ':' + port);
      if (!ownOrigins.includes('http://'+req.headers.host)) throw failure('ORIGIN_DENIED');
      const origin = req.headers.origin;
      if (origin) {
        if (!allowed.has(origin) && !ownOrigins.includes(origin)) throw failure('ORIGIN_DENIED');
        res.setHeader('Access-Control-Allow-Origin',origin);
        res.setHeader('Access-Control-Expose-Headers','ETag');
      }
      const target = req.url;
      if (!target.startsWith('/api/v1/') || target.includes('\\') || target.split('?')[0].split('/').some(s=>s==='..' || s==='.')) throw failure('NOT_FOUND');
      const url = new URL(target,'http://127.0.0.1');
      const match = /^\/api\/v1\/runs(?:\/([a-zA-Z0-9_-]+)\/(board|events|evidence)(?:\/([a-zA-Z0-9_-]+))?)?$/.exec(url.pathname);
      if (!match) throw failure('NOT_FOUND');
      if (req.method==='OPTIONS') {
        res.setHeader('Access-Control-Allow-Methods','GET, HEAD, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers','If-None-Match');
        res.writeHead(204); res.end(); return;
      }
      if (req.method!=='GET' && req.method!=='HEAD') {
        res.setHeader('Allow','GET, HEAD, OPTIONS');
        throw failure('METHOD_NOT_ALLOWED');
      }
      const [,id,endpoint,cursor] = match;
      if (!id) {
        readParams(url,[]);
        return json(req,res,200,{version:1,runs:[...readers.keys()].map(id=>({id,board:'/api/v1/runs/'+id+'/board'}))});
      }
      if (!readers.has(id) || (cursor && endpoint!=='events')) throw failure('NOT_FOUND');
      const params = readParams(url,endpoint==='evidence'?['at','ref']:cursor?[]:['at']);
      if (endpoint==='evidence' && !params.ref) throw failure('BAD_REQUEST');
      const source = await readers.get(id)();
      const at = cursor || params.at;
      if (endpoint==='evidence') return json(req,res,200,readBoardDetail(source.input,params.ref,{at}));
      // Only the latest sanitized projection is cached. History stays inside the supplied input.
      let board;
      if (at && at!=='latest') board = projectBoard(source.input,{at});
      else board = source.latest ??= projectBoard(source.input);
      if (endpoint==='events' && !cursor) {
        return json(req,res,200,{cursor:board.cursor,history:board.history,events:board.events});
      }
      return json(req,res,200,board);
    } catch (error) {
      const code = Object.hasOwn(errors,error.code)?error.code:'INTERNAL_ERROR';
      const [status,message] = errors[code];
      return json(req,res,status,{error:{code,message}});
    }
  });
  return server;
}

async function main() {
  const {values} = parseArgs({options:{
    run:{type:'string',multiple:true}, origin:{type:'string',multiple:true},
    port:{type:'string',default:'8795'},help:{type:'boolean'}
  }});
  if (values.help || !values.run?.length) {
    console.log('请选择需要展示的研究记录：npm run board -- --run current=运行文件.json [--run another=文件] [--port 8795] [--origin http://localhost:5173]');
    return;
  }
  const files = new Map();
  for (const entry of values.run) {
    const pos = entry.indexOf('='), id = entry.slice(0,pos);
    if (pos<1 || !runId.test(id) || pos===entry.length-1 || files.has(id)) throw Error('--run 需要唯一的 编号=文件。');
    files.set(id,entry.slice(pos+1));
  }
  const port = Number(values.port);
  if (!/^\d+$/.test(values.port) || !Number.isInteger(port) || port<0 || port>65535) throw Error('端口无效。');
  const server = createBoardServer({files,origins:values.origin});
  server.once('error',e=>{console.error(e.code==='EADDRINUSE'?'端口已被占用，可以指定 --port。':'本机看板服务启动失败。');process.exitCode=1;});
  server.listen(port,'127.0.0.1',()=>console.log('看板数据接口 http://127.0.0.1:'+server.address().port+'/api/v1/runs'));
}
if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error=>{console.error(error.message);process.exitCode=1;});
}
