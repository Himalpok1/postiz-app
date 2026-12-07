#!/usr/bin/env node
// Castrapid tracker: a local server with no dependencies, on 127.0.0.1 only.
// It reads the facts itself (this repo, the live sites, the server) and pushes
// them to the open page. The only hand-kept file is data/project.json.
import { createServer } from 'node:http';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs, watch } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { connect } from 'node:tls';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.TRACKER_PORT || 4747);
const REPO = resolve(process.env.TRACKER_REPO || join(HERE, '..'));
const PROJECT_FILE = join(HERE, 'data', 'project.json');
const FONT_DIR = join(REPO, 'apps/frontend/src/fonts/castrapid');
const SOCIAL_DIR = join(REPO, 'libraries/nestjs-libraries/src/integrations/social');
const PRICING_FILE = join(REPO, 'libraries/nestjs-libraries/src/database/prisma/subscriptions/pricing.ts');
const VPS = process.env.TRACKER_VPS ?? 'root@45.90.220.192';
const SSH_KEY = join(homedir(), '.ssh/castrapid_vps');
const REMOTE_EVERY = 60_000;
const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130 Safari/537.36';

const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/favicon.svg': ['favicon.svg', 'image/svg+xml'],
};

// Paths whose changes say nothing about the project.
const IGNORED_PATH = /(^|\/)(node_modules|dist|build|\.next|\.cache|\.turbo|\.local-uploads|var|reports|\.hallmark|coverage|archive|public)(\/|$)|\.DS_Store$|\.tmp$/;
const IGNORED_GIT = /^\.git\/(?!HEAD$|index$|refs\/|packed-refs$)/;

// Read-only and fixed. The env section prints names only, never values, and the
// database section returns counts only, in a read-only transaction.
const REMOTE_SCRIPT = `cd /opt/castrapid || exit 1
echo "@@head"; git rev-parse HEAD
echo "@@branch"; git branch --show-current
echo "@@dirty"; git status --porcelain | wc -l
echo "@@containers"; docker ps -a --filter name=castrapid --format '{{.Names}}|{{.Status}}'
echo "@@disk"; df -P / | tail -1 | awk '{print $2"|"$3}'
echo "@@mem"; free -m | awk 'NR==2{print $2"|"$7}'
echo "@@env"; awk -F= '/^[A-Z0-9_]+=/{ if (length($2)>0) print $1 }' deploy/.env
echo "@@registration"; awk -F= '/^DISABLE_REGISTRATION=/{print $2}' deploy/.env
echo "@@db"
docker exec -i -e PGOPTIONS='-c default_transaction_read_only=on' castrapid-postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tA -F"|"' <<'SQL'
select 'users', count(*) from "User";
select 'orgs', count(*) from "Organization";
select 'recent_failed', count(*) from "Post" where state='ERROR' and "deletedAt" is null and "publishDate" > now() - interval '7 days';
select 'scheduled', count(*) from "Post" where state='QUEUE' and "deletedAt" is null;
select 'stuck', count(*) from "Post" where state='QUEUE' and "deletedAt" is null and "publishDate" < now() - interval '15 minutes';
select 'posts', i."providerIdentifier", count(*) filter (where p.state='PUBLISHED'), count(*) filter (where p.state='ERROR') from "Post" p join "Integration" i on i.id=p."integrationId" where p."deletedAt" is null group by 2;
select 'channels', "providerIdentifier", count(*), count(*) filter (where "refreshNeeded"), count(*) filter (where disabled) from "Integration" where "deletedAt" is null group by 2;
SQL
`;

const run = (cmd, args, opts = {}) => new Promise((done) => {
  execFile(cmd, args, { cwd: REPO, timeout: 8000, maxBuffer: 8 * 1024 * 1024, ...opts }, (err, stdout) => done(err ? null : stdout.toString()));
});
const git = (...args) => run('git', args);
const lines = (text) => (text || '').split('\n').filter(Boolean);

// ---- The hand-kept plan ----

let project = null;
let projectError = null;

