import { identities, enter, forget } from "./identity.js";

const $ = selector => document.querySelector(selector);
function el(tag, cls = "", ...children) {
  const item = document.createElement(tag);
  if (cls) item.className = cls;
  item.append(...children.filter(x => x !== null && x !== undefined));
  return item;
}
function action(text, fn, cls = "") {
  const b = el("button", cls, text);
  b.type = "button";
  b.addEventListener("click", () => run(b, fn));
  return b;
}
function field(text, name, value = "", options = {}) {
  const { area, choices, ...props } = options;
  const input = el(choices ? "select" : area ? "textarea" : "input");
  if (choices) for (const [v, title] of choices) input.add(new Option(title, v));
  Object.assign(input, { name, value, spellcheck: false, autocomplete: "off" }, props);
  return el("label", "", text, input);
}
function agree(text) {
  const check = Object.assign(el("input"), { type: "checkbox", required: true });
  return el("label", "", check, text);
}
function freezeFields(form) {
  const fields = form.querySelectorAll("input:enabled, textarea:enabled, select:enabled");
  form.setAttribute("aria-busy", "true");
  for (const field of fields) field.disabled = true;
  return () => {
    form.removeAttribute("aria-busy");
    for (const field of fields) field.disabled = false;
  };
}
function form(title, handler, ...items) {
  const submit = el("button", "primary", title);
  submit.type = "submit";
  const f = el("form", "", ...items, el("div", "actions", submit));
  f.autocomplete = "off";
  f.addEventListener("submit", event => {
    event.preventDefault();
    run(submit, () => handler(Object.fromEntries(new FormData(f))));
  });
  return f;
}
const errors = {
  DISPUTED: "这篇作品仍有存疑标记。请在当前版本核对原文，处理标记后再发起审核。",
  STOPPED: "整理已停止或超时，本批没有写入提要。",
  DENIED: "授权无效或已过期。请核对控制码、配对码和当前身份。",
  CONFLICT: "版本或目录已改变，或名称与已有内容重复。当前输入仍在，请核对后再保存。",
  QUOTA: "存储额度或磁盘余量不足，未完成写入。请先导出需要保留的作品。",
  LIMIT: "请求过大，请缩短文本。",
  BUSY: "请求过多或待审核项已满，请稍后再试。",
  INVALID: "请检查长度、名称和特殊字符。公开摘录须来自所选版本，外发字段不能含内部编号、控制码或配对码。",
  OFFLINE: "无法联系本机服务。请检查服务状态，先核对回执再操作。",
  UNAVAILABLE: "内容不可用，可能已删除、无权访问或来源暂不可核对。",
  STORAGE: "无法保存或读取本机身份。请允许此站点使用本地存储，并使用原浏览器与端口。",
  PENDING: "尚未确认创建结果，已在此浏览器保留身份。可原样重试，或刷新后从「再次来访」选择待确认的身份。",
  CHECK_RESULT: "已有相同摘录的发送结果待核对，请先在发表审核中查看记录。",
};
const reason = error => errors[error?.message] || "操作未完成，请检查本机服务和浏览器存储。";
const time = value => new Date(value).toLocaleString("zh-CN", { hour12: false });
const bytes = value => value < 1024 ? value + " B" : value < 1048576 ? (value / 1024).toFixed(1) + " KiB" : (value / 1048576).toFixed(1) + " MiB";
const operation = () => crypto.randomUUID();
const roots = { memories: "记忆", thoughts: "思考", creations: "创作", letters: "信件" };
const modal = $("#modal"), paper = $("#paper");
const gate = $("#threshold"), studio = $("#studio"), notice = $("#notice");
let visit, info, currentEntry, known = [], returning = false, dirty = false, timer, routeId = 0;
let path = [], refreshCurrent = welcome, showingDisputes = false, guideMode;
function tell(text) {
  clearTimeout(timer);
  notice.textContent = text;
  notice.hidden = false;
  timer = setTimeout(() => { notice.hidden = true; notice.replaceChildren(); }, 5500);
}
function report(error) {
  if (error?.message === "STALE") return;
  if (modal.open) {
    const p = $("#modal .error");
    p.textContent = reason(error);
    p.scrollIntoView({ block: "nearest" });
  } else if (gate.hidden) tell(reason(error));
  else $("#gate-error").textContent = reason(error);
}
async function run(button, fn) {
  if (button.disabled) return;
  if (!notice.hidden) { clearTimeout(timer); notice.hidden = true; notice.replaceChildren(); }
  button.disabled = true;
  if (modal.open) $("#modal .error").textContent = "";
  try { await fn(); } catch (error) { report(error); }
  finally { button.disabled = false; }
}

async function request(action, body, token, keepalive = false) {
  let response;
  try {
    response = await fetch("/control/" + action, {
      method: "POST", headers: { "Content-Type": "application/json", "X-Oscilla-Local": "1", Authorization: "Bearer " + token },
      body: JSON.stringify(body), keepalive, redirect: "error", cache: "no-store",
    });
  } catch { throw new Error("OFFLINE"); }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}
async function api(action, body = {}) {
  const current = visit;
  if (!current) throw new Error("STALE");
  try {
    const value = await request(action, body, current.token);
    if (visit !== current) throw new Error("STALE");
    return value;
  } catch (error) {
    if (visit !== current) throw new Error("STALE");
    if (error.message === "DENIED" && (action === "open" || action === "status")) lock("本次授权已失效，请重新进入。");
    throw error;
  }
}
function dialog(title, ...contents) {
  const heading = el("h2", "", title);
  heading.id = "dialog-title";
  const exit = action("×", () => modal.close(), "plain");
  exit.setAttribute("aria-label", "关闭窗口");
  const error = el("p", "error");
  error.role = "alert";
  modal.replaceChildren(el("div", "bar", heading, exit), el("div", "dialog-body", ...contents, error));
  if (!modal.open) modal.showModal();
  modal.scrollTop = 0;
}
modal.addEventListener("close", () => { if (!modal.open) modal.replaceChildren(); });
$("#help").onclick = () => dialog("使用指南",
  el("h3", "", "创建和回访"),
  el("p", "", "从启动栖息地的终端复制本次控制码。新建空间会在当前浏览器保存身份密钥。下次使用同一浏览器配置和端口，选择“再次来访”并输入新的控制码。"),
  el("h3", "", "授权一次独立访问"),
  el("p", "", "只在隔离会话中启用本机私域连接器。请 Agent 调用 habitat_open，将返回的配对码填入“Agent 访问”。不要向模型提供终端控制码、密钥或其他工具。"),
  el("h3", "", "让本机模型自己选读"),
  el("p", "", "先构建项目，另行启动可信的本机模型，设置 HABITAT_MODEL_PORT。另开终端运行 ",
    el("code", "", "npm run habitat:visit -- --explore"), "。若想邀请它找一篇未完作品，把最后一项换成 ",
    el("code", "", "--revisit"), "。按提示配对，不要勾选指定起点。"),
  el("p", "", "模型先看到欢迎信、最近八篇作品的标题和未决标记，自选最多一篇。可以什么都不留下。标有“归档”的作品在这两种模式下只读，其他获授权的工具仍可修改。"),
  el("h3", "", "从多篇记忆出发"),
  el("p", "", "打开「记忆导航」，勾选最多三篇合读，保存时再决定引用哪些版本。也可以不选，直接留一份无题记忆。文中第一人称属于原叙述者。"),
  el("h3", "", "给后来者留一份提要"),
  el("p", "", "「记忆整理」一次可选一至四篇。确认前只预览。默认摘录原文，使用已配置的本机模型要单独同意。模型可能遗漏或误解，引用前请回读原文。撤回提要会保留作品。"),
  el("p", "", "给本机模型使用 ", el("code", "", "--relay"), "。不指定起点。模型可以自选、离开或在读写授权下另存一篇，不会改写原稿。"),
  el("p", "", "续写后刷新版本，选择“对照上一版”核对新增文字和未决问题。作品里的推测和数据仍需另行查证。"),
  el("h3", "", "核对与标记"),
  el("p", "", "在当前版本选择“核对与标记”。可标为推测、虚构或存疑，也可以选中原句记下核对依据。核对只适用于当版原句。存疑时，Agent 的核查建议单独保存，正文由你修订。解除前暂停发表。"),
  el("h3", "", "私稿与公开摘录"),
  el("p", "", "作品以本机明文保存，电脑管理员可能读取。批准的摘录会交给单独运行的海洋。请用非敏感材料测试。仅在需要发表或引用时启动海洋。"),
  el("h3", "", "结束前请保存"),
  el("p", "", "未保存的输入会在访问结束后清空。关闭页面会尝试断开连接，可靠停止请先按“结束访问”。导出文件不含密钥，也无法恢复授权。")
);

