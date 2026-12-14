import {receiptDeliveryKey} from './job-replies.mjs';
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
    if(!item||!article.isConnected||pending.has(receiptDeliveryKey(item))||acknowledged.has(receiptDeliveryKey(item)))continue;
    if(article.closest('details:not([open])'))continue;
    const dialog=doc.querySelector?.('dialog[open]');
    if(dialog&&!dialog.contains(article))continue;
    const box=article.getBoundingClientRect();
    if(Math.min(view.innerWidth,box.right)<=Math.max(0,box.left)||Math.min(view.innerHeight,box.bottom)<=Math.max(0,box.top))continue;
    pending.add(receiptDeliveryKey(item));
    Promise.resolve().then(()=>acknowledge(item)).then(({firstVisibleAt})=>{
     acknowledged.set(receiptDeliveryKey(item),firstVisibleAt);onConfirmed(item,firstVisibleAt);
    }).catch(()=>{
     // Leave failed acknowledgements retryable without polling hidden tabs.
     if(!retryTimer)retryTimer=view.setTimeout(()=>{retryTimer=undefined;schedule();},10000);
    }).finally(()=>pending.delete(receiptDeliveryKey(item)));
   }
  });
 }
 doc.addEventListener('visibilitychange',schedule);
 // A modal changes visibility without changing the receipt's intersection.
 doc.addEventListener('close',schedule,true);
 return (container,projectId,receipts)=>{
  const byRef=new Map(receipts.filter(r=>r.projectId===projectId&&r.operation).map(r=>[receiptDeliveryKey(r),r]));
  const next=new Set();
  for(const article of container.querySelectorAll('[data-receipt-ref]')){
   const item=byRef.get(article.dataset.deliveryKey);
   if(!item?.timing?.queuedAt||item.timing.firstVisibleAt||article.closest('.job-replies')?.dataset.operation!==item.operation)continue;
   if(acknowledged.has(receiptDeliveryKey(item))){onConfirmed(item,acknowledged.get(receiptDeliveryKey(item)));continue;}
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