async function loadProject() {
  try {
    const parsed = JSON.parse(await fs.readFile(PROJECT_FILE, 'utf8'));
    if (!Array.isArray(parsed.stages) || !Array.isArray(parsed.tasks)) throw new Error('stages and tasks are required');
    project = parsed;
    projectError = null;
  } catch (err) {
    // Keep showing the last good plan while a hand edit is half finished.
    projectError = err.message;
  }
}

async function saveProject() {
  const tmp = `${PROJECT_FILE}.${process.pid}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(project, null, 2)}\n`);
  await fs.rename(tmp, PROJECT_FILE);
}

// ---- Facts from this repo ----

const niceName = (identifier, raw) => {
  if (identifier === 'tiktok-business') return 'TikTok Business';
  if (raw) return raw.replace(/\\n/g, ' ');
  return { 'linkedin-page': 'LinkedIn Page', 'mastodon-custom': 'Mastodon (own server)' }[identifier] || identifier;
};

// A provider file can mention another platform's keys, so these are stated.
const KEY_OVERRIDES = {
  dribbble: ['DRIBBBLE_CLIENT_ID', 'DRIBBBLE_CLIENT_SECRET'],
  gmb: ['GOOGLE_GMB_CLIENT_ID', 'GOOGLE_GMB_CLIENT_SECRET'],
};
const CREDENTIAL = /(_ID|_SECRET|_KEY|_TOKEN|_TOKEN_ID|_MNEMONIC|_FID)$/;

async function readChannels() {
  const channels = [];
  for (const file of await fs.readdir(SOCIAL_DIR).catch(() => [])) {
    if (!file.endsWith('.provider.ts')) continue;
    const text = await fs.readFile(join(SOCIAL_DIR, file), 'utf8').catch(() => '');
    const identifier = text.match(/identifier = '([^']+)'/)?.[1];
    if (!identifier) continue;
    const name = niceName(identifier, text.match(/^\s+name = '([^']+)'/m)?.[1]);
    const found = [...new Set([...text.matchAll(/process\.env\.([A-Z0-9_]+)/g)].map((m) => m[1]))].filter((k) => CREDENTIAL.test(k));
    channels.push({ identifier, name, keys: KEY_OVERRIDES[identifier] || found });
  }
  return channels.sort((a, b) => a.name.localeCompare(b.name));
}

async function readPlans() {
  const text = await fs.readFile(PRICING_FILE, 'utf8').catch(() => '');
  const names = Object.fromEntries([...text.matchAll(/^\s+([A-Z]+): '([^']+)',$/gm)].map((m) => [m[1], m[2]]));
  const addon = text.match(/xAnalyticsAddon = \{\s+month_price: (\d+),\s+tracked_posts_per_month: (\d+)/);
  const plans = [];
  for (const block of text.split(/^ {2}(?=[A-Z]+: \{$)/m).slice(1)) {
    const key = block.match(/^([A-Z]+):/)[1];
    const num = (field) => Number(block.match(new RegExp(`\\b${field}: (\\d+)`))?.[1] ?? 0);
    const limits = block.match(/publishLimits\((\d[\d_,]*),\s*(\d+),\s*(\d+)\)/);
    plans.push({
      name: names[key] || key,
      monthly: num('month_price'),
      yearly: num('year_price'),
      channels: num('channel'),
      storage: num('storage_gb'),
      team: /team_members: true/.test(block),
      xPosts: limits ? Number(limits[1].replace(/\D/g, '')) : null,
      youtubePerDay: limits ? Number(limits[3]) : null,
    });
  }
  return {
    plans: plans.filter((p) => p.monthly > 0),
    addon: addon ? { price: Number(addon[1]), posts: Number(addon[2]) } : null,
  };
}

const KIND = { feat: 'new', fix: 'fix' };

async function readGit() {
  const [branch, head, status, tracking, ahead, logRaw, siteDirty] = await Promise.all([
    git('branch', '--show-current'),
    git('rev-parse', 'HEAD'),
    git('status', '--porcelain=v1'),
    git('rev-list', '--left-right', '--count', '@{u}...HEAD'),
    git('rev-list', '--count', 'origin/main..HEAD'),
    git('log', 'upstream/main..HEAD', '--no-merges', '--date=iso-strict', '--pretty=format:%H%x1f%ad%x1f%s'),
    git('status', '--porcelain=v1', '--', 'site'),
  ]);
  const commits = lines(logRaw).map((line) => {
    const [hash, at, subject] = line.split('\x1f');
    const m = subject.match(/^(\w+)(?:\(([^)]+)\))?!?:\s*(.*)$/);
    const text = m ? m[3] : subject;
    const plain = project?.plainChanges?.[hash.slice(0, 8)];
    return { hash, at, kind: KIND[m?.[1]] || 'chore', text: plain || text.charAt(0).toUpperCase() + text.slice(1) };
  });
  const [, unpushed] = (tracking || '0\t0').trim().split(/\s+/).map(Number);
  const published = project?.website?.publishedCommit;
  const siteAhead = published ? await git('rev-list', '--count', `${published}..HEAD`, '--', 'site') : null;
  return {
    branch: (branch || '').trim() || null,
    head: (head || '').trim() || null,
    files: lines(status).map((l) => l.slice(3)),
    unpushed: unpushed || 0,
    aheadOfMain: Number(ahead || 0),
    commits,
    siteChanges: Number(siteAhead || 0) + lines(siteDirty).length,
  };
}

// ---- Facts from the live server and sites ----

async function httpCheck(url, ua) {
  const started = Date.now();
  try {
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(10_000), headers: ua ? { 'user-agent': ua } : {} });
    const body = res.headers.get('content-type')?.includes('json') ? await res.json().catch(() => null) : null;
    return { ok: res.status < 400, status: res.status, ms: Date.now() - started, body };
  } catch {
    return { ok: false, status: null, ms: null };
  }
}

