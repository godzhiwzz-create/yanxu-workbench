import {z} from 'zod';
import {originalProblem} from './backup.mjs';
import {projectPaperSources} from '../workflow/vault.mjs';
import {createStore} from '../workflow/store.mjs';
import {readBoardDetail} from '../workflow/board.mjs';
import {openDesk} from '../workflow/desks.mjs';
import {appendCommit} from '../workflow/commits.mjs';

const scopes={all:'检查项目原件与工单交接',originals:'检查项目登记的 PDF 原件',handoffs:'检查项目工单交接'};
const owners={director:'科研负责人',maintenance:'项目维护主管',knowledge:'知识主管',experiment:'实验主管',resources:'资源主管'};
const statuses={issued:'待接手',taken:'已接手，待交付',delivered:'已交付，待发单岗验收'};

const targetSchema=z.object({kind:z.enum(['pdf','attachment','order']),ref:z.string().trim().min(1).max(240)}).strict();
const targetList=z.array(targetSchema).max(12);
const recipientSchema=z.enum(['director','knowledge','experiment','resources','maintenance']);
const wording=z.string().trim().min(1).max(2000);
const selection=z.object({targets:targetList,recipient:recipientSchema}).strict();
async function inspect({project,home,signal},scope,id,targets){
 const issues=[],open=[],handoffs=[],gaps=[];
 const gap=(ref,reason)=>gaps.push({key:'G'+(gaps.length+1),status:'unverified',finding:ref+' · '+reason,
  interpretation:'请提供本项目中可定位的登记身份或相应工单。'});
 if(targets&&!targets.length)gap('本次具名委托','尚无可定位对象，未展开其他目录');
 const totals={};
 const wantedPapers=targets?.filter(t=>t.kind!=='order'),wantedOrders=targets?.filter(t=>t.kind==='order');
 if(wantedPapers?wantedPapers.length:scope!=='handoffs'){
  const sources=projectPaperSources(project);
  const matches=(t,p)=>[p?.id,p?.title,p?.original].includes(t.ref);
  const papers=wantedPapers?sources.filter(p=>wantedPapers.some(t=>matches(t,p))):sources;
  for(const t of wantedPapers||[])if(!papers.some(p=>matches(t,p)&&p.original))
   gap(t.ref,t.kind==='attachment'?'附录未作为可独立核验的 PDF 登记，内容和存在状态超出本次可查范围':'没有可按指纹核验的登记原件');
  const objects=new Map();
  for(const p of papers){
   if(!p?.original)continue;
   if(!objects.has(p.original))objects.set(p.original,new Set());
   objects.get(p.original).add(p.id);
  }
  totals.originals=objects.size;
  for(const [hash,ids] of objects){
   signal?.throwIfAborted();
   const problem=await originalProblem(home,hash,signal);
   if(problem)issues.push({key:'F'+(issues.length+1),status:'needs_attention',finding:problem+' · '+[...ids].join('、'),question:String(hash),
    interpretation:'知识主管核对该版原始来源或恢复同指纹备份。'});
  }
 }
 if(wantedOrders?wantedOrders.length:scope!=='originals'){
  const handoff=!targets&&project.cp.handoff;
  if(handoff){
   const owner=owners[handoff.nextOwner]||handoff.nextOwner;
   if(!owner||!handoff.nextAction){
    issues.push({key:'F'+(issues.length+1),status:'needs_attention',finding:'当前项目交接遗漏接手人或下一动作',interpretation:'科研负责人补全当前交接记录。'});
   }else{
    handoffs.push({key:'H1',status:handoff.outcome||'pending',finding:'当前工作流等待 '+owner,interpretation:handoff.nextAction});
   }
  }
  const all=project.cp.database.orders.filter(order=>order.id!==id);
  const ids=new Set(all.map(o=>o.id));
  const orders=wantedOrders?all.filter(order=>wantedOrders.some(t=>t.ref===order.id)):all;
  for(const t of wantedOrders||[])if(!ids.has(t.ref))gap(t.ref,'本项目没有这张已登记工单');
  totals.orders=orders.length;
  for(const order of orders){
   if(order.parentId&&!ids.has(order.parentId)){
    issues.push({key:'F'+(issues.length+1),status:'needs_attention',finding:order.id+' 引用的父工单 '+order.parentId+' 缺失',
     interpretation:(owners[order.from]||order.from)+'核对派单记录和原工单编号。'});
   }
   if(!Object.hasOwn(statuses,order.status))continue;
   const owner=order.status==='delivered'?order.from:order.to;
   open.push({key:'O'+(open.length+1),status:order.status,finding:order.id+' · '+statuses[order.status],interpretation:'下一责任人 · '+(owners[owner]||owner)});
  }
 }
 return {totals,issues,open,handoffs,gaps};
}

