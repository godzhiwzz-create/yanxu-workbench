const states={
 planning:'资源主管正在拟案',awaiting_approval:'待科研负责人安排',running:'正在配置环境',ready:'环境已就绪',blocked:'环境准备受阻',interrupted:'环境准备已中断'
};
const hostStates={queued:'已排队，等待可用资源',stopping:'正在停止环境准备',stopped:'环境准备已停止'};
const stateOf=order=>hostStates[order.hostStatus]||states[order.status]||'等待状态更新';
const retrying=order=>order.hostStatus==='stopped'||!!order.authorization&&['blocked','interrupted'].includes(order.status);

// The board can have a newer attempt than the chat. Keep the displayed job and attempt together.
export function environmentApproval(order,{id,serial}){
 if(!order.hostJobId)return {route:'run',body:{id,serial,action:'provision_environment',op:crypto.randomUUID(),first:{ref:order.id,fingerprint:order.fingerprint}}};
 const body={projectId:id,id:order.hostJobId,fingerprint:order.hostFingerprint};
 if(retrying(order))return {route:'jobs/retry',body:{...body,expectedAttempt:order.hostAttempt}};
 return {route:'jobs/approve',body};
}
function element(tag,text){
 const node=document.createElement(tag);node.textContent=text;return node;
}

export function environmentSpecification(spec){
 const defaults='https://pypi.org/simple';
 const registry=spec.torchChannel==='pypi'?null:'https://download.pytorch.org/whl/'+spec.torchChannel;
 const list=document.createElement('dl');list.className='environment-facts';
 function fact(label,text){list.append(element('dt',label),element('dd',text));}
 fact('作用范围','本项目独立 Python 虚拟环境');
 fact('直接依赖',spec.packages.length?spec.packages.join('、')+'（含这些包所需依赖）':'仅 Python 标准库');
 const torchNames=spec.packages.filter(name=>/^(torch|torchvision|torchaudio)(?:[=<>!~]|$)/i.test(name));
 if(registry&&torchNames.length)fact('PyTorch 软件源',torchNames.join('、')+' · '+registry);
 if(spec.packages.length&&(!registry||torchNames.length<spec.packages.length))fact('PyPI 软件源',defaults);
 const tensors=spec.packages.some(item=>['torch','torchvision','torchaudio','ultralytics'].includes(item.split('==')[0]));
 const target=spec.targetDevice||(spec.torchChannel==='cpu'?'cpu':spec.torchChannel.startsWith('cu')?'cuda':null);
 if(tensors||target)fact('验收设备',target?'必须在 '+target.toUpperCase()+' 上实测张量':'按本机可用设备实测并记录');
 fact('环境自检','Python 解释器与版本'+(spec.packages.length?'、包版本与导入':'')+(tensors?'、PyTorch 设备与张量计算':''));
 return list;
}

