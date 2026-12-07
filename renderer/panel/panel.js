import { $, itemId, applyTheme, fmtPrice, fmtPct, toneOf, esc } from '../shared/core.js';

const st = window.sideTick;

window.addEventListener('error', (e) => { window.__err = `${e.message} @${e.filename}:${e.lineno}`; });
window.addEventListener('unhandledrejection', (e) => { window.__err = String(e.reason && e.reason.message ? e.reason.message : e.reason); });

const state = {
  config: null,
  snapshot: new Map(),
  bounds: { x: 0, y: 0, width: 288, height: 620 },
  frame: null,
  ctxId: null,
  settingsOpen: false,
  addOpen: false,
  luma: null,
  update: null
};

const nodeById = new Map();

const PHASE_TEXT = {
  trading: '实时',
  auction: '竞价',
  lunch: '午休',
  night: '夜盘',
  after: '收盘',
  closed: '休市'
};

/* ---------------- 文字深浅：跟着桌面亮度走 ----------------
   卡片是全透明的，字直接浮在桌面上。主题选的是"常规底色偏好"，
   但壁纸可能是纯白或纯黑，固定字色在极端背景下必然失效。
   主进程每 1.6s 采一条竖向亮度曲线（0-255），这里按元素所在的 y 区间取均值：
   浅色主题在很暗的背景上翻成浅字，深色主题在很亮的背景上翻成深字，其余保持主题原样。 */
function themeInk() {
  return document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
}

function lumaOf(top, bottom) {
  const rows = state.luma;
  if (!rows || !rows.length) return null;
  const h = document.documentElement.clientHeight || 1;
  const a = Math.max(0, Math.floor((top / h) * rows.length));
  const b = Math.min(rows.length - 1, Math.floor((bottom / h) * rows.length));
  let sum = 0;
  let n = 0;
  for (let i = a; i <= b; i++) {
    sum += rows[i];
    n++;
  }
  return n ? sum / n : null;
}

function applyInk(el, top, bottom) {
  if (!el) return;
  const v = lumaOf(top, bottom);
  if (v === null) {
    if (el.dataset.ink) delete el.dataset.ink;
    return;
  }
  const base = themeInk();
  let ink = base;
  if (base === 'dark' && v < 96) ink = 'light';   // 深字落在暗背景上 → 翻成浅字
  if (base === 'light' && v > 166) ink = 'dark';  // 浅字落在亮背景上 → 翻成深字
  if (el.dataset.ink !== ink) el.dataset.ink = ink;
}

function paintInk() {
  for (const el of document.querySelectorAll('.card, .p-head, .groups, .p-foot')) {
    const r = el.getBoundingClientRect();
    applyInk(el, r.top, r.bottom);
  }
}

/* ---------------- 外观 ---------------- */
function applyAppearance(cfg) {
  const a = cfg.appearance;
  const root = document.documentElement;
  applyTheme(cfg); // 主题 / 涨跌配色（dark|light，red-up|green-up）
  // 透明度语义：0 = 不透明，100 = 完全透明（不铺任何色）
  root.style.setProperty('--tint-alpha', String(1 - (a.opacity ?? 45) / 100));
  // 模糊度语义：0 = 不模糊（实时透明，不贴图），100 = 全模糊（40px 磨砂）
  root.style.setProperty('--blur', `${(((a.blur ?? 0) / 100) * 40).toFixed(1)}px`);

  const list = $('list');
  list.classList.toggle('compact', a.density === 'compact');
  list.classList.toggle('comfort', a.density === 'comfort');

  $('r-opacity').value = a.opacity ?? 45;
  $('v-opacity').textContent = `${a.opacity ?? 45}%`;
  $('r-blur').value = a.blur ?? 0;
  $('v-blur').textContent = String(a.blur ?? 0);
  $('s-theme').value = a.theme || 'system';
  $('s-scheme').value = a.scheme || 'red-up';
  $('s-density').value = a.density || 'standard';
  $('v-glass').textContent = (a.blur ?? 0) >= 5 ? `磨砂 ${Math.round(a.blur ?? 0)}%` : '实时透明';
  $('sw-flash').classList.toggle('on', a.flash !== false);
  paintFrame();
}

