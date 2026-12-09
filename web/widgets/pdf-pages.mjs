// The caller owns artifact verification and aborts the viewer on close or project change.
export async function showPdfPages(blob,material,signal,panel,loadPdfReader){
 const document=panel.ownerDocument;
 const make=(tag,text)=>{
  const node=document.createElement(tag);
  if(text!==undefined)node.textContent=text;
  return node;
 };
 const [pdf,bytes]=await Promise.all([loadPdfReader(),blob.arrayBuffer()]);
 signal.throwIfAborted();
 const loading=pdf.getDocument({data:new Uint8Array(bytes),isEvalSupported:false,enableXfa:false,useSystemFonts:true});
 let serial=0,render,canvas,disposed=false;
 function dispose(){
  if(disposed)return;
  disposed=true;serial++;render?.cancel();
  if(canvas){canvas.width=0;canvas.height=0;}
  void loading.destroy().catch(()=>{});
 }
 signal.addEventListener('abort',dispose,{once:true});
 let doc;
 try{doc=await loading.promise;signal.throwIfAborted();}
 catch(error){
  signal.removeEventListener('abort',dispose);dispose();signal.throwIfAborted();
  return make('p',error?.name==='PasswordException'?'原件有密码保护，请下载 PDF 后打开。':'原件无法解析，可下载 PDF 后检查。');
 }
 const box=make('div'),controls=make('form'),status=make('p'),image=make('div');
 box.className='material-pdf';controls.className='material-pdf-controls';status.className='material-pdf-status';
 status.setAttribute('aria-live','polite');
 const previous=make('button','上一页'),next=make('button','下一页'),input=make('input');
 previous.type='button';next.type='button';input.type='number';input.min='1';input.max=String(doc.numPages);input.step='1';input.required=true;
 input.setAttribute('aria-label','PDF 页码');
 const count=make('span','/ '+doc.numPages+' 页'),jump=make('button','跳转');jump.type='submit';
 controls.append(previous,input,count,jump,next);box.append(controls,status,image);
 let selected=1;
 async function show(number){
  if(disposed||!Number.isInteger(number)||number<1||number>doc.numPages)return;
  const token=++serial;selected=number;input.value=String(number);
  previous.disabled=number===1;next.disabled=number===doc.numPages;
  // Each render owns a distinct canvas. A cancelled render never draws onto the next page.
  render?.cancel();render=undefined;
  if(canvas){canvas.width=0;canvas.height=0;canvas=undefined;}
  image.replaceChildren();status.textContent='正在绘制第 '+number+' 页…';
  let page;
  try{
   page=await doc.getPage(number);
   if(token!==serial)return;
   const viewport=page.getViewport({scale:1});
   const width=Math.max(300,panel.clientWidth||640);
   const density=Math.min(document.defaultView?.devicePixelRatio||1,2);
   const scale=Math.min(width*density/viewport.width,2048/Math.max(viewport.width,viewport.height));
   if(!Number.isFinite(scale)||scale<=0)throw Error('invalid PDF dimensions');
   const scaled=page.getViewport({scale});
   canvas=make('canvas');canvas.className='material-pdf-page';
   canvas.width=Math.max(1,Math.ceil(scaled.width));canvas.height=Math.max(1,Math.ceil(scaled.height));
   canvas.setAttribute('role','img');canvas.setAttribute('aria-label',material.name+' 第 '+number+' 页');
   const task=page.render({canvas,viewport:scaled});render=task;
   await task.promise;
   if(token!==serial)return;
   image.replaceChildren(canvas);status.textContent='第 '+number+' 页，共 '+doc.numPages+' 页。';
  }catch{
   if(token===serial){image.replaceChildren();status.textContent='第 '+number+' 页未能绘制，可切换页码或下载原件。';}
  }finally{page?.cleanup();}
 }
 previous.onclick=()=>void show(selected-1);
 next.onclick=()=>void show(selected+1);
 controls.onsubmit=event=>{event.preventDefault();if(input.checkValidity())void show(input.valueAsNumber);};
 void show(1);
 return box;
}
