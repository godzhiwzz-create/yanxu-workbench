const roles = new Set(["director", "knowledge", "experiment", "resources", "maintenance"]);
const statuses = ["issued", "taken", "delivered", "accepted"];

function copy(value) {
  return JSON.parse(JSON.stringify(value, (_, item) => {
    if (typeof item === "number" && !Number.isFinite(item)) throw new Error("数值必须有限");
    if (["undefined", "function", "symbol", "bigint"].includes(typeof item)) {
      throw new Error("工作流记录必须能以 JSON 保存");
    }
    return item;
  }));
}

function record(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("需要记录对象");
  return copy(value);
}

function text(value, field) {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${field} 必须为非空文本`);
  return value;
}

function checkRole(role) {
  if (!roles.has(role)) throw new Error(`未知岗位 ${role}`);
}

function same(left, right) {
  if (left === right) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length &&
    keys.every(key => Object.hasOwn(right, key) && same(left[key], right[key]));
}

function checkOrder(order) {
  text(order.id, "工单编号");
  text(order.goal, "工作目标");
  checkRole(order.from);
  checkRole(order.to);
  if (order.from === order.to) throw new Error("派发和接手需要由不同岗位负责");
}

// Older clients delivered Python drafts before a local syntax check was available.
export function isUncheckedPreparation(order) {
  return order?.status === 'delivered' && order.to === 'experiment' && order.from === 'director' &&
    /^WP[1-9]\d*-[1-9]\d*$/.test(order.id) && typeof order.report?.code === 'string' &&
    [undefined,'python'].includes(order.report.codeLanguage) && order.report.verification?.syntax !== 'passed';
}

function orderRequest(order) {
  const { status, report, ...request } = order;
  return request;
}

function indexEntry(node) {
  return {
    id: node.id, revision: node.revision, title: node.title || node.id,
    kind: node.kind || "", tags: node.tags || [], scopeNames: Object.keys(node.scopes || {}),
  };
}

// Human annotations live on the node separately from machine-readable scopes.
function machineNode(node) {
  const {humanAnnotations, human_annotations, ...content} = node;
  return content;
}

function checkScopes(scopes) {
  if (!scopes || typeof scopes !== "object" || Array.isArray(scopes)) throw new Error("命名范围须为对象");
  for (const [name, scope] of Object.entries(scopes)) {
    text(name, "范围名称");
    if (["humanAnnotations", "human_annotations"].includes(name)) throw new Error("人工附注须单独保存");
    if (!scope || typeof scope !== "object" || Array.isArray(scope) || scope.body == null) {
      throw new Error("命名范围须有正文原值");
    }
    if (typeof scope.body === "string") {
      // A fixed slice of a source file can consist entirely of original whitespace.
      const exactSlice = ["使用者提供的阅读文本","PDF 原文文本"].includes(scope.sourceKind) && Number.isSafeInteger(scope.start) && scope.start>=0 &&
        Number.isSafeInteger(scope.end) && scope.end>scope.start && scope.body.length===scope.end-scope.start;
      if (!exactSlice) text(scope.body, "范围正文");
    }
    for (const field of ["sourceKind", "sourceRef", "coverage", "limit"]) text(scope[field], field);
  }
}

function readScopes(node, requested) {
  const names = Array.isArray(requested) ? requested : [requested];
  if (!names.length) throw new Error("至少指定一个命名范围");
  const scopes = node.scopes || {};
  const selected = [];
  const gaps = [];
  for (const name of new Set(names)) {
    text(name, "范围名称");
    if (Object.hasOwn(scopes, name)) selected.push([name, scopes[name]]);
    else gaps.push(name);
  }
  const meta = {id: node.id, revision: node.revision, title: node.title || node.id, kind: node.kind || ""};
  for (const field of ["source", "coverage", "limit"]) {
    if (Object.hasOwn(node, field)) meta[field] = node[field];
  }
  return {...meta, scopes: Object.fromEntries(selected), gaps};
}

export function createStore(saved) {
  const knowledge = new Map();
  const orders = new Map();
  const experiments = new Map();
  const events = [];

  function appendNode(node) {
    const id = text(node.id, "知识编号");
    const versions = knowledge.get(id) || [];
    if (node.revision !== versions.length + 1) throw new Error("知识版本必须从 1 开始连续追加");
    if (Object.hasOwn(node, "scopes")) checkScopes(node.scopes);
    versions.push(node);
    knowledge.set(id, versions);
  }

  function writeEvent(type, entityRef, actor, recipient, details = {}) {
    events.push({
      eventId: `evt-${events.length + 1}`, type, entityRef, actor, recipient,
      time: new Date().toISOString(), ...details,
    });
  }

  function orderEvent(order) {
    const sentBack = order.status === "taken" || order.status === "delivered";
    writeEvent(`order.${order.status}`, order.id,
      sentBack ? order.to : order.from, sentBack ? order.from : order.to,
      order.round === undefined ? {} : { round: order.round });
  }

  function requireOrder(id) {
    const order = orders.get(id);
    if (!order) throw new Error(`找不到工单 ${id}`);
    return order;
  }

  function requireAccepted(orderId) {
    if (requireOrder(orderId).status !== "accepted") throw new Error("实验归档前须由派发方验收工单");
  }

  if (saved !== undefined) {
    const data = record(saved);
    if (data.version !== 1 ||
        !["knowledge", "orders", "experiments", "events"].every(key => Array.isArray(data[key]))) {
      throw new Error("工作流快照格式或版本无效");
    }
    for (const raw of data.knowledge) appendNode(record(raw));
    for (const raw of data.orders) {
      const order = record(raw);
      checkOrder(order);
      if (orders.has(order.id) || !statuses.includes(order.status)) throw new Error("工单快照无效");
      const needsReport = ["delivered", "accepted"].includes(order.status);
      if (needsReport !== (order.report != null)) throw new Error("工单状态与回报不一致");
      orders.set(order.id, order);
    }
    for (const raw of data.experiments) {
      const experiment = record(raw);
      text(experiment.id, "归档编号");
      requireAccepted(experiment.orderId);
      if (experiments.has(experiment.id)) throw new Error("归档编号重复");
      experiments.set(experiment.id, experiment);
    }
    for (const raw of data.events) {
      const event = record(raw);
      if (event.eventId !== `evt-${events.length + 1}`) throw new Error("事件序号无效");
      events.push(event);
    }
  }

  function step(id, role, target, report) {
    const order = requireOrder(id);
    if (role !== (target === "accepted" ? order.from : order.to)) throw new Error("当前岗位无权处理此工单步骤");
    const next = statuses.indexOf(target);
    const current = statuses.indexOf(order.status);
    if (current < next - 1) throw new Error(`无法从 ${order.status} 直接进入 ${target}`);
    if (target === "delivered") {
      if (report == null) throw new Error("交付需要提交回报");
      const result = copy(report);
      if (current >= next && !same(order.report, result)) throw new Error("已交付的回报不可更改");
      if (current < next) order.report = result;
    }
    if (current < next) {
      order.status = target;
      orderEvent(order);
    }
    return copy(order);
  }

  return {
    snapshot() {
      return copy({
        version: 1, knowledge: [...knowledge.values()].flat(),
        orders: [...orders.values()], experiments: [...experiments.values()], events,
      });
    },
    putKnowledge(input) {
      const node = record(input);
      const versions = knowledge.get(node.id) || [];
      if (node.revision === undefined) node.revision = versions.length + 1;
      if (!Number.isSafeInteger(node.revision) || node.revision < 1) throw new Error("知识版本须为正整数");
      const previous = versions[node.revision - 1];
      if (previous) {
        if (same(previous, node)) return copy(previous);
        throw new Error("已有版本不可改写，请追加新版本");
      }
      appendNode(node);
      writeEvent("knowledge.revised", node.id, "knowledge", null, { revision: node.revision });
      return copy(node);
    },
    getKnowledge(id, revision, scopes) {
      const versions = knowledge.get(id);
      if (!versions) return null;
      const node = revision === undefined ? versions.at(-1) : versions[revision - 1];
      if (!node) return null;
      return copy(scopes === undefined ? machineNode(node) : readScopes(node, scopes));
    },
    searchKnowledge(query = "") {
      if (typeof query !== "string") throw new Error("检索词必须是文本");
      const terms = query.normalize("NFKC").toLowerCase().trim().split(/\s+/u).filter(Boolean);
      const results = [];
      for (const versions of knowledge.values()) {
        const node = versions.at(-1);
        const entry = indexEntry(node);
        const searchable = [entry.id, entry.title, entry.kind, entry.tags, entry.scopeNames, node.aliases || [], node.claim || "", node.limit || ""]
          .flat().join(" ").normalize("NFKC").toLowerCase();
        if (terms.every(term => searchable.includes(term))) results.push(entry);
      }
      return copy(results);
    },
    issue(input) {
      const order = record(input);
      checkOrder(order);
      if (Object.hasOwn(order, "status") || Object.hasOwn(order, "report")) throw new Error("工单状态和回报由交接流程填写");
      const previous = orders.get(order.id);
      if (previous) {
        if (same(orderRequest(previous), order)) return copy(previous);
        throw new Error("工单编号已用于不同的工作包");
      }
      order.status = "issued";
      orders.set(order.id, order);
      orderEvent(order);
      return copy(order);
    },
    resumeUncheckedPreparation(id) {
      const order = requireOrder(id);
      if (!isUncheckedPreparation(order)) throw Error('只能接续尚无语法核验的实验准备单');
      writeEvent('order.taken', id, order.to, order.from, {round: order.round, previousReport: order.report});
      delete order.report;
      order.status = 'taken';
    },
    recordInterruption(id, role) {
      const order = requireOrder(id);
      if (order.to !== role || !["issued", "taken"].includes(order.status)) throw Error("只能记录本岗待交付工单的中断");
      writeEvent("order.interrupted", id, role, order.from, order.round === undefined ? {} : {round: order.round});
    },
    take(id, role) { return step(id, role, "taken"); },
    deliver(id, role, report) { return step(id, role, "delivered", report); },
    accept(id, role) { return step(id, role, "accepted"); },
    getOrder(id) { return copy(orders.get(id) ?? null); },
    archive(input) {
      const experiment = record(input);
      const id = text(experiment.id, "归档编号");
      requireAccepted(experiment.orderId);
      const previous = experiments.get(id);
      if (previous) {
        if (same(previous, experiment)) return copy(previous);
        throw new Error("实验归档编号已用于其他记录");
      }
      experiments.set(id, experiment);
      const order = orders.get(experiment.orderId);
      writeEvent("experiment.archived", id, order.from, null, { orderId: order.id });
      return copy(experiment);
    },
    getExperiment(id) { return copy(experiments.get(id) ?? null); },
  };
}