function applyBehavior(cfg) {
  const b = cfg.behavior;
  $('r-poll').value = (b.pollInterval ?? 1500) / 1000;
  $('v-poll').textContent = `${((b.pollInterval ?? 1500) / 1000).toFixed(1)}s`;
  $('r-hide').value = b.autoHideDelay ?? 900;
  $('v-hide').textContent = `${b.autoHideDelay ?? 900}ms`;
  $('sw-pin').classList.toggle('on', !!b.pinned);
  $('sw-login').classList.toggle('on', !!b.launchAtLogin);
}

/** 数据源选择：选项与说明都来自主进程下发的 sourceList，前端不硬编码能力表 */
function applyDataSource(cfg) {
  const list = cfg.sourceList || [];
  const sel = $('s-source');
  const cur = cfg.dataSource || 'tencent';
  if (sel.options.length !== list.length) {
    sel.innerHTML = list.map((s) => `<option value="${s.id}">${s.label}</option>`).join('');
  }
  sel.value = cur;
  const def = list.find((s) => s.id === cur);
  // 说明行优先写这家的短板，宽 214 的面板塞不下"能力 + 短板"两段话
  $('h-source').textContent = def ? (def.limit || def.note) : '';
}

/** 指标参数回显：主进程已做过范围收敛，这里只负责显示 */
function applyIndicators(cfg) {
  const ind = cfg.indicators || {};
  const set = (id, v) => { const el = $(id); if (el) el.value = Array.isArray(v) ? v.join(',') : ''; };
  set('i-ma', ind.ma || [5, 10, 20, 60]);
  set('i-macd', ind.macd || [12, 26, 9]);
  set('i-kdj', ind.kdj || [9, 3, 3]);
  set('i-rsi', ind.rsi || [6, 12, 24]);
  set('i-boll', ind.boll || [20, 2]);
  set('i-vol', ind.vol || [5, 10]);
}

/* ---------------- 软件更新 ---------------- */
function setUpdateActions(actions) {
  const box = $('update-actions');
  if (!box) return;
  box.innerHTML = '';
  for (const [label, action] of actions) {
    const btn = document.createElement('button');
    btn.className = 'btn';
    btn.textContent = label;
    btn.dataset.updateAction = action;
    box.appendChild(btn);
  }
}

/**
 * 更新状态展示。主进程给的是完整状态快照，不在前端推断版本高低，
 * 这样 portable / dev / 自动下载中的边界只维护一份。
 */
function applyUpdateState(u) {
  if (!u) return;
  state.update = u;
  const version = u.currentVersion || '0.0.0';
  $('app-version').textContent = `v${version}`;
  $('v-version').textContent = `v${version}`;
  $('sw-update-check').classList.toggle('on', u.autoCheck !== false);
  $('sw-update-download').classList.toggle('on', u.autoDownload !== false);
  $('sw-update-install').classList.toggle('on', u.installOnQuit !== false);

  const progress = $('update-progress');
  const bar = progress.querySelector('i');
  const status = u.status;
  const latest = u.latestVersion ? `v${u.latestVersion}` : '';
  const isDownloading = status === 'downloading';
  progress.hidden = !isDownloading;
  bar.style.width = `${Math.max(0, Math.min(100, Number(u.progress) || 0))}%`;

  let text = '';
  let actions = [];
  if (u.portable) {
    text = '绿色版不支持静默自替换；可下载安装版覆盖，配置会保留。';
    actions = [['下载新版本', 'release']];
  } else if (status === 'disabled') {
    text = u.disabledReason === 'dev'
      ? '开发模式不检查更新；打包成 NSIS 安装版后可用。'
      : u.disabledReason === 'unavailable'
        ? '更新组件缺失，请重新安装 SideTick。'
        : '当前版本不支持在线更新。';
    actions = [['查看发布页', 'release']];
  } else if (status === 'checking') {
    text = '正在检查更新…';
  } else if (status === 'available') {
    text = u.skipped
      ? `已跳过 ${latest}，仍可手动下载。`
      : `发现新版本 ${latest}，可下载更新。`;
    actions = [
      ['下载更新', 'download'],
      ['跳过此版本', 'skip'],
      ['查看说明', 'release']
    ];
    if (u.skipped) actions = [['下载此版本', 'download'], ['查看说明', 'release']];
  } else if (status === 'downloading') {
    text = `正在下载 ${latest} · ${Math.round(Number(u.progress) || 0)}%`;
  } else if (status === 'ready') {
    text = u.installOnQuit === false
      ? `${latest} 已下载，点击“重启并更新”完成安装。`
      : `${latest} 已下载，退出 SideTick 时自动安装。`;
    actions = [['重启并更新', 'install']];
  } else if (status === 'installing') {
    text = '正在安装更新，应用即将退出…';
  } else if (status === 'error') {
    text = `检查更新失败：${u.error?.message || '请稍后重试'}`;
    actions = [['重试', 'check'], ['查看发布页', 'release']];
  } else if (u.skipped && latest) {
    text = `已跳过 ${latest}。`;
    actions = [['下载此版本', 'download'], ['查看说明', 'release']];
  } else {
    text = u.lastCheckedAt ? '当前已是最新版本。' : '尚未检查更新。';
  }

  $('h-update').textContent = text;
  setUpdateActions(actions);

  const checkBtn = $('btn-update-check');
  checkBtn.textContent = u.portable ? '下载' : status === 'checking' ? '检查中…' : '检查';
  checkBtn.disabled = !u.portable && (
    ['checking', 'downloading', 'installing'].includes(status) ||
    (status === 'disabled' && u.disabledReason === 'dev')
  );
}

