// Cloud memory for Watch Town: one record per date, behind a passphrase.
//
//   GET  ?op=status                → { claimed }
//   POST ?op=claim   { passphrase } → sets the passphrase the first time only
//   POST ?op=check   (auth)         → { ok: true } when the passphrase is right
//   GET  ?op=days    (auth)         → { days: { "YYYY-MM-DD": { day, sel, updatedAt } } }
//   PUT  ?op=day&date=YYYY-MM-DD (auth) { day, sel, updatedAt } → newest write wins
//
// `day` is the ledger's own day object ({ videos: [...] }) or null when the date
// was emptied. Auth is `Authorization: Bearer <base64 of the UTF-8 passphrase>`.
// Storage is injected so the logic can be tested without Vercel.

import { scryptSync, randomBytes, timingSafeEqual } from 'node:crypto';

const ROOT = 'watch-town/';
const AUTH_PATH = `${ROOT}auth.json`;
const DAY_PREFIX = `${ROOT}days/`;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_BODY = 256 * 1024;
const MIN_PASSPHRASE = 8;
const FUTURE_SLACK_MS = 5 * 60 * 1000;
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 32 };

export class ConflictError extends Error {}

const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });

function hashPassphrase(passphrase, salt) {
  return scryptSync(passphrase.normalize('NFC'), salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: 64 * 1024 * 1024 });
}