const certDays = (host) => new Promise((done) => {
  const socket = connect({ host, port: 443, servername: host, timeout: 8000 }, () => {
    const until = new Date(socket.getPeerCertificate().valid_to).getTime();
    socket.end();
    done(Number.isFinite(until) ? Math.floor((until - Date.now()) / 86_400_000) : null);
  });
  socket.on('error', () => done(null));
  socket.on('timeout', () => { socket.destroy(); done(null); });
});

function askServer() {
  if (!VPS) return Promise.resolve(null);
  return new Promise((done) => {
    const child = spawn('ssh', [
      '-i', SSH_KEY, '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8',
      '-o', 'ControlMaster=auto', '-o', 'ControlPersist=180', '-o', `ControlPath=/tmp/castrapid-tracker-%C`,
      VPS, 'bash -s',
    ], { stdio: ['pipe', 'pipe', 'ignore'] });
    const timer = setTimeout(() => child.kill(), 25_000);
    let out = '';
    child.stdout.on('data', (c) => { out += c; });
    child.on('error', () => { clearTimeout(timer); done(null); });
    child.on('close', (code) => { clearTimeout(timer); done(code === 0 ? parseServer(out) : null); });
    child.stdin.end(REMOTE_SCRIPT);
  });
}

function parseServer(out) {
  const parts = {};
  let current = null;
  for (const line of out.split('\n')) {
    if (line.startsWith('@@')) { current = line.slice(2).trim(); parts[current] = []; } else if (current && line) parts[current].push(line);
  }
  const pair = (key) => (parts[key]?.[0] || '0|0').split('|').map(Number);
  const [diskTotal, diskUsed] = pair('disk');
  const [memTotal, memFree] = pair('mem');
  const db = { users: null, orgs: null, recentFailed: null, scheduled: null, stuck: null, posts: {}, channels: {} };
  for (const row of parts.db || []) {
    const c = row.split('|');
    if (c[0] === 'users') db.users = Number(c[1]);
    if (c[0] === 'orgs') db.orgs = Number(c[1]);
    if (c[0] === 'recent_failed') db.recentFailed = Number(c[1]);
    if (c[0] === 'scheduled') db.scheduled = Number(c[1]);
    if (c[0] === 'stuck') db.stuck = Number(c[1]);
    if (c[0] === 'posts') db.posts[c[1]] = { published: Number(c[2]), failed: Number(c[3]) };
    if (c[0] === 'channels') db.channels[c[1]] = { connected: Number(c[2]), refresh: Number(c[3]), disabled: Number(c[4]) };
  }
  return {
    head: parts.head?.[0] || null,
    branch: parts.branch?.[0] || null,
    dirty: Number(parts.dirty?.[0] || 0),
    containers: (parts.containers || []).map((l) => {
      const [name, status] = l.split('|');
      return { name, status, ok: /^Up/.test(status) && !/unhealthy|Restarting/.test(status) };
    }),
    diskPct: diskTotal ? Math.round((diskUsed / diskTotal) * 100) : null,
    memTotal,
    memFree,
    env: parts.env || [],
    signupClosed: (parts.registration?.[0] || '').trim() === 'true',
    db: parts.db?.length ? db : null,
  };
}