/* ---------------- 背景 ---------------- */
function paintPosition() {
  const bg = $('bg');
  if (!state.frame) return;
  const b = state.bounds;
  bg.style.backgroundPosition = `${-b.x + 32}px ${-b.y + 32}px`;
}

/* 模糊半径：0 = 实时透明不铺图，> 0 才用抓屏做磨砂 */
function blurPx() {
  return ((state.config?.appearance?.blur ?? 0) / 100) * 40;
}

/* 模糊度接近 0 时不铺任何抓屏图：窗口本身透明，桌面是什么样就什么样 */
function paintFrame() {
  const bg = $('bg');
  const f = state.frame;
  if (!f || blurPx() < 1.5) {
    bg.style.backgroundImage = 'none';
    window.__bg = 'transparent';
    return;
  }
  bg.style.backgroundImage = `url(${f.dataUrl})`;
  bg.style.backgroundSize = `${f.displayWidth}px ${f.displayHeight}px`;
  paintPosition();
  window.__bg = `${f.width}x${f.height}@${state.bounds.x},${state.bounds.y}`;
}

/** 新抓屏帧到达：只给磨砂底图用 */
function deliverFrame(frame) {
  state.frame = frame;
  paintFrame();
}

/* ---------------- 列表 ---------------- */
function createCard(w) {
  const el = document.createElement('div');
  el.className = 'card';
  el.dataset.id = itemId(w);
  el.innerHTML = `
    <button class="kill" title="从本组删除">×</button>
    <div class="r1"><span class="code"></span><span class="chg num"></span></div>
    <div class="r2"><span class="name"></span><span class="price num"></span></div>`;
  el.addEventListener('click', () => {
    const snap = state.snapshot.get(el.dataset.id);
    // 当前数据源不支持的品种：不出详情，避免进去看到一片空白
    if (snap && snap.status === 'unsupported') return;
    const w2 = state.config.watchlist.find((x) => itemId(x) === el.dataset.id);
    if (!w2) return;
    const r = el.getBoundingClientRect();
    st.openDetail({ item: w2, anchor: { x: r.left, y: r.top } });
  });
  el.querySelector('.kill').addEventListener('click', async (e) => {
    e.stopPropagation();
    const list = (state.config.watchlist || []).filter((x) => itemId(x) !== el.dataset.id);
    state.config = await st.setConfig({ watchlist: list });
    await st.requestQuotes();
    render();
  });
  el.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    showCtx(e.clientX, e.clientY, el.dataset.id);
  });
  return el;
}

