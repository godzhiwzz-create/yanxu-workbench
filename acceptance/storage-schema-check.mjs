import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {openProjectStore} from '../app/opencode/project-store.mjs';
import {searchLibrary} from '../app/storage/shared-knowledge.mjs';
import {migrateSchema} from '../app/storage/schema.mjs';

const home = await mkdtemp(join(tmpdir(), 'yanxu-schema-'));
process.env.YANXU_LIBRARY_DIR = home;
try {
  const projectsPath = join(home, 'projects.sqlite');
  const legacy = new DatabaseSync(projectsPath);
  legacy.exec('CREATE TABLE projects(id TEXT PRIMARY KEY,serial INTEGER NOT NULL,body TEXT NOT NULL)');
  const project = {id:'old-project', goal:'保留旧课题', serial:3, papers:[], cp:{}};
  legacy.prepare('INSERT INTO projects VALUES(?,?,?)').run(project.id, project.serial, JSON.stringify(project));
  legacy.close();
  const store = openProjectStore(home);
  try {
    assert.deepEqual(store.get(project.id), project);
    assert.deepEqual(store.sidebar.read(),{groups:[],sessions:{}});
    store.sidebar.update({op:'createGroup',id:'legacy-folder',name:'旧课题'});
    store.sidebar.update({op:'updateSession',id:project.id,groupId:'legacy-folder',pinned:true});
    project.cp.discussionLog=[{id:'Q1',answer:'旧回答',question:'研究问题'}];
    store.save(project);
    // Simulate a run holding this project revision while the user rates a previous reply.
    store.setFeedback(project.id,'Q1','up');
    const planner=store.get(project.id);
    store.environments.refresh(planner);
    const ref='X:environment/'+project.id+'/ENV1/1';
    const evidence={ref,data:{reason:'等待环境条件'}};
    planner.environmentOrders.push({id:'ENV1',status:'blocked',mandateRefs:['root-1']});
    store.environments.save(planner,evidence);
    project.cp.discussionLog.push({id:'Q2',answer:'新回答',question:'后续问题'});
    store.save(project);
    const combined=store.get(project.id);
    assert.deepEqual(combined.environmentOrders,planner.environmentOrders);
    assert.deepEqual(combined.cp.archivedEvidence[ref],evidence);
    assert.equal(combined.cp.discussionLog.at(-1).id,'Q2');
  } finally { store.close(); }
  const reopened=openProjectStore(home);
  try {
    assert.deepEqual(reopened.sidebar.read().sessions[project.id],{groupId:'legacy-folder',pinned:true});
    assert.deepEqual(reopened.getFeedback(project.id),{ratings:{Q1:'up'}});
    project.cp.discussionLog[0].answer='替换后的回答';
    reopened.save(project);
    assert.deepEqual(reopened.getFeedback(project.id),{ratings:{}});
  } finally { reopened.close(); }
  const projects = new DatabaseSync(projectsPath);
  assert.equal(projects.prepare('PRAGMA user_version').get().user_version, 6);
  projects.exec('PRAGMA user_version=10');
  projects.close();
  assert.throws(() => openProjectStore(home), /更新的研序/);

  const path = join(home, 'library.sqlite');
  const legacyLibrary = new DatabaseSync(path);
  legacyLibrary.exec('CREATE TABLE editions(ref TEXT PRIMARY KEY,paper_id TEXT,title TEXT,source TEXT,tags TEXT,material_hash TEXT,origin TEXT,paper TEXT,node TEXT)');
  legacyLibrary.prepare('INSERT INTO editions VALUES(?,?,?,?,?,?,?,?,?)')
    .run('original-edition', 'p1', '旧论文', '', '[]', 'hash', '{}', '{}', '{}');
  legacyLibrary.close();
  assert.equal(searchLibrary('旧论文')[0].ref, 'original-edition');
  const library = new DatabaseSync(path);
  assert.equal(library.prepare('PRAGMA user_version').get().user_version, 1);
  library.exec('PRAGMA user_version=10');
  library.close();
  assert.throws(() => searchLibrary(''), /更新的研序/);

  const memory = new DatabaseSync(':memory:');
  try {
    assert.throws(() => migrateSchema(memory, '测试库', ['CREATE TABLE example(id TEXT)', 'INVALID']));
    assert.equal(memory.prepare('PRAGMA user_version').get().user_version, 0);
    assert.equal(memory.prepare("SELECT name FROM sqlite_master WHERE name='example'").get(), undefined);
  } finally { memory.close(); }
  console.log('通过 · 两库接续旧数据、拒绝更高结构版本、失败迁移回滚。');
} finally { await rm(home, {recursive:true, force:true}); }
