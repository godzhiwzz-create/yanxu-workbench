// A bounded visual projection. Invalid or unexpectedly wide tables remain available as original text.
export function tablePreview(raw,delimiter){
 const rows=[],n=raw.length,columns=32,limit=51;
 let row=[],cell='',quoted=false,closed=false;
 function field(){
  row.push(cell);cell='';closed=false;
  return row.length<=columns;
 }
 function record(){
  if(!field()||rows.length&&row.length!==rows[0].length)return false;
  rows.push(row);row=[];return true;
 }
 for(let i=raw.charCodeAt(0)===0xfeff?1:0;i<n;i++){
  const c=raw[i];
  if(quoted){
   if(c!=='"'){cell+=c;continue;}
   if(raw[i+1]==='"'){cell+='"';i++;continue;}
   quoted=false;closed=true;continue;
  }
  if(c===delimiter){if(!field())return null;continue;}
  if(c==='\r'||c==='\n'){
   if(!record())return null;
   if(c==='\r'&&raw[i+1]==='\n')i++;
   if(rows.length===limit&&i+1<n)return {rows,more:true};
   continue;
  }
  if(closed)return null;
  if(c==='"'){if(cell)return null;quoted=true;}else cell+=c;
 }
 if(quoted)return null;
 if((cell||closed||row.length)&&!record())return null;
 return rows.length>=2?{rows,more:false}:null;
}
