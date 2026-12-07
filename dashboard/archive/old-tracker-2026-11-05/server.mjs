#!/usr/bin/env node
// PostvixFork tracker: local server with no dependencies.
// Serves the dashboard, stores state in data/tracker.json, and reads facts about
// this project's folder. It binds to 127.0.0.1 only.
import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promises as fs, realpathSync, mkdirSync, existsSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.TRACKER_PORT || 4747);
const DATA_FILE = resolve(process.env.TRACKER_DATA || join(HERE, 'data', 'tracker.json'));
const REPO_DIR = resolve(process.env.TRACKER_REPO || join(HERE, '..'));
const MAX_BODY = 5 * 1024 * 1024;
const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);

const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/favicon.svg': ['favicon.svg', 'image/svg+xml'],
};

// Folders that never count as project code when scanning. `dashboard` is the tracker itself.
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dashboard', 'dist', 'build', 'out', 'target', 'coverage', 'vendor', '.next', '.cache', '.turbo', '.venv', 'venv', '__pycache__', '.idea', '.vscode', '.claude']);
const SKIP_FILES = new Set(['.DS_Store', 'Thumbs.db']);
const MAX_SCAN = 50000;

function localDay(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function stage(name, goal, criteria) {
  return {
    id: randomUUID(),
    name,
    goal,
    criteria: criteria.map((text) => ({ id: randomUUID(), text, done: false })),
    completedAt: null,
  };
}

function seed() {
  const now = new Date().toISOString();
  const stages = [
    stage('Define', 'Agree what PostvixFork is, who it is for, and what counts as done.', ['Project purpose written down', 'Scope of the first version agreed', 'First milestone set']),
    stage('Design', 'Decide how it will work before committing to code.', ['Architecture chosen', 'Key flows sketched', 'Open questions listed on the board']),
    stage('Build', 'Turn the plan into working software, one milestone at a time.', ['Core flows work end to end', 'Work is tracked on the board', 'Code committed regularly']),
    stage('Test', 'Prove it works and fix what does not.', ['Main flows tested', 'High-priority bugs closed', 'Known issues written down']),
    stage('Release', 'Ship it and capture what comes next.', ['Release checklist complete', 'First version shipped', 'Follow-up work added to the board']),
  ];
  return {
    version: 1,
    project: {
      name: 'PostvixFork',
      summary: '',
      startedAt: localDay(),
      focus: '',
      health: { status: 'unset', note: '', setAt: null },
      processCustomized: false,
      setupDismissed: false,
    },
    stages,
    currentStageId: stages[0].id,
    milestones: [],
    items: [],
    log: [
      { id: randomUUID(), kind: 'update', text: 'Project started from an empty folder.', at: now },
      { id: randomUUID(), kind: 'win', text: 'Local tracker dashboard set up.', at: now },
    ],
  };
}

const etagOf = (buf) => `"${createHash('sha256').update(buf).digest('hex').slice(0, 24)}"`;

function validState(s) {
  return s && typeof s === 'object' && !Array.isArray(s)
    && s.project && typeof s.project === 'object'
    && Array.isArray(s.stages) && s.stages.length > 0
    && Array.isArray(s.milestones) && Array.isArray(s.items) && Array.isArray(s.log);
}

async function writeState(buf) {
  const tmp = `${DATA_FILE}.${process.pid}.tmp`;
  await fs.writeFile(tmp, buf);
  await fs.rename(tmp, DATA_FILE);
}

function git(args) {
  return new Promise((done) => {
    execFile('git', args, { cwd: REPO_DIR, timeout: 4000, maxBuffer: 2 * 1024 * 1024 }, (err, stdout) => {
      done(err ? null : stdout.toString());
    });
  });
}

async function scanFiles() {
  const stack = [REPO_DIR];
  let files = 0;
  let lastModified = 0;
  let truncated = false;
  const byExt = new Map();
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      const full = join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) stack.push(full);
      } else if (e.isFile() && !SKIP_FILES.has(e.name)) {
        if (files >= MAX_SCAN) { truncated = true; stack.length = 0; break; }
        files += 1;
        const ext = extname(e.name).slice(1).toLowerCase() || 'other';
        byExt.set(ext, (byExt.get(ext) || 0) + 1);
        try {
          const { mtimeMs } = await fs.stat(full);
          if (mtimeMs > lastModified) lastModified = mtimeMs;
        } catch { /* file vanished mid-scan */ }
      }
    }
  }
  const topTypes = [...byExt.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([ext, count]) => ({ ext, count }));
  return { files, truncated, topTypes, lastModified: lastModified ? new Date(lastModified).toISOString() : null };
}

