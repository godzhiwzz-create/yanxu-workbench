export const paperScopeNames = ['method', 'evaluation'];

function required(value, field) {
  if (typeof value !== 'string' || !value.trim()) throw Error('论文补读材料缺少 ' + field);
  return value;
}

// The supplied record is a reading of selected passages. Each scope carries its own edition and locator.
export function paperScopes(id, reading) {
  if (reading?.id !== id) throw Error('论文补读材料身份不符：' + id);
  const source = new URL(required(reading.sourceUrl, 'sourceUrl'));
  if (source.protocol !== 'https:' || source.username || source.password) throw Error('论文原件地址无效');
  const version = required(reading.versionLabel, 'versionLabel');
  const gap = required(reading.gap, 'gap');
  if (!reading.scopes || Object.keys(reading.scopes).some(name => !paperScopeNames.includes(name))) {
    throw Error('论文补读材料含未定义的范围：' + id);
  }
  return Object.fromEntries(paperScopeNames.map(name => {
    const scope = reading.scopes?.[name];
    const anchor = required(scope?.anchor, name + '.anchor');
    return [name, {
      body: required(scope?.body, name + '.body'), limit: required(scope?.limit, name + '.limit'),
      sourceKind: '论文原文定向阅读笔记', sourceRef: source.href,
      versionLabel: version, anchor, coverage: version + ' · ' + anchor, gap
    }];
  }));
}
