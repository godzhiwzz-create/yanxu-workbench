import {activityExcerpt} from './activity-excerpt.mjs';
import {isUncheckedPreparation} from './store.mjs';

const brief=(text,limit=650)=>activityExcerpt(text,undefined,limit);
const version=(plan,round)=>'P'+(plan.round||round||1)+'@'+(plan.revision||1);
const isPlan=ref=>typeof ref==='string'&&/^P[1-9]\d*@[1-9]\d*$/.test(ref);

export function currentPlanRef(cp){
 const plan=cp.outputs?.plan;
 return plan?version(plan,cp.round):null;
}

// Old preparations have reserved versioned IDs. A round or a similar title alone
// cannot establish ownership of an independent operation.
export function formalOrderPlanRef(order,byId){
 if(!order)return null;
 if(order.planRef)return isPlan(order.planRef)?order.planRef:null;
 const prep=/^([WR])P([1-9]\d*)-([1-9]\d*)$/.exec(order.id);
 if(prep&&order.from==='director'&&order.to===(prep[1]==='W'?'experiment':'resources'))return 'P'+prep[2]+'@'+prep[3];
 const work=order.parentId?byId.get(order.parentId):order;
 if(!work)return null;
 if(work.planRef)return isPlan(work.planRef)?work.planRef:null;
 return work.plan&&work.from==='director'&&work.to==='experiment'?version(work.plan,work.round):null;
}

function progress(cp,ref,orders,archive,current){
 if(archive)return 'completed';
 if(current&&ref!==current)return 'superseded';
 const blocked=orders.some(o=>cp.dispatchErrors?.[o.id]||isUncheckedPreparation(o)||
  cp.preparationDrafts?.[o.id]?.verification?.syntax==='failed'||
  (cp.preparationHandoffs?.[o.id]&&!cp.preparationHandoffs[o.id].consultation?.resolved));
 if(blocked||cp.handoff?.planRef===ref&&!cp.handoff.consultation?.resolved||
    ref===current&&['resource_hold','science_hold'].includes(cp.phase))return 'blocked';
 const work=orders.find(o=>o.to==='experiment'&&o.plan);
 if(work)return work.status==='delivered'||work.status==='accepted'?'reviewing':'executing';
 return orders.some(o=>['issued','taken'].includes(o.status))?'preparing':'waiting';
}

// One mandate per dispatched plan version. The authoritative documents remain
// the versioned plan, each role's own receipts and the scientific archive.
export function formalPlanMandates(cp={}){
 const orders=cp.database?.orders||[],archives=cp.database?.experiments||[];
 const byId=new Map(orders.map(o=>[o.id,o])),byArchive=new Map(),groups=new Map(),plans=new Map();
 function group(ref){
  if(!groups.has(ref))groups.set(ref,{orders:[],archive:null});
  return groups.get(ref);
 }
 function remember(plan,round){
  if(plan)plans.set(version(plan,round),plan);
 }
 for(const commit of cp.commits||[])remember(commit.outputs?.plan,commit.round);
 remember(cp.outputs?.plan,cp.round);
 for(const archive of archives){
  const ref=isPlan(archive.planRef)?archive.planRef:formalOrderPlanRef(byId.get(archive.orderId),byId);
  if(ref){group(ref).archive=archive;byArchive.set(archive.id,ref);}
 }
 for(const order of orders){
  const ref=formalOrderPlanRef(order,byId)||byArchive.get(order.experimentId);
  if(!ref)continue;
  group(ref).orders.push(order);
  if(order.plan)plans.set(ref,order.plan);
 }
 const current=currentPlanRef(cp);
 return [...groups.entries()].map(([ref,g])=>{
  const plan=plans.get(ref),work=g.orders.find(o=>o.to==='experiment'&&o.plan);
  const requirements=plan?.requirements||work?.requirements||[];
  return {ref,owner:'experiment',objective:brief(plan?.question||work?.goal),
   plan:brief(plan?.rationale||plan?.protocol?.boundary),boundary:brief(plan?.protocol?.boundary),
   requirements:requirements.map(r=>({key:typeof r==='string'?null:r.key,question:brief(typeof r==='string'?r:r.question)})),
   expectations:(plan?.expectations||[]).map(r=>({key:r.key,expect:brief(r.expect)})),
   state:progress(cp,ref,g.orders,g.archive,current),orderRefs:g.orders.map(o=>o.id),archiveRef:g.archive?.id||null};
 }).sort((a,b)=>b.ref.localeCompare(a.ref,'en',{numeric:true}));
}