function updateCard(el, w, snap) {
  const id = itemId(w);
  const prev = el.dataset.price ? Number(el.dataset.price) : null;

  el.querySelector('.code').textContent = w.market === 'futures' ? w.code : w.code;
  el.querySelector('.name').textContent = snap?.name || w.name || w.code;

  const priceEl = el.querySelector('.price');
  const chgEl = el.querySelector('.chg');
  const price = snap?.price;
  const pct = snap?.changePct;

  // 数据源不支持：压暗卡片、写明原因，不显示过期价格
  const locked = snap && snap.status === 'unsupported';
  el.classList.toggle('locked', !!locked);
  el.title = locked ? (snap.message || '当前数据源不支持该品种') : '';

  if (locked) {
    priceEl.textContent = '—';
    chgEl.textContent = '不支持';
    chgEl.className = 'chg num flat';
    delete el.dataset.price;
    return;
  }

  priceEl.textContent = fmtPrice(price, w.market);
  chgEl.textContent = fmtPct(pct);
  chgEl.className = `chg num ${toneOf(pct)}`;

  if (snap?.stale) el.style.opacity = '0.72';
  else el.style.opacity = '';

  if (state.config?.appearance?.flash !== false && prev !== null && Number.isFinite(price) && price !== prev) {
    el.classList.remove('flash-up', 'flash-down');
    void el.offsetWidth;
    el.classList.add(price > prev ? 'flash-up' : 'flash-down');
    setTimeout(() => el.classList.remove('flash-up', 'flash-down'), 220);
  }
  if (Number.isFinite(price)) el.dataset.price = String(price);
}

function render() {
  renderGroups();
  const list = $('list');
  const items = state.config?.watchlist || [];
  const nodes = [];

  for (const w of items) {
    const id = itemId(w);
    let el = nodeById.get(id);
    if (!el) {
      el = createCard(w);
      nodeById.set(id, el);
    }
    updateCard(el, w, state.snapshot.get(id));
    nodes.push(el);
  }

  for (const [id, el] of nodeById) {
    if (!items.some((w) => itemId(w) === id)) {
      el.remove();
      nodeById.delete(id);
    }
  }

  nodes.forEach((el, i) => {
    if (list.children[i] !== el) list.insertBefore(el, list.children[i] || null);
  });

  $('count').textContent = `${items.length} 个标的`;
  $('v-count').textContent = String(items.length);
  $('empty').hidden = items.length > 0;
  requestAnimationFrame(paintInk);
}

/* ---------------- 分组 ---------------- */
function renderGroups() {
  const box = $('groups');
  box.innerHTML = '';
  const gs = state.config?.groups || [];
  const active = state.config?.activeGroup;

  for (const g of gs) {
    const b = document.createElement('button');
    b.className = 'gtab' + (g.id === active ? ' on' : '');
    b.textContent = g.name;
    b.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (g.id === state.config.activeGroup) return;
      state.config = await st.setConfig({ activeGroup: g.id });
      await st.requestQuotes();
      render();
    });
    box.appendChild(b);
  }

  const add = document.createElement('button');
  add.className = 'gtab add';
  add.title = '分组管理';
  add.textContent = '＋';
  add.addEventListener('click', (e) => {
    e.stopPropagation();
    st.openGroups();
  });
  box.appendChild(add);
}

/* ---------------- 行情 ---------------- */
function mergeSnapshot(list) {
  for (const q of list) {
    const prev = state.snapshot.get(q.id);
    state.snapshot.set(q.id, prev ? { ...prev, ...q } : q);
  }
  for (const [id, el] of nodeById) {
    const w = state.config?.watchlist.find((x) => itemId(x) === id);
    if (w) updateCard(el, w, state.snapshot.get(id));
  }
}

function updateStatus(s) {
  const el = $('status');
  const offline = !s.online;
  el.classList.toggle('off', offline);
  el.classList.toggle('stale', !offline && s.failCount > 0);
  $('status-text').textContent = offline ? '重连中' : (PHASE_TEXT[s.phase] || '实时');
}

/* ---------------- 设置 ---------------- */
let saveTimer = null;
function scheduleSave(patch) {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    state.config = await st.setConfig(patch);
  }, 260);
}