// ---- Turning facts into answers ----

const LOCAL = { git: null, channels: [], pricing: { plans: [], addon: null }, expectedContainers: null };
let REMOTE = { server: null, app: null, api: null, site: null, cert: null, checkedAt: null, checking: false };
let lastChange = null;

function taskState(task, ctx) {
  const check = task.check;
  if (!check) return { done: !!task.done, auto: false, note: null };
  const env = ctx.env;
  if (!env) return { done: null, auto: true, note: "Can't check right now, because the server isn't answering." };
  if (check.env) {
    const missing = check.env.filter((k) => !env.includes(k));
    return { done: missing.length === 0, auto: true, note: missing.length ? 'Ticks itself when this is set on the server.' : null };
  }
  if (check.envAbsent) {
    const still = check.envAbsent.filter((k) => env.includes(k));
    return { done: still.length === 0, auto: true, note: still.length ? 'Ticks itself when this is off on the server.' : null };
  }
  if (check.flagOff) {
    return { done: !ctx.signupClosed, auto: true, note: ctx.signupClosed ? 'Ticks itself when signup opens on the server.' : null };
  }
  if (check.channel) {
    const rows = check.channel.map((id) => ctx.channelById[id]).filter(Boolean);
    const posted = rows.filter((c) => c.published > 0);
    if (rows.length && posted.length === rows.length) return { done: true, auto: true, note: null };
    const keys = [...new Set(rows.flatMap((c) => c.keysMissing))];
    const note = keys.length
      ? 'Waiting on the developer account. Ticks itself once a post goes out.'
      : 'The keys are in place. Connect it in the app and publish a post, and this ticks itself.';
    return { done: false, auto: true, note, keys, callback: rows.map((c) => `https://app.castrapid.com/integrations/social/${c.identifier}`) };
  }
  return { done: !!task.done, auto: false, note: null };
}

const buildChannels = (server) => LOCAL.channels.map((c) => {
  const env = server?.env;
  const db = server?.db;
  const keysMissing = env ? c.keys.filter((k) => !env.includes(k)) : [];
  const connected = db?.channels[c.identifier]?.connected ?? 0;
  const published = db?.posts[c.identifier]?.published ?? 0;
  const failed = db?.posts[c.identifier]?.failed ?? 0;
  const refresh = db?.channels[c.identifier]?.refresh ?? 0;
  let status = 'ready';
  if (!env) status = 'unknown';
  else if (published > 0) status = 'posting';
  else if (connected > 0) status = 'connected';
  else if (keysMissing.length) status = 'needs-keys';
  return { ...c, keysMissing, connected, published, failed, refresh, status };
});

const STATUS_ORDER = { posting: 0, connected: 1, ready: 2, 'needs-keys': 3, unknown: 4 };

