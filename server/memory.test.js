// node --test server/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryApi, ConflictError } from './memory.js';

/** In-memory storage with the same create-only / ETag rules as Blob. */
function memoryStorage({ raceOn = null } = {}) {
  const files = new Map();
  let version = 0;
  return {
    configured: true,
    files,
    async read(path) {
      const f = files.get(path);
      return f ? { text: f.text, etag: f.etag } : null;
    },
    async write(path, text, { ifMatch, createOnly } = {}) {
      const cur = files.get(path);
      if (raceOn && path.includes(raceOn)) {
        // Another device writes this path just before us, once.
        raceOn = null;
        files.set(path, { text: JSON.stringify({ day: null, sel: null, updatedAt: 500 }), etag: `"v${++version}"` });
        throw new ConflictError('simulated race');
      }
      if (createOnly && cur) throw new ConflictError('exists');
      if (ifMatch && (!cur || cur.etag !== ifMatch)) throw new ConflictError('etag changed');
      files.set(path, { text, etag: `"v${++version}"` });
    },
    async list(prefix) {
      return [...files.keys()].filter((k) => k.startsWith(prefix));
    },
  };
}

const B64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const PASS = 'lamplight evening';
let clock = 1_800_000_000_000;

function setup(opts) {
  const storage = memoryStorage(opts);
  const api = createMemoryApi({ storage, allowedOrigins: ['https://johnbora.github.io'], now: () => clock });
  const call = async (method, query, { body, pass, origin } = {}) => {
    const headers = new Headers();
    if (pass) headers.set('authorization', `Bearer ${B64(pass)}`);
    if (origin) headers.set('origin', origin);
    if (body !== undefined) headers.set('content-type', 'application/json');
    const res = await api.handle(new Request(`https://watch.example/api/memory?${query}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }));
    const text = await res.text();
    return { status: res.status, headers: res.headers, json: text ? JSON.parse(text) : null };
  };
  return { storage, call };
}

const day = (title, secs = []) => ({ videos: [{ id: 'v1', title, total: 3600, entries: secs.map((sec) => ({ sec, note: '' })) }] });

test('claiming sets the passphrase once', async () => {
  const { call } = setup();
  assert.deepEqual((await call('GET', 'op=status')).json, { claimed: false });
  assert.equal((await call('POST', 'op=claim', { body: { passphrase: 'short' } })).status, 400);
  assert.equal((await call('POST', 'op=claim', { body: { passphrase: PASS } })).status, 201);
  assert.deepEqual((await call('GET', 'op=status')).json, { claimed: true });
  assert.equal((await call('POST', 'op=claim', { body: { passphrase: 'someone else entirely' } })).status, 409);
});

test('everything but status and claim needs the right passphrase', async () => {
  const { call } = setup();
  await call('POST', 'op=claim', { body: { passphrase: PASS } });
  assert.equal((await call('GET', 'op=days')).status, 401);
  assert.equal((await call('GET', 'op=days', { pass: 'not the passphrase' })).status, 401);
  assert.equal((await call('POST', 'op=check', { pass: PASS })).status, 200);
  assert.deepEqual((await call('GET', 'op=days', { pass: PASS })).json.days, {});
});

test('non-ASCII passphrases work', async () => {
  const { call } = setup();
  await call('POST', 'op=claim', { body: { passphrase: 'Përshëndetje Tiranë' } });
  assert.equal((await call('POST', 'op=check', { pass: 'Përshëndetje Tiranë' })).status, 200);
});

test('each date is its own record and the newest write wins', async () => {
  const { call } = setup();
  await call('POST', 'op=claim', { body: { passphrase: PASS } });
  const put = (date, body) => call('PUT', `op=day&date=${date}`, { pass: PASS, body });

  const a = await put('2026-10-10', { day: day('Lecture', [900]), sel: 'v1', updatedAt: 1000 });
  assert.equal(a.status, 200);
  assert.equal(a.json.accepted, true);
  await put('2026-10-11', { day: day('Seminar'), sel: null, updatedAt: 1000 });

  const stale = await put('2026-10-10', { day: day('Old copy'), sel: 'v1', updatedAt: 999 });
  assert.equal(stale.json.accepted, false);
  assert.equal(stale.json.record.day.videos[0].title, 'Lecture');

  const newer = await put('2026-10-10', { day: day('Lecture', [900, 600]), sel: 'v1', updatedAt: 2000 });
  assert.equal(newer.json.accepted, true);

  const { days } = (await call('GET', 'op=days', { pass: PASS })).json;
  assert.deepEqual(Object.keys(days).sort(), ['2026-10-10', '2026-10-11']);
  assert.equal(days['2026-10-10'].day.videos[0].entries.length, 2);
  assert.equal(days['2026-10-10'].updatedAt, 2000);
});

test('emptying a date is remembered as null, not lost', async () => {
  const { call } = setup();
  await call('POST', 'op=claim', { body: { passphrase: PASS } });
  await call('PUT', 'op=day&date=2026-10-10', { pass: PASS, body: { day: day('Lecture'), sel: 'v1', updatedAt: 1000 } });
  await call('PUT', 'op=day&date=2026-10-10', { pass: PASS, body: { day: null, sel: null, updatedAt: 1500 } });
  const { days } = (await call('GET', 'op=days', { pass: PASS })).json;
  assert.equal(days['2026-10-10'].day, null);
});

test('a clock far in the future cannot lock a date', async () => {
  const { call } = setup();
  await call('POST', 'op=claim', { body: { passphrase: PASS } });
  const r = await call('PUT', 'op=day&date=2026-10-10', { pass: PASS, body: { day: day('Ahead'), sel: null, updatedAt: clock + 10 * 86400e3 } });
  assert.ok(r.json.record.updatedAt <= clock + 5 * 60e3);
});

test('bad input is refused', async () => {
  const { call } = setup();
  await call('POST', 'op=claim', { body: { passphrase: PASS } });
  assert.equal((await call('PUT', 'op=day&date=10-10-2026', { pass: PASS, body: { day: null, updatedAt: 1 } })).status, 400);
  assert.equal((await call('PUT', 'op=day&date=2026-10-10', { pass: PASS, body: { day: { nope: true }, updatedAt: 1 } })).status, 400);
  assert.equal((await call('PUT', 'op=day&date=2026-10-10', { pass: PASS, body: { day: null } })).status, 400);
});

test('a write that loses a race is retried against the fresh record', async () => {
  const { call, storage } = setup({ raceOn: 'days/2026-10-10' });
  await call('POST', 'op=claim', { body: { passphrase: PASS } });
  const r = await call('PUT', 'op=day&date=2026-10-10', { pass: PASS, body: { day: day('Lecture'), sel: null, updatedAt: 1000 } });
  assert.equal(r.status, 200);
  assert.equal(r.json.accepted, true); // 1000 is newer than the racing write (500)
  assert.equal(JSON.parse(storage.files.get('watch-town/days/2026-10-10.json').text).updatedAt, 1000);
});

test('CORS only for the old GitHub Pages address (and local dev)', async () => {
  const { call } = setup();
  const pre = await call('OPTIONS', 'op=days', { origin: 'https://johnbora.github.io' });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), 'https://johnbora.github.io');
  const evil = await call('OPTIONS', 'op=days', { origin: 'https://evil.example' });
  assert.equal(evil.headers.get('access-control-allow-origin'), null);
});

test('reports when no storage is connected', async () => {
  const api = createMemoryApi({ storage: { configured: false } });
  const res = await api.handle(new Request('https://x/api/memory?op=status'));
  assert.equal(res.status, 503);
});
