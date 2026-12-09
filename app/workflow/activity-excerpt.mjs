// Short fragments safe to include in public research activity.
export function activityExcerpt(value, token, limit) {
  if (typeof value !== 'string') return '';
  const sanitized = (token ? value.replaceAll(token, '〔已隐藏〕') : value)
    .replace(/https?:\/\/[^\s<>「」《》]+/gi, '〔链接〕')
    .replace(/\b(?:sk-[\w-]{8,}|gh[pousr]_[\w-]+|github_pat_[\w-]+)|(?:bearer\s+|(?:api[_ -]?key|token|password|密钥)\s*[:=：]\s*)[^\s,，。]+/gi,'〔已隐藏〕')
    .replace(/\b[^\s@<>]+@[a-z\d.-]+\.[a-z]{2,}\b/gi,'〔邮箱〕')
    .replace(/(?:[a-z]:[\\/]|\/(?:Users|home|private|var|tmp)\/)[^\s<>「」《》]+/gi, '〔本机路径〕')
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g,' ').trim();
  const chars = Array.from(sanitized);
  return chars.length > limit ? chars.slice(0, limit).join('') + '…' : sanitized;
}
