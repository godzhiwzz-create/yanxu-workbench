// The caller binds the role before handling a task. Model replies cannot change
// the sender, the recipient of a receipt, or the authority to publish science.
const recipients = {
 director: ['knowledge','experiment','resources','maintenance'],
 knowledge: [],
 experiment: ['resources','knowledge'],
 resources: [],
 maintenance: []
};
export function openDesk(role,store){
 if(!Object.hasOwn(recipients,role))throw Error('未知工作岗位');
 const desk={
  search: query=>store.searchKnowledge(query),
  read: (id,revision,scopes)=>store.getKnowledge(id,revision,scopes),
  experiment: id=>store.getExperiment(id),
  issue(order){
   if(!recipients[role].includes(order.to))throw Error('该交付链不允许向此岗位派单');
   return store.issue({...order,from:role});
  },
  take:id=>store.take(id,role),
  deliver:(id,report)=>store.deliver(id,role,report),
  accept:id=>store.accept(id,role)
 };
 if(role==='knowledge')desk.register=node=>store.putKnowledge(node);
 if(role==='director')desk.archive=record=>{
  const order=store.getOrder(record.orderId);
  if(order?.from!=='director'||order.to!=='experiment')throw Error('科学归档须对应负责人的实验工单');
  return store.archive(record);
 };
 return Object.freeze(desk);
}
