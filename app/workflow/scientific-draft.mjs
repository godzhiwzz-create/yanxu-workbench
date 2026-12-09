const labels={
 queued:'等待实验主管拟单',drafting:'实验主管正在写代码',reviewing:'科研负责人正在审阅代码',
 approved:'科研负责人已放行',rejected:'科研负责人未放行',blocked:'拟单遇到阻碍'
};

export function scientificDraftFacts({origin,data}){
 if(origin.workType!=='scientific_draft')return {};
 const facts={workType:origin.workType,stage:data.stage};
 if(['queued','running','returned'].includes(data.status))facts.stageLabel=labels[data.stage];
 for(const key of ['jobId','fingerprint','draftStartedAt','draftFinishedAt','reviewedAt','reason','reviewSessionId']){
  if(data[key])facts[key]=data[key];
 }
 return facts;
}
