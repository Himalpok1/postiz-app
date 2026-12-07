// PostvixFork tracker UI. All user text is inserted as text nodes, never as HTML.

/* ---------- DOM helpers ---------- */
const SVG_NS = 'http://www.w3.org/2000/svg';
const $ = (sel) => document.querySelector(sel);

function apply(el, props, kids) {
  let value;
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'value') value = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'checked' || k === 'disabled' || k === 'selected' || k === 'required') el[k] = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(Infinity).filter((c) => c != null && c !== false));
  if (value !== undefined) el.value = value;
  return el;
}
const h = (tag, props, ...kids) => apply(document.createElement(tag), props, kids);
const s = (tag, props, ...kids) => apply(document.createElementNS(SVG_NS, tag), props, kids);
const fill = (el, ...kids) => el.replaceChildren(...kids.flat(Infinity).filter((c) => c != null && c !== false));

const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `id-${Date.now()}-${Math.random().toString(36).slice(2)}`);
const nowIso = () => new Date().toISOString();
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/* ---------- Dates ---------- */
const pad = (n) => String(n).padStart(2, '0');
const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const isoDay = (iso) => { const d = new Date(iso); return Number.isNaN(+d) ? null : dayKey(d); };
const parseDay = (key) => { const [y, m, d] = String(key).split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1); };
const today = () => dayKey(new Date());
const dayDiff = (a, b) => Math.round((parseDay(b) - parseDay(a)) / 86400000);
const fmtDay = (key, opts = {}) => {
  const d = parseDay(key);
  const withYear = opts.year || d.getFullYear() !== new Date().getFullYear();
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' } : {}) });
};
const relDay = (key) => {
  const diff = dayDiff(key, today());
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return fmtDay(key);
};

/* ---------- Vocabulary ---------- */
const HEALTH = {
  unset: { label: 'Not assessed', icon: 'unset' },
  on_track: { label: 'On track', icon: 'good' },
  at_risk: { label: 'At risk', icon: 'warning' },
  off_track: { label: 'Off track', icon: 'critical' },
};
const COLUMNS = [
  { id: 'todo', label: 'To do' },
  { id: 'doing', label: 'In progress' },
  { id: 'blocked', label: 'Blocked', icon: 'critical' },
  { id: 'done', label: 'Done', icon: 'good' },
];
const STATUS_LABEL = { todo: 'To do', doing: 'In progress', blocked: 'Blocked', done: 'Done', later: 'Parked for later' };
const TYPE_LABEL = { task: 'Task', bug: 'Bug', decision: 'Decision', risk: 'Risk' };
const PRIORITY_LABEL = { high: 'High', normal: 'Normal', low: 'Low' };
const PRIORITY_ORDER = { high: 0, normal: 1, low: 2 };
const NEXT_ACTION = { todo: ['Start', 'doing'], doing: ['Done', 'done'], blocked: ['Unblock', 'doing'], done: ['Reopen', 'todo'] };
const SECTIONS = [
  ['going', 'How is it going?'],
  ['process', "What's the process?"],
  ['where', 'Where are we?'],
  ['achieved', 'What have we achieved?'],
  ['planning', 'What are we planning?'],
  ['work', 'What do we have to work on?'],
];

function icon(kind) {
  const color = { good: 'var(--good)', warning: 'var(--warning)', serious: 'var(--serious)', critical: 'var(--critical)', unset: 'var(--axis)' }[kind];
  const paths = {
    good: [s('circle', { cx: 8, cy: 8, r: 7, style: `fill:${color}` }), s('path', { d: 'M4.8 8.2l2.2 2.2 4.2-4.6', style: 'fill:none;stroke:#fff;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round' })],
    warning: [s('path', { d: 'M8 1.4L15.2 14H.8z', style: `fill:${color};stroke:${color};stroke-width:1.2;stroke-linejoin:round` }), s('path', { d: 'M8 6v3.6M8 11.6v.2', style: 'fill:none;stroke:#0b0b0b;stroke-width:1.6;stroke-linecap:round' })],
    critical: [s('path', { d: 'M5 1h6l4 4v6l-4 4H5l-4-4V5z', style: `fill:${color}` }), s('path', { d: 'M5.6 5.6l4.8 4.8M10.4 5.6l-4.8 4.8', style: 'fill:none;stroke:#fff;stroke-width:1.7;stroke-linecap:round' })],
    unset: [s('circle', { cx: 8, cy: 8, r: 6.2, style: `fill:none;stroke:${color};stroke-width:1.6` }), s('path', { d: 'M5.2 8h5.6', style: `fill:none;stroke:${color};stroke-width:1.6;stroke-linecap:round` })],
  };
  return s('svg', { class: 'status-icon', viewBox: '0 0 16 16', 'aria-hidden': 'true' }, paths[kind]);
}
const closeGlyph = () => s('svg', { width: 12, height: 12, viewBox: '0 0 12 12', 'aria-hidden': 'true' }, s('path', { d: 'M2.5 2.5l7 7M9.5 2.5l-7 7', style: 'fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round' }));

/* ---------- State and sync ---------- */
let state = null;
let etag = null;
let repo = null;
let dragging = false;
const ui = { stageId: null, showTable: false, showAllAchieved: false, search: '', priority: '', type: '', active: 'going' };
const pending = [];
let flushing = false;
let lastError = null;
let mutationCount = 0;

function normalize(st) {
  st.project = { name: 'PostvixFork', summary: '', startedAt: today(), focus: '', processCustomized: false, setupDismissed: false, ...st.project };
  st.project.health = { status: 'unset', note: '', setAt: null, ...st.project.health };
  if (!HEALTH[st.project.health.status]) st.project.health.status = 'unset';
  st.stages.forEach((x) => { x.id ||= uid(); x.criteria ||= []; x.criteria.forEach((c) => { c.id ||= uid(); }); });
  if (!st.stages.some((x) => x.id === st.currentStageId)) st.currentStageId = st.stages[0].id;
  st.milestones.forEach((m) => { m.id ||= uid(); });
  st.items.forEach((i) => {
    i.id ||= uid();
    i.status = STATUS_LABEL[i.status] ? i.status : 'todo';
    i.type = TYPE_LABEL[i.type] ? i.type : 'task';
    i.priority = PRIORITY_LABEL[i.priority] ? i.priority : 'normal';
    i.createdAt ||= nowIso();
    if (i.status === 'done') i.doneAt ||= nowIso();
  });
  st.log.forEach((l) => { l.id ||= uid(); });
  return st;
}

function setSync(kind, text) {
  const el = $('#sync');
  el.dataset.state = kind;
  el.textContent = text;
}
function setBanner(text) {
  const el = $('#banner');
  el.hidden = !text;
  el.textContent = text || '';
}

// Returns the latest state, or null when nothing changed. Callers decide whether to adopt it.
async function loadState(conditional) {
  const res = await fetch('/api/state', { headers: conditional && etag ? { 'If-None-Match': etag } : {} });
  if (res.status === 304) return null;
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `Server returned ${res.status}`);
  }
  const data = normalize(await res.json());
  return { data, etag: res.headers.get('ETag') };
}
function adopt(loaded) {
  state = loaded.data;
  etag = loaded.etag;
}

function mutate(fn) {
  mutationCount += 1;
  fn(state);
  pending.push(fn);
  render();
  flush();
}

async function flush() {
  if (flushing) return;
  flushing = true;
  setSync('saving', 'Saving');
  let conflicts = 0;
  while (pending.length) {
    const batchSize = pending.length;
    try {
      const res = await fetch('/api/state', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'If-Match': etag || '' },
        body: JSON.stringify(state),
      });
      if (res.status === 412) {
        // The file changed underneath us: take the latest and replay our edits on top.
        if (++conflicts > 5) throw new Error('Too many conflicting edits');
        const replay = pending.slice();
        adopt(await loadState(false));
        replay.forEach((fn) => fn(state));
        render();
        continue;
      }
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `Server returned ${res.status}`);
      etag = res.headers.get('ETag');
      pending.splice(0, batchSize);
      lastError = null;
      setBanner('');
    } catch (err) {
      lastError = err;
      setSync('error', 'Not saved');
      setBanner(`Your latest change is not saved yet: ${err.message}. It will retry automatically while this page stays open.`);
      flushing = false;
      return;
    }
  }
  flushing = false;
  setSync('saved', 'Saved locally');
}