function decodeBearer(request) {
  const header = request.headers.get('authorization') || '';
  const m = /^Bearer\s+([A-Za-z0-9+/=_-]+)$/.exec(header.trim());
  if (!m) return null;
  try {
    return Buffer.from(m[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
  } catch {
    return null;
  }
}

const wholeSec = (v) => Math.max(0, Math.round(Number(v) || 0));

/** Keep only a well-formed ledger day (same shape the browser store accepts). */
export function cleanDay(day) {
  if (day === null) return null;
  if (!day || typeof day !== 'object' || !Array.isArray(day.videos)) throw new Error('day must be { videos: [...] } or null');
  const videos = day.videos.slice(0, 200).map((v) => {
    if (!v || typeof v !== 'object') throw new Error('bad video');
    return {
      id: String(v.id ?? '').slice(0, 40),
      title: String(v.title ?? 'Untitled video').slice(0, 200),
      total: wholeSec(v.total),
      entries: (Array.isArray(v.entries) ? v.entries : [])
        .slice(0, 500)
        .filter((e) => e && wholeSec(e.sec) > 0)
        .map((e) => ({ sec: wholeSec(e.sec), note: String(e.note ?? '').slice(0, 500) })),
    };
  });
  return day.example ? { example: true, videos } : { videos };
}

export function createMemoryApi({ storage, allowedOrigins = [], now = () => Date.now() }) {
  const originOk = (origin) =>
    !!origin && (allowedOrigins.includes(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin));

  function cors(request) {
    const origin = request.headers.get('origin');
    if (!originOk(origin)) return {};
    return {
      'access-control-allow-origin': origin,
      'access-control-allow-methods': 'GET, POST, PUT, OPTIONS',
      'access-control-allow-headers': 'authorization, content-type',
      'access-control-max-age': '600',
      vary: 'Origin',
    };
  }

  async function readJson(path) {
    const hit = await storage.read(path);
    if (!hit) return null;
    try {
      return { value: JSON.parse(hit.text), etag: hit.etag };
    } catch {
      return null;
    }
  }

  async function authorized(request) {
    const pass = decodeBearer(request);
    if (!pass) return false;
    const auth = await readJson(AUTH_PATH);
    if (!auth?.value?.salt || !auth.value.hash) return false;
    const want = Buffer.from(auth.value.hash, 'hex');
    const got = hashPassphrase(pass, Buffer.from(auth.value.salt, 'hex'));
    return want.length === got.length && timingSafeEqual(want, got);
  }

  async function body(request) {
    const text = await request.text();
    if (text.length > MAX_BODY) throw Object.assign(new Error('too large'), { status: 413 });
    try {
      return JSON.parse(text || '{}');
    } catch {
      throw Object.assign(new Error('invalid JSON'), { status: 400 });
    }
  }

  async function listDays() {
    const paths = (await storage.list(DAY_PREFIX)).filter((p) => p.endsWith('.json'));
    const days = {};
    // A few reads at a time keeps this quick without hammering storage.
    for (let i = 0; i < paths.length; i += 8) {
      const batch = await Promise.all(paths.slice(i, i + 8).map((p) => readJson(p)));
      batch.forEach((rec, k) => {
        const date = paths[i + k].slice(DAY_PREFIX.length, -'.json'.length);
        if (rec?.value && DATE_RE.test(date)) days[date] = { day: rec.value.day ?? null, sel: rec.value.sel ?? null, updatedAt: rec.value.updatedAt || 0 };
      });
    }
    return days;
  }

  async function putDay(date, input) {
    const record = {
      day: cleanDay(input.day === undefined ? null : input.day),
      sel: typeof input.sel === 'string' ? input.sel.slice(0, 40) : null,
      // A clock far ahead must not lock this date against every other device.
      updatedAt: Math.min(Number(input.updatedAt) || 0, now() + FUTURE_SLACK_MS),
    };
    if (!(record.updatedAt > 0)) throw Object.assign(new Error('updatedAt required'), { status: 400 });
    const path = `${DAY_PREFIX}${date}.json`;
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = await readJson(path);
      if (current && (current.value.updatedAt || 0) >= record.updatedAt) {
        return { accepted: false, record: { day: current.value.day ?? null, sel: current.value.sel ?? null, updatedAt: current.value.updatedAt } };
      }
      try {
        await storage.write(path, JSON.stringify(record), current ? { ifMatch: current.etag } : { createOnly: true });
        return { accepted: true, record };
      } catch (e) {
        if (!(e instanceof ConflictError)) throw e;
        // Someone wrote this date in between: read again and compare.
      }
    }
    throw Object.assign(new Error('busy, try again'), { status: 409 });
  }

  async function handle(request) {
    const headers = cors(request);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    const url = new URL(request.url);
    const op = url.searchParams.get('op') || '';
    try {
      if (!storage.configured) return json(503, { error: 'memory-not-configured' }, headers);

      if (op === 'status' && request.method === 'GET') {
        return json(200, { claimed: !!(await storage.read(AUTH_PATH)) }, headers);
      }

      if (op === 'claim' && request.method === 'POST') {
        const { passphrase } = await body(request);
        if (typeof passphrase !== 'string' || passphrase.trim().length < MIN_PASSPHRASE) {
          return json(400, { error: 'passphrase-too-short', min: MIN_PASSPHRASE }, headers);
        }
        const salt = randomBytes(16);
        const rec = { v: 1, salt: salt.toString('hex'), hash: hashPassphrase(passphrase, salt).toString('hex'), createdAt: now() };
        try {
          await storage.write(AUTH_PATH, JSON.stringify(rec), { createOnly: true });
        } catch (e) {
          if (e instanceof ConflictError) return json(409, { error: 'already-claimed' }, headers);
          throw e;
        }
        return json(201, { ok: true }, headers);
      }

      if (!(await authorized(request))) return json(401, { error: 'wrong-passphrase' }, headers);

      if (op === 'check' && request.method === 'POST') return json(200, { ok: true }, headers);

      if (op === 'days' && request.method === 'GET') {
        return json(200, { days: await listDays(), serverTime: now() }, headers);
      }

      if (op === 'day' && request.method === 'PUT') {
        const date = url.searchParams.get('date') || '';
        if (!DATE_RE.test(date)) return json(400, { error: 'bad-date' }, headers);
        return json(200, await putDay(date, await body(request)), headers);
      }

      return json(404, { error: 'unknown-op' }, headers);
    } catch (e) {
      const status = e.status || (/day must|bad video/.test(e.message) ? 400 : 500);
      if (status >= 500) console.error('memory api', e);
      return json(status, { error: status >= 500 ? 'server-error' : e.message }, headers);
    }
  }

  return { handle };
}
