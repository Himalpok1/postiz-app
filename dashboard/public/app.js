// Castrapid tracker page. The server sends one snapshot of answers and pushes a
// new one whenever a fact changes; this file only draws them.

const ROOMS = [
  { id: 'today', label: 'Today', icon: 'sun' },
  { id: 'todo', label: 'To do', icon: 'list' },
  { id: 'health', label: 'Health', icon: 'pulse' },
  { id: 'done', label: 'Done', icon: 'check' },
  { id: 'about', label: 'About', icon: 'info' },
];

const ICON = {
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  list: '<path d="M9 6h12M9 12h12M9 18h12"/><path d="m3 6 1.5 1.5L7 5M3 12l1.5 1.5L7 11M3 18l1.5 1.5L7 17"/>',
  pulse: '<path d="M2 12h4l3-8 5 16 3-8h5"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-5M12 8h.01"/>',
  alert: '<path d="m12 3 10 18H2L12 3Z"/><path d="M12 10v5M12 18h.01"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  wrench: '<path d="M15 6a4 4 0 0 1 5-1l-3 3 2 2 3-3a4 4 0 0 1-5 5L8 21l-3-3 9-9a4 4 0 0 1 1-3Z"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  link: '<path d="M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1"/>',
  bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z"/>',
};
const icon = (name, size = 18) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[name]}</svg>`;

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const $ = (id) => document.getElementById(id);
let snap = null;
let lastDrawn = '';
const openDetails = new Set();

// ---- Dates ----

const parseDay = (value) => (/^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00`) : new Date(value));
const shortDate = (value) => parseDay(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
function dayLabel(value) {
  const d = parseDay(value);
  const today = new Date();
  const yesterday = new Date(Date.now() - 86_400_000);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
}
function ago(iso) {
  const seconds = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (seconds < 10) return 'just now';
  if (seconds < 60) return `${seconds} seconds ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${plural(minutes, 'minute')} ago`;
  return `${plural(Math.round(minutes / 60), 'hour')} ago`;
}

// ---- Routing: the room lives in the URL ----

function route() {
  const [room, sub] = location.hash.replace('#', '').split('/');
  return { room: ROOMS.some((r) => r.id === room) ? room : 'today', sub: sub || null };
}

// ---- Shared pieces ----

const badge = (tone, text, name) => `<span class="badge" data-tone="${tone}">${name ? icon(name, 14) : ''}${esc(text)}</span>`;
const LEVEL_WORD = { now: 'Fix now', soon: 'Soon', later: 'When you can' };
const LEVEL_ICON = { now: 'alert', soon: 'clock', later: 'info' };

function attentionRows(items) {
  return `<ul class="rows">${items.map((a) => `
    <li>
      <span class="row-icon" data-tone="${a.level}">${icon(LEVEL_ICON[a.level])}</span>
      <div class="row-main">
        <p class="row-title">${esc(a.title)}</p>
        <p class="row-detail">${esc(a.detail)}</p>
        ${a.room ? `<a class="row-link" href="#${a.room}">Open ${esc(ROOMS.find((r) => r.id === a.room).label)}</a>` : ''}
      </div>
      <div class="row-side">${badge(a.level, LEVEL_WORD[a.level], LEVEL_ICON[a.level])}</div>
    </li>`).join('')}</ul>`;
}

function okRows(items) {
  return `<ul class="rows">${items.map((w) => `
    <li>
      <span class="row-icon" data-tone="ok">${icon('check')}</span>
      <div class="row-main">
        <p class="row-title">${esc(w.title)}</p>
        <p class="row-detail">${esc(w.detail)}</p>
      </div>
    </li>`).join('')}</ul>`;
}

function taskRow(t, { compact = false } = {}) {
  const done = t.done === true;
  let mark;
  if (t.auto) {
    mark = `<span class="auto-mark" data-done="${done}" title="${done ? 'Done, confirmed automatically' : 'Ticks itself'}">${icon(done ? 'check' : 'bolt', 16)}</span>`;
  } else {
    const label = `${done ? 'Mark as not done' : 'Mark as done'}: ${t.title}`;
    mark = `<button class="check-btn" type="button" role="checkbox" aria-checked="${done}" aria-label="${esc(label)}" data-toggle="${esc(t.id)}">${done ? icon('check', 16) : ''}</button>`;
  }
  const lines = [];
  if (t.why) lines.push(`<p class="row-detail">${esc(t.why)}</p>`);
  if (t.note && !done) lines.push(`<p class="row-detail">${esc(t.note)}</p>`);
  if (!compact && !done && t.callback?.length) {
    const key = `setup-${t.id}`;
    lines.push(`<details class="setup" data-key="${key}" ${openDetails.has(key) ? 'open' : ''}><summary>Setup details</summary>
      ${t.keys?.length ? `<p class="row-detail">Keys Claude adds on the server: ${t.keys.map((k) => `<code class="callback">${esc(k)}</code>`).join('')}</p>` : ''}
      <p class="row-detail">Web address to paste into their form: ${t.callback.map((c) => `<code class="callback">${esc(c)}</code>`).join('')}</p></details>`);
  }
  const side = [];
  if (t.due && !done) side.push(badge('soon', `By ${shortDate(t.due)}`, 'clock'));
  if (!compact) side.push(badge('', t.who === 'you' ? 'You' : 'Claude', 'user'));
  if (done && t.doneAt) side.push(`<span class="row-detail">${esc(shortDate(t.doneAt))}</span>`);
  if (t.added && !compact) side.push(`<button class="remove" type="button" data-remove="${esc(t.id)}">Remove</button>`);
  return `<li class="${done ? 'task-done' : ''}">${mark}
    <div class="row-main"><p class="row-title">${esc(t.title)}</p>${lines.join('')}</div>
    <div class="row-side">${side.join('')}</div></li>`;
}

// ---- Rooms ----

function roomToday(s) {
  const nextTasks = s.yourNext.map((id) => s.tasks.find((t) => t.id === id)).filter(Boolean);
  const stage = s.stage;
  const stageLine = stage
    ? `We are on stage ${stage.index} of ${stage.count}, ${stage.name.toLowerCase()}: ${stage.finished} of ${stage.total} finished.`
    : '';
  const road = s.stages.map((st) => {
    const pct = st.total ? st.finished / st.total : 0;
    const word = st.state === 'done' ? 'Finished' : st.state === 'current' ? 'We are here' : 'Later';
    return `<li class="road-step" data-state="${st.state}" ${st.state === 'current' ? 'aria-current="step"' : ''}>
      <span class="road-top">${st.state === 'done' ? icon('check', 14) : ''}<span>${word}</span></span>
      <span class="road-name">${esc(st.name)}</span>
      <span class="road-bar"><span style="transform:scaleX(${pct.toFixed(3)})"></span></span>
      <span class="road-top"><span>${st.finished} of ${st.total}</span></span>
    </li>`;
  }).join('');

  const WORD = { ok: 'Online', bad: 'Down', unknown: 'Unknown' };
  const toneOf = (v) => (v === 'ok' ? 'ok' : v === 'bad' ? 'now' : '');
  const facts = [
    ['App', badge(toneOf(s.facts.app), WORD[s.facts.app], s.facts.app === 'ok' ? 'check' : s.facts.app === 'bad' ? 'alert' : null)],
    ['Website', badge(toneOf(s.facts.site), WORD[s.facts.site], s.facts.site === 'ok' ? 'check' : s.facts.site === 'bad' ? 'alert' : null)],
    ['Signup', esc({ closed: 'Closed', open: 'Open', unknown: 'Unknown' }[s.facts.signup])],
    ['Payments', esc({ on: 'On', off: 'Not set up', unknown: 'Unknown' }[s.facts.payments])],
    ['Accounts', s.facts.accounts ?? 'Unknown'],
    ['Posts waiting', s.facts.scheduled ?? 'Unknown'],
  ].map(([k, v]) => `<div class="fact"><dt>${k}</dt><dd>${v}</dd></div>`).join('');

  const urgent = s.attention.filter((a) => a.level !== 'later').slice(0, 4);
  const moreLook = s.attention.length - urgent.length;
  const latest = s.commits.filter((c) => c.kind !== 'chore').slice(0, 4);

  return `
    <section class="answer">
      <h2>${esc(s.headline)}</h2>
      <p>${esc(stageLine)}</p>
    </section>
    <section aria-label="The road to launch"><ol class="road" style="--stages:${s.stages.length}">${road}</ol></section>
    <dl class="facts">${facts}</dl>
    <div class="columns">
      <section class="section">
        <div class="section-head"><h2>What you need to do</h2><a class="more" href="#todo">See all ${s.yourCount}</a></div>
        ${nextTasks.length ? `<ul class="rows">${nextTasks.map((t) => taskRow(t, { compact: true })).join('')}</ul>` : '<p class="empty" data-tone="ok">Nothing is waiting on you.</p>'}
      </section>
      <section class="section">
        <div class="section-head"><h2>What needs a look</h2>${s.attention.length ? `<a class="more" href="#health">See all ${s.attention.length}</a>` : ''}</div>
        ${urgent.length ? attentionRows(urgent) : `<p class="empty" data-tone="ok">Nothing urgent${moreLook ? `, and ${plural(moreLook, 'small item')} for when you can` : ''}.</p>`}
      </section>
      <section class="section">
        <div class="section-head"><h2>What is working</h2><a class="more" href="#health">See all ${s.working.length}</a></div>
        ${s.working.length ? okRows(s.working.slice(0, 4)) : '<p class="empty">Checking now. This fills in within a few seconds.</p>'}
      </section>
      <section class="section">
        <div class="section-head"><h2>What was done lately</h2><a class="more" href="#done">See all</a></div>
        ${doneRows(latest)}
      </section>
    </div>`;
}

function doneRows(commits, { dates = true } = {}) {
  if (!commits.length) return '<p class="empty">No finished work to show yet.</p>';
  return `<ul class="rows">${commits.map((c) => `
    <li>
      <span class="row-icon">${icon(c.kind === 'new' ? 'plus' : c.kind === 'fix' ? 'wrench' : 'check')}</span>
      <div class="row-main">
        <p class="row-title">${esc(c.text)}</p>
        ${dates ? `<p class="row-detail">${esc(shortDate(c.at))}</p>` : ''}
      </div>
      <div class="row-side">
        ${c.live === false ? badge('soon', 'Not live yet', 'clock') : ''}
        ${badge('', { new: 'New', fix: 'Repair', chore: 'Housekeeping' }[c.kind])}
      </div>
    </li>`).join('')}</ul>`;
}

function roomTodo(s, sub) {
  const who = ['you', 'claude', 'all'].includes(sub) ? sub : 'you';
  const pass = (t) => who === 'all' || t.who === who;
  const count = (w) => s.tasks.filter((t) => t.done !== true && (w === 'all' || t.who === w)).length;
  const segments = [['you', 'You'], ['claude', 'Claude'], ['all', 'Everything']].map(([id, label]) => `<a class="segment" href="#todo/${id}" aria-current="${who === id}">${label} ${count(id)}</a>`).join('');

  const groups = [];
  const loose = s.tasks.filter((t) => !t.stage && pass(t));
  if (loose.some((t) => t.done !== true)) {
    groups.push(`<section class="stage-group"><h2>Any time</h2><ul class="rows">${loose.filter((t) => t.done !== true).map((t) => taskRow(t)).join('')}</ul></section>`);
  }
  for (const st of s.stages) {
    const all = s.tasks.filter((t) => t.stage === st.id && pass(t));
    if (!all.length) continue;
    const open = all.filter((t) => t.done !== true);
    const finished = all.filter((t) => t.done === true);
    const key = `finished-${st.id}`;
    groups.push(`<section class="stage-group">
      <h2>${esc(st.name)}${st.state === 'current' ? ' (we are here)' : ''}</h2>
      <p class="section-note">${esc(st.goal)}</p>
      ${open.length ? `<ul class="rows">${open.map((t) => taskRow(t)).join('')}</ul>` : ''}
      ${finished.length ? `<details class="finished" data-key="${key}" ${openDetails.has(key) ? 'open' : ''}><summary>${who === 'you' ? `${finished.length} of yours finished` : who === 'claude' ? `${finished.length} of Claude's finished` : `${finished.length} finished`}</summary><ul class="rows">${finished.map((t) => taskRow(t)).join('')}</ul></details>` : ''}
    </section>`);
  }
  const looseDone = loose.filter((t) => t.done === true);
  if (looseDone.length) groups.push(`<section class="stage-group"><h2>Finished, any time</h2><ul class="rows">${looseDone.map((t) => taskRow(t)).join('')}</ul></section>`);

  return `
    <div class="toolbar">
      <nav class="segments" aria-label="Whose tasks">${segments}</nav>
      <form class="add" id="add-task">
        <input id="add-title" name="title" maxlength="200" aria-label="New task" placeholder="Add a task for ${who === 'claude' ? 'Claude' : 'you'}" autocomplete="off">
        <button class="btn btn-primary" type="submit">Add</button>
      </form>
    </div>
    <p class="section-note">A dashed box with a bolt ticks itself when the tracker sees the real change on the server. You tick the plain boxes.</p>
    ${groups.join('') || '<p class="empty" data-tone="ok">Nothing here.</p>'}`;
}

function roomHealth(s) {
  return `
    <section class="section">
      <div class="section-head"><h2>Needs a look</h2></div>
      ${s.attention.length ? attentionRows(s.attention) : '<p class="empty" data-tone="ok">Nothing needs a look right now.</p>'}
    </section>
    <section class="section">
      <div class="section-head"><h2>Working fine, checked live</h2></div>
      ${s.working.length ? okRows(s.working) : '<p class="empty">Nothing is confirmed yet. Checks run as soon as this page opens.</p>'}
    </section>
    <section class="section">
      <div class="section-head"><h2>Tested by hand</h2></div>
      <p class="section-note">These were proven once on the date shown, and aren't re-tested automatically.</p>
      <ul class="rows">${s.proven.map((p) => `
        <li><span class="row-icon" data-tone="ok">${icon('check')}</span>
          <div class="row-main"><p class="row-title">${esc(p.title)}</p><p class="row-detail">${esc(p.how)}</p></div>
          <div class="row-side"><span class="row-detail">${esc(shortDate(p.at))}</span></div></li>`).join('')}</ul>
    </section>
    <section class="section">
      <div class="section-head"><h2>What this tracker can't see</h2></div>
      <ul class="rows">${s.blindSpots.map((b) => `<li><span class="row-icon" data-tone="info">${icon('info')}</span><div class="row-main"><p>${esc(b)}</p></div></li>`).join('')}</ul>
    </section>`;
}

function roomDone(s, sub) {
  const showAll = sub === 'all';
  const commits = s.commits.filter((c) => showAll || c.kind !== 'chore');
  const days = new Map();
  for (const c of commits) {
    const key = new Date(c.at).toDateString();
    if (!days.has(key)) days.set(key, []);
    days.get(key).push(c);
  }
  const segments = [['', 'Product changes'], ['all', 'Include housekeeping']].map(([id, label]) => `<a class="segment" href="#done${id ? `/${id}` : ''}" aria-current="${(id === 'all') === showAll}">${label}</a>`).join('');
  return `
    <section class="section">
      <div class="section-head"><h2>Big moments</h2></div>
      <ul class="rows">${s.milestones.map((m) => `
        <li><span class="row-icon" data-tone="ok">${icon('check')}</span>
          <div class="row-main"><p class="row-title">${esc(m.title)}</p></div>
          <div class="row-side"><span class="row-detail">${esc(shortDate(m.at))}</span></div></li>`).join('')}</ul>
    </section>
    <section class="section">
      <div class="section-head"><h2>Every change, newest first</h2></div>
      <p class="section-note">This list comes straight from the code. New work appears here the moment it is committed.</p>
      <nav class="segments" aria-label="Which changes">${segments}</nav>
      ${[...days.entries()].map(([key, list]) => `<div class="day"><h3>${esc(dayLabel(key))}</h3>${doneRows(list, { dates: false })}</div>`).join('') || '<p class="empty">No changes recorded yet.</p>'}
    </section>`;
}

const CHANNEL_STATUS = {
  posting: ['ok', 'Posting', 'check'],
  connected: ['later', 'Connected', 'link'],
  ready: ['', 'Can be connected', 'link'],
  'needs-keys': ['soon', 'Needs developer account', 'clock'],
  unknown: ['', 'Unknown', 'info'],
};

function roomAbout(s) {
  const { plans, addon } = s.pricing;
  const planRows = plans.map((p) => `<tr>
      <td>${esc(p.name)}</td><td data-label="Monthly">$${p.monthly}</td><td data-label="Yearly">$${p.yearly}</td><td data-label="Channels">${p.channels}</td>
      <td data-label="Team">${p.team ? 'Unlimited' : '1 user'}</td><td data-label="Storage">${p.storage} GB</td>
      <td data-label="X posts a month">${p.xPosts?.toLocaleString() ?? 'None'}</td><td data-label="YouTube a day">${p.youtubePerDay ?? 'None'}</td></tr>`).join('');
  const channelRows = s.channels.map((c) => {
    const [tone, word, name] = CHANNEL_STATUS[c.status];
    const keys = c.keysMissing.length
      ? `<details class="setup" data-key="keys-${esc(c.identifier)}" ${openDetails.has(`keys-${c.identifier}`) ? 'open' : ''}><summary>${plural(c.keysMissing.length, 'key')} needed</summary>${c.keysMissing.map((k) => `<code class="callback">${esc(k)}</code>`).join('')}</details>`
      : c.keys.length ? 'All set' : 'None needed';
    return `<tr><td>${esc(c.name)}</td><td data-label="Status">${badge(tone, word, name)}</td><td data-label="Connected" class="${c.connected ? '' : 'zero'}">${c.connected}</td><td data-label="Posts published" class="${c.published ? '' : 'zero'}">${c.published}</td><td data-label="Keys">${keys}</td></tr>`;
  }).join('');
  const posting = s.channels.filter((c) => c.status === 'posting').length;
  const ready = s.channels.filter((c) => c.status === 'ready' || c.status === 'connected').length;
  const waiting = s.channels.filter((c) => c.status === 'needs-keys').length;

  return `
    <section class="answer">
      <h2>${esc(s.name)}</h2>
      <p>${esc(s.summary)}</p>
    </section>
    <section class="section">
      <div class="section-head"><h2>Channels</h2></div>
      <p class="section-note">${posting} posting, ${ready} can be connected but aren't tried yet, ${waiting} waiting on a developer account. Read live from the code and the server.</p>
      <div class="table-wrap"><table>
        <thead><tr><th>Channel</th><th>Status</th><th>Connected</th><th>Posts published</th><th>Keys</th></tr></thead>
        <tbody>${channelRows}</tbody>
      </table></div>
    </section>
    <section class="section">
      <div class="section-head"><h2>Plans and prices</h2></div>
      <p class="section-note">Read from the code${addon ? `. The X analytics add-on is $${addon.price} a month per X account, for up to ${addon.posts} posts a month` : ''}.</p>
      <div class="table-wrap"><table>
        <thead><tr><th>Plan</th><th>Monthly</th><th>Yearly</th><th>Channels</th><th>Team</th><th>Storage</th><th>X posts a month</th><th>YouTube a day</th></tr></thead>
        <tbody>${planRows}</tbody>
      </table></div>
    </section>
    <div class="columns">
      <section class="section">
        <div class="section-head"><h2>Decisions we made</h2></div>
        <ul class="rows">${s.decisions.map((d) => `<li><div class="row-main"><p class="row-title">${esc(d.title)}</p><p class="row-detail">${esc(d.detail)}</p></div></li>`).join('')}</ul>
      </section>
      <section class="section">
        <div class="section-head"><h2>Where everything lives</h2></div>
        <ul class="rows">${s.places.map((p) => `<li><div class="row-main"><p class="row-title">${esc(p.name)}</p><p class="row-detail">${esc(p.where)}</p></div></li>`).join('')}
          <li><div class="row-main"><p class="row-title">What the server runs now</p><p class="row-detail">${s.deployed ? `Version ${esc(s.deployed)}` : 'Unknown right now'}</p></div></li>
        </ul>
        <div class="section-head" style="margin-top:32px"><h2>How updates go live</h2></div>
        <ol class="steps">${s.deploy.map((d) => `<li><span>${esc(d)}</span></li>`).join('')}</ol>
      </section>
    </div>`;
}

// ---- Drawing ----

function drawNav(s, room) {
  $('nav').innerHTML = ROOMS.map((r) => {
    let count = '';
    if (s && r.id === 'todo' && s.yourCount) count = s.yourCount;
    if (s && r.id === 'health' && s.attention.length) count = s.attention.length;
    return `<li><a class="tile" href="#${r.id}" data-tile="${r.id}" ${r.id === room ? 'aria-current="page"' : ''}>${icon(r.icon)}<span>${r.label}</span>${count ? `<span class="tile-count" aria-label="${count} open">${count}</span>` : ''}</a></li>`;
  }).join('');
}

// Times change every second, so they don't count as a change worth redrawing.
function fingerprint(s, r) {
  const { localAt, remoteAt, remoteChecking, lastChange, ...rest } = s;
  return JSON.stringify([r, rest]);
}

function draw(force = false) {
  const { room, sub } = route();
  document.body.dataset.room = room;
  const label = ROOMS.find((r) => r.id === room).label;
  $('room-title').textContent = label;
  document.title = `${label}: Castrapid tracker`;
  drawNav(snap, room);
  if (!snap) return;

  const print = fingerprint(snap, [room, sub]);
  if (!force && print === lastDrawn) return;
  // Don't redraw under someone typing a task.
  const typing = $('add-title');
  if (!force && typing && typing.value) return;
  lastDrawn = print;

  const body = { today: roomToday, todo: roomTodo, health: roomHealth, done: roomDone, about: roomAbout }[room](snap, sub);
  $('room').innerHTML = body;
}

function drawSync() {
  if (!snap) return;
  $('sync').textContent = snap.remoteAt ? `Checked ${ago(snap.remoteAt)}` : 'Running first checks';
}

// ---- Actions ----

async function call(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'That did not save');
  }
  return res.json();
}