function buildSnapshot() {
  const { git: repo } = LOCAL;
  const { server, app, api, site, cert } = REMOTE;
  const channels = buildChannels(server).sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.name.localeCompare(b.name));
  // The running app's own answer wins over the settings file, which needs a restart to apply.
  const signupClosed = typeof api?.body?.register === 'boolean' ? !api.body.register : server?.signupClosed;
  const ctx = {
    env: server?.env || null,
    signupClosed,
    channelById: Object.fromEntries(channels.map((c) => [c.identifier, c])),
  };

  const plan = project || { stages: [], tasks: [] };
  const tasks = plan.tasks.map((t) => ({ ...t, ...taskState(t, ctx) }));
  const stages = plan.stages.map((s) => {
    const own = tasks.filter((t) => t.stage === s.id);
    return { ...s, total: own.length, finished: own.filter((t) => t.done).length };
  });
  const currentIndex = stages.findIndex((s) => s.finished < s.total);
  const stageIndex = currentIndex === -1 ? stages.length - 1 : currentIndex;
  stages.forEach((s, i) => { s.state = currentIndex === -1 || i < stageIndex ? 'done' : i === stageIndex ? 'current' : 'later'; });
  const current = stages[stageIndex] || null;

  const stageRank = Object.fromEntries(stages.map((s, i) => [s.id, i]));
  const open = tasks
    .filter((t) => t.done !== true)
    .sort((a, b) => (a.due || '9') .localeCompare(b.due || '9') || (stageRank[a.stage] ?? -1) - (stageRank[b.stage] ?? -1));
  const yourNext = open.filter((t) => t.who === 'you');

  // ---- What needs a look ----
  const attention = [];
  const flag = (level, title, detail, room) => attention.push({ level, title, detail, room: room || null });
  const serverKnown = !!server;

  if (projectError) flag('now', "The tracker's plan file has a typo", `dashboard/data/project.json: ${projectError}. Showing the last good version.`);
  if (app && !app.ok) flag('now', 'The app is not answering', 'app.castrapid.com did not respond properly. Customers would see an error.');
  if (api && !api.ok && app?.ok) flag('now', 'Logins and posting cannot reach the app', 'The page opens, but the part behind it is not answering.');
  if (site && !site.ok) flag('now', 'The website is not answering', 'castrapid.com did not respond properly.');
  if (!serverKnown && REMOTE.checkedAt) flag('now', "Can't reach the server", 'Everything read from the server shows as unknown until it answers. The sites are checked separately.');
  const expected = LOCAL.expectedContainers;
  if (server && expected && server.containers.length !== expected) {
    flag('now', `Part of the app is missing: ${server.containers.length} of ${expected} background services exist`, 'Expected from deploy/docker-compose.yml.');
  }
  if (REMOTE.checkedAt && cert == null) flag('soon', "Couldn't check the app's security certificate", 'The check got no answer, so this is unknown rather than fine.');
  for (const c of server?.containers || []) {
    if (!c.ok) flag('now', `Part of the app is not running: ${c.name}`, c.status);
  }
  if (server?.db === null && serverKnown) flag('soon', "Can't read the app's database", 'Post and channel numbers are unknown until it answers.');
  if (server?.db?.recentFailed > 0) flag('now', `${server.db.recentFailed} ${server.db.recentFailed === 1 ? 'post' : 'posts'} failed in the last 7 days`, 'Open the calendar in the app to see the error and retry.');
  if (server?.db?.stuck > 0) flag('now', `${server.db.stuck} scheduled ${server.db.stuck === 1 ? 'post is' : 'posts are'} past their time and not published`, 'Publishing may have stalled. Check the calendar in the app.');
  for (const c of channels) {
    if (c.refresh > 0) flag('now', `${c.name} needs to be connected again`, 'The login expired, so its scheduled posts will fail.');
  }
  if (server && signupClosed === false && server.env.includes('ALLOW_UNBILLED_LOCAL_DEV')) {
    flag('now', 'Signup is open while billing is off', 'Anyone who signs up counts as fully paid. Close signup until Stripe is in.');
  }
  if (server?.diskPct >= 80) flag(server.diskPct >= 90 ? 'now' : 'soon', `The server's disk is ${server.diskPct}% full`, 'Clear old Docker images or add space.');
  if (server && server.memFree < 500) flag('soon', 'The server is low on memory', `${server.memFree} MB of ${server.memTotal} MB free.`);
  if (cert != null && cert < 21) flag(cert < 7 ? 'now' : 'soon', `The app's security certificate ends in ${cert} days`, 'It normally renews by itself, so check Caddy on the server if this stays.');

  let notLive = 0;
  if (server?.head && repo?.head && server.head !== repo.head) {
    notLive = repo.commits.findIndex((c) => c.hash === server.head);
    if (notLive === -1) notLive = repo.commits.length;
    flag('soon', `${notLive || 'Some'} finished ${notLive === 1 ? 'change is' : 'changes are'} not live yet`, 'They are in the code but not on the server. Deploy when you are ready.', 'done');
  }
  if (server?.dirty > 0) flag('soon', 'Files were edited directly on the server', `${server.dirty} changed there, which can block the next deploy.`);
  if (repo?.unpushed > 0) flag('soon', `${repo.unpushed} recorded ${repo.unpushed === 1 ? 'change is' : 'changes are'} not on GitHub yet`, 'They exist only on this Mac until pushed.');
  if (repo?.files.length) {
    const shown = repo.files.slice(0, 3).join(', ');
    const more = repo.files.length > 3 ? ` and ${repo.files.length - 3} more` : '';
    flag('soon', `${repo.files.length} file ${repo.files.length === 1 ? 'change is' : 'changes are'} not recorded yet`, `Ask Claude to commit: ${shown}${more}.`);
  }
  if (repo?.siteChanges > 0) flag('soon', 'The website has changes not published', 'castrapid.com is showing an older version of the site folder.');
  if (repo?.aheadOfMain > 0 && repo.branch !== 'main') {
    flag('later', `The ${repo.aheadOfMain} newest changes aren't in the main copy of the code`, 'Claude can merge them when you are ready.');
  }
  const today = new Date().toISOString().slice(0, 10);
  const soon = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
  for (const t of open) {
    if (t.due && t.due < today) flag('now', `Overdue: ${t.title}`, t.why || `It was due ${t.due}.`, 'todo');
    else if (t.due && t.due <= soon) flag('now', t.title, t.why || `Due ${t.due}.`, 'todo');
  }
  const rank = { now: 0, soon: 1, later: 2 };
  attention.sort((a, b) => rank[a.level] - rank[b.level]);

  // ---- What is working ----
  const working = [];
  const pass = (title, detail) => working.push({ title, detail });
  if (app?.ok) pass('The app is online', `app.castrapid.com answered in ${app.ms} ms.`);
  if (api?.ok) pass('Logins and posting can reach the app', `Answered in ${api.ms} ms.`);
  if (site?.ok) pass('The website is online', `castrapid.com answered in ${site.ms} ms.`);
  if (cert != null && cert >= 21) pass('The secure connection is valid', `The certificate has ${cert} days left.`);
  if (server?.containers.length && server.containers.every((c) => c.ok) && (!expected || server.containers.length === expected)) pass('All parts of the app are running', `All ${server.containers.length} background services on the server.`);
  if (server?.diskPct != null && server.diskPct < 80) pass('The server has room', `The disk is ${server.diskPct}% full, with ${server.memFree} MB of memory free.`);
  if (server?.head && repo?.head && server.head === repo.head) pass('The server runs the latest code', `The same version as this Mac, ${repo.head.slice(0, 8)}.`);
  if (server?.db?.recentFailed === 0 && server.db.stuck === 0) pass('No post failed in the last 7 days', 'Read from the live database.');
  const postingNames = channels.filter((c) => c.status === 'posting').map((c) => `${c.name} (${c.published})`);
  if (postingNames.length) pass('Real posts have gone out', `Published on ${postingNames.join(', ')}.`);

  const notLiveHashes = new Set(notLive > 0 ? repo.commits.slice(0, notLive).map((c) => c.hash) : []);
  const commits = (repo?.commits || []).map((c) => ({ ...c, live: serverKnown ? !notLiveHashes.has(c.hash) : null }));

  // ---- The one-line answer ----
  let headline;
  const urgentCount = attention.filter((a) => a.level === 'now').length;
  if (app && !app.ok) headline = 'The app is down.';
  else if (serverKnown && urgentCount) headline = `Castrapid has a problem: ${urgentCount} ${urgentCount === 1 ? 'thing needs' : 'things need'} fixing now.`;
  else if (!serverKnown) headline = REMOTE.checkedAt ? "Castrapid's server isn't answering." : 'Checking Castrapid now.';
  else if (signupClosed) headline = 'Castrapid is live, but not open to customers yet.';
  else headline = 'Castrapid is live and open to customers.';

  return {
    name: project?.name || 'Castrapid',
    summary: project?.summary || '',
    headline,
    stage: current && { index: stageIndex + 1, count: stages.length, name: current.name, goal: current.goal, finished: current.finished, total: current.total },
    stages,
    facts: {
      app: app ? (app.ok ? 'ok' : 'bad') : 'unknown',
      site: site ? (site.ok ? 'ok' : 'bad') : 'unknown',
      signup: signupClosed === undefined ? 'unknown' : signupClosed ? 'closed' : 'open',
      payments: serverKnown ? (server.env.includes('STRIPE_SECRET_KEY') ? 'on' : 'off') : 'unknown',
      accounts: server?.db?.users ?? null,
      scheduled: server?.db?.scheduled ?? null,
    },
    tasks,
    openCount: open.length,
    yourNext: yourNext.slice(0, 3).map((t) => t.id),
    yourCount: yourNext.length,
    attention,
    working,
    proven: project?.proven || [],
    blindSpots: project?.blindSpots || [],
    milestones: project?.milestones || [],
    decisions: project?.decisions || [],
    places: project?.places || [],
    deploy: project?.deploy || [],
    links: project?.links || {},
    channels,
    pricing: LOCAL.pricing,
    commits,
    branch: repo?.branch || null,
    deployed: server?.head?.slice(0, 8) || null,
    lastChange,
    localAt: LOCAL.at || null,
    remoteAt: REMOTE.checkedAt,
    remoteChecking: REMOTE.checking,
  };
}

