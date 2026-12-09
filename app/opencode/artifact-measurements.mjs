import { createHash } from 'node:crypto';
import {artifactRows} from './job-artifact-evidence.mjs';

function label(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return typeof value === 'string' && value.trim() && value.length <= 160 ? value : null;
}

function boxArea(box) {
  if (!Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite) || box[2] <= box[0] || box[3] <= box[1]) throw Error('原件须有正面积的有限 xyxy 坐标。');
  const area=(box[2] - box[0]) * (box[3] - box[1]);
  if(!Number.isFinite(area) || area<=0)throw Error('框面积超出可复算范围。');
  return area;
}

export async function artifactMeasurement(hostJobs, project, {operation, left, right, precision=3}) {
  const readRow=artifactRows(hostJobs,project);
  async function locate({ref,row:pointer}){
    const {source,doc,row}=await readRow({ref,row:pointer});
    const sample=label(row.sampleId??doc.sampleId), setting=label(row.settingId??doc.settingId), object=label(row.objectId??row.id);
    if (!sample || !setting || !object) throw Error('两条输入须能从原件读到 sampleId、settingId 和行级 objectId 或 id。');
    const input={source, evidenceRef:ref, row:pointer, sample, setting, object};
    if(operation==='xyxy_iou')return {...input,xyxy:row.xyxy,space:label(row.coordinateSpace??doc.coordinateSpace)};
    return {...input,value:row.value,variant:label(row.variant??doc.variant),unit:label(row.unit??doc.unit),metric:label(row.metric??doc.metric)};
  }
  const a=await locate(left), b=await locate(right);
  if (a.sample!==b.sample || a.setting!==b.setting) throw Error('两侧样本或 settingId 不一致。');
  let value;
  if(operation==='xyxy_iou'){
    if(!a.space || a.space!==b.space) throw Error('须从两侧原件确认相同的 coordinateSpace。');
    const sum=boxArea(a.xyxy)+boxArea(b.xyxy), [ax,ay,ar,ab]=a.xyxy, [bx,by,br,bb]=b.xyxy;
    const overlap=Math.max(0,Math.min(ar,br)-Math.max(ax,bx))*Math.max(0,Math.min(ab,bb)-Math.max(ay,by));
    const union=sum-overlap;
    if(!Number.isFinite(union) || union<=0)throw Error('框并集超出可复算范围。');
    value=overlap/union;
  }else if(operation==='numeric_difference'){
    if(a.object!==b.object || !a.metric || a.metric!==b.metric || !a.unit || a.unit!==b.unit || !a.variant || !b.variant || a.variant===b.variant ||
       !Number.isFinite(a.value) || !Number.isFinite(b.value)) throw Error('差值须为同一对象、指标和单位的两个不同 variant，并各有有限 value。');
    value=b.value-a.value;
  }else throw Error('未知证据运算。');
  if(!Number.isFinite(value)) throw Error('复算结果超出数值范围。');
  const data={operation,left:a,right:b,value,precision,display:value.toFixed(precision)};
  const id=createHash('sha256').update(JSON.stringify(data)).digest('hex');
  return {ref:'X:measurement/'+id,kind:'measurement',origin:{projectId:project.id},data};
}