function bindSettings() {
  $('btn-settings').addEventListener('click', () => openSheet('settings'));
  $('btn-collapse').addEventListener('click', () => st.action('hide'));

  $('r-opacity').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    document.documentElement.style.setProperty('--tint-alpha', String(1 - v / 100));
    $('v-opacity').textContent = `${v}%`;
    scheduleSave({ appearance: { opacity: v } });
  });

  $('r-blur').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    document.documentElement.style.setProperty('--blur', `${((v / 100) * 40).toFixed(1)}px`);
    $('v-blur').textContent = String(v);
    if (state.config) state.config.appearance.blur = v;
    $('v-glass').textContent = v >= 5 ? `磨砂 ${v}%` : '实时透明';
    paintFrame();
    scheduleSave({ appearance: { blur: v } });
  });

  $('sw-flash').addEventListener('click', async () => {
    const next = state.config.appearance.flash === false;
    state.config = await st.setConfig({ appearance: { flash: next } });
    $('sw-flash').classList.toggle('on', next);
  });

  $('s-theme').addEventListener('change', async (e) => {
    document.documentElement.dataset.theme = e.target.value;
    state.config = await st.setConfig({ appearance: { theme: e.target.value } });
  });

  $('s-scheme').addEventListener('change', async (e) => {
    document.documentElement.dataset.scheme = e.target.value;
    state.config = await st.setConfig({ appearance: { scheme: e.target.value } });
  });

  $('s-density').addEventListener('change', async (e) => {
    const list = $('list');
    list.classList.toggle('compact', e.target.value === 'compact');
    list.classList.toggle('comfort', e.target.value === 'comfort');
    state.config = await st.setConfig({ appearance: { density: e.target.value } });
  });

  // 切数据源：主进程会清详情缓存并全量重拉；这里先回显说明，再等配置广播
  $('s-source').addEventListener('change', async (e) => {
    const id = e.target.value;
    const def = (state.config.sourceList || []).find((s) => s.id === id);
    $('h-source').textContent = def ? (def.limit || def.note) : '';
    state.config = await st.setConfig({ dataSource: id });
    render();
  });

  $('r-poll').addEventListener('input', (e) => {
    const v = Number(e.target.value) * 1000;
    $('v-poll').textContent = `${Number(e.target.value).toFixed(1)}s`;
    scheduleSave({ behavior: { pollInterval: v } });
  });

  $('r-hide').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    $('v-hide').textContent = `${v}ms`;
    scheduleSave({ behavior: { autoHideDelay: v } });
  });

  $('sw-pin').addEventListener('click', async () => {
    const next = !state.config.behavior.pinned;
    $('sw-pin').classList.toggle('on', next);
    state.config = await st.setConfig({ behavior: { pinned: next } });
  });

  // 开机自启：主进程负责真正写注册表，这里只回显状态
  $('sw-login').addEventListener('click', async () => {
    const next = !state.config.behavior.launchAtLogin;
    $('sw-login').classList.toggle('on', next);
    state.config = await st.setConfig({ behavior: { launchAtLogin: next } });
    $('sw-login').classList.toggle('on', !!state.config.behavior.launchAtLogin);
  });

  // 更新开关：先即时回显，再等主进程把 UpdateService 的新状态广播回来
  for (const [id, key] of [
    ['sw-update-check', 'autoCheck'],
    ['sw-update-download', 'autoDownload'],
    ['sw-update-install', 'installOnQuit']
  ]) {
    $(id).addEventListener('click', async () => {
      const current = state.config.updates && state.config.updates[key] !== false;
      const next = !current;
      $(id).classList.toggle('on', next);
      state.config = await st.setConfig({ updates: { [key]: next } });
    });
  }

  $('btn-update-check').addEventListener('click', async () => {
    if (!st.updates) return;
    const u = state.update;
    if (u?.portable) return st.updates.openRelease();
    if (u?.status === 'disabled') return;
    await st.updates.check();
  });

  $('update-actions').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-update-action]');
    if (!btn || !st.updates) return;
    const action = btn.dataset.updateAction;
    if (action === 'download') await st.updates.download();
    else if (action === 'install') st.updates.install();
    else if (action === 'skip') await st.updates.skip(state.update?.latestVersion);
    else if (action === 'release') await st.updates.openRelease();
    else if (action === 'check') await st.updates.check();
  });

  $('btn-export').addEventListener('click', async () => {
    const text = JSON.stringify(state.config, null, 2);
    try {
      await navigator.clipboard.writeText(text);
      $('btn-export').textContent = '已复制';
      setTimeout(() => ($('btn-export').textContent = '导出配置'), 1500);
    } catch {
      $('btn-export').textContent = '复制失败';
    }
  });

  // 指标参数：失焦或回车时解析，主进程会做范围收敛并广播给详情窗
  const fields = [
    ['i-ma', 'ma'], ['i-macd', 'macd'], ['i-kdj', 'kdj'],
    ['i-rsi', 'rsi'], ['i-boll', 'boll'], ['i-vol', 'vol']
  ];
  for (const [id, key] of fields) {
    $(id).addEventListener('change', async () => {
      const arr = $(id).value.split(/[,，\s]+/).map(Number).filter((n) => Number.isFinite(n));
      if (!arr.length) {
        $('h-ind').textContent = '至少要填一个数字，已保留原值';
        applyIndicators(state.config);
        return;
      }
      state.config = await st.setConfig({ indicators: { [key]: arr } });
      applyIndicators(state.config);
      $('h-ind').textContent = '改完自动保存，详情窗即时生效';
    });
  }

  $('btn-quit').addEventListener('click', () => st.action('quit'));
}

