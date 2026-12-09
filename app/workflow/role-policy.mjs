// Use the same Markdown files for Qoder workspaces and headless role calls.
const roles = new Set(['director','knowledge','experiment','resources','maintenance']);

async function loadMarkdown(url) {
  let content;
  if (url.protocol === 'file:' && typeof process !== 'undefined' && process.versions?.node) {
    const {readFile} = await import('node:fs/promises');
    content = await readFile(url, 'utf8');
  } else {
    const response = await fetch(url, {cache:'no-store', redirect:'error'});
    if (!response.ok) throw Error('无法读取岗位规约：' + url.pathname.split('/').slice(-2).join('/'));
    content = await response.text();
  }
  if (!content.startsWith('# ')) throw Error('岗位规约格式无效');
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content));
  const sha256 = Array.from(new Uint8Array(hash), b=>b.toString(16).padStart(2,'0')).join('');
  return {content,sha256};
}

export async function loadRolePolicy(role,reading=false) {
  if (!roles.has(role)) throw Error('未知岗位');
  const [common, local] = await Promise.all([
    loadMarkdown(new URL('./roles/AGENTS.md',import.meta.url)),
    loadMarkdown(new URL('./roles/'+role+'/AGENTS.md',import.meta.url))
  ]);
  const guide=role==='knowledge'||(role==='director'&&reading)?await loadMarkdown(new URL('./roles/knowledge/paper-reading-workflow.md',import.meta.url)):null;
  return {
    instructions: common.content+'\n\n'+local.content+(guide?'\n\n'+guide.content:''),
    receipt:{role,commonSha256:common.sha256,roleSha256:local.sha256,...(guide?{readingGuideSha256:guide.sha256}:{})}
  };
}