async function poll() {
  if (document.hidden || dragging) return;
  if (pending.length) { if (!flushing) flush(); return; }
  try {
    const seen = mutationCount;
    const loaded = await loadState(true);
    // Ignore a response that started before an edit, or it would erase that edit.
    if (loaded && seen === mutationCount && !pending.length && !flushing) { adopt(loaded); render(); }
    if (lastError || !$('#sync').dataset.state || $('#sync').dataset.state === 'error') setSync('saved', 'Saved locally');
    lastError = null;
    setBanner('');
  } catch (err) {
    lastError = err;
    setSync('error', 'Disconnected');
    setBanner(/valid/.test(err.message)
      ? `${err.message}. Fix the file or restore it, and this page will reload it.`
      : 'Cannot reach the tracker server. Start it again with dashboard/start.command.');
  }
}

async function pollRepo() {
  if (document.hidden) return;
  try {
    const res = await fetch('/api/repo');
    if (!res.ok) return;
    const next = await res.json();
    if (JSON.stringify(next) !== JSON.stringify(repo)) {
      repo = next;
      if (state && !dragging) { renderSetup(); renderWhere(); }
    }
  } catch { /* poll() already reports a lost connection */ }
}

/* ---------- Derived data ---------- */
function derive() {
  const items = state.items;
  const active = items.filter((i) => i.status !== 'later');
  const by = (st) => items.filter((i) => i.status === st);
  const openMs = state.milestones.filter((m) => !m.completedAt)
    .sort((a, b) => (a.targetDate || '9999').localeCompare(b.targetDate || '9999'));
  const overdue = openMs.filter((m) => m.targetDate && m.targetDate < today());
  const curIdx = Math.max(0, state.stages.findIndex((x) => x.id === state.currentStageId));
  return {
    active,
    todo: by('todo'),
    doing: by('doing'),
    blocked: by('blocked'),
    done: by('done'),
    later: by('later'),
    openMs,
    overdue,
    curIdx,
    cur: state.stages[curIdx],
    day: Math.max(0, dayDiff(state.project.startedAt, today())) + 1,
  };
}

function stageState(stage, i, curIdx) {
  if (i < curIdx) return 'done';
  if (i > curIdx) return 'upcoming';
  return stage.completedAt ? 'done' : 'current';
}

