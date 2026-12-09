export function sampleKnowledge(note){
 const refs=[note.evidence[0].key];
 return {article:{title:note.title,body:'测试用导读：'+note.claim+' [['+refs[0]+']]。覆盖范围：'+note.coverage},
  units:[{question:note.title+' 报告了什么？',authorClaim:note.claim,conditions:note.coverage,interpretation:'按测试提供的材料核查。',limit:note.limit,refs}]};
}

// A real text layer exercises the PDF reader without relying on a public archive or optional PDF writer.
export function calibrationPdf(pages=['Observed calibration: 31 ms.']){
 const objects=[
  '<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Count '+pages.length+' /Kids ['+pages.map((_,i)=>(4+i*2)+' 0 R').join(' ')+'] >>',
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
 ];
 for(const value of pages){
  const content='BT /F1 12 Tf 10 30 Td ('+value+') Tj ET';
  objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 100] /Resources << /Font << /F1 3 0 R >> >> /Contents '+(objects.length+2)+' 0 R >>',
   '<< /Length '+content.length+' >>\nstream\n'+content+'\nendstream');
 }
 let pdf='%PDF-1.4\n';
 const offsets=objects.map((body,i)=>{
  const offset=pdf.length;
  pdf+=(i+1)+' 0 obj\n'+body+'\nendobj\n';
  return String(offset).padStart(10,'0')+' 00000 n \n';
 });
 return pdf+'xref\n0 '+(objects.length+1)+'\n0000000000 65535 f \n'+offsets.join('')+'trailer\n<< /Size '+(objects.length+1)+' /Root 1 0 R >>\nstartxref\n'+pdf.length+'\n%%EOF\n';
}

export function concurrentPaperSource(){
 const previous=globalThis.fetch;
 const bothSearching=Promise.withResolvers();
 const queries=new Set();
 let timeout;
 let downloads=0;
 globalThis.fetch=async(input,options)=>{
  const url=new URL(input instanceof Request?input.url:input);
  if(url.hostname==='api.openalex.org'){
   const query=url.searchParams.get('search');
   queries.add(query);
   timeout??=setTimeout(bothSearching.resolve,8000);
   if(queries.size===2)bothSearching.resolve();
   await bothSearching.promise;
   if(queries.size!==2)return new Response(null,{status:504});
   const id=query.endsWith('experiment')?'W112':'W113';
   return Response.json({results:[{id:'https://openalex.org/W111',title:'Independent calibration study',locations:[{pdf_url:'https://openreview.net/pdf?id=calibration'}]},
    {id:'https://openalex.org/'+id,title:query,locations:[]}]});
  }
  if(url.href==='https://openreview.net/pdf?id=calibration'){
   downloads++;
   return new Response(calibrationPdf(),{headers:{'Content-Type':'application/pdf'}});
  }
  return url.hostname==='127.0.0.1'?previous(input,options):new Response(null,{status:404});
 };
 return {get downloads(){return downloads;},restore(){globalThis.fetch=previous;clearTimeout(timeout);bothSearching.resolve();}};
}
