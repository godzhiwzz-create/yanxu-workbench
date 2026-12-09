import {applySidebarChange,SidebarError} from '../workflow/sidebar-directory.mjs';
import {WorkbenchError} from './workbench-errors.mjs';

// Navigation is installation data and never changes a research checkpoint's serial.
export const sidebarSchema = `
 CREATE TABLE sidebar_groups(id TEXT PRIMARY KEY, name TEXT NOT NULL, pinned INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE sidebar_sessions(session_id TEXT PRIMARY KEY REFERENCES projects(id), group_id TEXT REFERENCES sidebar_groups(id) ON DELETE SET NULL, pinned INTEGER NOT NULL DEFAULT 0);
`;

export function openSidebarStore(db){
 function read(){
  const groups=db.prepare('SELECT id,name,pinned,archived FROM sidebar_groups ORDER BY rowid').all()
   .map(({id,name,pinned,archived})=>({id,name,pinned:!!pinned,...(archived?{archived:true}:{})}));
  const sessions=Object.fromEntries(db.prepare('SELECT * FROM sidebar_sessions').all()
   .map(({session_id,group_id,pinned,name,archived})=>[session_id,{groupId:group_id,pinned:!!pinned,...(name?{name}:{}),...(archived?{archived:true}:{})}]));
  return {groups,sessions};
 }
 function write(change){
  const before=read(),{op,id}=change;
  const exists=op==='updateSession'&&typeof id==='string'&&!!db.prepare('SELECT 1 FROM projects WHERE id=?').get(id);
  let after;
  try{after=applySidebarChange(before,change,exists);}
  catch(error){if(error instanceof SidebarError)throw new WorkbenchError(error.code,error.message);throw error;}
  if(before===after)return before;
  if(op==='updateSession'){
   const entry=Object.hasOwn(after.sessions,id)&&after.sessions[id];
   if(entry)db.prepare('INSERT OR REPLACE INTO sidebar_sessions(session_id,group_id,pinned,archived,name) VALUES (?,?,?,?,?)').run(id,entry.groupId,Number(entry.pinned),Number(!!entry.archived),entry.name??null);
   else db.prepare('DELETE FROM sidebar_sessions WHERE session_id=?').run(id);
  }else if(op==='deleteGroup'){
   db.prepare('DELETE FROM sidebar_sessions WHERE group_id=? AND pinned=0 AND archived=0 AND name IS NULL').run(id);
   db.prepare('UPDATE sidebar_sessions SET group_id=NULL WHERE group_id=?').run(id);
   db.prepare('DELETE FROM sidebar_groups WHERE id=?').run(id);
  }else{
   const group=after.groups.find(g=>g.id===id);
   db.prepare('INSERT INTO sidebar_groups(id,name,pinned,archived) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,pinned=excluded.pinned,archived=excluded.archived')
    .run(id,group.name,Number(group.pinned),Number(!!group.archived));
  }
  return after;
 }
 function update(change){
  db.exec('BEGIN IMMEDIATE');
  try{const result=write(change);db.exec('COMMIT');return result;}
  catch(error){db.exec('ROLLBACK');throw error;}
 }
 return {read,update,attachNew:(id,groupId)=>write({op:'updateSession',id,groupId})};
}
