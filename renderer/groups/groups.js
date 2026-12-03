import { $, itemId, applyTheme } from '../shared/core.js';

const st = window.sideTick;

const state = {
  config: null,
  mode: 'create' // create | rename
};

function groups() {
  return state.config?.groups || [];
}

function activeId() {
  return state.config?.activeGroup;
}

function activeGroup() {
  return groups().find((g) => g.id === activeId()) || groups()[0] || null;
}

function renderTabs() {
  const box = $('g-tabs');
  box.innerHTML = '';
  for (const g of groups()) {
    const b = document.createElement('button');
    b.className = 'tab' + (g.id === activeId() ? ' on' : '');
    const label = document.createElement('span');
    label.textContent = g.name;
    b.appendChild(label);
    const n = document.createElement('span');
    n.className = 'n';
    n.textContent = String((g.items || []).length);
    b.appendChild(n);
    b.addEventListener('click', async () => {
      if (g.id === activeId()) return;
      state.config = await st.setConfig({ activeGroup: g.id });
      render();
    });
    box.appendChild(b);
  }
}

function renderList() {
  const list = $('g-list');
  list.innerHTML = '';
  const g = activeGroup();
  const items = (g && g.items) || [];
  if (!items.length) {
    const p = document.createElement('div');
    p.className = 'row';
    p.style.justifyContent = 'center';
    p.style.color = 'var(--text-tertiary)';
    p.style.fontFamily = 'var(--font-cn)';
    p.style.fontSize = '11px';
    p.textContent = '这个分组还没有自选';
    list.appendChild(p);
  }
  for (const w of items) {
    const row = document.createElement('div');
    row.className = 'row';

    const nm = document.createElement('span');
    nm.className = 'nm';
    nm.textContent = w.name || w.code;

    const cd = document.createElement('span');
    cd.className = 'cd';
    cd.textContent = String(w.code || '') + (w.market === 'futures' ? ' · 期货' : '');

    const kill = document.createElement('button');
    kill.className = 'kill';
    kill.title = '从本组删除';
    kill.textContent = '×';
    kill.addEventListener('click', async () => {
      const gs = groups().map((x) => (
        x.id === activeId()
          ? { ...x, items: (x.items || []).filter((it) => itemId(it) !== itemId(w)) }
          : x
      ));
      state.config = await st.setConfig({ groups: gs });
      await st.requestQuotes();
      render();
    });

    row.append(nm, cd, kill);
    list.appendChild(row);
  }
  $('g-count').textContent = `${items.length} 个自选`;
}

function render() {
  renderTabs();
  renderList();
  const g = activeGroup();
  if (g) {
    $('g-name').placeholder = `${g.name} · 输入新名字`;
    $('g-count').textContent = `${(g.items || []).length} 个自选`;
  }
}

async function createGroup(name) {
  const nid = `g${Date.now().toString(36)}`;
  const gs = [...groups(), { id: nid, name, items: [] }];
  state.config = await st.setConfig({ groups: gs, activeGroup: nid });
  render();
}

async function renameGroup(name) {
  const gs = groups().map((g) => (g.id === activeId() ? { ...g, name } : g));
  state.config = await st.setConfig({ groups: gs });
  render();
}

async function deleteGroup() {
  if (groups().length <= 1) return;
  const gs = groups().filter((g) => g.id !== activeId());
  state.config = await st.setConfig({ groups: gs, activeGroup: gs[0].id });
  render();
}

function bind() {
  $('g-close').addEventListener('click', () => st.closeGroups());

  $('g-do').addEventListener('click', async () => {
    const name = $('g-name').value.trim();
    if (!name) return;
    if (state.mode === 'rename') {
      await renameGroup(name.slice(0, 12));
    } else {
      await createGroup(name.slice(0, 12));
    }
    $('g-name').value = '';
    setMode('create');
  });

  $('g-rename').addEventListener('click', () => {
    const g = activeGroup();
    if (!g) return;
    $('g-name').value = g.name;
    $('g-name').focus();
    $('g-name').select();
    setMode('rename');
  });

  $('g-del').addEventListener('click', () => deleteGroup());

  $('g-name').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('g-do').click();
  });
}

function setMode(mode) {
  state.mode = mode;
  $('g-do').textContent = mode === 'rename' ? '保存' : '新建';
}

async function init() {
  state.config = await st.getConfig();
  applyTheme(state.config);
  bind();
  setMode('create');
  render();
  st.onConfig((cfg) => {
    state.config = cfg;
    render();
  });
}

init();
