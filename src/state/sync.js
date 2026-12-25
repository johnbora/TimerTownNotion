// Cloud memory, browser side: keeps every date of the ledger in the Vercel-hosted
// memory (api/memory) so all devices — and the Notion embed — share one ledger.
//
// Each date has a local "changed at" stamp. Edits are pushed a moment after they
// happen; the memory is pulled on connect, on focus and every couple of minutes.
// Per date, the newer copy wins. Dates this browser held before it ever synced are
// merged with what the memory has (by video), never dropped. Example videos are
// never uploaded. Failed pushes wait in a queue until the network is back.

import { store, deriveVideo } from './store.js';

const KEY = 'watch-town-memory-v1';
const PUSH_DELAY = 1200;
const PULL_EVERY = 120_000;
const DATA_ACTIONS = new Set(['addVideo', 'editVideo', 'removeVideo', 'selectVideo', 'deduct', 'removeEntry', 'undo', 'clearExample']);

function apiUrl() {
  // The old GitHub Pages copy talks to the memory on the custom domain.
  if (location.hostname === 'johnbora.github.io') return 'https://watch.xhonibora.com/api/memory';
  return new URL('/api/memory', location.origin).href;
}

const b64 = (text) => {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin);
};

function loadSaved() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (raw && typeof raw === 'object') {
      return { pass: typeof raw.pass === 'string' ? raw.pass : null, stamps: raw.stamps || {}, pending: raw.pending || [], lastSync: raw.lastSync || null };
    }
  } catch {
    /* blocked or corrupt: start clean */
  }
  return { pass: null, stamps: {}, pending: [], lastSync: null };
}

const watchedOf = (v) => (v ? deriveVideo(v).watched : 0);

/** Both sides had the date: keep every video, and for one on both sides the one watched further. */
export function mergeDays(local, remote) {
  if (!remote) return local;
  if (!local) return remote;
  const byId = new Map(remote.videos.map((v) => [v.id, v]));
  for (const v of local.videos) {
    const r = byId.get(v.id);
    if (!r || watchedOf(v) > watchedOf(r)) byId.set(v.id, v);
  }
  const order = [...remote.videos.map((v) => v.id), ...local.videos.map((v) => v.id).filter((id) => !remote.videos.some((r) => r.id === id))];
  return { videos: order.map((id) => byId.get(id)) };
}

