import {materialFormats} from './material-formats.mjs';

export function artifactMaterialId(receiptRef, index, digest) {
  return receiptRef + '/file-' + (index + 1) + '-' + digest;
}

export function jobMaterials(job, formats=materialFormats) {
  if (job.status !== 'succeeded' || !job.receiptRef || !Array.isArray(job.receipt?.artifacts)) return [];
  const materials = [];
  for (const [index, file] of job.receipt.artifacts.entries()) {
    if (!file || typeof file.name !== 'string' || !file.name || !Number.isSafeInteger(file.bytes) ||
        file.bytes < 0 || !/^[a-f0-9]{64}$/.test(file.sha256)) continue;
    const {id:formatId,kind,mediaType}=formats.resolve(file.name);
    const query = new URLSearchParams({id:job.projectId, job:job.id, attempt:String(job.attempt), name:file.name});
    materials.push({
      id:artifactMaterialId(job.receiptRef, index, file.sha256),
      projectId:job.projectId, sourceRef:job.receiptRef, name:file.name, bytes:file.bytes, sha256:file.sha256,
      formatId,kind,mediaType,
      downloadUrl:'/api/jobs/artifact?' + query
    });
  }
  return materials;
}