export function registerMaintenanceTool(tool,context,supplied){
 const {project,save,invoke,signal}=context;
 // Replaying a tool call within the same turn reuses its dated receipt while the checkpoint is unchanged.
 const receipts=new Map(),selections=new Map();
 async function inspectRecords(args={}){
  const existing=args.orderId&&project.cp.database.orders.find(o=>o.to==='maintenance'&&o.id===args.orderId);
  if(args.orderId){
   if(!existing||Object.keys(args).some(key=>key!=='orderId'))throw Error('接续或回读原维护单只传已存在的 orderId；新的委托请另发单。');
   if(existing.report){
    const ref=existing.id+'/report',report=existing.report;supplied?.add(ref);
    return {id:existing.id,ref,checkedAt:report.checkedAt,summary:report.summary,sessionID:report.sessionID,usage:report.usage};
   }
  }
  const scope=existing?.scope??args.scope??'all';
  const request=existing?existing.commission?.request||'':context.maintenanceRequest||context.question||args.assignment||'';
  if(request)wording.parse(request);
  let targets=existing?.commission?.targets??args.targets,recipient=existing?.commission?.recipient??args.recipient;
  // The direct notebook action can contain plain-language instructions without director-supplied selectors.
  // Resolve those in an isolated role call before opening any project records.
  if(request&&!existing&&((targets===undefined&&!args.wholeScope)||recipient===undefined)){
   const selectionKey=JSON.stringify([request,scope,args.assignment??null,targets??null,recipient??null]);
   let selected=selections.get(selectionKey);
   if(!selected){
    const pending=project.cp.database.orders.find(o=>o.to==='maintenance'&&o.commission?.request===request&&o.scope===scope&&o.commission.assignment===args.assignment&&
     (!targets||JSON.stringify(o.commission.targets)===JSON.stringify(targets))&&(!recipient||o.commission.recipient===recipient)&&['issued','taken'].includes(o.status));
    if(pending)selected=pending.commission;
    else{
     const choice=await invoke({role:'maintenance',task:'从当轮维护委托提取具名核查对象与拟交收件人。仅返回 targets 和 recipient。不要扩大范围。PDF 或工单采用原话中的身份；附录单独使用 attachment 和足以识别该附录的完整名字。未明确对象返回空数组。',input:{request,...(args.assignment?{assignment:args.assignment}:{}),...(targets?{specifiedTargets:targets}:{}),...(recipient?{specifiedRecipient:recipient}:{})},
      receipt:{label:'维护委托范围',expect:{targets:[{kind:'pdf / attachment / order',ref:'具名对象'}],recipient:'director / knowledge / experiment / resources / maintenance'},check:data=>selection.parse(data)}});
     selected=selection.parse(choice.data);
    }
    selections.set(selectionKey,selected);
   }
   if(!args.wholeScope)targets??=selected.targets;
   recipient??=selected.recipient;
  }
  if(targets!==undefined){
   targets=targetList.parse(targets);
   if(scope!=='all'&&targets.some(t=>(scope==='handoffs')!==(t.kind==='order')))throw Error('指定对象和核查范围不一致，请按原委托选择对应对象类型。');
  }
  const commission=existing?.commission??{request:request||scopes[scope],...(args.assignment?{assignment:args.assignment}:{}),targets:targets??null,recipient:recipientSchema.parse(recipient||'director')};
  const key=JSON.stringify([scope,commission]);
  const previous=receipts.get(key);
  if(previous?.papers===project.papers&&previous.cp===project.cp)return previous.result;
  const cp=project.cp,orders=cp.database.orders;
  const pending=existing||orders.find(o=>o.to==='maintenance'&&o.scope===scope&&['issued','taken'].includes(o.status)&&
   (o.commission?JSON.stringify(o.commission)===JSON.stringify(commission):!request&&!targets&&!recipient));
  const id=pending?.id||'M'+(1+orders.reduce((max,o)=>Math.max(max,Number(/^M(\d+)$/.exec(o.id)?.[1]||0)),0));
  async function update(edit){
   const before={...cp},store=createStore(cp.database);
   edit(store);
   cp.database=store.snapshot();
   if(before.database.events.length!==cp.database.events.length)appendCommit(before,cp,'maintenance');
   await save();
  }
  if(!pending)await update(store=>openDesk('director',store).issue({id,to:'maintenance',scope,goal:commission.request,commission}));
  const {totals,issues,open,handoffs,gaps}=await inspect(context,scope,id,targets);
  const checkedAt=new Date().toISOString();
  // The full receipt stays on this order. The worker prioritises a short list of observed exceptions or open handoffs.
  const candidates=(gaps.length||issues.length?[...gaps,...issues]:[...handoffs,...open]).slice(0,8).map(({key,finding,interpretation})=>({key,finding:finding.slice(0,350),interpretation:interpretation.slice(0,350)}));
  const expect={order:id,priority:candidates.length?'选一条候选 key':'null'};
  function check(data){
   if(data?.order!==id||(candidates.length?!candidates.some(c=>c.key===data.priority):data.priority!==null))
    throw Error('请回传本单编号及本次实际候选的优先项，无候选时传 null。');
  }
  let reply;
  try{
   reply=await invoke({role:'maintenance',task:'依据本单宿主只读核查结果，从候选中选出最先要处理的一项。返回 JSON 中的 order 和 priority。',receipt:{label:'项目维护 '+id,expect,check},
    input:{order:id,commission,scope:scopes[scope],checkedAt,totals,issues:issues.length,openOrders:open.length,candidates,...(cp.dispatchErrors?.[id]?{previousBlock:cp.dispatchErrors[id]}:{})}});
   signal?.throwIfAborted();
   // A returned worker receipt proves that the role took this order, including when it reports a blocker.
   await update(store=>openDesk('maintenance',store).take(id));
   if(['blocked','decision'].includes(reply.data?.outcome)){
    throw Error(id+' 维护岗待接续：'+[reply.data.reason||'未交回优先项',reply.data.nextAction].filter(Boolean).join('。'));
   }
   check(reply.data);
  }catch(error){
   (cp.dispatchErrors??={})[id]=signal?.aborted?'本单已停止，可接续':error.message;
   await update(store=>store.recordInterruption(id,'maintenance'));
   throw error;
  }
  const primary=candidates.find(c=>c.key===reply.data.priority);
  const lines=[id+' 项目维护回执 · 拟交'+owners[commission.recipient]];
  const identifiers=[...new Set((commission.request||'').match(/\b[A-Z][A-Z0-9]*-\d+[A-Z0-9-]*\b/giu)||[])];
  if(identifiers.length)lines.push('委托标识 '+identifiers.join('、')+'。');
  if(targets)lines.push('委托范围：'+(targets.map(t=>t.ref).join('、')||'待定位')+'。');
  if(targets?.some(t=>t.kind==='attachment')&&totals.originals)lines.push('只核单独登记的 PDF 文件指纹，附录正文与归属未核。');
  if('originals' in totals)lines.push('已核对 '+totals.originals+' 份登记的 PDF 指纹。');
  if('orders' in totals)lines.push('已核对 '+totals.orders+' 张既有工单，'+open.length+' 张待接手、交付或验收。');
  if(gaps.length)lines.push(...gaps.map(item=>item.finding+'。'));
  if(!gaps.length||issues.length)lines.push('本次核查发现 '+issues.length+' 处缺件或引用异常。');
  if(primary&&!gaps.some(item=>item.key===primary.key))lines.push('优先处理 '+primary.finding+'。'+primary.interpretation);

  const report={summary:lines.join('\n'),commission,checkedAt,totals,unverifiedCount:gaps.length,issueCount:issues.length,openCount:open.length,
   priority:reply.data.priority,items:[...gaps,...issues,...handoffs,...open],...(reply.policy?.sessionID?{sessionID:reply.policy.sessionID}:{}),...(reply.usage?{usage:reply.usage}:{})};
  await update(store=>{
   openDesk('maintenance',store).deliver(id,report);
   openDesk('director',store).accept(id);
   if(cp.dispatchErrors)delete cp.dispatchErrors[id];
  });
  const ref=id+'/report';
  const {data}=readBoardDetail(cp,ref);
  const result={id,ref,checkedAt,summary:data.summary,sessionID:report.sessionID,usage:report.usage};
  supplied?.add(ref);
  receipts.set(key,{database:cp.database,cp,papers:project.papers,result});
  return result;
 }
 tool('inspect_project_records','委派项目维护主管核对项目登记的 PDF 指纹（含历史版）和已有工单交接，具名委托传 targets 的登记 ID 或完整附录名及 recipient；仅研究者明确要求巡查整个范围时传 wholeScope=true。可补 assignment 简述工单。配置运行环境交 request_environment。返回实际可查范围、缺项及拟交收件人。',
  {scope:z.enum(['all','originals','handoffs']).optional(),targets:targetList.optional(),recipient:recipientSchema.optional(),assignment:wording.optional(),wholeScope:z.boolean().optional(),orderId:z.string().regex(/^M[1-9]\d*$/u).optional()},inspectRecords);
 return inspectRecords;
}
