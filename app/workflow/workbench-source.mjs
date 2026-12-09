import {projectBoard,readBoardDetail} from './board.mjs';
import {collectLibrary} from './library-intake.mjs';

// Browser-origin adapter. Resolving a ref or observing changes never calls a model.
export async function openWorkbenchSource() {
  if (!window.ResearchSessions?.runRecords) await import('../workspace-sessions.js');
  const records=(options)=>window.ResearchSessions.runRecords(options);
  function input(id) {
    const row=records({withDiscussions:true}).find(row=>row.id===id);
    if(!row)throw Object.assign(Error('当前浏览器项目没有这条正式运行。'),{code:'RUN_NOT_FOUND'});
    return {format:'yanxu-research/2',actions:row.actions};
  }
  function editions(){
    return collectLibrary(records().flatMap(row=>row.actions.map(action=>action.checkpoint)));
  }
  return {
    listRuns:()=>records().map(({id,actions})=>{
      const cp=actions.at(-1).checkpoint;
      return {id,runId:cp.runId || cp.audit?.[0]?.at || null,phase:cp.phase,round:cp.round||1};
    }),
    board:(id,options)=>projectBoard(input(id),options),
    evidence:(id,ref,options)=>readBoardDetail(input(id),ref,options),
    library:()=>editions().map(({node,origin})=>({id:node.id,title:node.title,origin,scopes:Object.keys(node.scopes||{})})),
    readLibrary(origin,scope) {
      const hit=editions().find(e=>e.origin.run===origin?.run && e.origin.id===origin.id && e.origin.revision===origin.revision);
      if(!hit || typeof scope!=='string' || !Object.hasOwn(hit.node.scopes || {},scope)){
        throw Object.assign(Error('共享库没有登记这个版本的范围。'),{code:'REF_NOT_FOUND'});
      }
      const value=hit.node.scopes[scope];
      const data=Object.fromEntries(['body','sourceKind','sourceRef','coverage','limit','versionLabel','anchor','gap']
        .filter(key=>Object.hasOwn(value,key)).map(key=>[key,structuredClone(value[key])]));
      return {id:hit.node.id,origin:hit.origin,scope,data};
    },
    subscribe(listener) {
      function changed(e){
        if(e.type==='yanxu:workspace-change' || !e.key || e.key==='yanxu.research.session.v2' || e.key.startsWith('yanxu.research.workspace.v1.'))listener();
      }
      window.addEventListener('storage',changed);
      window.addEventListener('yanxu:workspace-change',changed);
      return ()=>{window.removeEventListener('storage',changed);window.removeEventListener('yanxu:workspace-change',changed);};
    }
  };
}
