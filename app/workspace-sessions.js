(() => {
  "use strict";

  const first = "main";
  const firstLog = "yanxu.research.session.v2";
  const prefix = "yanxu.research.workspace.v1.";
  const headKey = prefix + "project.current";
  const backupPrefix = prefix + "project.backup.";
  const legacy = "legacy";
  const projectId = /^p-[a-f0-9]{24}$/;
  const threadId = /^t-[a-z0-9]{10}-[a-f0-9]{16}$/;
  const generatedTitles = new Map();
  const lastReadByThread = new Map();
  let current = first;
  let generation = legacy;

  function namespace(id) {
    const root = id === legacy ? prefix : prefix + "project." + id + ".";
    const logs = root + "actions.";
    return {logs, title:root+"name.", tab:root+"active", log:thread =>
      thread === first && id === legacy ? firstLog : logs + thread};
  }
  let space = namespace(generation);
  function liveGeneration() {
    const id = localStorage.getItem(headKey);
    if (id === null) return legacy;
    if (!projectId.test(id)) throw Error("当前项目标识无效");
    return id;
  }
  function ensureCurrentProject() {
    if (generation !== liveGeneration()) throw Error("项目已在另一标签页切换，请刷新后继续");
  }
  const logKey = id => space.log(id);
  const emptyTitle = id => id === first ? "科研负责人对话" : "新研究会话";
  function exists(id) {
    return id === first || (threadId.test(id) && localStorage.getItem(logKey(id)) !== null);
  }

  try {
    generation = liveGeneration();
    space = namespace(generation);
    const previous = sessionStorage.getItem(space.tab);
    if (previous && exists(previous)) current = previous;
  } catch {
    // Storage can be unavailable in restricted browsers.
  }

  function compact(text) {
    return Array.from(text.trim().replace(/\s+/g, " ")).slice(0, 44).join("");
  }

  function inferTitle(id, actions) {
    const run = actions.findLast(action => action?.type === "run")?.checkpoint;
    if (run) return run.outputs?.plan?.question ? compact(run.outputs.plan.question) : "十篇论文的阅读与入库";
    for (const action of actions) {
      if (action?.type === "ask" && typeof action.q === "string" && action.q.trim()) {
        return compact(action.q);
      }
      if (action?.type === "choose" && typeof ROUTES !== "undefined") {
        const direction = ROUTES.find(entry => entry.id === action.id);
        if (direction) return compact(direction.title);
      }
    }
    if(actions.some(action=>action?.origin==="K1"))return "从首轮汇报追问去雾收益";
    return actions.some(action => action?.type === "read") ? "十篇论文的方向讨论" : emptyTitle(id);
  }

  function decode(raw) {
    const actions = raw === null ? [] : JSON.parse(raw);
    if (!Array.isArray(actions)) throw Error("研究会话的记录格式不正确");
    return actions;
  }

  function describe(id) {
    let title;
    try {
      title = localStorage.getItem(space.title + id);
      if (!title && !generatedTitles.has(id)) {
        generatedTitles.set(id, inferTitle(id, decode(localStorage.getItem(logKey(id)))));
      }
    } catch {
      // A damaged or unavailable record should not hide the other conversations.
    }
    return {id, title: title || generatedTitles.get(id) || emptyTitle(id)};
  }

  function list() {
    const ids = [];
    try {
      for (let n = 0; n < localStorage.length; n++) {
        const key = localStorage.key(n);
        if (!key?.startsWith(space.logs)) continue;
        const id = key.slice(space.logs.length);
        if (threadId.test(id)) ids.push(id);
      }
    } catch {
      if (current !== first) ids.push(current);
    }
    return ids.sort().reverse().concat(first).map(describe);
  }

  function select(id) {
    ensureCurrentProject();
    if (!exists(id)) throw Error("找不到这条研究会话");
    current = id;
    try {
      sessionStorage.setItem(space.tab, id);
    } catch {
      // The in-memory selection still identifies the destination of every save.
    }
    return describe(id);
  }

  function create() {
    ensureCurrentProject();
    const bytes = crypto.getRandomValues(new Uint8Array(8));
    const suffix = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
    const id = "t-" + Date.now().toString(36).padStart(10, "0") + "-" + suffix;
    localStorage.setItem(logKey(id), "[]");
    return select(id);
  }

  function read() {
    let raw;
    try {
      raw = localStorage.getItem(logKey(current));
    } catch {
      return [];
    }
    const actions = decode(raw);
    lastReadByThread.set(current, raw);
    generatedTitles.set(current, inferTitle(current, actions));
    return actions;
  }

  function save(actions) {
    ensureCurrentProject();
    if (!Array.isArray(actions)) throw Error("需要完整的会话记录");
    const key = logKey(current);
    const stored = localStorage.getItem(key);
    const next = JSON.stringify(actions);
    const lastRead = lastReadByThread.get(current);
    if (stored !== next) {
      if (lastRead === undefined) decode(stored);
      else if (stored !== lastRead) throw Error("这条会话已在另一个页面更新，请先导出当前草稿");
      localStorage.setItem(key, next);
    }
    lastReadByThread.set(current, next);
    generatedTitles.set(current, inferTitle(current, actions));
    if(stored!==next)window.dispatchEvent(new Event("yanxu:workspace-change"));
    return describe(current);
  }

  function rename(name) {
    ensureCurrentProject();
    const title = typeof name === "string" && compact(name);
    if (!title) throw Error("请输入会话名称");
    localStorage.setItem(space.title + current, title);
    return describe(current);
  }

  window.addEventListener("storage", event => {
    if (event.key === logKey(first)) generatedTitles.delete(first);
    else if (event.key?.startsWith(space.logs)) generatedTitles.delete(event.key.slice(space.logs.length));
    else if (event.key === null) generatedTitles.clear();
  });
  function storedActions(id) {
    if (!exists(id)) return [];
    return decode(localStorage.getItem(logKey(id)));
  }
  function hasPaperNodes(action) {
    if (action?.type !== "run") return false;
    const db = action.checkpoint?.database;
    const catalog = db?.orders?.find(order => order.id === "K1" && order.to === "knowledge" && order.status === "accepted");
    const registered = catalog?.report?.indexed;
    return Array.isArray(registered) && db.knowledge?.some(node =>
      registered.includes(node.id) && node.kind !== "项目观测");
  }
  function hasLibrary() {
    return list().some(({id}) => {
      try {
        return storedActions(id).some(a => a?.type === "read" || hasPaperNodes(a));
      } catch { return false; }
    });
  }
  function libraryRun() {
    let latest = null, latestTime = -Infinity;
    for (const {id} of list()) {
      let run;
      try { run = storedActions(id).findLast(hasPaperNodes)?.checkpoint; } catch { continue; }
      if (!run) continue;
      const time = Date.parse(run.audit?.at(-1)?.at) || 0;
      if (time > latestTime) { latest = run; latestTime = time; }
    }
    return latest;
  }

  // A separate same-origin consumer observes the active project without changing the
  // workbench's selected conversation, even after a reset in a different tab.
  function runRecords({withDiscussions=false}={}) {
    const origin=namespace(liveGeneration());
    const result=[];
    const keys=Object.keys(localStorage).filter(k=>k===origin.log(first) || k.startsWith(origin.logs));
    for (const key of keys) {
      const id=key===origin.log(first)?first:key.slice(origin.logs.length);
      if(id!==first && !threadId.test(id))continue;
      const history=decode(localStorage.getItem(key));
      const actions=history.filter(a=>a?.type==="run" && a.checkpoint?.format==="research-flow/1");
      if(actions.length)result.push({id,actions:withDiscussions?history.filter(a=>actions.includes(a) || a?.type==="ask" && a.via==="model"):actions});
    }
    return result;
  }

  function newGeneration() {
    const bytes = crypto.getRandomValues(new Uint8Array(12));
    return "p-" + Array.from(bytes, x => x.toString(16).padStart(2, "0")).join("");
  }
  function backups() {
    const result = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(backupPrefix)) {
        const snapshot = JSON.parse(localStorage.getItem(key));
        if (snapshot.id !== generation) result.push(snapshot);
      }
    }
    return result.sort((a,b) => b.archivedAt - a.archivedAt);
  }

  function copyGeneration(sourceId, targetId, written) {
    const from = namespace(sourceId), to = namespace(targetId);
    const keys = Object.keys(localStorage);
    for (const oldKey of keys) {
      let newKey;
      if (oldKey === from.log(first)) newKey = to.log(first);
      else if (oldKey.startsWith(from.logs) && threadId.test(oldKey.slice(from.logs.length))) {
        newKey = to.log(oldKey.slice(from.logs.length));
      } else if (oldKey.startsWith(from.title)) {
        const id = oldKey.slice(from.title.length);
        if (id === first || threadId.test(id)) newKey = to.title + id;
      }
      if (newKey) {
        localStorage.setItem(newKey, localStorage.getItem(oldKey));
        written.push(newKey);
      }
    }
  }

  // Keep the old namespace as the backup. An old browser tab running the
  // pre-reset application can still write legacy keys, so snapshot those once.
  // A restored backup is forked, leaving the saved version available to restore again.
  function switchProject(snapshot) {
    ensureCurrentProject();
    const archivedId = generation === legacy ? newGeneration() : generation;
    const target = newGeneration();
    const activeId = snapshot?.activeId || first;
    const archive = {id:archivedId, archivedAt:Date.now(), threadCount:list().length,
      activeId:current, title:describe(current).title};
    const written = [];
    try {
      if (generation === legacy) copyGeneration(legacy, archivedId, written);
      if (snapshot) copyGeneration(snapshot.id, target, written);
      localStorage.setItem(backupPrefix + archivedId, JSON.stringify(archive));
      written.push(backupPrefix + archivedId);
      // Commit only after every item is safely in place.
      localStorage.setItem(headKey, target);
    } catch (err) {
      for (const key of written) localStorage.removeItem(key);
      throw err;
    }
    generation = target;
    space = namespace(generation);
    generatedTitles.clear();
    lastReadByThread.clear();
    current = activeId;
    try { sessionStorage.setItem(space.tab, activeId); } catch {}
    window.dispatchEvent(new Event("yanxu:workspace-change"));
    return archive;
  }
  function restoreProject(id) {
    if (!projectId.test(id)) throw Error("项目备份标识无效");
    const raw = localStorage.getItem(backupPrefix + id);
    if (!raw) throw Error("找不到这份项目备份");
    const snapshot = JSON.parse(raw);
    if (snapshot.id !== id) throw Error("项目备份标识不一致");
    return switchProject(snapshot);
  }
  window.ResearchSessions = Object.freeze({active: () => describe(current), list, create, select, read,
    storedActions, save, rename, hasLibrary, libraryRun, runRecords, resetProject:() => switchProject(null), backups, restoreProject});
})();