let toastTimer;
function toast(message, undo) {
  const el = $('toast');
  el.innerHTML = `<span>${esc(message)}</span>${undo ? '<button type="button">Undo</button>' : ''}`;
  el.hidden = false;
  if (undo) el.querySelector('button').onclick = () => { el.hidden = true; undo(); };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, undo ? 7000 : 4000);
}

const failed = (err) => toast(err.message);

document.addEventListener('click', (event) => {
  const toggle = event.target.closest('[data-toggle]');
  if (toggle) {
    const done = toggle.getAttribute('aria-checked') !== 'true';
    call('PATCH', `/api/tasks/${toggle.dataset.toggle}`, { done }).catch(failed);
    return;
  }
  const remove = event.target.closest('[data-remove]');
  if (remove) {
    const task = snap.tasks.find((t) => t.id === remove.dataset.remove);
    call('DELETE', `/api/tasks/${remove.dataset.remove}`).then(() => {
      toast('Task removed', () => call('POST', '/api/tasks', { title: task.title, who: task.who, stage: task.stage }).catch(failed));
    }).catch(failed);
  }
});

document.addEventListener('toggle', (event) => {
  const key = event.target.dataset?.key;
  if (!key) return;
  if (event.target.open) openDetails.add(key);
  else openDetails.delete(key);
}, true);