function achievements() {
  const list = [];
  state.items.filter((i) => i.status === 'done' && i.doneAt).forEach((i) => list.push({ at: i.doneAt, kind: TYPE_LABEL[i.type], text: i.title, open: () => itemDialog(i.id) }));
  state.milestones.filter((m) => m.completedAt).forEach((m) => list.push({ at: m.completedAt, kind: 'Milestone', text: m.title, open: () => milestoneDialog(m.id) }));
  state.stages.filter((x) => x.completedAt).forEach((x) => list.push({ at: x.completedAt, kind: 'Stage', text: `${x.name} stage complete` }));
  state.log.filter((l) => l.kind === 'win').forEach((l) => list.push({ at: l.at, kind: 'Note', text: l.text, remove: l.id }));
  return list.sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

function setStatus(item, status) {
  item.status = status;
  if (status === 'doing' && !item.startedAt) item.startedAt = nowIso();
  if (status === 'done') item.doneAt ||= nowIso();
  else item.doneAt = null;
}

/* ---------- Render ---------- */
function snapshotInputs() {
  const drafts = {};
  document.querySelectorAll('main [data-draft]').forEach((el) => { if (el.value) drafts[el.dataset.draft] = el.value; });
  const active = document.activeElement;
  let focus = null;
  if (active?.dataset?.key) {
    focus = { key: active.dataset.key };
    if (active.matches('input[type=text], input[type=search], textarea')) {
      Object.assign(focus, { value: active.value, start: active.selectionStart, end: active.selectionEnd });
    }
  }
  return { drafts, focus };
}
function restoreInputs({ drafts, focus }) {
  document.querySelectorAll('main [data-draft]').forEach((el) => { if (drafts[el.dataset.draft] && !el.value) el.value = drafts[el.dataset.draft]; });
  if (!focus) return;
  const el = document.querySelector(`[data-key="${CSS.escape(focus.key)}"]`);
  if (!el) return;
  el.focus({ preventScroll: true });
  if (focus.value !== undefined) { el.value = focus.value; try { el.setSelectionRange(focus.start, focus.end); } catch { /* not a text range */ } }
}

function render() {
  if (!state) return;
  const snap = snapshotInputs();
  document.title = `${state.project.name} Tracker`;
  renderNav();
  renderMasthead();
  renderSetup();
  renderBrief();
  renderGoing();
  renderProcess();
  renderWhere();
  renderAchieved();
  renderPlanning();
  renderWork();
  restoreInputs(snap);
}

function sectionHead(id, question, answer, action) {
  const num = pad(SECTIONS.findIndex(([k]) => k === id) + 1);
  return h('header', { class: 'sec-head' },
    h('span', { class: 'sec-num', 'aria-hidden': 'true' }, num),
    h('h2', { id: `h-${id}` }, question),
    h('p', { class: 'sec-answer' }, answer),
    action && h('div', { class: 'sec-action' }, action));
}

function renderNav() {
  const d = derive();
  const openWork = d.todo.length + d.doing.length + d.blocked.length;
  const counts = { process: `${d.curIdx + 1}/${state.stages.length}`, where: d.doing.length || '', achieved: achievements().length || '', planning: d.openMs.length || '', work: openWork || '' };
  $('#nav').replaceChildren(...SECTIONS.map(([id, label], i) => h('li', {},
    h('a', { href: `#${id}`, 'data-section': id, 'aria-current': ui.active === id ? 'true' : null },
      h('span', { class: 'nav-num', 'aria-hidden': 'true' }, pad(i + 1)),
      h('span', {}, label),
      h('span', { class: 'nav-count' }, counts[id] ?? '')))));
}

function renderMasthead() {
  const d = derive();
  const { name, summary, startedAt } = state.project;
  fill($('#masthead'),
    h('div', {},
      h('h1', {}, name),
      h('p', { class: 'summary' },
        h('button', { type: 'button', class: `summary-btn${summary ? '' : ' unset'}`, 'data-key': 'summary', onClick: summaryDialog },
          summary || 'Add a one-line description of what this project is'))),
    h('div', { class: 'mast-side' },
      h('p', { class: 'mast-date' }, h('strong', {}, `Day ${d.day}`), `Started ${fmtDay(startedAt, { year: true })}`),
      h('button', { type: 'button', class: 'btn primary', 'data-key': 'add-item', title: 'Add a work item (N)', onClick: () => itemDialog() }, 'Add work item ', h('kbd', { 'aria-hidden': 'true' }, 'N'))));
}

function renderSetup() {
  const host = $('#setup');
  const hasGit = repo?.git?.isRepo;
  const steps = [
    { done: !!state.project.summary, label: 'Describe the project', run: summaryDialog },
    { done: state.milestones.length > 0, label: 'Set the first milestone', run: () => milestoneDialog() },
    { done: state.items.length > 0, label: 'Add the first work item', run: () => itemDialog() },
    { done: !!state.project.focus, label: 'Say what the focus is now', run: focusDialog },
    { done: !!hasGit, label: 'Turn this folder into a git repo', cmd: 'git init' },
  ];
  if (state.project.setupDismissed || steps.every((x) => x.done)) { host.replaceChildren(); return; }
  host.replaceChildren(h('div', { class: 'setup' },
    h('div', { class: 'setup-head' },
      h('h2', {}, `Get the tracker started: ${steps.filter((x) => x.done).length} of ${steps.length}`),
      h('button', { type: 'button', class: 'link-btn', onClick: () => mutate((st) => { st.project.setupDismissed = true; }) }, 'Hide')),
    h('ol', {}, steps.map((st) => h('li', { class: st.done ? 'done' : null },
      h('span', { class: 'setup-check', 'aria-hidden': 'true' }, st.done ? s('svg', { width: 10, height: 10, viewBox: '0 0 10 10' }, s('path', { d: 'M2 5.2l2 2 4-4.4', style: 'fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round' })) : null),
      st.done ? h('span', {}, st.label, h('span', { class: 'visually-hidden' }, ' (done)'))
        : st.cmd ? h('span', { class: 'cmd' }, st.label, ': ', h('code', {}, st.cmd))
          : h('button', { type: 'button', class: 'setup-action', onClick: st.run }, st.label))))));
}

function tile(label, value, sub, opts = {}) {
  return h('div', { class: 'tile' },
    h('div', { class: 'tile-label' }, label),
    h('div', { class: `tile-value${opts.text ? ' text' : ''}` }, opts.icon && icon(opts.icon), value),
    sub && h('div', { class: 'tile-sub' }, opts.subIcon && icon(opts.subIcon), sub));
}

function renderBrief() {
  const d = derive();
  const health = HEALTH[state.project.health.status];
  const total = d.active.length;
  const pct = total ? Math.round((d.done.length / total) * 100) : 0;
  const next = d.openMs[0];
  fill($('#brief'),
    tile('Status', health.label, state.project.health.setAt ? `Updated ${relDay(isoDay(state.project.health.setAt)).toLowerCase()}` : 'Set it in section 01', { text: true, icon: health.icon }),
    tile('Stage', d.cur.name, `${d.curIdx + 1} of ${state.stages.length}`, { text: true }),
    tile('Work done', total ? `${d.done.length} of ${total}` : '0', total ? `${pct}% complete` : 'No work items yet'),
    tile('In progress', String(d.doing.length), d.blocked.length ? `${d.blocked.length} blocked` : 'None blocked', d.blocked.length ? { subIcon: 'critical' } : {}),
    tile('Next milestone', next ? next.title : 'None set', next ? (next.targetDate ? dueText(next.targetDate) : 'No date') : 'Add one in section 05', { text: true }));
}

function dueText(key) {
  const diff = dayDiff(today(), key);
  if (diff < 0) return `Overdue by ${plural(-diff, 'day')}`;
  if (diff === 0) return 'Due today';
  if (diff === 1) return 'Due tomorrow';
  return `Due in ${diff} days, ${fmtDay(key)}`;
}

/* 01 How is it going */
function renderGoing() {
  const d = derive();
  const { health } = state.project;
  const parts = [];
  parts.push(health.status === 'unset' ? 'Status has not been assessed yet.' : `${HEALTH[health.status].label}${health.note ? `: ${health.note.replace(/[.!?]*$/, '')}.` : '.'}`);
  if (d.active.length) {
    parts.push(`${d.done.length} of ${plural(d.active.length, 'work item')} done${d.blocked.length ? `, ${d.blocked.length} blocked` : ''}.`);
  } else parts.push('No work is being tracked yet.');

  const warnings = [];
  if (health.status === 'on_track' || health.status === 'unset') {
    if (d.blocked.length) warnings.push(plural(d.blocked.length, 'blocked item'));
    if (d.overdue.length) warnings.push(plural(d.overdue.length, 'overdue milestone'));
  }

  const updates = state.log.filter((l) => l.kind !== 'win').sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 6);

  const statusPanel = h('div', { class: 'panel' },
    h('h3', { class: 'panel-title', id: 'health-label' }, 'Status'),
    h('fieldset', { class: 'segmented', 'aria-labelledby': 'health-label' },
      ['on_track', 'at_risk', 'off_track'].map((key) => h('label', { class: 'seg' },
        h('input', {
          type: 'radio', name: 'health', value: key, 'data-key': `health-${key}`, checked: health.status === key,
          onChange: () => mutate((st) => { st.project.health.status = key; st.project.health.setAt = nowIso(); }),
        }),
        icon(HEALTH[key].icon), HEALTH[key].label))),
    h('div', { class: 'health-note' },
      h('label', { for: 'health-note' }, 'Why this status?'),
      h('input', {
        id: 'health-note', class: 'input', type: 'text', 'data-key': 'health-note', value: health.note, placeholder: 'One line of context',
        onChange: (e) => { const v = e.target.value.trim(); mutate((st) => { st.project.health.note = v; }); },
      })),
    warnings.length ? h('p', { class: 'hint' }, icon('warning'), h('span', {}, `Worth checking: ${warnings.join(' and ')}.`)) : null);

  const logPanel = h('div', { class: 'panel' },
    h('h3', { class: 'panel-title' }, 'Updates'),
    h('form', {
      class: 'inline-form', style: 'margin-top:10px',
      onSubmit: (e) => {
        e.preventDefault();
        const input = e.target.elements.text;
        const text = input.value.trim();
        if (!text) return;
        input.value = '';
        const entry = { id: uid(), kind: 'update', text, at: nowIso() };
        mutate((st) => { st.log.push(entry); });
      },
    },
    h('label', { class: 'visually-hidden', for: 'update-text' }, 'Post an update'),
    h('input', { id: 'update-text', name: 'text', class: 'input', type: 'text', placeholder: 'What happened?', 'data-key': 'update-text', 'data-draft': 'update' }),
    h('button', { class: 'btn', type: 'submit' }, 'Post')),
    updates.length ? h('ul', { class: 'log-list' }, updates.map((l) => h('li', { class: 'log-row' },
      h('span', { class: 'log-date' }, relDay(isoDay(l.at) || today())),
      h('span', { class: 'log-text' }, l.text),
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Delete update: ${l.text}`, onClick: () => removeLog(l.id, 'Update deleted') }, closeGlyph())))) : null);

  fill($('#going'),
    sectionHead('going', 'How is it going?', parts.join(' ')),
    h('div', { class: 'grid-2' }, statusPanel, h('div', { class: 'stack' }, chartPanel(), logPanel)));
  drawChart();
}

function removeLog(id, message) {
  const entry = state.log.find((l) => l.id === id);
  if (!entry) return;
  mutate((st) => { st.log = st.log.filter((l) => l.id !== id); });
  toast(message, () => mutate((st) => { st.log.push(entry); }));
}

/* Chart: cumulative work added vs completed, one axis, two series */
function trendData() {
  const items = state.items.filter((i) => i.status !== 'later');
  if (!items.length) return null;
  const end = today();
  let start = state.project.startedAt;
  items.forEach((i) => { const k = isoDay(i.createdAt); if (k && k < start) start = k; });
  const added = new Map();
  const done = new Map();
  items.forEach((i) => {
    const a = isoDay(i.createdAt) || start;
    added.set(a, (added.get(a) || 0) + 1);
    if (i.doneAt) { const k = isoDay(i.doneAt) || end; done.set(k, (done.get(k) || 0) + 1); }
  });
  const out = [];
  let a = 0;
  let c = 0;
  for (let cursor = parseDay(start); dayKey(cursor) <= end; cursor.setDate(cursor.getDate() + 1)) {
    const k = dayKey(cursor);
    a += added.get(k) || 0;
    c += done.get(k) || 0;
    out.push({ day: k, added: a, completed: c });
  }
  return out;
}

const SERIES = [
  { key: 'added', label: 'Added', color: 'var(--series-1)' },
  { key: 'completed', label: 'Completed', color: 'var(--series-2)' },
];
let chartObserver = null;

function chartPanel() {
  const data = trendData();
  const panel = h('div', { class: 'panel', id: 'chart-panel' });
  const head = h('div', { class: 'chart-head' }, h('h3', { class: 'panel-title' }, 'Work added vs completed'));
  if (!data || data.length < 2) {
    const last = data?.[data.length - 1];
    panel.append(head, h('div', { class: 'empty', style: 'margin-top:12px' },
      h('strong', {}, 'No trend yet'),
      last ? `Today: ${last.added} added, ${last.completed} completed. The line starts once there are two days of history.`
        : 'The trend appears once work items are on the board and there are two days of history.'));
    return panel;
  }
  head.append(
    h('div', { class: 'legend' }, SERIES.map((x) => h('span', {}, h('i', { class: 'line-key', style: `color:${x.color}` }), x.label))),
    h('button', { type: 'button', class: 'link-btn', 'data-key': 'chart-table', style: 'font-size:13px', 'aria-expanded': String(ui.showTable), onClick: () => { ui.showTable = !ui.showTable; renderGoing(); } }, ui.showTable ? 'Hide table' : 'Show table'));
  panel.append(head, h('div', { class: 'chart-wrap', id: 'chart' }));
  if (ui.showTable) {
    panel.append(h('div', { class: 'chart-table' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Date'), SERIES.map((x) => h('th', { scope: 'col' }, x.label)))),
      h('tbody', {}, data.slice().reverse().map((row) => h('tr', {}, h('td', {}, fmtDay(row.day)), SERIES.map((x) => h('td', {}, row[x.key]))))))));
  }
  return panel;
}

function niceTicks(max) {
  const raw = Math.max(1, max) / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = Math.max(1, [1, 2, 5, 10].map((m) => m * mag).find((x) => x >= raw));
  const ticks = [];
  for (let v = 0; v <= max || ticks.length < 2; v += step) ticks.push(v);
  if (ticks[ticks.length - 1] < max) ticks.push(ticks[ticks.length - 1] + step);
  return ticks;
}

function drawChart() {
  const wrap = $('#chart');
  chartObserver?.disconnect();
  if (!wrap) return;
  const data = trendData();
  let lastWidth = 0;
  const paint = () => {
    const W = Math.round(wrap.clientWidth);
    if (!W || W === lastWidth) return;
    lastWidth = W;
    const H = 230;
    const m = { top: 10, right: 92, bottom: 26, left: 30 };
    const iw = W - m.left - m.right;
    const ih = H - m.top - m.bottom;
    const ticks = niceTicks(Math.max(...data.map((r) => r.added)));
    const yMax = ticks[ticks.length - 1];
    const x = (i) => m.left + (data.length === 1 ? 0 : (i / (data.length - 1)) * iw);
    const y = (v) => m.top + ih - (v / yMax) * ih;
    const tickEvery = Math.max(1, Math.ceil(data.length / Math.max(2, Math.floor(iw / 80))));
    const xLabels = data.map((r, i) => ({ r, i })).filter(({ i }) => (data.length - 1 - i) % tickEvery === 0);

    const lastRow = data[data.length - 1];
    const endY = { added: y(lastRow.added), completed: y(lastRow.completed) };
    if (Math.abs(endY.added - endY.completed) < 16) {
      const mid = (endY.added + endY.completed) / 2;
      endY.added = mid - 8;
      endY.completed = mid + 8;
    }

    const crossLine = s('line', { y1: m.top, y2: m.top + ih, style: 'stroke:var(--axis);stroke-width:1', visibility: 'hidden' });
    const dots = SERIES.map((ser) => s('circle', { r: 4, visibility: 'hidden', style: `fill:${ser.color};stroke:var(--surface);stroke-width:2` }));
    const tip = h('div', { class: 'chart-tip', hidden: true });

    const svg = s('svg', {
      viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', tabindex: 0,
      'aria-label': `Work added and completed from ${fmtDay(data[0].day)} to ${fmtDay(lastRow.day)}. Now ${lastRow.added} added, ${lastRow.completed} completed. Use arrow keys to read each day.`,
    },
    ticks.map((t) => [
      s('line', { x1: m.left, x2: m.left + iw, y1: y(t), y2: y(t), style: `stroke:${t === 0 ? 'var(--axis)' : 'var(--grid)'};stroke-width:1` }),
      s('text', { x: m.left - 8, y: y(t) + 4, 'text-anchor': 'end' }, String(t)),
    ]),
    xLabels.map(({ r, i }) => s('text', { x: x(i), y: H - 8, 'text-anchor': i === 0 ? 'start' : i === data.length - 1 ? 'end' : 'middle' }, fmtDay(r.day))),
    SERIES.map((ser) => s('polyline', {
      points: data.map((r, i) => `${x(i).toFixed(1)},${y(r[ser.key]).toFixed(1)}`).join(' '),
      style: `fill:none;stroke:${ser.color};stroke-width:2;stroke-linejoin:round;stroke-linecap:round`,
    })),
    SERIES.map((ser) => s('circle', { cx: x(data.length - 1), cy: y(lastRow[ser.key]), r: 4, style: `fill:${ser.color};stroke:var(--surface);stroke-width:2` })),
    SERIES.map((ser) => s('text', { class: 'direct', x: x(data.length - 1) + 9, y: endY[ser.key] + 4 }, `${ser.label} ${lastRow[ser.key]}`)),
    crossLine, dots);

    const show = (idx) => {
      const row = data[idx];
      crossLine.setAttribute('x1', x(idx));
      crossLine.setAttribute('x2', x(idx));
      crossLine.setAttribute('visibility', 'visible');
      SERIES.forEach((ser, n) => {
        dots[n].setAttribute('cx', x(idx));
        dots[n].setAttribute('cy', y(row[ser.key]));
        dots[n].setAttribute('visibility', 'visible');
      });
      tip.replaceChildren(
        h('div', { class: 'tip-day' }, fmtDay(row.day, { year: true })),
        ...SERIES.map((ser) => h('div', { class: 'tip-row' }, h('i', { class: 'line-key', style: `color:${ser.color}` }), h('b', {}, String(row[ser.key])), h('span', {}, ser.label))));
      tip.hidden = false;
      const tw = tip.offsetWidth;
      const px = x(idx) + 12 + tw > W ? x(idx) - 12 - tw : x(idx) + 12;
      tip.style.left = `${Math.max(0, px)}px`;
      tip.style.top = `${m.top}px`;
      activeIdx = idx;
    };
    const hide = () => {
      crossLine.setAttribute('visibility', 'hidden');
      dots.forEach((dot) => dot.setAttribute('visibility', 'hidden'));
      tip.hidden = true;
    };
    let activeIdx = data.length - 1;

    svg.addEventListener('pointermove', (e) => {
      const rect = svg.getBoundingClientRect();
      const px = ((e.clientX - rect.left) / rect.width) * W;
      show(Math.max(0, Math.min(data.length - 1, Math.round(((px - m.left) / iw) * (data.length - 1)))));
    });
    svg.addEventListener('pointerleave', () => { if (document.activeElement !== svg) hide(); });
    svg.addEventListener('focus', () => show(activeIdx));
    svg.addEventListener('blur', hide);
    svg.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft') { e.preventDefault(); show(Math.max(0, activeIdx - 1)); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); show(Math.min(data.length - 1, activeIdx + 1)); }
      else if (e.key === 'Home') { e.preventDefault(); show(0); }
      else if (e.key === 'End') { e.preventDefault(); show(data.length - 1); }
      else if (e.key === 'Escape') hide();
    });
    wrap.replaceChildren(svg, tip);
  };
  chartObserver = new ResizeObserver(paint);
  chartObserver.observe(wrap);
  paint();
}

/* 02 Process */
function renderProcess() {
  const d = derive();
  const selected = state.stages.find((x) => x.id === ui.stageId) || d.cur;
  const selIdx = state.stages.indexOf(selected);
  const selState = stageState(selected, selIdx, d.curIdx);
  const checksDone = d.cur.criteria.filter((c) => c.done).length;
  const answer = `${plural(state.stages.length, 'stage')}, worked through in order. We are in ${d.cur.name}, with ${checksDone} of ${plural(d.cur.criteria.length, 'check')} complete.${state.project.processCustomized ? '' : ' This is a starter process, so edit any stage to match how you actually work.'}`;

  const openChecks = selected.criteria.filter((c) => !c.done).length;
  const next = state.stages[selIdx + 1];
  const actions = [];
  if (selState === 'current') {
    actions.push(h('button', {
      type: 'button', class: 'btn primary', 'data-key': 'complete-stage',
      onClick: () => {
        const id = selected.id;
        const at = nowIso();
        mutate((st) => {
          const i = st.stages.findIndex((x) => x.id === id);
          if (i < 0) return;
          st.stages[i].completedAt = at;
          if (st.stages[i + 1]) st.currentStageId = st.stages[i + 1].id;
        });
        ui.stageId = null;
        render();
      },
    }, next ? `Complete and move to ${next.name}` : 'Complete final stage'));
  } else {
    actions.push(h('button', {
      type: 'button', class: 'btn', 'data-key': 'make-current',
      onClick: () => {
        const id = selected.id;
        mutate((st) => {
          const i = st.stages.findIndex((x) => x.id === id);
          if (i < 0) return;
          st.currentStageId = id;
          st.stages.forEach((x, n) => { if (n >= i) x.completedAt = null; });
        });
      },
    }, selState === 'done' && selIdx === d.curIdx ? 'Reopen this stage' : selIdx < d.curIdx ? 'Go back to this stage' : 'Jump to this stage'));
  }
  actions.push(h('button', { type: 'button', class: 'btn', 'data-key': 'edit-stage', onClick: () => stageDialog(selected.id) }, 'Edit'));
  const move = (dir) => {
    const id = selected.id;
    mutate((st) => {
      const i = st.stages.findIndex((x) => x.id === id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= st.stages.length) return;
      [st.stages[i], st.stages[j]] = [st.stages[j], st.stages[i]];
      st.project.processCustomized = true;
    });
  };
  if (selIdx > 0) actions.push(h('button', { type: 'button', class: 'btn quiet', 'data-key': 'stage-earlier', onClick: () => move(-1) }, 'Move earlier'));
  if (selIdx < state.stages.length - 1) actions.push(h('button', { type: 'button', class: 'btn quiet', 'data-key': 'stage-later', onClick: () => move(1) }, 'Move later'));

  fill($('#process'),
    sectionHead('process', "What's the process?", answer, h('button', { type: 'button', class: 'btn', 'data-key': 'add-stage', onClick: () => stageDialog() }, 'Add stage')),
    h('div', { class: 'rail-steps' }, state.stages.map((x, i) => {
      const st = stageState(x, i, d.curIdx);
      const doneCount = x.criteria.filter((c) => c.done).length;
      const label = st === 'current' ? 'Current' : st === 'done' ? 'Done' : 'Upcoming';
      return h('button', {
        type: 'button', class: 'step', 'data-state': st, 'data-key': `step-${x.id}`, 'aria-pressed': String(x.id === selected.id),
        onClick: () => { ui.stageId = x.id; renderProcess(); },
      },
      h('span', { class: 'step-num' }, pad(i + 1)),
      h('span', { class: 'step-name' }, x.name),
      h('span', { class: 'step-meta' }, x.criteria.length ? `${label}, ${doneCount}/${x.criteria.length}` : label));
    })),
    h('div', { class: 'panel stage-panel' },
      h('div', {},
        h('h3', {}, selected.name),
        h('p', { class: 'stage-goal' }, selected.goal || 'No goal written for this stage.'),
        selState === 'current' && openChecks ? h('p', { class: 'panel-note', style: 'margin-top:10px' }, `${plural(openChecks, 'check')} still open.`) : null,
        h('div', { class: 'stage-actions' }, actions)),
      h('div', {},
        h('h4', { class: 'panel-title', style: 'margin:0 0 4px' }, 'Done when'),
        selected.criteria.length ? h('div', {}, selected.criteria.map((c) => h('label', { class: 'check' },
          h('input', {
            type: 'checkbox', checked: c.done, 'data-key': `crit-${c.id}`,
            onChange: (e) => {
              const val = e.target.checked;
              const stageId = selected.id;
              const critId = c.id;
              mutate((st) => { const hit = st.stages.find((x) => x.id === stageId)?.criteria.find((z) => z.id === critId); if (hit) hit.done = val; });
            },
          }),
          h('span', {}, c.text)))) : h('p', { class: 'panel-note' }, 'No checks yet. Use Edit to add them.'))),
    h('div', { class: 'flow', 'aria-label': 'How a work item moves' },
      'Each work item moves through',
      h('span', { class: 'flow-tag' }, 'To do'), '→', h('span', { class: 'flow-tag' }, 'In progress'), '→', h('span', { class: 'flow-tag' }, 'Done'),
      'and then appears under achievements.'));
}

/* 03 Where are we */
function renderWhere() {
  const d = derive();
  const answer = `Stage ${d.curIdx + 1} of ${state.stages.length}: ${d.cur.name}. ${d.doing.length ? `${plural(d.doing.length, 'item')} in progress` : 'Nothing in progress'}${d.blocked.length ? `, ${d.blocked.length} blocked` : ''}.`;
  const miniRow = (i) => h('li', { class: 'mini-row' },
    h('button', { type: 'button', class: 'mini-open', 'data-key': `mini-${i.id}`, onClick: () => itemDialog(i.id) }, i.title),
    i.status === 'blocked' ? h('span', { style: 'display:inline-flex;gap:5px;align-items:center;font-size:12.5px;white-space:nowrap' }, icon('critical'), 'Blocked') : null);
  const now = h('div', { class: 'panel' },
    h('div', { class: 'panel-head' }, h('h3', { class: 'panel-title' }, 'Current focus'), h('button', { type: 'button', class: 'btn small', 'data-key': 'edit-focus', onClick: focusDialog }, state.project.focus ? 'Change' : 'Set focus')),
    h('p', { class: `focus-text${state.project.focus ? '' : ' none'}` }, state.project.focus || 'No focus set. Write the one thing that matters most right now.'),
    h('h3', { class: 'panel-title', style: 'margin-top:18px' }, 'Active work'),
    d.doing.length || d.blocked.length
      ? h('ul', { class: 'mini-list' }, [...d.blocked, ...d.doing].map(miniRow))
      : h('p', { class: 'panel-note', style: 'margin-top:4px' }, 'Nothing is in progress. Start an item from the board below.'));

  fill($('#where'), sectionHead('where', 'Where are we?', answer), h('div', { class: 'grid-eq' }, now, folderPanel()));
}

function folderPanel() {
  const panel = h('div', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h3', { class: 'panel-title' }, 'This folder, live'), h('span', { class: 'panel-note' }, 'Excludes dashboard/')));
  if (!repo) { panel.append(h('p', { class: 'panel-note', style: 'margin-top:8px' }, 'Reading the folder.')); return panel; }
  const g = repo.git;
  const facts = [
    ['Files', repo.truncated ? `${repo.files}+` : String(repo.files)],
    ['Commits', g.isRepo ? String(g.commitCount) : 'None'],
    ['Branch', g.isRepo ? (g.branch || 'Detached') : 'No repo', true],
    ['Last change', repo.lastModified ? relDay(isoDay(repo.lastModified)) : 'None', true],
  ];
  if (g.isRepo) facts.splice(2, 0, ['Uncommitted', String(g.uncommitted)]);
  panel.append(h('dl', { class: 'fact-grid', style: 'margin-bottom:0' }, facts.map(([k, v, text]) => h('div', { class: 'fact' }, h('dt', {}, k), h('dd', { class: text ? 'text' : null }, v)))));
  if (repo.topTypes.length) {
    panel.append(h('p', { class: 'panel-note', style: 'margin-top:12px' }, `Mostly ${repo.topTypes.map((t) => `${t.ext} (${t.count})`).join(', ')}`));
  }
  if (g.isRepo && g.commits.length) {
    panel.append(h('h3', { class: 'panel-title', style: 'margin:18px 0 6px' }, 'Recent commits'),
      h('ul', {}, g.commits.map((c) => h('li', { class: 'commit' }, h('code', {}, c.hash), h('span', {}, c.subject), h('time', { datetime: c.at }, relDay(isoDay(c.at) || today()))))));
  } else if (!repo.files) {
    panel.append(h('p', { class: 'hint', style: 'margin-top:14px' }, h('span', {}, 'No project code here yet. These numbers will update on their own as code is added.')));
  }
  return panel;
}

/* 04 Achieved */
function renderAchieved() {
  const all = achievements();
  const latest = all[0];
  const answer = all.length ? `${plural(all.length, 'thing')} recorded. Most recent: ${latest.text}` : 'Nothing recorded yet.';
  const limit = ui.showAllAchieved ? all.length : 20;
  const shown = all.slice(0, limit);
  const days = new Map();
  shown.forEach((e) => {
    const k = isoDay(e.at) || today();
    if (!days.has(k)) days.set(k, []);
    days.get(k).push(e);
  });
  const form = h('form', {
    class: 'inline-form achieve-add',
    onSubmit: (e) => {
      e.preventDefault();
      const input = e.target.elements.text;
      const text = input.value.trim();
      if (!text) return;
      input.value = '';
      const entry = { id: uid(), kind: 'win', text, at: nowIso() };
      mutate((st) => { st.log.push(entry); });
    },
  },
  h('label', { class: 'visually-hidden', for: 'win-text' }, 'Record an achievement'),
  h('input', { id: 'win-text', name: 'text', class: 'input', type: 'text', placeholder: 'Record something that does not live on the board', 'data-key': 'win-text', 'data-draft': 'win' }),
  h('button', { class: 'btn', type: 'submit' }, 'Record'));

  fill($('#achieved'),
    sectionHead('achieved', 'What have we achieved?', answer),
    all.length ? h('div', { class: 'timeline' }, [...days.entries()].map(([k, entries]) => h('div', { class: 'tl-day' },
      h('div', { class: 'tl-date' }, relDay(k)),
      h('ul', { class: 'tl-items' }, entries.map((e) => h('li', { class: 'tl-item' },
        h('span', { class: 'tl-kind' }, e.kind),
        e.open ? h('button', { type: 'button', class: 'mini-open tl-text', onClick: e.open }, e.text) : h('span', { class: 'tl-text' }, e.text),
        e.remove ? h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Delete: ${e.text}`, onClick: () => removeLog(e.remove, 'Achievement deleted') }, closeGlyph()) : h('span', {})))))))
      : h('div', { class: 'empty' }, h('strong', {}, 'Nothing here yet'), 'Finished work, reached milestones and completed stages collect here automatically.'),
    all.length > 20 ? h('p', { style: 'margin-top:10px' }, h('button', { type: 'button', class: 'link-btn', onClick: () => { ui.showAllAchieved = !ui.showAllAchieved; renderAchieved(); } }, ui.showAllAchieved ? 'Show fewer' : `Show all ${all.length}`)) : null,
    form);
}