/* ---------------- 添加自选 ---------------- */
let searchTimer = null;
let searchSeq = 0;
let lastResults = [];

function scheduleSearch(kw, delay = 300) {
  if (searchTimer) clearTimeout(searchTimer);
  const value = String(kw || '').trim();
  if (!value) {
    searchSeq += 1;
    lastResults = [];
    renderResults([]);
    return;
  }
  searchTimer = setTimeout(async () => {
    const seq = ++searchSeq;
    let rows = [];
    try { rows = await st.search(value); } catch { rows = []; }
    // 快速输入时只认最后一次请求，避免旧结果覆盖新结果
    if (seq !== searchSeq) return;
    lastResults = rows || [];
    renderResults(lastResults);
  }, delay);
}

function bindAdd() {
  $('btn-add').addEventListener('click', () => {
    openSheet('add');
    setTimeout(() => $('search-input').focus(), 120);
  });

  $('search-input').addEventListener('input', (e) => {
    scheduleSearch(e.target.value);
  });

  $('search-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && lastResults.length) addItem(lastResults[0]);
    if (e.key === 'Escape') closeSheets();
  });

  $('results').addEventListener('click', (e) => {
    const row = e.target.closest('.res');
    if (!row || row.classList.contains('done')) return;
    const idx = Number(row.dataset.idx);
    addItem(lastResults[idx]);
  });
}

function sameItem(w, r) {
  if (itemId(w) === itemId(r)) return true;
  // 同一板块可能一边是 881155、一边是 BK0475，按已解析的源代码判重
  const thsCode = String(r.codes?.ths || '').replace(/^bk_/i, '');
  const emCode = String(r.emSecid || '').split('.').pop();
  if (thsCode && String(w.code) === thsCode) return true;
  if (emCode && String(w.code) === emCode) return true;
  if (r.codes && r.codes.ths && w.thscode === r.codes.ths) return true;
  if (r.emSecid && w.emSecid === r.emSecid) return true;
  return false;
}

function renderResults(rows) {
  const box = $('results');
  box.innerHTML = rows.map((r, i) => {
    const added = (state.config?.watchlist || []).some((w) => sameItem(w, r));
    const type = r.assetType || r.market;
    const tag = type === 'index' ? '指数'
      : type === 'futures' ? '期货'
        : type === 'board' ? '板块'
          : (r.exchange || 'A股');
    return `<div class="res${added ? ' done' : ''}" data-idx="${i}">
      <span class="rc">${esc(r.code)}</span>
      <span class="rn">${esc(r.name)}</span>
      <span class="tag">${esc(tag)}</span>
      <span class="plus">${added ? '已添加' : '＋'}</span>
    </div>`;
  }).join('');
}

