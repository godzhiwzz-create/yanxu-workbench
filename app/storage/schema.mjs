// Version zero includes installations that predate explicit schema migrations.
export function migrateSchema(db, label, migrations) {
  db.exec('PRAGMA busy_timeout=5000');
  const version = () => db.prepare('PRAGMA user_version').get().user_version;
  function pending(current) {
    if (current > migrations.length) {
      throw Error(label + '由更新的研序创建，请使用相应版本打开。');
    }
    return current < migrations.length;
  }
  if (!pending(version())) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    // A second process may have upgraded this database while we waited.
    const current = version();
    if (pending(current)) {
      for (const sql of migrations.slice(current)) db.exec(sql);
      db.exec('PRAGMA user_version=' + migrations.length);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