/* 05 Planning */
function renderPlanning() {
  const d = derive();
  const next = d.openMs[0];
  const answer = d.openMs.length
    ? `${plural(d.openMs.length, 'open milestone')}. Next: ${next.title}${next.targetDate ? `, ${dueText(next.targetDate).toLowerCase()}` : ''}.`
    : 'No milestones planned yet.';
  const msCard = (m) => {
    const linked = state.items.filter((i) => i.milestoneId === m.id && i.status !== 'later');
    const doneCount = linked.filter((i) => i.status === 'done').length;
    const pct = linked.length ? (doneCount / linked.length) * 100 : 0;
    const diff = m.targetDate ? dayDiff(today(), m.targetDate) : null;
    return h('li', { class: 'ms' },
      h('div', {},
        h('h3', {}, h('button', { type: 'button', 'data-key': `ms-${m.id}`, onClick: () => milestoneDialog(m.id) }, m.title)),
        m.detail && h('p', { class: 'ms-detail' }, m.detail)),
      h('div', { class: 'ms-when' },
        h('strong', {}, m.targetDate ? fmtDay(m.targetDate) : 'No date'),
        diff !== null && h('span', {}, diff < 0 ? icon('critical') : diff <= 7 ? icon('warning') : null, diff < 0 ? `${-diff}d overdue` : diff === 0 ? 'Today' : `In ${diff}d`)),
      h('div', { class: 'ms-foot' },
        h('div', { class: 'bar', role: 'progressbar', 'aria-valuenow': Math.round(pct), 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-label': `${m.title} progress` }, h('i', { style: `width:${pct}%` })),
        h('span', { class: 'ms-count' }, linked.length ? `${doneCount} of ${linked.length} done` : 'No work linked'),
        h('button', {
          type: 'button', class: `btn small${linked.length && doneCount === linked.length ? ' primary' : ''}`, 'data-key': `ms-reach-${m.id}`,
          onClick: () => { const id = m.id; const at = nowIso(); mutate((st) => { const x = st.milestones.find((z) => z.id === id); if (x) x.completedAt = at; }); toast('Milestone moved to achievements', () => mutate((st) => { const x = st.milestones.find((z) => z.id === id); if (x) x.completedAt = null; })); },
        }, 'Mark reached')));
  };
  const parked = h('div', { class: 'panel' },
    h('h3', { class: 'panel-title' }, 'Parked for later'),
    h('p', { class: 'panel-note' }, 'Ideas to keep, not yet committed to.'),
    h('form', {
      class: 'inline-form', style: 'margin-top:10px',
      onSubmit: (e) => {
        e.preventDefault();
        const input = e.target.elements.text;
        const title = input.value.trim();
        if (!title) return;
        input.value = '';
        const item = newItem({ title, status: 'later' });
        mutate((st) => { st.items.push(item); });
      },
    },
    h('label', { class: 'visually-hidden', for: 'later-text' }, 'Park an idea'),
    h('input', { id: 'later-text', name: 'text', class: 'input', type: 'text', placeholder: 'Add an idea', 'data-key': 'later-text', 'data-draft': 'later' }),
    h('button', { class: 'btn', type: 'submit' }, 'Park')),
    d.later.length ? h('ul', { class: 'mini-list', style: 'margin-top:12px' }, d.later.map((i) => h('li', { class: 'mini-row' },
      h('button', { type: 'button', class: 'mini-open', 'data-key': `later-${i.id}`, onClick: () => itemDialog(i.id) }, i.title),
      h('button', { type: 'button', class: 'btn small', 'data-key': `promote-${i.id}`, onClick: () => { const id = i.id; const at = nowIso(); mutate((st) => { const x = st.items.find((z) => z.id === id); if (x) { x.status = 'todo'; x.createdAt = at; } }); } }, 'To do')))) : null);

  fill($('#planning'),
    sectionHead('planning', 'What are we planning?', answer, h('button', { type: 'button', class: 'btn', 'data-key': 'add-ms', onClick: () => milestoneDialog() }, 'Add milestone')),
    h('div', { class: 'grid-plan' },
      d.openMs.length ? h('ol', { class: 'ms-list' }, d.openMs.map(msCard))
        : h('div', { class: 'empty' }, h('strong', {}, 'No milestones yet'), 'A milestone is an outcome with a target date, like a first working version.', h('br'), h('button', { type: 'button', class: 'btn', onClick: () => milestoneDialog() }, 'Add the first milestone')),
      parked));
}

/* 06 Work */
const newItem = (fields) => ({ id: uid(), title: '', notes: '', type: 'task', priority: 'normal', status: 'todo', milestoneId: null, createdAt: nowIso(), startedAt: null, doneAt: null, ...fields });

function matchesFilter(i) {
  if (ui.priority && i.priority !== ui.priority) return false;
  if (ui.type && i.type !== ui.type) return false;
  if (ui.search) {
    const q = ui.search.toLowerCase();
    if (!`${i.title} ${i.notes}`.toLowerCase().includes(q)) return false;
  }
  return true;
}

function card(i) {
  const ms = state.milestones.find((m) => m.id === i.milestoneId);
  const [label, target] = NEXT_ACTION[i.status];
  const el = h('li', {
    class: 'card', draggable: 'true', 'data-item': i.id,
    onDragstart: (e) => { dragging = true; e.dataTransfer.setData('text/plain', i.id); e.dataTransfer.effectAllowed = 'move'; el.classList.add('dragging'); },
    onDragend: () => { dragging = false; el.classList.remove('dragging'); document.querySelectorAll('.col.drag-over').forEach((c) => c.classList.remove('drag-over')); },
  },
  h('button', { type: 'button', class: 'card-title', 'data-key': `card-${i.id}`, onClick: () => itemDialog(i.id) }, i.title),
  i.notes && h('p', { class: 'card-note' }, i.notes),
  h('div', { class: 'card-meta' },
    h('span', {}, TYPE_LABEL[i.type]),
    i.priority === 'high' && h('b', {}, icon('serious'), 'High'),
    i.priority === 'low' && h('span', {}, 'Low'),
    ms && h('span', {}, ms.title),
    i.status === 'done' && i.doneAt && h('span', {}, relDay(isoDay(i.doneAt) || today()))),
  h('div', { class: 'card-foot' },
    i.status === 'doing' && h('button', { type: 'button', class: 'btn small quiet', 'data-key': `block-${i.id}`, onClick: () => moveItem(i.id, 'blocked') }, 'Block'),
    h('button', { type: 'button', class: 'btn small', 'data-key': `act-${i.id}`, onClick: () => moveItem(i.id, target) }, label)));
  return el;
}

function moveItem(id, status) {
  mutate((st) => { const x = st.items.find((z) => z.id === id); if (x && x.status !== status) setStatus(x, status); });
}

function renderWork() {
  const d = derive();
  const answer = d.todo.length + d.doing.length + d.blocked.length + d.done.length
    ? `${d.todo.length} to do, ${d.doing.length} in progress, ${d.blocked.length} blocked, ${d.done.length} done. Drag cards between columns, or use the button on each card.`
    : 'The board is empty. Add the first thing that needs doing.';
  const filtering = ui.search || ui.priority || ui.type;

  const rerender = () => renderWork();
  const filters = h('div', { class: 'filters' },
    h('label', { class: 'visually-hidden', for: 'f-search' }, 'Search work items'),
    h('input', { id: 'f-search', class: 'input', type: 'search', placeholder: 'Search work', 'data-key': 'f-search', value: ui.search, onInput: (e) => { ui.search = e.target.value; const start = e.target.selectionStart; rerender(); const el = $('#f-search'); el.focus(); el.setSelectionRange(start, start); } }),
    h('label', { class: 'visually-hidden', for: 'f-priority' }, 'Filter by priority'),
    h('select', { id: 'f-priority', class: 'select', 'data-key': 'f-priority', value: ui.priority, onChange: (e) => { ui.priority = e.target.value; rerender(); $('#f-priority').focus(); } },
      h('option', { value: '' }, 'Any priority'), Object.entries(PRIORITY_LABEL).map(([k, v]) => h('option', { value: k }, v))),
    h('label', { class: 'visually-hidden', for: 'f-type' }, 'Filter by type'),
    h('select', { id: 'f-type', class: 'select', 'data-key': 'f-type', value: ui.type, onChange: (e) => { ui.type = e.target.value; rerender(); $('#f-type').focus(); } },
      h('option', { value: '' }, 'Any type'), Object.entries(TYPE_LABEL).map(([k, v]) => h('option', { value: k }, v))),
    filtering ? h('button', { type: 'button', class: 'btn quiet', onClick: () => { ui.search = ''; ui.priority = ''; ui.type = ''; rerender(); $('#f-search').focus(); } }, 'Clear') : null);

  const sorter = (a, b) => PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority] || String(a.createdAt).localeCompare(String(b.createdAt));
  const columns = COLUMNS.map((col) => {
    let items = state.items.filter((i) => i.status === col.id && matchesFilter(i));
    items = col.id === 'done' ? items.sort((a, b) => String(b.doneAt).localeCompare(String(a.doneAt))) : items.sort(sorter);
    const shown = col.id === 'done' ? items.slice(0, 8) : items;
    const colEl = h('div', {
      class: 'col', 'data-col': col.id,
      onDragover: (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; colEl.classList.add('drag-over'); },
      onDragleave: (e) => { if (!colEl.contains(e.relatedTarget)) colEl.classList.remove('drag-over'); },
      onDrop: (e) => { e.preventDefault(); colEl.classList.remove('drag-over'); dragging = false; const id = e.dataTransfer.getData('text/plain'); if (id) moveItem(id, col.id); },
    },
    h('h3', { class: 'col-head' }, h('span', { class: 'col-title' }, col.icon && icon(col.icon), col.label), h('span', { class: 'col-count' }, String(items.length))),
    h('ul', { class: 'cards' }, shown.length ? shown.map(card) : h('li', { class: 'col-empty' }, filtering ? 'No matches' : { todo: 'Nothing queued', doing: 'Nothing in progress', blocked: 'Nothing blocked', done: 'Nothing finished' }[col.id])),
    col.id === 'done' && items.length > shown.length ? h('p', { class: 'col-more' }, `${items.length - shown.length} more in achievements`) : null,
    col.id === 'todo' ? h('form', {
      class: 'col-add',
      onSubmit: (e) => {
        e.preventDefault();
        const input = e.target.elements.text;
        const title = input.value.trim();
        if (!title) return;
        input.value = '';
        const item = newItem({ title });
        mutate((st) => { st.items.push(item); });
      },
    }, h('label', { class: 'visually-hidden', for: 'quick-add' }, 'Add a to-do'), h('input', { id: 'quick-add', name: 'text', class: 'input', type: 'text', placeholder: 'Add and press Enter', 'data-key': 'quick-add', 'data-draft': 'quick' })) : null);
    return colEl;
  });

  fill($('#work'),
    sectionHead('work', 'What do we have to work on?', answer),
    state.items.some((i) => i.status !== 'later') ? filters : null,
    h('div', { class: 'board' }, columns));
}

/* ---------- Dialogs ---------- */
const dialog = $('#dialog');
let returnKey = null;

function field(label, control, hint) {
  return h('label', { class: 'field' }, h('span', {}, label), control, hint && h('small', {}, hint));
}
const select = (name, value, options) => h('select', { class: 'select', name, value },
  options.map(([k, v]) => h('option', { value: k }, v)));

function openDialog({ title, fields, saveLabel = 'Save', onSave, onDelete, deleteLabel = 'Delete' }) {
  returnKey = document.activeElement?.dataset?.key || null;
  const form = h('form', {
    novalidate: false,
    onSubmit: (e) => {
      e.preventDefault();
      const data = Object.fromEntries(new FormData(form).entries());
      if (onSave(data) !== false) closeDialog();
    },
  },
  h('h2', { id: 'dialog-title' }, title),
  fields,
  h('div', { class: 'dialog-actions' },
    onDelete && h('button', { type: 'button', class: 'btn danger', onClick: () => { closeDialog(); onDelete(); } }, deleteLabel),
    h('button', { type: 'button', class: 'btn', onClick: closeDialog }, 'Cancel'),
    h('button', { type: 'submit', class: 'btn primary' }, saveLabel)));
  dialog.replaceChildren(form);
  dialog.showModal();
  form.querySelector('input:not([type=checkbox]), textarea, select')?.focus();
}
function closeDialog() { if (dialog.open) dialog.close(); }
dialog.addEventListener('close', () => {
  if (returnKey) document.querySelector(`[data-key="${CSS.escape(returnKey)}"]`)?.focus({ preventScroll: true });
});
dialog.addEventListener('click', (e) => { if (e.target === dialog) closeDialog(); });

function itemDialog(id) {
  const existing = id ? state.items.find((i) => i.id === id) : null;
  if (id && !existing) return;
  const it = existing || newItem({});
  const msOptions = [['', 'None'], ...state.milestones.filter((m) => !m.completedAt || m.id === it.milestoneId).map((m) => [m.id, m.title])];
  openDialog({
    title: existing ? 'Edit work item' : 'Add work item',
    saveLabel: existing ? 'Save' : 'Add',
    fields: [
      field('Title', h('input', { class: 'input', name: 'title', type: 'text', value: it.title, required: true, maxlength: 300 })),
      field('Notes', h('textarea', { class: 'textarea', name: 'notes', value: it.notes || '' })),
      h('div', { class: 'field-row' },
        field('Status', select('status', it.status, Object.entries(STATUS_LABEL))),
        field('Type', select('type', it.type, Object.entries(TYPE_LABEL))),
        field('Priority', select('priority', it.priority, Object.entries(PRIORITY_LABEL)))),
      field('Milestone', select('milestoneId', it.milestoneId || '', msOptions)),
    ],
    onSave: (data) => {
      const title = data.title.trim();
      if (!title) return false;
      const values = { title, notes: data.notes.trim(), type: data.type, priority: data.priority, milestoneId: data.milestoneId || null };
      if (existing) {
        mutate((st) => { const x = st.items.find((z) => z.id === id); if (x) { Object.assign(x, values); if (x.status !== data.status) setStatus(x, data.status); } });
      } else {
        const fresh = newItem(values);
        setStatus(fresh, data.status);
        mutate((st) => { st.items.push(fresh); });
      }
      return true;
    },
    onDelete: existing && (() => {
      const copy = JSON.parse(JSON.stringify(existing));
      mutate((st) => { st.items = st.items.filter((z) => z.id !== id); });
      toast('Work item deleted', () => mutate((st) => { st.items.push(copy); }));
    }),
  });
}

function milestoneDialog(id) {
  const existing = id ? state.milestones.find((m) => m.id === id) : null;
  if (id && !existing) return;
  openDialog({
    title: existing ? 'Edit milestone' : 'Add milestone',
    saveLabel: existing ? 'Save' : 'Add',
    fields: [
      field('Outcome', h('input', { class: 'input', name: 'title', type: 'text', value: existing?.title || '', required: true, maxlength: 200 }), 'Describe the result, not the activity.'),
      field('Details', h('textarea', { class: 'textarea', name: 'detail', value: existing?.detail || '' })),
      field('Target date', h('input', { class: 'input', name: 'targetDate', type: 'date', value: existing?.targetDate || '' }), 'Optional.'),
      existing && h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'reached', checked: !!existing.completedAt }), h('span', {}, 'Reached')),
    ],
    onSave: (data) => {
      const title = data.title.trim();
      if (!title) return false;
      const values = { title, detail: data.detail.trim(), targetDate: data.targetDate || null };
      if (existing) {
        const reached = !!data.reached;
        const at = nowIso();
        mutate((st) => { const x = st.milestones.find((z) => z.id === id); if (x) { Object.assign(x, values); x.completedAt = reached ? (x.completedAt || at) : null; } });
      } else {
        const fresh = { id: uid(), ...values, createdAt: nowIso(), completedAt: null };
        mutate((st) => { st.milestones.push(fresh); });
      }
      return true;
    },
    onDelete: existing && (() => {
      const copy = JSON.parse(JSON.stringify(existing));
      const linked = state.items.filter((i) => i.milestoneId === id).map((i) => i.id);
      mutate((st) => { st.milestones = st.milestones.filter((z) => z.id !== id); st.items.forEach((i) => { if (i.milestoneId === id) i.milestoneId = null; }); });
      toast('Milestone deleted', () => mutate((st) => { st.milestones.push(copy); st.items.forEach((i) => { if (linked.includes(i.id)) i.milestoneId = id; }); }));
    }),
  });
}