async function gitFacts() {
  // Only trust a repo rooted exactly at this project, never one in a parent folder.
  const top = await git(['rev-parse', '--show-toplevel']);
  if (!top || realpathSync(top.trim()) !== realpathSync(REPO_DIR)) return { isRepo: false };
  const branch = (await git(['branch', '--show-current']))?.trim() || null;
  const countRaw = await git(['rev-list', '--count', 'HEAD']);
  const commitCount = countRaw ? Number(countRaw.trim()) : 0;
  const dirtyRaw = await git(['status', '--porcelain', '--', '.', ':(exclude)dashboard']);
  const uncommitted = dirtyRaw ? dirtyRaw.split('\n').filter(Boolean).length : 0;
  const logRaw = commitCount ? await git(['log', '-n', '6', '--date=iso-strict', '--pretty=format:%h%x1f%ad%x1f%s']) : '';
  const commits = (logRaw || '').split('\n').filter(Boolean).map((line) => {
    const [hash, at, subject] = line.split('\x1f');
    return { hash, at, subject };
  });
  return { isRepo: true, branch, commitCount, uncommitted, commits };
}

let repoCache = { at: 0, value: null };
async function repoFacts() {
  if (repoCache.value && Date.now() - repoCache.at < 5000) return repoCache.value;
  const [scan, gitInfo] = await Promise.all([scanFiles(), gitFacts()]);
  repoCache = { at: Date.now(), value: { ...scan, git: gitInfo } };
  return repoCache.value;
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
  res.end(body);
}
const sendJson = (res, status, obj, headers = {}) => send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json', ...headers });

function readBody(req) {
  return new Promise((done, fail) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { fail(Object.assign(new Error('Body too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => done(Buffer.concat(chunks)));
    req.on('error', fail);
  });
}

async function handleState(req, res) {
  let current;
  try { current = await fs.readFile(DATA_FILE); } catch (err) {
    return sendJson(res, 500, { error: `Cannot read tracker.json: ${err.code || err.message}` });
  }
  const etag = etagOf(current);

  if (req.method === 'GET') {
    if (req.headers['if-none-match'] === etag) return send(res, 304, null, { ETag: etag });
    try {
      if (!validState(JSON.parse(current))) throw new Error('missing required fields');
    } catch (err) {
      return sendJson(res, 500, { error: `tracker.json is not valid: ${err.message}` });
    }
    return send(res, 200, current, { 'Content-Type': 'application/json', ETag: etag });
  }

  if (req.method === 'PUT') {
    const origin = req.headers.origin;
    if (origin && !ALLOWED_HOSTS.has(origin.replace(/^https?:\/\//, ''))) return sendJson(res, 403, { error: 'Bad origin' });
    if (!(req.headers['content-type'] || '').startsWith('application/json')) return sendJson(res, 415, { error: 'JSON required' });
    if (req.headers['if-match'] !== etag) return sendJson(res, 412, { error: 'State changed' }, { ETag: etag });
    const raw = await readBody(req);
    let parsed;
    try { parsed = JSON.parse(raw); } catch { return sendJson(res, 400, { error: 'Invalid JSON' }); }
    if (!validState(parsed)) return sendJson(res, 422, { error: 'Missing required fields' });
    const out = Buffer.from(`${JSON.stringify(parsed, null, 2)}\n`);
    await writeState(out);
    return sendJson(res, 200, { ok: true }, { ETag: etagOf(out) });
  }

  return sendJson(res, 405, { error: 'Method not allowed' });
}

const server = createServer(async (req, res) => {
  try {
    // Reject DNS-rebinding requests: only this machine's loopback names are served.
    if (!ALLOWED_HOSTS.has(req.headers.host || '')) return send(res, 403, 'Forbidden');
    const { pathname } = new URL(req.url, 'http://localhost');
    if (pathname === '/api/state') return await handleState(req, res);
    if (pathname === '/api/repo') {
      if (req.method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed' });
      return sendJson(res, 200, await repoFacts());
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
  }
});

function openBrowser(url) {
  if (process.argv.includes('--open') && process.platform === 'darwin') execFile('open', [url], () => {});
}

mkdirSync(dirname(DATA_FILE), { recursive: true });
if (!existsSync(DATA_FILE)) writeFileSync(DATA_FILE, `${JSON.stringify(seed(), null, 2)}\n`);

const url = `http://localhost:${PORT}`;
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.log(`Port ${PORT} is already in use. The tracker may already be running at ${url}`);
    openBrowser(url);
    setTimeout(() => process.exit(0), 200);
    return;
  }
  throw err;
});
server.listen(PORT, '127.0.0.1', () => {
  console.log(`PostvixFork tracker: ${url}`);
  console.log(`Data file: ${DATA_FILE}`);
  openBrowser(url);
});
