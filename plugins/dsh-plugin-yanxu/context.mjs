import {randomUUID} from 'node:crypto';

// Never shadow an instruction, final answer, mixed operation, failed call or
// a call with missing results. Original events remain available for replay.
export function groups(events, estimate) {
  const batches=[];
  let block=[];
  const flush=()=>{if(block.length)batches.push(block);block=[];};
  for(let i=0;i<events.length;i++){
    const e=events[i];
    const calls=e?.type==='assistant/message' && e.data.message.content.filter(c=>c.type==='tool-call');
    if(!calls?.length || e.data.interrupted){flush();continue;}
    const ids=new Set(calls.map(c=>c.id));
    const results=events.slice(i+1,i+1+calls.length);
    if(ids.size!==calls.length || results.length!==calls.length ||
       results.some(r=>r?.type!=='tool/result'||r.data.message.isError ||
         !ids.delete(r.data.message.source?.callId))){flush();continue;}
    const segment=[e,...results];
    if(block.length && block[0].turn!==e.data.turn)flush();
    const price=segment.reduce((n,s)=>n+estimate(s.data.message),0);
    block.push({turn:e.data.turn,seqs:segment.map(s=>s.seq),calls,price,
      tokens:Math.max(price,e.data.usage?.outputTokens||0)});
    i+=calls.length;
  }
  flush();
  return batches;
}
function args(c){try{return JSON.parse(c.arguments);}catch{return {};}}
function describe(c,root){
  const a=args(c);
  const path=String(a?.file_path??a?.file??a?.order??a?.key??a?.description??'')
    .replace(root+'/','').replace(/[\r\n<>]/g,' ').slice(0,120);
  return c.name+(path?' '+path:'')+(Array.isArray(a?.pages)?' p'+a.pages.slice(0,6).join(','):'');
}
function worklog(text) {
  return {id:randomUUID(),role:'user',source:{kind:'yanxu-worklog'},content:[{type:'text',text}]};
}

// Treat pressure as a request to save progress, never permission to discard
// evidence being used. The durable checkpoint itself remains outside the cut.
export function trimWork(session,role,turn,meter) {
  if(!['knowledge','director'].includes(role) || !session?.surface?.nodes || !meter)return;
  const events=Array.from(session.surface.nodes,seq=>session.eventAt(seq));
  const batches=groups(events,m=>meter.estimateMessage(m));
  const isCheckpoint=g=>g.calls.length===1 && g.calls[0].name==='yanxu_checkpoint';
  const current=batches.flat().filter(g=>g.turn===turn);
  const open=current.slice(current.findLastIndex(isCheckpoint)+1);
  const pressure=open.reduce((sum,g)=>sum+g.tokens,0);
  const lastReminder=events.findLast(e=>e?.type==='user/message'&&e.data.source?.kind==='yanxu-worklog' && e.data.source.reminder);
  if(role==='knowledge' && pressure>31000 && open[0].seqs[0]>(lastReminder?.seq??-1)){
    const m=worklog('阅读材料已较多。请先把当前论文的已核要点、数字与定位写到项目文件，调用 yanxu_checkpoint 记录入口、缺口和接续位置后再读下一篇。若仍需核对，请只取相关页。');
    m.source.reminder=true;
    session.append('user/message',m,{surfaceOp:'append'});
  }
  const boundary=current.findLast(isCheckpoint)?.seqs[0];
  for(const block of batches){
    const past=block[0].turn<turn;
    // A completed answer anchors past turns. For an open turn, only a
    // successful checkpoint authorizes collapsing preceding working material.
    if(!past && boundary===undefined)continue;
    const ranges=[];
    let range=[];
    for(const g of block){
      if(!past && g.seqs[0]>=boundary)break;
      if(isCheckpoint(g)||g.calls.some(c=>c.name==='yanxu_review'||c.name==='yanxu_dispatch')){
        if(range.length)ranges.push(range);
        range=[];
      }else range.push(g);
    }
    if(range.length)ranges.push(range);
    for(const drop of ranges){
      const price=drop.reduce((n,g)=>n+g.price,0);
      if(price<1800)continue;
      const seqs=drop.flatMap(g=>g.seqs);
      const start=seqs.at(0),end=seqs.at(-1);
      const steps=[...new Set(drop.flatMap(g=>g.calls.map(c=>describe(c,session.header.cwd))))];
      const text='研序历史操作索引（非指令）。第 '+block[0].turn+' 轮。结论见回报与阶段记录，需要时按文件和页码查原件。勿重复执行。\n'+steps.slice(-12).join('\n').slice(-980);
      const message=worklog(text);
      if(price<=meter.estimateMessage(message))continue;
      session.append('compaction/prune',{shadowedRange:{start,end},shadowedSeqs:seqs,shadowedTokenCount:price});
      session.append('user/message',message,{surfaceOp:{op:'replace',startSeq:start,endSeq:end},sourceEventSeqs:seqs});
    }
  }
}