function stageDialog(id) {
  const existing = id ? state.stages.find((x) => x.id === id) : null;
  openDialog({
    title: existing ? `Edit ${existing.name}` : 'Add stage',
    saveLabel: existing ? 'Save' : 'Add',
    fields: [
      field('Name', h('input', { class: 'input', name: 'name', type: 'text', value: existing?.name || '', required: true, maxlength: 60 })),
      field('Goal', h('textarea', { class: 'textarea', name: 'goal', value: existing?.goal || '' })),
      field('Done when', h('textarea', { class: 'textarea', name: 'criteria', value: (existing?.criteria || []).map((c) => c.text).join('\n') }), 'One check per line.'),
    ],
    onSave: (data) => {
      const name = data.name.trim();
      if (!name) return false;
      const lines = data.criteria.split('\n').map((l) => l.trim()).filter(Boolean);
      const newCrit = Object.fromEntries(lines.map((t) => [t, uid()]));
      const freshId = uid();
      mutate((st) => {
        st.project.processCustomized = true;
        const x = id ? st.stages.find((z) => z.id === id) : null;
        const build = (old) => lines.map((text) => old.find((c) => c.text === text) || { id: newCrit[text], text, done: false });
        if (x) Object.assign(x, { name, goal: data.goal.trim(), criteria: build(x.criteria) });
        else if (!id && !st.stages.some((z) => z.id === freshId)) st.stages.push({ id: freshId, name, goal: data.goal.trim(), criteria: build([]), completedAt: null });
      });
      return true;
    },
    onDelete: existing && state.stages.length > 1 && (() => {
      const before = JSON.parse(JSON.stringify({ stages: state.stages, currentStageId: state.currentStageId }));
      mutate((st) => {
        const i = st.stages.findIndex((z) => z.id === id);
        if (i < 0 || st.stages.length < 2) return;
        if (st.currentStageId === id) st.currentStageId = (st.stages[i + 1] || st.stages[i - 1]).id;
        st.stages.splice(i, 1);
        st.project.processCustomized = true;
      });
      ui.stageId = null;
      render();
      toast('Stage deleted', () => mutate((st) => { Object.assign(st, before); }));
    }),
  });
}