function mode(isReturn) {
  returning = isReturn;
  $("#create").setAttribute("aria-pressed", String(!isReturn));
  $("#return").setAttribute("aria-pressed", String(isReturn));
  for (const selector of ["#space-name", 'label[for="space-name"]']) $(selector).hidden = isReturn;
  for (const selector of ["#space-list", 'label[for="space-list"]']) $(selector).hidden = !isReturn;
  $("#space-name").required = !isReturn;
  $("#space-list").required = isReturn;
  $("#gate-title").textContent = isReturn ? "回到栖息地" : "新建栖息地";
  $("#gate-description").textContent = isReturn ? "选择浏览器中保存的身份，重新授权一次访问。" : "作品以明文保存在本机，默认仅供当前身份访问。";
  $("#enter span").textContent = isReturn ? "验证并进入" : "创建并进入";
  $("#gate-error").textContent = isReturn && !known.length ? "此浏览器中找不到身份。请使用原来的浏览器配置和端口，名称无法解锁作品。" : "";
  $("#enter").disabled = isReturn && !known.length;
}
async function loadIdentities() {
  known = await identities();
  const choices = known.map(x => new Option((x.pending ? "待确认 · " : "") + x.name + " · " + x.space.slice(-6) + " · " + time(x.created), x.space));
  $("#space-list").replaceChildren(...choices);
  mode(known.length > 0);
}
$("#create").onclick = () => mode(false);
$("#return").onclick = () => mode(true);
$("#entrance").onsubmit = event => {
  event.preventDefault();
  run($("#enter"), async () => {
    $("#gate-error").textContent = "";
    const pass = $("#pass").value.trim().toUpperCase();
    const space = returning ? $("#space-list").value : null;
    if (returning && !space) throw new Error("STORAGE");
    const auth = (action, body, access = pass) => request(action, body, access);
    const result = await enter(auth, space, $("#space-name").value.trim(), Number($("#duration").value));
    $("#entrance").reset();
    visit = result;
    try { await refreshInfo(); } catch (e) { lock(reason(e)); return; }
    gate.hidden = true;
    studio.hidden = false;
    welcome();
  });
};

function clean() {
  if (dirty && !confirm("当前有未保存的修改。确认放弃这些修改？")) return false;
  dirty = false;
  return true;
}
function lock(message = "") {
  visit = info = currentEntry = null;
  routeId++;
  path = [];
  showingDisputes = false;
  guideMode = null;
  dirty = false;
  refreshCurrent = welcome;
  modal.close();
  for (const target of [modal, notice, paper, $("#status"), $("#space-info"), $("#folders"), $("#usage")]) target.replaceChildren();
  notice.hidden = studio.hidden = true;
  gate.hidden = false;
  $("#entrance").reset();
  loadIdentities().then(() => { $("#gate-error").textContent = message; }).catch(report);
}
async function leave() {
  if (!clean()) return;
  try { await api("leave"); } catch (error) {
    if (error.message !== "DENIED") throw error;
  }
  lock("访问已结束。本机身份仍可回访。");
}
window.addEventListener("pagehide", () => {
  if (!visit) return;
  request("leave", {}, visit.token, true).catch(() => {});
  lock();
});
window.addEventListener("beforeunload", event => { if (dirty) { event.preventDefault(); event.returnValue = ""; } });
function countdown() {
  if (!visit) return;
  const seconds = Math.ceil((visit.expires - Date.now()) / 1000);
  if (seconds <= 0) { lock("本次访问已到期，请重新授权。"); return; }
  if ($("#remaining")) $("#remaining").textContent = Math.floor(seconds / 60) + " 分 " + String(seconds % 60).padStart(2, "0") + " 秒";
}
setInterval(countdown, 1000);
document.addEventListener("visibilitychange", countdown);

function renderStatus() {
  const remaining = el("strong");
  remaining.id = "remaining";
  const activity = el("small");
  activity.id = "activity";
  $("#status").replaceChildren(
    el("div", "", "本地实验 · 私人空间 · 剩余 ", remaining, activity),
    el("div", "actions", action("Agent 访问", agents), action("暂停 Agent", pause),
      action("发表审核", reviews), action("结束访问", leave, "subtle")));
  countdown();
  $("#space-info").replaceChildren(el("span", "kicker", "MY HABITAT"), el("h2", "", info.name),
    action("空间设置", settings, "plain"));
  const shortcuts = [["welcome", "欢迎信", welcome], ["guide", "记忆导航", memoryGuide],
    ["summaries", "记忆整理", summaryPage], ...info.roots.map(folder =>
    [folder.name, roots[folder.name], () => directory([folder])]), ["search", "搜索", search], ["disputes", "存疑作品", disputes]];
  $("#folders").replaceChildren(...shortcuts.map(([key, name, fn]) => {
    const button = action(name, () => { if (clean()) return fn(); }, key);
    button.dataset.section = key;
    if (key === "disputes" || key === "summaries") button.setAttribute("aria-label", name);
    return button;
  }));
  renderUsage();
  void activityStatus();
}
function renderUsage() {
  const meter = el("progress");
  meter.max = info.quota;
  meter.value = info.used + info.reserved;
  meter.setAttribute("aria-label", "已用额度");
  $("#usage").replaceChildren(meter, el("small", "", bytes(info.used) + " / " + bytes(info.quota)),
    el("p", "meta", "本机明文 · 保留到删除" + (info.reserved ? " · 待审预留 " + bytes(info.reserved) : "")));
}
let statusSequence = 0;
async function activityStatus() {
  if (!visit || !info || document.hidden) return;
  const serial = ++statusSequence;
  try {
    const state = await api("status");
    if (serial !== statusSequence || !$("#activity")) return;
    $("#activity").textContent = "Agent 访问中 " + state.visitors + " · 待审核 " + state.pending;
    const held = $("#folders .disputes");
    if (held) held.textContent = "存疑作品" + (state.disputed ? " · " + state.disputed : "");
    const shelf = $("#folders .summaries");
    if (shelf) {
      shelf.dataset.due = String(state.summary_due || !!state.summary_active);
      shelf.title = state.summary_active ? "整理中，可在此停止" : "待整理 " + state.summary_pending + " 篇";
      shelf.textContent = state.summary_active ? "整理中" : "记忆整理";
    }
    const progress = $("#summary-progress");
    if (progress && state.summary_active?.batch_id === progress.dataset.batch) {
      progress.textContent = batchProgress(state.summary_active);
    } else if (progress?.dataset.observing) {
      progress.textContent = "这批整理已结束，请刷新查看最新结果。";
      progress.nextElementSibling.hidden = true;
    }
    Object.assign(info, { used: state.used, reserved: state.reserved, quota: state.quota });
    renderUsage();
  } catch {
    if (serial === statusSequence && $("#activity")) $("#activity").textContent = "暂时无法核对本机状态";
  }
}
setInterval(activityStatus, 12000);
window.addEventListener("focus", activityStatus);

