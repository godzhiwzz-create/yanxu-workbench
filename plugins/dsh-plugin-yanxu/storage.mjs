import {DatabaseSync} from 'node:sqlite';
import {join, resolve} from 'node:path';
import {homedir} from 'node:os';
import {mkdirSync} from 'node:fs';

// Only host-side state determines routing. No user-selected file can redirect a message.
export class Registry {
  constructor(home = process.env.DSH_HOME || join(homedir(),'.dsh')) {
    const base = resolve(home,'yanxu');
    mkdirSync(base,{recursive:true,mode:0o700});
    this.db = new DatabaseSync(join(base,'sessions.sqlite'));
    this.db.exec(`PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS teams(workspace TEXT PRIMARY KEY, record TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS deliveries(workspace TEXT, key TEXT, record TEXT NOT NULL,
        PRIMARY KEY(workspace,key));
      CREATE INDEX IF NOT EXISTS pending_orders ON deliveries(workspace,key)
        WHERE json_extract(record,'$.reported') IS NOT 1;`);
  }
  team(id) {
    const row = this.db.prepare('SELECT record FROM teams WHERE workspace=?').get(id);
    return row && JSON.parse(row.record);
  }
  orders(id) {
    return this.db.prepare('SELECT record FROM deliveries WHERE workspace=? ORDER BY rowid DESC').all(id).map(r=>JSON.parse(r.record));
  }
  pending() {
    return this.db.prepare("SELECT workspace,key FROM deliveries WHERE json_extract(record,'$.reported') IS NOT 1").all();
  }
  order(id,key) {
    const row = this.db.prepare('SELECT record FROM deliveries WHERE workspace=? AND key=?').get(id,key);
    return row && JSON.parse(row.record);
  }
  // Mutations are synchronous and short. Never hold a transaction over a host call.
  edit(id, key, change) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const value = change(key ? this.order(id,key) : this.team(id));
      if (key) this.db.prepare('INSERT OR REPLACE INTO deliveries VALUES(?,?,?)').run(id,key,JSON.stringify(value));
      else this.db.prepare('INSERT OR REPLACE INTO teams VALUES(?,?)').run(id,JSON.stringify(value));
      this.db.exec('COMMIT');
      return value;
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  close() { this.db.close(); }
}