function summaryDialog() {
  openDialog({
    title: 'Project details',
    fields: [
      field('Project name', h('input', { class: 'input', name: 'name', type: 'text', value: state.project.name, required: true, maxlength: 80 })),
      field('One-line description', h('textarea', { class: 'textarea', name: 'summary', value: state.project.summary, placeholder: 'What is it, and who is it for?' })),
      field('Start date', h('input', { class: 'input', name: 'startedAt', type: 'date', value: state.project.startedAt, required: true })),
    ],
    onSave: (data) => {
      const name = data.name.trim();
      if (!name || !data.startedAt) return false;
      mutate((st) => { Object.assign(st.project, { name, summary: data.summary.trim(), startedAt: data.startedAt }); });
      return true;
    },
  });
}

function focusDialog() {
  openDialog({
    title: 'Current focus',
    fields: [field('What matters most right now?', h('textarea', { class: 'textarea', name: 'focus', value: state.project.focus }))],
    onSave: (data) => {
      const focus = data.focus.trim();
      mutate((st) => { st.project.focus = focus; });
      return true;
    },
  });
}

/* ---------- Toast ---------- */
let toastTimer = null;
function toast(message, undo) {
  const el = $('#toast');
  clearTimeout(toastTimer);
  el.replaceChildren(h('span', {}, message), undo && h('button', {
    type: 'button', class: 'link-btn', onClick: () => { el.hidden = true; undo(); },
  }, 'Undo'));
  el.hidden = false;
  toastTimer = setTimeout(() => { el.hidden = true; }, 7000);
}