// ---- Keeping it live ----

const clients = new Set();

function push() {
  if (!clients.size) return;
  const data = `data: ${JSON.stringify(buildSnapshot())}\n\n`;
  for (const res of clients) res.write(data);
}

let localRunning = false;
let localAgain = false;
async function refreshLocal() {
  if (localRunning) { localAgain = true; return; }
  localRunning = true;
  try {
    await loadProject();
    const [repo, channels, pricing, compose] = await Promise.all([readGit(), readChannels(), readPlans(), fs.readFile(join(REPO, 'deploy/docker-compose.yml'), 'utf8').catch(() => '')]);
    const expectedContainers = (compose.match(/^\s+container_name:/gm) || []).length || null;
    const moved = LOCAL.git && LOCAL.git.head !== repo.head;
    Object.assign(LOCAL, { git: repo, channels, pricing, expectedContainers, at: new Date().toISOString() });
    push();
    if (moved) refreshRemote();
  } finally {
    localRunning = false;
    if (localAgain) { localAgain = false; refreshLocal(); }
  }
}

let remoteRunning = false;
async function refreshRemote() {
  if (remoteRunning) return;
  remoteRunning = true;
  REMOTE.checking = true;
  try {
    const [server, app, api, site, cert] = await Promise.all([
      askServer(),
      httpCheck('https://app.castrapid.com'),
      httpCheck('https://app.castrapid.com/api/auth/can-register'),
      httpCheck('https://castrapid.com', BROWSER_UA),
      certDays('app.castrapid.com'),
    ]);
    REMOTE = { server, app, api, site, cert, checkedAt: new Date().toISOString(), checking: false };
  } finally {
    REMOTE.checking = false;
    remoteRunning = false;
    push();
  }
}

