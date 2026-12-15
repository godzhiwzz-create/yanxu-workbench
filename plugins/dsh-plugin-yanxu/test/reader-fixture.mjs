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