async function addItem(r) {
  if (!r) return;
  const list = [...(state.config.watchlist || [])];
  if (list.some((w) => sameItem(w, r))) return;
  const type = r.assetType || r.market;
  const item = { market: type, code: r.code, name: r.name };
  // 搜索阶段已经解析出的源代码原样保存，normalize() 不再二次猜
  if (r.emSecid) item.emSecid = r.emSecid;
  if (r.thscode) item.thscode = r.thscode;
  if (r.codes) item.codes = r.codes;
  list.push(item);
  state.config = await st.setConfig({ watchlist: list });
  await st.requestQuotes();
  render();
  renderResults(lastResults);
  $('search-input').value = '';
  closeSheets();
}

/* ---------------- 右键菜单 ---------------- */
function showCtx(x, y, id) {
  state.ctxId = id;
  const menu = $('ctxmenu');
  menu.classList.add('show');
  const w = menu.offsetWidth || 104;
  menu.style.left = `${Math.min(x, window.innerWidth - w - 4)}px`;
  menu.style.top = `${Math.min(y, window.innerHeight - 40)}px`;
}

function hideCtx() {
  $('ctxmenu').classList.remove('show');
  state.ctxId = null;
}

$('ctx-del').addEventListener('click', async () => {
  const id = state.ctxId;
  hideCtx();
  if (!id) return;
  const list = (state.config.watchlist || []).filter((w) => itemId(w) !== id);
  state.config = await st.setConfig({ watchlist: list });
  await st.requestQuotes();
  render();
});

/* ---------------- sheet ---------------- */
function openSheet(name) {
  closeSheets();
  state.settingsOpen = name === 'settings';
  state.addOpen = name === 'add';
  $(`sheet-${name}`).classList.add('open');
}

function closeSheets() {
  state.settingsOpen = false;
  state.addOpen = false;
  $('sheet-settings').classList.remove('open');
  $('sheet-add').classList.remove('open');
}

/* ---------------- 初始化 ---------------- */
function bindGlobal() {
  document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', closeSheets));
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#ctxmenu')) hideCtx();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (state.settingsOpen || state.addOpen) closeSheets();
      else st.action('hide');
    }
  });
  window.addEventListener('blur', () => hideCtx());
}

function tickClock() {
  const d = new Date();
  $('clock').textContent = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

async function init() {
  if (!st) { window.__err = 'sideTick API missing (preload not loaded)'; return; }
  state.config = await st.getConfig();
  applyAppearance(state.config);
  applyBehavior(state.config);
  applyDataSource(state.config);
  applyIndicators(state.config);

  if (st.updates) {
    st.updates.onState(applyUpdateState);
    applyUpdateState(await st.updates.getState());
  }

  const snap = await st.getSnapshot();
  if (Array.isArray(snap)) mergeSnapshot(snap);
  render();

  bindSettings();
  bindAdd();
  bindGlobal();
  tickClock();
  setInterval(tickClock, 1000);

  st.onQuotes((payload) => {
    if (Array.isArray(payload)) mergeSnapshot(payload);
    else if (payload?.status) updateStatus(payload.status);
  });

  st.onConfig((cfg) => {
    const prevSource = state.config?.dataSource;
    state.config = cfg;
    applyAppearance(cfg);
    applyBehavior(cfg);
    applyDataSource(cfg);
    applyIndicators(cfg);
    render();
    // 加自选面板开着时切数据源：用新源重跑当前关键词
    if (prevSource && cfg.dataSource !== prevSource && $('sheet-add').classList.contains('open')) {
      scheduleSearch($('search-input').value, 0);
    }
  });

  st.onFrame((frame) => deliverFrame(frame));

  st.onLuma((payload) => {
    state.luma = payload && payload.rows ? payload.rows : null;
    paintInk();
  });

  window.addEventListener('resize', paintInk);
  const body = document.querySelector('.p-body');
  if (body) body.addEventListener('scroll', () => requestAnimationFrame(paintInk), { passive: true });

  const last = await st.getLastFrame();
  if (last) {
    deliverFrame(last);
  }

  const b = await st.getPanelBounds();
  if (b) {
    state.bounds = b;
    paintPosition();
  }

  st.onPanelState(({ bounds, state: panelState }) => {
    state.bounds = bounds || state.bounds;
    paintPosition();
    if (panelState === 'hidden') closeSheets();
  });

  // 首次把窗口位置同步过来
  const bg = $('bg');
  bg.style.backgroundColor = 'transparent';
}

init();
