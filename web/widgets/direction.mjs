const modes={proceed:'可推进',prepare:'仅准备',discuss:'讨论中',paused:'已暂停'};
const labels={supported:'已有依据',partial:'部分有据',gap:'仍缺证据'};
function element(tag,text){const node=document.createElement(tag);node.textContent=text;return node;}

export const directionWidgets={
 id:'direction',
 select({project,panelReview,openEvidence}){
  const cp=project.cp,current=cp.researchDirection;
  if(!panelReview||!current)return [];
  const latestByRevision=new Map();
  for(const d of [...(cp.directionHistory||[]),current])latestByRevision.set(d.revision||1,d);
  const reviews=new Map();
  for(const r of cp.requirementReviews||[]){
   if(r.projectId===project.id)reviews.set(r.revision+'/'+r.item,r);
  }
  return [...latestByRevision].reverse().map(([revision,d])=>{
   const active=d===current;
   const requirements=(d.requirements||[]).map(c=>({text:c.text,coverage:c.coverage,review:reviews.get(revision+'/'+c.item)}));
   const checked=requirements.filter(c=>c.review?.status==='supported').length;
   return {
    id:'revision-'+revision,title:d.direction,detail:requirements.length?'验收依据已齐 '+checked+' / '+requirements.length+' 项':d.limits,
    panel:{stage:'project',kind:'plan',state:active?'active':'done',label:(active?'当前方向':'历史方向')+' · 第 '+revision+' 版',
     version:JSON.stringify([d,requirements])},
    renderBody(body){
     body.append(element('p',[modes[d.mode],d.limits].filter(Boolean).join(' · ')));
     const list=document.createElement('ol');
     for(const {text,coverage,review} of requirements){
      const row=document.createElement('li');row.append(element('strong',text),element('p',labels[review?.status]||'待复核'));
      if(coverage){
       const values=review?.coverage?.matched||[],missing=review?.coverage?.missing||coverage.values;
       row.append(element('p','实测 '+coverage.field+'：'+(values.length?values.join('、'):'尚无原行')+
        (missing.length?'。尚缺 '+missing.join('、'):'。已覆盖约定取值。')));
      }
      if(review?.finding)row.append(element('p',review.finding));
      if(review?.gap)row.append(element('p','证据缺口：'+review.gap));
      for(const [i,ref] of (review?.refs||[]).entries()){
       const link=element('button','查看依据 '+(i+1));link.type='button';link.className='citation';link.title=ref;
       link.onclick=()=>openEvidence(ref,link);row.append(link);
      }
      list.append(row);
     }
     if(list.childElementCount)body.append(list);
    }
   };
  });
 }
};
