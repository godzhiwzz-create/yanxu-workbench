const ROUTES = typeof DIRECTIONS === "undefined" ? [] : [
 {id:"ranking", title:"框没画准，还是好框排得太低？", intro:"把同一个目标的框和分数拆开换一次，看看它究竟在哪一步从报告里消失。",refs:["TIDE","ACDC","COCO"], expected:"只换位置就找回对象，支持定位解释；再换分数又丢失，支持排序抵消。", other:"两次替换都无变化，就保留样本不足或其他误差的解释。"},
 ...DIRECTIONS.map(d=>({id:d.id,title:d.title+"？",intro:d.id==="subgroup"?"把轻雾和浓雾分开看，检查平均值是否掩盖某一组的损失。":"锁定同一检测器，对比原图和处理图中实际找回的对象。",refs:d.id==="subgroup"?["FOGGY","REFOG","ACDC"]:["DCP","AOD","IA","RESIDE"],expected:d.id==="subgroup"?"总体找回数增加、浓雾组却下降，支持收益不均；两组同向则削弱这个解释。":"增强后的输出在相同误报预算下找回更多对象，才支持本批样例的任务收益。",other:d.id==="subgroup"?"样例小、分组组成不同，无法据此推断所有浓雾场景。":"若总数持平或下降，进一步定位损失对象；视觉质量本轮未测。"}))
];
// Each labeled object has one candidate. Two extra background candidates
// and low-overlap predictions count toward the same false-positive budget.
const FIXTURES = [
 [["轻雾",.71,.75,.84,.81],["轻雾",.53,.68,.78,.77],["轻雾",.43,.66,.72,.76],["浓雾",.55,.64,.69,.42],["浓雾",.41,.63,.68,.45],["浓雾",.62,.66,.78,.73]],
 [["轻雾",.65,.67,.78,.74],["轻雾",.42,.64,.66,.71],["轻雾",.7,.71,.72,.76],["浓雾",.63,.69,.43,.73],["浓雾",.45,.64,.65,.77],["浓雾",.66,.65,.76,.75]]
];
const IOU_MIN = 0.5;
const FALSE_POSITIVE_BUDGET = 1;
const BACKGROUND = Object.freeze([
 Object.freeze({id:"背景甲",score:.80,correct:false}),
 Object.freeze({id:"背景乙",score:.50,correct:false})
]);
function readRows(round){
 const fixture=FIXTURES[round-1];
 if(!Array.isArray(fixture)) throw new Error("合成输入缺少批次。");
 return Array.from(fixture,(fields,i)=>{
  if(!Array.isArray(fields)||fields.length!==5) throw new Error("第 "+(i+1)+" 行字段数不符。");
  const [fog,bBox,eBox,bScore,eScore]=fields;
  return {id:(round===1?"A":"B")+(i+1),fog,bBox,eBox,bScore,eScore};
 });
}
function evaluateArm(rows,box,score){
 const predictions=rows.map(r=>({id:r.id,score:r[score],correct:r[box]>=IOU_MIN})).concat(BACKGROUND).sort((a,b)=>b.score-a.score || a.id.localeCompare(b.id));
 let falseCount=0;
 const hits=[];
 for(const p of predictions){
  if(p.correct)hits.push(p.id);
  else if(++falseCount>FALSE_POSITIVE_BUDGET)return {hits,cutoff:p};
 }
 return {hits,cutoff:null};
}
function observe(round){
 const rows=readRows(round);
 const base=evaluateArm(rows,"bBox","bScore").hits,box=evaluateArm(rows,"eBox","bScore").hits,both=evaluateArm(rows,"eBox","eScore").hits;
 const delta=fog=>rows.filter(r=>r.fog===fog).reduce((sum,r)=>sum+Number(both.includes(r.id))-Number(base.includes(r.id)),0);
 return {rows,base,box,both,light:delta("轻雾"),dense:delta("浓雾")};
}
function diagnoseOrder(round){
 const rows=readRows(round);
 return {base:evaluateArm(rows,"bBox","bScore"),scores:evaluateArm(rows,"bBox","eScore"),
  boxes:evaluateArm(rows,"eBox","bScore"),both:evaluateArm(rows,"eBox","eScore")};
}
// The static UI loads a classic script; the workflow imports the same implementation.
globalThis.ResearchPairedExperiment = Object.freeze({observe, readRows, diagnoseOrder, iouMin:IOU_MIN, falsePositiveBudget:FALSE_POSITIVE_BUDGET, background:BACKGROUND});
const signed=n=>n>0?"+"+n:String(n);
function report(round,route){
 const o=observe(round), n=o.both.length-o.base.length, b=o.box.length-o.base.length, s=o.both.length-o.box.length;
 const lost=o.box.filter(id=>!o.both.includes(id)), gained=o.both.filter(id=>!o.box.includes(id));
 const axes={
 ranking:[["只换框",signed(b)+" 个", "原分数不变，找回 "+o.base.length+" → "+o.box.length+" 个。"],["再换分数",signed(s)+" 个", "掉出 "+(lost.join("、")||"无")+"；新进入 "+(gained.join("、")||"无")+"。"],["适用范围","本批配对","同一误报预算；结论受场景和样本数限制。"]],
 subgroup:[["总体变化",signed(n)+" 个","原图与增强后使用同一批对象。"],["轻雾 / 浓雾",signed(o.light)+" / "+signed(o.dense),"逐个核对对应对象，可见分组间的收益差异。"],["判断边界","各 3 个对象","暂不足以估计总体分布。"]],
 restoration:[["下游检出",signed(n)+" 个","增强前后找回 "+o.base.length+" → "+o.both.length+" 个。"],["变化来源","位置 "+signed(b)+"；排序 "+signed(s),"分步换入增强后输出。"],["尚缺证据","画质未测","本轮只回答相同误报预算下的检出问题。"]]};
 return axes[route];
}
function conclusion(round,id){
 const o=observe(round), b=o.box.length-o.base.length,s=o.both.length-o.box.length;
 if(id==="ranking")return "只换框的变化是 "+signed(b)+" 个，再换分数是 "+signed(s)+" 个。"+(s<0?"值得追查位置合格、却被分数挤出报告的对象。":"本批没有重现分数抵消定位收益的现象。");
 if(id==="subgroup")return "轻雾组变化 "+signed(o.light)+" 个，浓雾组 "+signed(o.dense)+" 个。把两组混在一起会漏掉这项差异。";
 return "相同误报预算下，增强后找回 "+o.both.length+" 个，基线为 "+o.base.length+" 个。还需要独立场景来判断收益能否复现。";
}