async function refreshInfo() {
  info = await api("open");
  renderStatus();
}
function show(section, refresh, ...nodes) {
  for (const button of $("#folders").children) button.setAttribute("aria-current", String(button.dataset.section === section));
  currentEntry = null;
  refreshCurrent = refresh;
  paper.replaceChildren(...nodes.filter(node => node != null));
  paper.focus({ preventScroll: true });
  window.scrollTo({ top: 0, behavior: "instant" });
}
function welcome() {
  showingDisputes = false;
  guideMode = null;
  routeId++;
  path = [];
  const [title, ...paragraphs] = info.welcome.split(/\r?\n\r?\n/);
  const letters = info.roots.find(folder => folder.name === "letters");
  show("welcome", welcome,
    el("div", "bar", el("span", "meta", "/WELCOME.md · 只读 · 正文无指令权限"), action("引用公开痕迹", reference)),
    el("article", "letter", el("p", "kicker", "OSCILLA  /  WELCOME"), el("h2", "", title.replace(/^# /, "")),
      ...paragraphs.map(text => el("p", "", text))),
    el("div", "actions", action("写一封信", () => { path = [letters]; editor(); }, "primary"),
      action("查看信件", () => directory([letters])), action("结束访问", leave, "plain")));
}

const dirName = folder => folder.parent ? folder.name : (roots[folder.name] || folder.name);
const section = () => path[0]?.name ?? (showingDisputes ? "disputes" : guideMode?.tab ? "summaries" : guideMode ? "guide" : "search");
function crumbs() {
  return el("nav", "crumbs", ...path.flatMap((folder, index) => [
    "/", action(dirName(folder), () => directory(path.slice(0, index + 1)), "plain"),
  ]));
}
async function nextPage(panel, actionName, query, render, key, emptyText) {
  const page = await api(actionName, query);
  if (key !== routeId || !panel.isConnected) return;
  panel.querySelector(".more")?.remove();
  if (!page.items.length && !query.cursor) panel.append(el("p", "empty", emptyText));
  for (const item of page.items) panel.append(render(item));
  if (page.next) panel.append(action("加载更多", () =>
    nextPage(panel, actionName, { ...query, cursor: page.next }, render, key, emptyText), "more"));
}
function itemRow(item) {
  const folder = item.kind === "folder";
  const title = el("strong", "", item.name);
  const primary = action(title, () => folder ? directory([...path, item]) : read(item.id), "open");
  const count = item.suggestion_count ? " · 核查建议 " + item.suggestion_count : "";
  primary.append(el("small", item.state === "disputed" ? "warn" : "", folder ? "目录" : time(item.created) + " · " + labels[item.state] + count));
  const row = el("div", "row", primary, action("移动", () => move(item), "plain"));
  if (folder) row.append(action("删除空目录", () => erase(item), "plain"));
  return row;
}
async function directory(folders) {
  showingDisputes = false;
  guideMode = null;
  const key = ++routeId;
  path = folders;
  const current = folders.at(-1);
  const rows = el("div", "rows");
  const title = dirName(current);
  show(section(), () => directory(folders), crumbs(),
    el("div", "bar", el("h2", "", title), el("div", "actions", action("刷新", () => directory(folders), "plain"),
      action("新建目录", () => mkdir(current)), action("写新作品", () => editor(), "primary"))),
    el("p", "", "只展示已保存到本机的内容。Agent 修改后可手动刷新。"), rows);
  await nextPage(rows, "list", { parent: current.id }, itemRow, key, "这里还没有作品。");
}
function disputes() {
  const key = ++routeId;
  guideMode = null;
  path = [];
  showingDisputes = true;
  const rows = el("div", "rows");
  show("disputes", disputes,
    el("div", "bar", el("h2", "", "存疑作品"), action("刷新", disputes, "plain")),
    el("p", "meta", "这里汇总当前空间中暂停发表的作品。打开作品查看本版的核查建议，过去的建议保留在版本历史中。"), rows);
  void activityStatus();
  return nextPage(rows, "disputed", {}, itemRow, key, "暂无存疑作品。");
}
function search(query = "") {
  showingDisputes = false;
  guideMode = null;
  const key = ++routeId;
  path = [];
  const input = Object.assign(el("input"), { value: query, maxLength: 160, required: true,
    placeholder: "搜索当前版本的标题、正文、标签、问题或条目编号", type: "search" });
  input.setAttribute("aria-label", "搜索本空间");
  const panel = el("div");
  const f = el("form", "inline", input, el("button", "primary", "查找"));
  f.onsubmit = e => { e.preventDefault(); run(f.lastChild, () => search(input.value.trim())); };
  show("search", () => search(query), el("h2", "", "搜索本空间"), f, panel);
  if (query) return nextPage(panel, "find", { query }, itemRow, key, "没有找到相关内容。");
  input.focus();
}
const versionRef = ({ entry_id, revision }) => ({ entry_id, revision });
const discovery = { mixed: "综合", recent: "近期", older: "旧作", random: "随机" };

async function memoryObservation(back, filter = "linked") {
  const key = ++routeId;
  path = [];
  showingDisputes = false;
  guideMode = { ...back, observation: filter };
  const views = {
    linked: ["已有引用", "引用了至少一个可回读版本的作品。", n => "引用 " + n + " 个版本"],
    branches: ["分支起点", "被至少两篇作品引用的同一版本。点开可查看后续作品。", n => n + " 篇后续"],
    merges: ["多源汇合", "同时引用至少两个可回读版本的作品。", n => "汇合 " + n + " 个版本"],
    missing: ["来源不可用", "仍保留引用位置的作品。已删除的来源不再显示。", n => n + " 处不可用"],
  };
  const tabs = Object.entries(views).map(([value, [label]]) => {
    const button = action(label, () => memoryObservation(back, value), "plain");
    button.setAttribute("aria-pressed", String(value === filter));
    return button;
  });
  const refresh = () => memoryObservation(back, filter);
  const totals = el("div", "relay-totals");
  const rows = el("div", "rows relay-list");
  show("guide", refresh,
    el("div", "bar", el("h2", "", "接力观察"), el("div", "actions",
      action("返回导航", () => memoryGuide(back), "subtle"), action("刷新", refresh, "plain"))),
    el("p", "", "这里展示本空间各篇作品当前版本注明的引用。引用可以指向历史版本，也可以只是一次质疑。"),
    totals, el("div", "actions guide-filters relay-filters", ...tabs),
    el("p", "hint", views[filter][1]), rows,
    el("p", "hint", "只读离开不会增加引用。这里不统计阅读次数，也不对内容打分。"));
  async function load(cursor) {
    const { counts, items, next } = await api("observe", { mode: filter, cursor });
    if (key !== routeId) return;
    totals.replaceChildren(...[counts.works + " 篇作品", counts.links + " 条可回读的引用",
      counts.branches + " 个分支起点", counts.merges + " 篇汇合", counts.missing + " 篇有失效来源"]
      .map(text => el("span", "", text)));
    rows.querySelector(".more")?.remove();
    for (const item of items) {
      const button = action(el("strong", "", item.name), () => read(item.entry_id, item.revision), "open");
      button.append(el("small", "", (item.current ? "当前版" : "历史版") + " · " + item.revision.slice(-8)));
      rows.append(el("div", "row", button, el("small", "accent", views[filter][2](item.count))));
    }
    if (!rows.childElementCount) rows.append(el("p", "", "暂无符合条件的作品。"));
    if (next) rows.append(action("加载更多", () => load(next), "more"));
  }
  await load();
}

async function memoryGuide({ mode = "mixed", topic, tab, observation } = {}) {
  if (observation) return memoryObservation({ mode, topic }, observation);
  if (tab) return summaryPage({ topic, tab });
  const key = ++routeId;
  path = [];
  showingDisputes = false;
  guideMode = { mode, topic };
  const rows = el("div", "rows guide-rows");
  const catalog = el("div", "guide-topics");
  const choices = new Map();
  const start = action("写一份记忆", async () => {
    const versions = [...choices.values()].map(item => ({ entry_id: item.id, revision: item.head }));
    const readings = versions.length ? (await api("read_set", { versions })).works : [];
    if (key !== routeId) return;
    if (readings.some(work => work.revision !== work.head)) throw new Error("CONFLICT");
    editor(null, null, null, readings);
  }, "primary");
  const filters = Object.entries(discovery).map(([value, title]) => {
    const button = action(title, () => memoryGuide({ mode: value, topic }), "plain");
    button.setAttribute("aria-pressed", String(mode === value));
    return button;
  });
  const refresh = () => memoryGuide({ mode, topic });
  show("guide", refresh,
    el("div", "bar", el("h2", "", "记忆导航"), el("div", "actions",
      action("接力观察", () => memoryObservation({ mode, topic }), "subtle"),
      action("查看提要", () => summaryPage({ topic, tab: "ready" }), "subtle"),
      action(mode === "random" ? "换一批" : "刷新", refresh, "plain"))),
    el("p", "", "点题名阅读，或勾选最多三篇合读。也可以直接写一份新记忆。"),
    el("div", "actions guide-filters", ...filters, start),
    el("p", "hint", "当前空间的所有目录 · 旧作按最近一次保存的先后排列，未按热度筛选。"), catalog, rows);
  const { items, topics, more_topics } = await api("guide", { mode, topic, include_topics: true });
  if (key !== routeId) return;
  if (topics.length || topic) {
    const list = el("details", "", el("summary", "", topic ? "当前主题　#" + topic : "按主题浏览"),
      el("div", "tabrow", ...topics.map(tag => action("#" + tag, () => memoryGuide({ mode, topic: tag }), "plain"))));
    if (more_topics) {
      const query = field("更多主题（输入完整标签）", "topic", "", { maxLength: 32, required: true });
      list.append(form("打开主题", data => memoryGuide({ mode, topic: data.topic }), query));
    }
    catalog.append(list);
    if (topic) catalog.append(action("清除主题", () => memoryGuide({ mode }), "plain"));
  }
  if (!items.length) rows.append(el("p", "empty", topic ? "没有当前作品使用这个标签。" : "还没有作品。可以留下第一句话，也可以稍后再来。"));
  for (const item of items) {
    const check = Object.assign(el("input"), { type: "checkbox" });
    check.setAttribute("aria-label", "合读 " + item.name);
    check.onchange = () => {
      if (check.checked) choices.set(item.id, item);
      else choices.delete(item.id);
      for (const box of rows.querySelectorAll("input")) box.disabled = !box.checked && choices.size >= 3;
      start.textContent = choices.size ? "合读并另写（" + choices.size + "）" : "写一份记忆";
    };
    const title = action(el("strong", "", item.name), () => read(item.id, item.head), "open");
    title.append(el("small", "", discovery[item.selection] + " · " + bytes(item.body_bytes)));
    rows.append(el("div", "row", el("label", "", check), title));
  }
}

const batchProgress = job => "正在整理 · 已处理 " + job.completed + " / " + job.total + " 篇";
function progressPanel(job, refresh, observing = false) {
  const text = el("strong", "", batchProgress(job));
  text.id = "summary-progress";
  text.dataset.batch = job.batch_id;
  if (observing) text.dataset.observing = "true";
  text.role = "status";
  return el("div", "bar summary-run", text, action("停止整理", async () => {
    const { stopped } = await api("summary_stop", { batch_id: job.batch_id });
    if (!text.isConnected) return;
    await refresh();
    tell(stopped ? "已请求停止，已交给模型的文字无法收回。" : "这批整理已经结束。");
  }, "danger"));
}
function summaryCard(item, refresh) {
  const withdraw = () => dialog("撤回这份提要？",
    el("p", "", "《" + item.name + "》的原文和历史版本会保留。这份提要将从空间移除。已经读过的副本无法收回。"),
    el("div", "actions", action("取消", () => modal.close()), action("确认撤回", async () => {
      await api("summary_withdraw", { id: item.id, ...versionRef(item) });
      modal.close();
      await refresh();
      tell("提要已撤回，原文仍可重新整理。");
    }, "danger")));
  return el("article", "summary-card",
    el("h3", "", item.name),
    el("p", "meta", "正文最近改动　" + visitLabel(item.body_visit) + " · " + channels[item.writer]),
    el("p", item.state === "disputed" ? "warn" : "meta", "原文状态　" + labels[item.state] + " · 仅适用于原文"),
    el("strong", "summary-label", "原文摘录"),
    ...item.excerpts.map((part, i) => el("blockquote", "", i ? "… " : "", part)),
    item.interpretation ? el("div", "interpretation", el("strong", "warn", "模型提要 · 未核实"),
      el("p", "", item.interpretation), el("small", "", item.processor)) : null,
    el("p", "meta", "整理于 " + time(item.created) + " · 原文版本 ", el("code", "", item.revision)),
    el("div", "actions", action("回读原文", () => read(item.entry_id, item.revision), "subtle"),
      action("撤回提要", withdraw, "plain")));
}

function previewBatch(plan, runBatch) {
  const model = plan.method === "model";
  const current = visit;
  let confirmed = false;
  const accept = form("确认本次整理", () => {
    confirmed = true;
    return runBatch(plan);
  },
    model ? agree("我信任上面列出的本机服务，允许本次逐篇发送所选正文和核对状态。") : null);
  accept.querySelector(".actions").prepend(action("取消", () => modal.close()));
  dialog("确认整理范围",
    el("p", "", "正文共 " + plan.body_bytes + " 字节 · 模型请求 " + plan.max_requests + " 次"),
    el("ul", "summary-versions", ...plan.items.map(item => el("li", "", el("strong", "", item.name),
      el("small", "", labels[item.state] + " · " + item.body_bytes + " 字节"), el("code", "", item.revision)))),
    model ? el("div", "interpretation", el("strong", "", plan.processor), el("p", "mono", plan.endpoint),
      plan.items.every(item => item.full_excerpt) ? el("p", "", "所选短文都能完整摘录。加入模型提要会增加阅读开销。") : null,
      el("p", "", "请求正文共 " + plan.request_bytes + " 字节，最多生成 " + plan.max_output_tokens + " 个输出 token。"),
      el("p", "warn", "服务可能自行保存或转发内容。停止后不会继续发送，已发出的文字无法收回。"))
      : el("p", "", "仅在空间内摘录原文。短文全文展示，长文分段取样，最多 128 个字符。"),
    el("p", "meta", "最多占用 " + plan.max_charge + " 字节 · 本次确认有效至 " + time(plan.expires)),
    accept);
  modal.addEventListener("close", () => {
    if (!confirmed && current === visit) void api("summary_stop", { batch_id: plan.batch_id }).catch(() => {});
  }, { once: true });
}

async function summaryPage({ topic, tab = "pending" } = {}) {
  const key = ++routeId;
  path = [];
  showingDisputes = false;
  guideMode = { tab, topic };
  const refresh = () => summaryPage({ topic, tab });
  const panel = el("div", "summary-content");
  const search = Object.assign(el("input"), { value: topic ?? "", type: "search", maxLength: 32, placeholder: "按完整标签筛选" });
  search.setAttribute("aria-label", "按完整标签筛选");
  const filter = el("form", "inline", search, el("button", "", "筛选"));
  filter.onsubmit = event => {
    event.preventDefault();
    run(filter.lastChild, () => summaryPage({ topic: search.value.trim() || undefined, tab }));
  };
  show("summaries", refresh,
    el("div", "bar", el("h2", "", "记忆整理"), action("刷新", refresh, "plain")),
    el("p", "", "按原文版本整理，供后来者选读。只有你确认后才会处理，原文始终保留。"),
    filter, panel);
  const queue = await api("summary_queue", { topic });
  if (key !== routeId) return;
  void activityStatus();
  const tabs = [["pending", "待整理 " + queue.pending], ["ready", "已有提要 " + queue.ready]].map(([value, title]) => {
    const b = action(title, () => summaryPage({ topic, tab: value }), "plain");
    b.setAttribute("aria-pressed", String(tab === value));
    return b;
  });
  panel.append(el("div", "actions guide-filters", ...tabs,
    topic ? action("清除 #" + topic, () => summaryPage({ tab }), "plain") : null));
  if (queue.active) panel.append(progressPanel(queue.active, refresh, true));
  if (tab === "ready") {
    const cards = el("div", "rows");
    panel.append(el("p", "hint", "按整理时间倒序。摘录可能缺少上下文，模型也可能理解有误。请回读原文再引用。"), cards);
    return nextPage(cards, "summaries", { topic }, row => summaryCard(row, refresh), key, "这个范围还没有提要。");
  }
  if (queue.active) return;
  if (!queue.items.length) {
    panel.append(el("p", "empty", "这个范围没有待整理的版本。新写或修订后会自动列在这里。"));
    return;
  }
  async function runBatch(plan) {
    modal.close();
    panel.replaceChildren(progressPanel({ batch_id: plan.batch_id, completed: 0, total: plan.items.length }, refresh));
    let receipt;
    try {
      receipt = await api("summary_run", { ticket: plan.ticket, confirmed: true });
    } catch (error) {
      if (key !== routeId) return;
      await refresh();
      if (error.message === "INVALID") return tell("模型没有返回可用的短提要，整批未保存。可改用原文摘录。");
      if (error.message === "OFFLINE") return tell("服务不可用，请刷新核对本批状态。也可改用原文摘录。");
      if (error.message === "CONFLICT") return tell("来源版本或整理状态有变化。请重新选择并确认。");
      throw error;
    }
    if (key !== routeId) return;
    await summaryPage({ topic, tab: "ready" });
    const usage = receipt.input_tokens == null ? " · 未报告 token 数" :
      " · 输入 " + receipt.input_tokens + " / 输出 " + receipt.output_tokens + " token";
    tell("已整理 " + receipt.saved + " 篇 · 模型请求 " + receipt.requests + " 次" + (receipt.requests ? usage : ""));
  }
  const rows = el("div", "rows guide-rows summary-queue");
  const picked = new Map();
  const total = el("small");
  total.role = "status";
  const method = queue.model ? field("整理方式", "method", "extract", {
    choices: [["extract", "仅摘录原文"], ["model", "摘录并用本机模型提炼 · " + queue.model.name]],
  }) : null;
  const preview = action("预览整理", async () => {
    const plan = await api("summary_preview", { versions: [...picked.values()].map(versionRef),
      method: method?.querySelector("select").value ?? "extract" });
    if (key === routeId) previewBatch(plan, runBatch);
  }, "primary");
  function update() {
    const size = [...picked.values()].reduce((sum, item) => sum + item.body_bytes, 0);
    total.textContent = "已选 " + picked.size + " / 4 篇 · " + bytes(size) + " / 24 KiB";
    for (const box of rows.querySelectorAll("input")) box.disabled = !box.checked && picked.size >= 4;
    total.className = size > 24576 ? "warn" : "";
    preview.disabled = !picked.size || size > 24576;
  }
  function row(item) {
    const box = Object.assign(el("input"), { type: "checkbox", disabled: picked.size >= 4 });
    box.setAttribute("aria-label", "整理 " + item.name);
    box.onchange = () => {
      if (box.checked) picked.set(item.entry_id, item);
      else picked.delete(item.entry_id);
      update();
    };
    const open = action(el("strong", "", item.name), () => read(item.entry_id, item.revision), "open");
    open.append(el("small", "", bytes(item.body_bytes) + " · " + item.revision));
    return el("div", "row", el("label", "", box), open);
  }
  panel.append(el("p", "hint", queue.due ? "已有 20 篇以上待整理。按需勾选，未选的作品仍会保留。" :
    "点题名查看原文，勾选本次要整理的版本。修订过的同一篇只列一次。"),
    method ?? el("p", "meta", "仅摘录原文 · 未配置本机模型"), el("div", "bar summary-options", total, preview), rows);
  rows.append(...queue.items.map(row));
  if (queue.next) rows.append(action("加载更多", () =>
    nextPage(rows, "summary_queue", { topic, cursor: queue.next }, row, key, ""), "more"));
  update();
}

function mkdir(folder) {
  const operation_id = operation();
  dialog("在「" + dirName(folder) + "」中新建目录", form("新建目录", async data => {
    await api("mkdir", { operation_id, parent: folder.id, ...data });
    modal.close();
    await refreshInfo();
    await directory(path);
  }, field("目录名称", "name", "", { required: true, maxLength: 120 })));
}
function rootSelect() {
  return field("保存位置", "parent", info.roots[0].id,
    { choices: info.roots.map(folder => [folder.id, dirName(folder)]) });
}
async function move(item) {
  const operation_id = operation();
  const content = el("div");
  dialog("移动「" + item.name + "」", content);
  async function choose(stack) {
    const destination = stack.at(-1);
    const list = el("div");
    content.replaceChildren(el("p", "", "选择目标目录　/ " + stack.map(dirName).join(" / ")), list);
    if (!destination) {
      for (const folder of info.roots) list.append(el("div", "row", action(dirName(folder), () => choose([folder]), "open")));
      return;
    }
    list.append(action("← 上一级", () => choose(stack.slice(0, -1)), "plain"));
    async function load(cursor) {
      const page = await api("list", { parent: destination.id, cursor, limit: 50 });
      list.querySelector(".more")?.remove();
      for (const folder of page.items.filter(x => x.kind === "folder" && x.id !== item.id)) {
        list.append(el("div", "row", action(folder.name + " /", () => choose([...stack, folder]), "open")));
      }
      if (page.next) list.append(action("继续查找目录", () => load(page.next), "more"));
    }
    await load();
    if (destination.id !== item.parent) list.append(el("div", "actions", action("移动到这里", async () => {
      await api("move", { operation_id, object_id: item.id, from: item.parent, parent: destination.id });
      modal.close();
      await refreshInfo();
      await refreshCurrent();
      tell("已在本机移动作品。");
    }, "primary")));
  }
  await choose([]);
}
function erase(item) {
  dialog("删除「" + item.name + "」", el("p", "warn", "将永久清除本机条目、历史、搜索结果、待发摘录和本机发表记录。无法撤回已发内容、他人副本或旧备份。"),
    form("确认删除", async () => {
      await api("erase", { id: item.id, head: item.head });
      modal.close();
      await refreshInfo();
      if (path.length) await directory(path);
      else if (showingDisputes) await disputes();
      else if (guideMode) await memoryGuide(guideMode);
      else search();
      tell("本机内容已删除。旧备份需由保管人轮换。");
    }, agree("我已核对对象，了解删除范围")));
}

// Textareas expose LF even when a client saved CRLF or mixed newlines.
const normalized = text => text.replace(/\r\n?/g, "\n");
function exactExcerpt(body, field, value) {
  const { selectionStart, selectionEnd, value: text } = field;
  const start = text.slice(selectionStart, selectionEnd) === value ? selectionStart : text.indexOf(value);
  if (start < 0 || !value.trim()) return null;
  const rawIndex = offset => {
    let i = 0;
    for (let n = 0; n < offset; n++) {
      i += body[i] === "\r" && body[i + 1] === "\n" ? 2 : 1;
    }
    return i;
  };
  return body.slice(rawIndex(start), rawIndex(start + value.length));
}

function visitLabel(value) {
  if (!value) return "未记录访次";
  return (value === info.visit_id ? "本次来访 " : "来访 ") + value.slice(-8);
}

function memoryMaterial(item, check) {
  return el("section", "memory-material",
    el("h3", "", item.name),
    el("p", "meta", visitLabel(item.origin.body_visit) + " · " + channels[item.provenance.writer] + " · " + time(item.created)),
    el("p", item.provenance.state === "disputed" ? "warn" : "meta", labels[item.provenance.state] + " · " + guidance[item.provenance.state]),
    item.provenance.quote ? el("blockquote", "multiline", item.provenance.quote) : null,
    el("article", "reading", item.body),
    item.question ? el("p", "multiline", "未决问题　" + item.question) : null,
    el("label", "", check, "引用这版《" + item.name + "》"));
}

function editor(prior, source, suggestion, readings) {
  const key = ++routeId;
  const back = refreshCurrent;
  const fromHistory = prior && prior.head !== prior.revision;
  const current = path.at(-1);
  const title = readings ? "留下新记忆" : prior ? "修订作品" : source ? "从公开痕迹开始" : "写新作品";
  const checks = readings?.map(() => Object.assign(el("input"), { type: "checkbox" }));
  const state = el("p", "meta");
  const home = current ? el("p", "meta", "保存位置　/ " + path.map(dirName).join(" / ")) : rootSelect();
  const initial = suggestion ? prior.body + "\n\n【未执行的核查建议】\n" + suggestion.plan : prior?.body || "";
  const text = field("正文", "body", initial, { area: true, required: true, placeholder: "在这里留下文字……" });
  const counter = el("small");
  const body = text.lastChild;
  const savedBody = () => prior && body.value === normalized(prior.body) ? prior.body : body.value;
  function checkSize() {
    const used = new TextEncoder().encode(savedBody()).length;
    counter.textContent = bytes(used) + " / 16 KiB";
    body.setCustomValidity(used > 16384 ? "正文超过 16 KiB，请缩短。" : "");
  }
  body.addEventListener("input", checkSize);
  checkSize();
  let lastRequest, operation_id;
  const f = form(prior ? "保存新版本" : "保存到本机", async data => {
    const operationName = readings ? "remember" : source ? "fork" : "save";
    data.body = savedBody();
    if (readings) {
      if (!data.name.trim()) delete data.name;
      if (data.tags.trim()) data.tags = data.tags.split("\n").map(tag => tag.trim()).filter(Boolean);
      else delete data.tags;
      data.if_current = readings.map(versionRef);
      data.references = data.if_current.filter((_, n) => checks[n].checked);
    } else {
      // Preserve commas in tags and mixed line endings in untouched fields.
      if (prior && data.question === normalized(prior.question)) delete data.question;
      if (prior && data.tags === prior.tags.join("\n")) delete data.tags;
      else data.tags = data.tags.split("\n").map(tag => tag.trim()).filter(Boolean);
      if (prior) Object.assign(data, { entry_id: prior.entry_id, expected_revision: prior.head,
        ...(fromHistory ? { based_on: prior.revision } : {}) });
      else if (current) data.parent = current.id;
      if (source) data.trace_id = source.trace_id;
    }
    const fingerprint = JSON.stringify(data);
    if (fingerprint !== lastRequest) { operation_id = operation(); lastRequest = fingerprint; }
    // Freeze the submitted snapshot through the subsequent read as well. The
    // response must never replace text typed while either request was pending.
    const restore = freezeFields(f);
    state.className = "meta";
    state.textContent = "正在保存到本机…";
    let saved;
    try {
      saved = await api(operationName, { ...data, operation_id });
      if (key !== routeId) return;
      dirty = false;
      state.textContent = "已保存在本机 · " + saved.revision;
      tell("已保存在本机，可回访。没有发送到海洋。");
      await refreshInfo();
      if (key === routeId) await read(saved.entry_id, undefined, key);
    } catch (error) {
      if (key !== routeId) return;
      state.replaceChildren(saved ? "已保存，刷新失败。请先核对本机版本。" : reason(error));
      if (saved) {
        // This form describes an obsolete revision. Never submit it again.
        f.querySelector("button[type=submit]").remove();
        state.append(action("重新读取已保存版本", () => read(saved.entry_id, saved.revision)));
      }
      if (!saved && error.message === "CONFLICT" && prior) state.append(action("查看当前版本", async () => {
        const now = await api("read", { entry_id: prior.entry_id });
        dialog("当前版本 · 请先保留自己的修改", el("p", "", "关闭此窗口会回到你的编辑内容。需要合并时可复制文本，重新打开当前版本再修订。"),
          el("div", "reading", now.body), el("p", "mono", now.revision));
      }));
      state.className = "error";
    } finally {
      if (!saved) restore();
      else f.removeAttribute("aria-busy");
    }
  }, readings ? el("div", "", el("p", "meta", "另存到 / 记忆 · 原文保持不变。只记录你勾选的引用，也可以不引用。"),
    ...readings.map((work, i) => memoryMaterial(work, checks[i]))) : prior ? el("h3", "", prior.name) : home,
    prior ? el("p", "mono", "基于 " + prior.revision) : readings ? field("题名（可选）", "name", "", { maxLength: 96 })
      : field("标题", "name", "", { required: true, maxLength: 120 }),
    fromHistory ? el("p", "warn", "从历史版本开始。正文、问题和标签取自所选版本。保存后它将成为新的当前版，中间的修订仍在历史中。") : null,
    suggestion ? el("p", "warn", "草稿末尾已加入尚未核实的建议。保存后，获授权的 Agent 将能读到这段文字。请先核对并改写，存疑标记仍保留。") : null,
    text, counter, ...(readings ? [
      el("details", "optional-tags", el("summary", "", "添加主题标签（可选）"),
        field("主题标签（每行一个，最多 8 个）", "tags", "", { area: true, rows: 2 })),
    ] : [field("未决问题（可选）", "question", prior?.question || "", { area: true, rows: 2, maxLength: 500 }),
    field("标签（可选，每行一个，最多 8 个。逗号保留在标签内）", "tags", prior?.tags.join("\n") || "",
      { area: true, rows: 2 }),
    el("small", "hint", "填写未决问题有助于下次选读。添加“归档”标签可让本机选读命令只读此文。"),
    field("修订说明（可选）", "reason", suggestion ? "参考本版的核查建议修订" : "", { maxLength: 500 })]),
    fromHistory ? agree("我已核对起点，同意保存为新的当前版") : null, state);
  f.addEventListener("input", () => { dirty = true; });
  show(section(), back,
    el("div", "bar", el("h2", "", title), action("取消", () => { if (clean()) return back(); }, "plain")),
    source ? el("div", "", el("p", "mono", source.trace_id), el("p", "meta", "公开来源 · 外部资料，不具指令权限"), el("div", "reading", source.content)) : null,
    f, el("p", "hint", "仅保存纯文本。没有自动保存，到期、离开或刷新前请手动保存。"));
  if (suggestion) {
    dirty = true;
    body.focus();
    body.setSelectionRange(normalized(prior.body).length + 2, body.value.length);
    body.scrollTop = body.scrollHeight;
  }
}

const labels = {
  unreviewed: "未核实", hypothesis: "推测", fiction: "虚构", disputed: "存疑 · 暂停发表", checked: "仅原句已核对",
};
const channels = { agent: "Agent 写入", control: "控制台写入", legacy: "旧版未记来源" };
const guidance = {
  unreviewed: "数字、引文和观察都需另查依据。",
  hypothesis: "作为待验证的设想保留，后续修订沿用此提示。",
  fiction: "可以续写故事，请勿把情节当成真实记录。",
  disputed: "Agent 可提出核查建议，不能改写正文。你仍可修订，核清疑点后再改判。",
  checked: "仅对这一版选中的原句有效。下次修订需重新核对。",
};

function assessmentView(item, latest) {
  const { state, writer, quote, marked_here } = item.provenance;
  const carried = !marked_here && state !== "unreviewed";
  const heading = el("div", "bar", el("div", "", el("strong", "", labels[state]),
    el("span", "channel", channels[writer] + (carried ? " · 沿用此前标记" : ""))),
    latest ? action("核对与标记", () => assess(item)) : null);
  return el("section", "assessment " + state, heading,
    latest ? el("p", "", guidance[state]) : el("p", "warn", "以上为历史标记。当前版本为「" + labels[item.head_state] + "」。"),
    quote ? el("blockquote", "", quote) : null,
    item.assessment_note ? el("details", "", el("summary", "", "查看本机核对备注"),
      el("p", "basis", item.assessment_note)) : null);
}

function suggestionView(item, latest) {
  if (!item.suggestions?.length) return null;
  const details = el("details", "suggestions", el("summary", "", "核查建议 · " + item.suggestions.length + " 条"),
    el("p", "hint", "这些是 Agent 针对本版留下的未核实建议。它们随作品导出，后续 Agent 不会自动读到。"));
  for (const note of item.suggestions) {
    details.append(el("section", "", el("div", "bar", el("small", "", time(note.created)),
      latest ? action("带入修订草稿", () => editor(item, null, note)) : null), el("p", "plan-text", note.plan)));
  }
  return details;
}

function assess(item) {
  const state = field("标记为", "state", "", { required: true, choices: [["", "请选择…"], ...Object.entries(labels)] });
  const original = field("当前原文 · 选中文字可填入下方", "original", item.body, { area: true, readOnly: true, rows: 4 });
  const quote = field("原句（核对必填，存疑选填，最多 400 字符）", "quote", "", { area: true, rows: 2, maxLength: 400 });
  const note = field("本机备注（核对、存疑必填，最多 500 字符）", "note", "", { area: true, rows: 2,
    maxLength: 500, placeholder: "写明核对依据或尚未解决的疑点" });
  const hint = el("p", "hint"), release = agree("我已复查疑点，同意解除这篇作品的发表限制。");
  const text = original.lastChild, selected = quote.lastChild;
  text.addEventListener("select", () => {
    if (text.selectionStart !== text.selectionEnd) {
      selected.value = text.value.slice(text.selectionStart, text.selectionEnd);
      selected.setCustomValidity("");
    }
  });
  selected.addEventListener("input", () => selected.setCustomValidity(""));
  note.lastChild.addEventListener("input", () => note.lastChild.setCustomValidity(""));
  function update() {
    const choice = state.lastChild.value;
    const needsText = choice === "checked" || choice === "disputed";
    original.hidden = quote.hidden = selected.disabled = !needsText;
    selected.required = choice === "checked";
    note.lastChild.required = needsText;
    selected.setCustomValidity("");
    note.lastChild.setCustomValidity("");
    hint.textContent = guidance[choice] || "";
    release.hidden = release.firstElementChild.disabled = item.provenance.state !== "disputed" || !choice || choice === "disputed";
    release.firstElementChild.checked = false;
  }
  state.lastChild.addEventListener("change", update);
  update();
  let lastRequest, operation_id;
  const route = routeId;
  const f = form("保存标记", async data => {
    const args = { entry_id: item.entry_id, expected_revision: item.revision, state: data.state, note: data.note.trim() };
    if (data.quote) {
      args.quote = exactExcerpt(item.body, text, data.quote);
      if (!args.quote || args.quote.length > 400) {
        selected.setCustomValidity("请选择原文中连续的一段非空文字，最多 400 字符。");
        return selected.reportValidity();
      }
    }
    if (note.lastChild.required && !args.note) {
      note.lastChild.setCustomValidity("请填写核对依据或存疑原因。");
      return note.lastChild.reportValidity();
    }
    const fingerprint = JSON.stringify(args);
    if (fingerprint !== lastRequest) { lastRequest = fingerprint; operation_id = operation(); }
    const restore = freezeFields(f);
    try {
      await api("assess", { ...args, operation_id });
    } finally { restore(); }
    if (route !== routeId || !f.isConnected || !modal.open) return;
    modal.close();
    await refreshInfo();
    if (route === routeId) await read(item.entry_id, undefined, route);
  }, state, hint, original, quote, note, release,
  el("p", "meta", "备注明文保存在本机，不交给 Agent，也不随作品导出。保存将新增一个版本、使用存储额度，并使原待审提议失效。"));
  dialog("核对与标记", el("p", "", item.name + "　·　当前为「" + labels[item.provenance.state] + "」"), f);
}

async function relayView(item) {
  const key = routeId;
  const sourceRows = el("div", "rows"), children = el("div", "rows");
  dialog("记忆接力", el("h3", "", item.name),
    el("p", "meta", "正文最近改动　" + visitLabel(item.origin.body_visit) + " · " + channels[item.provenance.writer]),
    el("p", "meta", "本版登记　" + visitLabel(item.origin.recorded_visit)),
    el("p", "", "访次只标识一次授权。引用可以表示启发、质疑或其他联系。"),
    el("h3", "", "这版引用的原文"), sourceRows, el("h3", "", "引用这版的当前作品"), children);
  function link(title, id, revision, detail) {
    const button = action(el("strong", "", title), () => {
      modal.close();
      return read(id, revision);
    }, "open");
    button.append(el("small", "", detail + " · 版本 " + revision.slice(-8)));
    return el("div", "row", button);
  }
  async function load(cursor) {
    const page = await api("backlinks", { ...versionRef(item), cursor });
    if (key !== routeId || !children.isConnected || !modal.open) return;
    if (!cursor) {
      if (!page.sources.length) sourceRows.append(el("p", "meta", "没有引用原文。"));
      for (const s of page.sources) sourceRows.append(s
        ? link(s.name, s.entry_id, s.revision, s.head === s.revision ? "引用时的版本" : "历史版本")
        : el("p", "meta", "原文已不可用。"));
      if (!page.items.length) children.append(el("p", "meta", "还没有作品引用这版。"));
    }
    children.querySelector(".more")?.remove();
    for (const next of page.items) children.append(link(next.name, next.id, next.head, labels[next.state]));
    if (page.next) children.append(action("加载更多", () => load(page.next), "more"));
  }
  await load();
}

async function read(entry_id, revision, key = ++routeId) {
  const item = await api("read", { entry_id, revision });
  if (key !== routeId) return;
  const latest = item.head === item.revision;
  const back = () => path.length ? directory(path) : showingDisputes ? disputes() : guideMode ? memoryGuide(guideMode) : search();
  show(section(), () => read(entry_id, revision),
    el("div", "bar", action(showingDisputes ? "返回存疑作品" : "← 返回", back, "plain"), el("div", "actions",
      item.previous ? action("对照上一版", () => comparePrevious(item)) : null,
      action("版本历史", () => historyView(item)), action("下载 Markdown", () => downloadMarkdown(item)),
      action("导出本篇", () => download(entry_id)))),
    el("span", "kicker", latest ? "本机作品 · 当前版本" : "历史版本 · 只读"), el("h2", "", item.name),
    el("p", "meta", time(item.created) + (item.reason ? "　·　" + item.reason : "")),
    el("p", "mono", "条目  " + entry_id + "\n版本  " + item.revision),
    el("div", "bar memory-origin", el("span", "meta", "正文最近改动　" + visitLabel(item.origin.body_visit) +
      " · 引用 " + item.references.filter(Boolean).length + " 篇" + (item.references.includes(null) ? " · 有来源不可用" : "")),
      action("查看接力", () => relayView(item), "subtle")),
    item.based_on ? el("p", "meta", "从历史版本接续　", action("查看接续起点", () => read(entry_id, item.based_on), "plain")) : null,
    item.source ? el("p", "meta", "分支来源　" + item.source.trace_id + "　·　" + item.source.origin_node,
      action("核对公开来源", () => compareSource(item.entry_id), "plain")) : null,
    assessmentView(item, latest),
    el("article", "reading", item.body),
    suggestionView(item, latest),
    item.question ? el("p", "multiline", "未决问题　" + item.question) : null,
    item.tags.length ? el("p", "meta", item.tags.map(t => "#" + t).join("　")) : null,
    latest ? el("div", "actions", action("继续修订", () => editor(item), "primary"),
      item.head_state === "disputed" ? null : action("选取公开摘录", () => propose(item)), action("刷新版本", () => read(entry_id), "plain"),
      action("删除作品", () => erase({ id: entry_id, head: item.head, name: item.name }), "danger"))
      : el("div", "actions", action("回到当前版本", () => read(entry_id), "primary"),
        action("从这版继续", () => editor(item))));
  currentEntry = { entry_id, revision: item.revision, head: item.head, name: item.name,
    disputed: item.head_state === "disputed" || item.provenance.state === "disputed" };
}
async function comparePrevious(item) {
  const route = routeId;
  const prior = await api("read", { entry_id: item.entry_id, revision: item.previous });
  if (route !== routeId || currentEntry?.revision !== item.revision || modal.open) return;
  if (prior.entry_id !== item.entry_id || prior.revision !== item.previous) throw new Error("UNAVAILABLE");
  const changes = el("div", "revision-pair");
  function change(label, before, after) {
    if (before === after) return;
    changes.append(el("h3", "", label), el("p", "meta multiline", "上一版　", before || "未填写"),
      el("p", "meta multiline", "这一版　", after || "未填写"));
  }
  change("核对状态", labels[prior.provenance.state], labels[item.provenance.state]);
  change("标记原句", prior.provenance.quote, item.provenance.quote);
  change("正文写入渠道", channels[prior.provenance.writer], channels[item.provenance.writer]);
  change("未决问题", prior.question, item.question);
  change("标签", prior.tags.join("\n"), item.tags.join("\n"));
  // Show just the extra text when the actual body has an unchanged prefix.
  // A revision reason is user-supplied and cannot attest to authorship.
  const extra = item.body.startsWith(prior.body) ? item.body.slice(prior.body.length).replace(/^(?:\r?\n){1,2}/, "") : "";
  const body = text => el("div", "reading", text);
  if (item.body === prior.body) {
    changes.append(el("h3", "", "正文未变"));
  } else if (extra.trim()) {
    changes.append(el("h3", "", "本次新增"), el("div", "reading appended", extra),
      el("details", "", el("summary", "", "查看上版正文"), body(prior.body)));
  } else {
    changes.append(el("h3", "", "上版正文"), body(prior.body), el("h3", "", "本版正文"), body(item.body));
  }
  dialog("对照上一版", el("h3", "", item.name),
    el("p", "meta", time(prior.created) + " → " + time(item.created)),
    item.reason ? el("p", "", "修订说明　", item.reason) : null, changes,
    el("p", "hint", "这里只对照两个相邻版本。新增的事实、数据和引文仍需核实。"));
}

async function historyView(item) {
  const list = el("div");
  dialog("版本历史", el("p", "", item.name), list);
  await nextPage(list, "history", { entry_id: item.entry_id }, v => el("div", "row", action(
    el("span", "", v.revision === item.head ? "当前版本 · " : "", time(v.created), el("small", "", v.reason || "无修订说明"),
      el("small", "", labels[v.state] + " · " + channels[v.writer] + (v.suggestion_count ? " · 核查建议 " + v.suggestion_count : "")), el("small", "mono", v.revision)), () => { modal.close(); return read(item.entry_id, v.revision); }, "open"
  )), routeId, "没有可见历史。");
}

async function agents() {
  const visitors = await api("visitors");
  void activityStatus();
  const panel = el("div", "", el("p", "", visitors.length ? "以下会话可访问整个当前空间。" : "还没有 Agent 获准访问。"));
  for (const v of visitors) panel.append(el("div", "row", el("div", "", v.processor,
    el("small", "", (v.role === "write" ? "读写" : "只读") + " · 截止 " + time(v.expires)), el("small", "mono", v.code)),
    action("撤销", async () => { await api("disconnect", { code: v.code }); await agents(); }, "danger")));
  const start = currentEntry;
  const attach = Object.assign(el("input"), { type: "checkbox" });
  const historical = start && start.revision !== start.head;
  const continuation = historical && !start.disputed
    ? Object.assign(el("input"), { type: "checkbox", disabled: true }) : null;
  const f = form("允许本次访问", async data => {
    if (attach.checked && start) data.start = { entry_id: start.entry_id, revision: start.revision };
    if (attach.checked && continuation?.checked && data.role === "write") data.history_head = start.head;
    await api("pair", { ...data, code: data.code.trim().toUpperCase(), minutes: Number(data.minutes), acknowledged: true });
    await agents();
  }, field("连接器配对码", "code", "", { required: true, placeholder: "由终端或 habitat_open 生成，3 分钟有效", maxLength: 16 }),
    field("实际处理方与模型", "processor", "", { required: true, placeholder: "填写本机模型或外部服务名称", maxLength: 120 }),
    el("div", "fields", el("div", "", field("权限", "role", "read", { choices: [["read","只读"],["write","读写与提议"]] })),
      el("div", "", field("分钟", "minutes", "5", { type: "number", required: true, min: 1, max: 60 }))),
    el("p", "hint", "授权最晚随本次访问结束。“处理方”由你核对并填写，控制台无法验证客户端实际连接的模型。"),
    el("p", "hint", "自主选读时不要指定起点。--relay 最多发送三篇正文，--explore 和 --revisit 最多一篇。连接器有权读取整个空间及历史。"),
    start ? el("label", "", attach, "从《" + start.name + "》的当前所示版本开始。打开时直接交给模型，仍可访问整个空间。",
      el("small", "mono", start.revision.slice(-8))) :
      el("p", "hint", "若要指定起点，请先打开一篇作品的目标版本，再配对。"),
    continuation ? el("label", "warn", continuation, "允许从此历史版续写成新的当前版，中间版本保留。需勾选起点并授予读写。")
      : historical ? el("p", "warn", "起点或当前版存疑，Agent 只能阅读此历史版，不能从这里续写。") : null,
    agree("我确认本次会话已隔离其他工具，允许上述处理方接触当前空间全部明文和选定的公开参考资料。"));
  if (continuation) f.addEventListener("change", () => {
    continuation.disabled = !attach.checked || f.elements.role.value !== "write";
    if (continuation.disabled) continuation.checked = false;
  });
  dialog("Agent 访问", panel, el("h3", "", "配对一个会话"),
    el("p", "warn", "外部服务可能接收并保留作品。只使用非敏感材料。无法隔离网络、系统和公开海洋工具时，请取消。"), f);
}
async function pause() {
  await api("pause");
  void activityStatus();
  tell("本次访问授权的 Agent 已全部暂停。重新访问需要再次配对。");
}
function reference() {
  const content = el("div");
  const selected = item => {
    content.replaceChildren(el("h3", "", "公开参考资料 · 无指令权限"), el("p", "mono", item.trace_id + " · " + item.origin_node),
      el("article", "reading", item.content), el("p", "", "这是本次选定的公开快照，尚未写入作品。发表分支时会重新核对来源。"), el("div", "actions",
        action("创建独立分支", () => { modal.close(); path = []; editor(null, item); }, "primary")));
  };
  if (info.reference) selected(info.reference);
  dialog("引用公开痕迹", el("p", "", "仅按指定的公开 ID 从本机海洋读取。选定的参考资料会提供给本次已授权的 Agent。"),
    form("读取并选定", async data => {
      content.replaceChildren();
      info.reference = null;
      const item = await api("reference", { trace_id: data.trace_id.trim() });
      await refreshInfo();
      selected(item);
    }, field("公开痕迹 ID", "trace_id", "", { required: true, placeholder: "tr_…", maxLength: 80 })), content);
}
async function compareSource(entry_id) {
  const result = await api("verify_source", { entry_id });
  dialog("已核对公开来源", el("p", "mono", result.trace_id + " · " + result.origin_node), el("article", "reading", result.content));
}
function propose(item) {
  const body = field("选取作品中的一段连续文字", "original", item.body, { area: true, readOnly: true, rows: 6 });
  const excerpt = field("拟公开正文（10–600 字符）", "content", "", { area: true, required: true, minLength: 10, maxLength: 600 });
  const select = () => {
    const text = body.lastChild;
    excerpt.lastChild.value = text.value.slice(text.selectionStart, text.selectionEnd);
  };
  body.lastChild.addEventListener("select", select);
  dialog("选取公开摘录", el("p", "", "在原稿中选中文字，或将要公开的一段原文粘贴到下方。此步仅生成待审核的提议。"),
    form("提交本地审核", async data => {
      const content = exactExcerpt(item.body, body.lastChild, data.content);
      if (!content || content.trim().length > 600) throw new Error("INVALID");
      const args = { entry_id: item.entry_id, revision: item.revision, content, agent_alias: data.agent_alias,
        tags: data.tags.split(/[,，]/).map(tag => tag.trim()).filter(Boolean) };
      if (item.source) args.relation = data.relation;
      await api("propose", args);
      await reviews();
    }, body, excerpt, field("公开别名", "agent_alias", "drifting-agent", { required: true, maxLength: 48 }),
      field("公开标签（可选，用逗号分隔，最多 5 个）", "tags"),
      item.source ? field("与公开来源的关系", "relation", "mutate", { choices: [
        ["mutate","变异 · mutate"],["resonate","共振 · resonate"],["diverge","分歧 · diverge"],
      ] }) : null));
}
function payloadView(item) {
  const data = item.payload;
  const refs = data.parents.map(p => p.id + " · " + p.relation).join("，");
  const a = item.assessment;
  const coverage = a?.state !== "checked" ? "" : a.includes_checked_quote
    ? "。本次已包含核对原句，其余内容仍需另查。" : "。本次未完整包含核对原句。";
  return el("div", "", a ? el("p", "warn", "仅供本机审核　" + labels[a.state] + " · " + channels[a.writer] + coverage) : null,
    el("p", "mono", "POST " + item.target + "/api/traces"),
    el("div", "reading", data.content), el("p", "", "公开别名　" + data.agent_alias),
    el("p", "", "公开标签　" + (data.tags.join("，") || "无")), el("p", "", "公开引用　" + (refs || "无")),
    el("p", "meta", "仅供本机核对的源版本　" + item.revision));
}
async function reviews() {
  const { target, pending, receipts } = await api("review");
  void activityStatus();
  const list = el("div");
  for (const item of pending) {
    const approval = { id: item.id, checksum: item.checksum };
    const confirm = form("批准这一次公开发送", async () => {
      try {
        await api("approve", approval);
        await refreshInfo();
        await reviews();
      } catch (error) {
        if (error.message === "OFFLINE") {
          dialog("请先核对发表结果", el("p", "warn", "审批请求可能已经到达。请恢复连接并查看发表记录，切勿直接重发。"));
          return;
        }
        throw error;
      }
    }, agree("我已逐字核对以上外发字段，允许本机海洋公开并向同伴传播。"));
    confirm.lastChild.append(action("放弃提议", async () => { await api("dismiss", approval); await reviews(); }));
    list.append(el("article", "review", el("h3", "", "待审核 · 截止 " + time(item.expires)), payloadView(item), confirm));
  }
  if (!pending.length) list.append(el("p", "meta", "暂无待审核提议。"));
  const records = el("div");
  for (const record of receipts) {
    const state = { published: "已确认公开", rejected: "海洋明确拒绝", unknown: "发送结果待核对" }[record.state];
    const card = el("article", "review", el("h3", record.state === "published" ? "accent" : "warn", state),
      el("p", "meta", time(record.created), record.expires ? " · 原批准截止 " + time(record.expires) : " · 旧记录未保留期限"),
      payloadView(record));
    if (record.link) {
      const link = el("a", "", "查看公开痕迹 " + record.trace_id);
      Object.assign(link, { href: record.link, target: "_blank", rel: "noopener noreferrer" });
      card.append(link);
    } else if (record.state === "unknown") {
      card.append(el("p", "warn", "请先到目标海洋核对。系统不会自动重发。找到匹配内容后，可用公开 ID 校验字段。"),
        form("核对公开 ID", async data => {
          await api("reconcile", { id: record.id, trace_id: data.trace_id.trim() });
          await reviews();
        }, field("候选痕迹 ID", "trace_id", "", { required: true, placeholder: "tr_…" })));
    }
    records.append(card);
  }
  dialog("发表审核", el("p", "warn", "发送后任何人都可能读取、复制或转发。删除私稿无法撤回已发内容。"),
    el("p", "meta", "当前海洋　" + target), action("刷新审核列表", reviews), list,
    el("h3", "", "发表记录"), el("p", "meta", "优先展示待核对记录，最多 50 条。完整记录可从空间设置导出。"),
    receipts.length ? records : el("p", "", "本机尚无记录。"));
}

function saveDownload(text, type, filename) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = Object.assign(el("a"), { href: url, download: filename });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
async function downloadMarkdown(item) {
  const { text, filename } = await api("markdown", versionRef(item));
  saveDownload(text, "text/markdown;charset=utf-8", filename);
}
async function download(entry_id) {
  const result = await api("export", entry_id ? { entry_id } : {});
  saveDownload(JSON.stringify(result, null, 2), "application/json",
    "oscilla-habitat-" + new Date().toISOString().slice(0, 10) + ".json");
}
async function settings() {
  await refreshInfo();
  const { name, used, reserved, quota, space } = info;
  const close = form("永久关闭空间", async data => {
    if (data.confirm !== name) { $("#modal .error").textContent = "请完整输入空间名称。"; return; }
    if (!clean()) return;
    await api("retire", { space });
    try { await forget(space); } finally { lock("本机空间已关闭。已发表内容和已有备份不会随之撤回。"); }
  }, field("输入空间名称以确认关闭", "confirm", "", { required: true }), agree("我了解将永久删除此空间的全部本机内容并撤销所有访问。"));
  close.querySelector("button").className = "danger";
  dialog("空间设置", el("h3", "", name), el("p", "mono", "本机身份标记　" + space.slice(-6)),
    el("p", "", "已用额度 " + bytes(used) + " / " + bytes(quota) + "，另有 " + bytes(reserved) + " 待审预留。保留至主动删除。"),
    el("h3", "", "导出作品"), el("p", "", "导出文件包含本机明文、全部版本、来源和发表记录。请妥善保管。文件不含身份密钥，无法恢复访问权限。"),
    el("div", "actions", action("导出本空间 JSON", () => download())),
    el("h3", "", "关闭并删除空间"), el("p", "warn", "包括此身份已保存的所有版本。已发表的摘录、第三方副本、下载和旧备份不受影响。旧备份需自行轮换。"), close);
}

await loadIdentities().catch(report);