// Only look at the server while the tracker is open in a browser.
setInterval(() => { if (clients.size) refreshRemote(); }, REMOTE_EVERY);

let debounce = null;
try {
  watch(REPO, { recursive: true }, (_event, file) => {
    if (!file) return;
    const path = file.toString();
    if (IGNORED_PATH.test(path) || IGNORED_GIT.test(path)) return;
    if (!path.startsWith('.git/')) lastChange = { path, at: new Date().toISOString() };
    clearTimeout(debounce);
    debounce = setTimeout(refreshLocal, 500);
  });
} catch (err) {
  console.error(`Live watching is off: ${err.message}`);
  setInterval(refreshLocal, 15_000);
}

// ---- HTTP ----

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
  res.end(body);
}
const sendJson = (res, status, obj) => send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json' });

async function readJson(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 20_000) throw Object.assign(new Error('Too large'), { status: 413 });
  }
  try { return JSON.parse(raw); } catch { throw Object.assign(new Error('Invalid JSON'), { status: 400 }); }
}

async function handleTasks(req, res, id) {
  const origin = req.headers.origin;
  if (origin && !ALLOWED_HOSTS.has(origin.replace(/^https?:\/\//, ''))) return sendJson(res, 403, { error: 'Bad origin' });
  if (!(req.headers['content-type'] || '').startsWith('application/json') && req.method !== 'DELETE') return sendJson(res, 415, { error: 'JSON required' });
  if (!project) return sendJson(res, 503, { error: 'The plan file is not readable' });

  if (req.method === 'POST' && !id) {
    const body = await readJson(req);
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    if (!title || title.length > 200) return sendJson(res, 422, { error: 'Give the task a title of up to 200 characters' });
    const task = {
      id: `t-${randomUUID().slice(0, 8)}`,
      stage: project.stages.some((s) => s.id === body.stage) ? body.stage : null,
      who: body.who === 'claude' ? 'claude' : 'you',
      title,
      added: true,
    };
    project.tasks.push(task);
    await saveProject();
    return sendJson(res, 201, { id: task.id });
  }

  const task = project.tasks.find((t) => t.id === id);
  if (!task) return sendJson(res, 404, { error: 'No such task' });

  if (req.method === 'PATCH') {
    if (task.check) return sendJson(res, 409, { error: 'This one ticks itself' });
    const body = await readJson(req);
    task.done = !!body.done;
    if (task.done) task.doneAt = new Date().toISOString().slice(0, 10);
    else delete task.doneAt;
    await saveProject();
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'DELETE') {
    if (!task.added) return sendJson(res, 409, { error: 'Only tasks added here can be removed here' });
    project.tasks = project.tasks.filter((t) => t.id !== id);
    await saveProject();
    return sendJson(res, 200, { ok: true });
  }

  return sendJson(res, 405, { error: 'Method not allowed' });
}

const server = createServer(async (req, res) => {
  try {
    // Reject DNS-rebinding requests: only this machine's loopback names are served.
    if (!ALLOWED_HOSTS.has(req.headers.host || '')) return send(res, 403, 'Forbidden');
    const { pathname } = new URL(req.url, 'http://localhost');

    if (pathname === '/api/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(`data: ${JSON.stringify(buildSnapshot())}\n\n`);
      clients.add(res);
      req.on('close', () => clients.delete(res));
      if (!REMOTE.checkedAt || Date.now() - new Date(REMOTE.checkedAt).getTime() > 30_000) refreshRemote();
      return undefined;
    }
    if (pathname === '/api/snapshot') return sendJson(res, 200, buildSnapshot());
    if (pathname === '/api/check' && req.method === 'POST') {
      refreshLocal();
      refreshRemote();
      return sendJson(res, 202, { ok: true });
    }
    const taskPath = pathname.match(/^\/api\/tasks(?:\/([\w-]+))?$/);
    if (taskPath) return await handleTasks(req, res, taskPath[1]);

    const font = pathname.match(/^\/fonts\/([a-z-]+\.woff2)$/);
    if (font && req.method === 'GET') {
      return send(res, 200, await fs.readFile(join(FONT_DIR, font[1])), { 'Content-Type': 'font/woff2', 'Cache-Control': 'max-age=86400' });
    }
    const asset = STATIC[pathname];
    if (asset && req.method === 'GET') {
      return send(res, 200, await fs.readFile(join(HERE, 'public', asset[0])), { 'Content-Type': asset[1] });
    }
    return send(res, 404, 'Not found');
  } catch (err) {
    if (!res.headersSent) sendJson(res, err.status || 500, { error: err.status ? err.message : 'Server error' });
    else res.destroy();
    if (!err.status) console.error(err);
    return undefined;
  }
});

const url = `http://localhost:${PORT}`;
const openBrowser = () => {
  if (process.argv.includes('--open') && process.platform === 'darwin') execFile('open', [url], () => {});
};

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.log(`The tracker is already running at ${url}`);
    openBrowser();
    setTimeout(() => process.exit(0), 200);
    return;
  }
  throw err;
});

await refreshLocal();
server.listen(PORT, '127.0.0.1', () => {
  console.log(`Castrapid tracker: ${url}`);
  openBrowser();
});