/* ---------- Global interactions ---------- */
function applyThemeLabel() {
  const dark = document.documentElement.dataset.theme
    ? document.documentElement.dataset.theme === 'dark'
    : matchMedia('(prefers-color-scheme: dark)').matches;
  $('#theme').textContent = dark ? 'Switch to light' : 'Switch to dark';
  return dark;
}
$('#theme').addEventListener('click', () => {
  const next = applyThemeLabel() ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('tracker-theme', next); } catch { /* preference just won't persist */ }
  applyThemeLabel();
});
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyThemeLabel);

document.addEventListener('keydown', (e) => {
  if (e.key.toLowerCase() !== 'n' || e.metaKey || e.ctrlKey || e.altKey || dialog.open) return;
  if (e.target.closest?.('input, textarea, select, [contenteditable]')) return;
  e.preventDefault();
  itemDialog();
});

document.addEventListener('visibilitychange', () => { if (!document.hidden) { poll(); pollRepo(); } });
window.addEventListener('beforeunload', (e) => { if (pending.length) e.preventDefault(); });

function setupScrollSpy() {
  const spy = new IntersectionObserver((entries) => {
    entries.filter((en) => en.isIntersecting).forEach((en) => {
      ui.active = en.target.id;
      document.querySelectorAll('#nav a').forEach((a) => {
        const on = a.dataset.section === ui.active;
        if (on) { a.setAttribute('aria-current', 'true'); const nav = $('#nav'); if (nav.scrollWidth > nav.clientWidth) nav.scrollLeft = a.offsetLeft - 16; } else a.removeAttribute('aria-current');
      });
    });
  }, { rootMargin: '-25% 0px -70% 0px' });
  SECTIONS.forEach(([id]) => spy.observe(document.getElementById(id)));
}

/* ---------- Start ---------- */
(async function start() {
  applyThemeLabel();
  setupScrollSpy();
  try {
    adopt(await loadState(false));
    render();
    setSync('saved', 'Saved locally');
  } catch (err) {
    setSync('error', 'Disconnected');
    setBanner(`Could not load the tracker: ${err.message}`);
  }
  await pollRepo();
  setInterval(poll, 3000);
  setInterval(pollRepo, 15000);
})();
