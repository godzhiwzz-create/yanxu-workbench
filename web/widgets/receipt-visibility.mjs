// Browser visibility is local delivery telemetry. Only the original turn's visible
// receipt can acknowledge that attempt. A second window may race the first safely.
export function observeReceiptVisibility(acknowledge,onConfirmed,doc=document){
 const view=doc.defaultView;
 if(!view?.IntersectionObserver)return ()=>{};
 const records=new Map(),visible=new Set(),pending=new Set(),acknowledged=new Map();
 let scheduled=false,retryTimer;
 const observer=new view.IntersectionObserver(entries=>{
  for(const e of entries){
   if(e.isIntersecting&&e.intersectionRect.width>0&&e.intersectionRect.height>0)visible.add(e.target);
   else visible.delete(e.target);
  }
  schedule();
 });
 function schedule(){
  if(scheduled||doc.visibilityState!=='visible')return;
  scheduled=true;
  view.requestAnimationFrame(()=>{
   scheduled=false;
   if(doc.visibilityState!=='visible')return;
   for(const article of visible){
    const item=records.get(article);
    if(!item||!article.isConnected||pending.has(item.receiptRef)||acknowledged.has(item.receiptRef))continue;
    const box=article.getBoundingClientRect();
    if(Math.min(view.innerWidth,box.right)<=Math.max(0,box.left)||Math.min(view.innerHeight,box.bottom)<=Math.max(0,box.top))continue;
    pending.add(item.receiptRef);
    Promise.resolve().then(()=>acknowledge(item)).then(({firstVisibleAt})=>{
     acknowledged.set(item.receiptRef,firstVisibleAt);onConfirmed(item,firstVisibleAt);
    }).catch(()=>{
     // Leave failed acknowledgements retryable without polling hidden tabs.
     if(!retryTimer)retryTimer=view.setTimeout(()=>{retryTimer=undefined;schedule();},10000);
    }).finally(()=>pending.delete(item.receiptRef));
   }
  });
 }
 doc.addEventListener('visibilitychange',schedule);
 return (container,projectId,receipts)=>{
  const byRef=new Map(receipts.filter(r=>r.projectId===projectId&&r.operation).map(r=>[r.receiptRef,r]));
  const next=new Set();
  for(const article of container.querySelectorAll('[data-receipt-ref]')){
   const item=byRef.get(article.dataset.receiptRef);
   if(!item?.timing?.queuedAt||item.timing.firstVisibleAt||article.parentElement?.dataset.operation!==item.operation)continue;
   if(acknowledged.has(item.receiptRef)){onConfirmed(item,acknowledged.get(item.receiptRef));continue;}
   next.add(article);
   if(!records.has(article))observer.observe(article);
   records.set(article,item);
  }
  for(const article of records.keys())if(!next.has(article)){
   records.delete(article);visible.delete(article);observer.unobserve(article);
  }
  for(const key of acknowledged.keys())if(!byRef.has(key)||byRef.get(key).timing?.firstVisibleAt)acknowledged.delete(key);
 };
}