export function environmentCard(order,{busy,approve,stop,stopping=false,canStop=false}){
 const section=document.createElement('article');
 section.className='experiment-order environment-order';
 section.dataset.environment=order.id;
 const header=document.createElement('header');
 header.className='experiment-order-head';
 const id=element('span',order.id);id.className='experiment-id';
 const state=element('span',stateOf(order));state.className='experiment-order-state';
 header.append(id,element('span','资源主管 · 本机环境'),state);section.append(header);
 if(order.purpose)section.append(element('h4',order.purpose));
 if(order.spec)section.append(environmentSpecification(order.spec));
 else section.append(element('p',order.status==='planning'?'已接单，正在核对本机条件与所需依赖。':'安装范围尚未确定，可沿本单查看原因并接续。'));
 if(order.facts){
  const detail=document.createElement('details');detail.dataset.section='environment-host-'+order.id;
  detail.append(element('summary','资源主管拟单时的本机配置'));
  const {device,python}=order.facts;
  if(device){
   const gpu=device.graphics?.devices?.map(item=>[item.model,item.driverVersion&&'驱动 '+item.driverVersion].filter(Boolean).join(' · '));
   const deviceFacts=[device.platform,device.architecture,device.cpuModel,...(gpu||[]),
    Number.isFinite(device.workspaceDiskFreeBytes)?'工作区可用 '+(device.workspaceDiskFreeBytes/2**30).toFixed(1)+' GiB':null].filter(Boolean);
   if(deviceFacts.length)detail.append(element('p',deviceFacts.join(' · ')));
  }
  if(python)detail.append(element('p',python.available?'Python '+python.pythonVersion+(python.venvAvailable?' · 可创建虚拟环境':' · 缺少虚拟环境组件'):python.reason||'本机未找到 Python'));
  section.append(detail);
 }
 const {receipt,progress}=order;
 if(progress?.message&&['running','interrupted'].includes(order.status))section.append(element('p',progress.message));
 if(receipt){
  const detail=document.createElement('div');detail.className='environment-receipt';
  const parts=[receipt.pythonVersion&&'Python '+receipt.pythonVersion,...(receipt.packages||[]).map(p=>p.name+' '+p.version)];
  if(parts.length)detail.append(element('p',parts.filter(Boolean).join(' · ')));
  if(receipt.torch){
   const t=receipt.torch,values=[typeof t.cudaAvailable==='boolean'?(t.cudaAvailable?'CUDA 可用':'CUDA 不可用'):null,typeof t.mpsAvailable==='boolean'?(t.mpsAvailable?'MPS 可用':'MPS 不可用'):null,t.device,t.cudaVersion&&'CUDA '+t.cudaVersion,
    t.smokeDevice&&'张量自检 '+t.smokeDevice+(t.smokeValue!=null?' = '+t.smokeValue:'')];
   detail.append(element('p',values.filter(Boolean).join(' · ')));
  }
  if(receipt.reason)detail.append(element('p',receipt.reason));
  if(receipt.nextAction)detail.append(element('p',receipt.nextAction));
  if(receipt.verifiedAt&&Number.isFinite(Date.parse(receipt.verifiedAt))){
   const mark=element('time','自检于 '+new Date(receipt.verifiedAt).toLocaleString('zh-CN'));mark.dateTime=receipt.verifiedAt;detail.append(mark);
  }
  if(receipt.environmentId)detail.append(element('small','环境编号 '+receipt.environmentId));
  if(detail.childElementCount)section.append(detail);
 }
 const controls=document.createElement('div');controls.className='experiment-controls';
 function action(label,callback,disabled){
  const button=element('button',label);button.type='button';button.disabled=disabled;button.dataset.control='environment-'+order.id;button.onclick=callback;controls.append(button);
 }
 if(order.spec&&order.fingerprint&&['awaiting_approval','interrupted','blocked'].includes(order.status)&&approve)
  action(retrying(order)?'按原范围重试':'手动安排安装与自检',()=>approve(order),order.hostJobId?false:busy);
 else if(order.status==='running'&&(canStop||order.hostJobId))action(stopping?'正在停止…':'停止环境准备',()=>stop(order),stopping);
 if(controls.childElementCount&&order.status!=='running'){
  const manual=element('details','');manual.dataset.section='manual-env-'+order.id;manual.append(element('summary','手动接管'),controls);section.append(manual);
 }else if(controls.childElementCount)section.append(controls);
 if(order.hostStatus==='awaiting_approval'&&stop){
  const cancel=element('button','停止环境准备');cancel.type='button';cancel.onclick=()=>stop(order);section.append(cancel);
 }
 return section;
}

export const environmentWidgets={
 id:'environment',
 select({project,hosted,busy,authorizeEnvironment,openBoard,environmentOrder,stopEnvironment,stopping,panelReview,mandates=[]}){
  if(!hosted)return [];
  const orders=(project.environmentOrders||[]).map(order=>environmentOrder?.id===order.id?environmentOrder:order);
  if(environmentOrder&&!orders.some(order=>order.id===environmentOrder.id))orders.push(environmentOrder);
  return orders.filter(order=>(panelReview||order.status!=='ready')&&!mandates.some(m=>m.environmentIds.includes(order.id))).map(order=>({
   id:order.id,panel:{stage:'experiment',kind:'environment',state:order.status==='ready'?'done':'active',label:'资源主管',version:JSON.stringify([order.updatedAt,order.status,order.hostStatus,order.hostJobId,order.hostAttempt,order.hostFingerprint,order.fingerprint,order.progress,busy,stopping])},title:'实验环境 · '+order.id,detail:stateOf(order),open:openBoard,
   renderBody(body){body.append(environmentCard(order,{busy,approve:authorizeEnvironment,canStop:environmentOrder?.id===order.id,stop:stopEnvironment,stopping}));}
  }));
 }
};