document.addEventListener('submit', (event) => {
  if (event.target.id !== 'add-task') return;
  event.preventDefault();
  const input = $('add-title');
  const title = input.value.trim();
  if (!title) return;
  const { sub } = route();
  input.value = '';
  call('POST', '/api/tasks', { title, who: sub === 'claude' ? 'claude' : 'you' })
    .then(() => toast('Task added'))
    .catch((err) => { input.value = title; failed(err); });
});

$('check-now').addEventListener('click', () => {
  $('sync').textContent = 'Checking now';
  call('POST', '/api/check').catch(failed);
});

window.addEventListener('hashchange', () => {
  draw(true);
  window.scrollTo({ top: 0 });
  $('room').focus({ preventScroll: true });
});

// ---- Live connection ----

function connect() {
  const stream = new EventSource('/api/stream');
  stream.onmessage = (event) => {
    snap = JSON.parse(event.data);
    $('stream-error').hidden = true;
    draw();
    drawSync();
  };
  stream.onerror = () => {
    const when = snap?.remoteAt ? ` Showing what was true ${ago(snap.remoteAt)}.` : '';
    $('stream-error').textContent = `The tracker has stopped running on this Mac. It will reconnect by itself once it is back.${when}`;
    $('stream-error').hidden = false;
  };
}

drawNav(null, route().room);
draw();
connect();
setInterval(drawSync, 5000);