export function createMemorySync() {
  const saved = loadSaved();
  const pending = new Set(saved.pending);
  const listeners = [];
  let status = { state: 'checking', lastSync: saved.lastSync, count: 0, message: '' };
  let pushTimer = null;
  let busy = null;
  let lastPull = 0;

  const persist = () => {
    try {
      localStorage.setItem(KEY, JSON.stringify({ pass: saved.pass, stamps: saved.stamps, pending: [...pending], lastSync: saved.lastSync }));
    } catch {
      /* keep working in memory */
    }
  };
  const setStatus = (patch) => {
    status = { ...status, ...patch };
    listeners.forEach((fn) => fn(status));
  };

  async function call(method, op, { body, date, pass = saved.pass } = {}) {
    const url = new URL(apiUrl());
    url.searchParams.set('op', op);
    if (date) url.searchParams.set('date', date);
    const headers = { accept: 'application/json' };
    if (pass) headers.authorization = `Bearer ${b64(pass)}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    let res;
    try {
      res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store' });
    } catch {
      throw Object.assign(new Error('offline'), { offline: true });
    }
    const type = res.headers.get('content-type') || '';
    const data = type.includes('json') ? await res.json().catch(() => null) : null;
    if (!data) throw Object.assign(new Error('unavailable'), { unavailable: true, status: res.status });
    if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status, code: data.error });
    return data;
  }

  function fail(e) {
    if (e.status === 401) {
      saved.pass = null;
      persist();
      setStatus({ state: 'needs-pass', message: 'The passphrase was changed or is wrong. Enter it again.' });
    } else if (e.offline) setStatus({ state: 'offline', message: '' });
    else if (e.unavailable || e.code === 'memory-not-configured') setStatus({ state: 'unavailable', message: '' });
    else setStatus({ state: 'error', message: e.message });
  }

  // ---- pull + merge -----------------------------------------------------------------

  async function pull() {
    const { days: remote } = await call('GET', 'days');
    const st = store.state;
    const apply = {};
    for (const [date, rec] of Object.entries(remote)) {
      const local = st.days[date];
      const stamp = saved.stamps[date] || 0;
      if (!local || local.example) {
        // Nothing real here (or just the examples): take the memory's copy.
        if (rec.day || local?.example) apply[date] = { day: rec.day, sel: rec.sel };
        saved.stamps[date] = rec.updatedAt;
        pending.delete(date);
      } else if (!stamp) {
        // Real local data that was never synced: merge rather than overwrite.
        const merged = mergeDays(local, rec.day);
        apply[date] = { day: merged, sel: st.sel[date] || rec.sel };
        saved.stamps[date] = Math.max(Date.now(), rec.updatedAt + 1);
        pending.add(date);
      } else if (rec.updatedAt > stamp) {
        apply[date] = { day: rec.day, sel: rec.sel };
        saved.stamps[date] = rec.updatedAt;
        pending.delete(date);
      } else if (rec.updatedAt < stamp) {
        pending.add(date);
      }
    }
    // Real dates the memory doesn't have yet (first sync, or the old address).
    for (const [date, day] of Object.entries(st.days)) {
      if (day.example || remote[date]) continue;
      saved.stamps[date] ||= Date.now();
      pending.add(date);
    }
    if (Object.keys(apply).length) store.applyRemote(apply);
    lastPull = Date.now();
    persist();
    return Object.values(remote).filter((r) => r.day).length;
  }

  async function push() {
    const st = store.state;
    for (const date of [...pending]) {
      const day = st.days[date] || null;
      if (day?.example) {
        pending.delete(date);
        continue;
      }
      const res = await call('PUT', 'day', {
        date,
        body: { day: day && { videos: day.videos }, sel: st.sel[date] || null, updatedAt: saved.stamps[date] || Date.now() },
      });
      pending.delete(date);
      if (!res.accepted) {
        // Another device saved this date more recently: show theirs.
        saved.stamps[date] = res.record.updatedAt;
        store.applyRemote({ [date]: { day: res.record.day, sel: res.record.sel } });
      }
      persist();
    }
  }

  /** Pull, merge, push — one at a time. */
  function syncNow({ pullFirst = true } = {}) {
    if (!saved.pass) return Promise.resolve();
    if (busy) return busy;
    busy = (async () => {
      setStatus({ state: 'syncing', message: '' });
      try {
        let count = status.count;
        if (pullFirst) count = await pull();
        await push();
        saved.lastSync = Date.now();
        persist();
        setStatus({ state: pending.size ? 'syncing' : 'synced', lastSync: saved.lastSync, count: Math.max(count, Object.keys(store.state.days).filter((d) => !store.state.days[d].example).length), message: '' });
      } catch (e) {
        fail(e);
      } finally {
        busy = null;
      }
    })();
    return busy;
  }

  function schedulePush() {
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => syncNow({ pullFirst: false }), PUSH_DELAY);
  }

  // ---- edits from the store -----------------------------------------------------------

  store.on('change', (state, action) => {
    if (!DATA_ACTIONS.has(action.type)) return;
    const date = action.date;
    if (!date) return;
    // Clearing the examples removes nothing the memory ever had.
    if (action.type === 'clearExample' && !saved.stamps[date]) return;
    saved.stamps[date] = Date.now();
    pending.add(date);
    persist();
    if (saved.pass) {
      setStatus({ state: 'syncing' });
      schedulePush();
    }
  });

  // ---- connect --------------------------------------------------------------------------

  async function probe() {
    if (saved.pass) return syncNow();
    try {
      const { claimed } = await call('GET', 'status', { pass: null });
      setStatus({ state: claimed ? 'needs-pass' : 'needs-setup', message: '' });
    } catch (e) {
      fail(e);
    }
  }

  async function connect(passphrase, { create = false } = {}) {
    try {
      if (create) await call('POST', 'claim', { body: { passphrase }, pass: null });
      await call('POST', 'check', { pass: passphrase });
    } catch (e) {
      if (e.status === 401) return { ok: false, message: 'That passphrase doesn’t match your memory.' };
      if (e.code === 'already-claimed') {
        setStatus({ state: 'needs-pass' });
        return { ok: false, message: 'A memory already exists. Enter its passphrase to connect.' };
      }
      if (e.code === 'passphrase-too-short') return { ok: false, message: 'Use at least 8 characters.' };
      fail(e);
      return { ok: false, message: e.offline ? 'You seem to be offline.' : 'The memory couldn’t be reached.' };
    }
    saved.pass = passphrase;
    persist();
    await syncNow();
    return { ok: status.state === 'synced' || status.state === 'syncing', message: status.message };
  }

  function forget() {
    saved.pass = null;
    persist();
    setStatus({ state: 'needs-pass', message: '' });
  }

  // Pick up other devices' changes when you come back to this one.
  const maybePull = () => {
    if (saved.pass && document.visibilityState === 'visible' && Date.now() - lastPull > 15_000) syncNow();
  };
  document.addEventListener('visibilitychange', maybePull);
  window.addEventListener('focus', maybePull);
  window.addEventListener('online', () => saved.pass && syncNow());
  setInterval(() => saved.pass && document.visibilityState === 'visible' && syncNow(), PULL_EVERY);

  return {
    start: probe,
    connect,
    forget,
    syncNow,
    get status() {
      return status;
    },
    onStatus(fn) {
      listeners.push(fn);
      fn(status);
    },
    /** 'saved' | 'saving' | null for a date, for the date bar. */
    dateState(date) {
      if (!saved.pass) return null;
      if (pending.has(date)) return 'saving';
      return saved.stamps[date] ? 'saved' : null;
    },
  };
}
