'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { getStateDir } = require('./asar-engine');

const SAMPLE_INTERVAL_MS = 5000;
const MAX_IDLE_GAP_MS = 120000;
const MAX_ACTIVE_GAP_MS = 30 * 60000;
const ACTIVE_STATES = new Set(['working', 'tool_use', 'reviewing']);
const SESSION_ID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;

function getCliAccountHistoryDir(stateDir) {
  return path.join(stateDir || getStateDir({ create: false }), 'cli-account-history');
}

function observationPath(stateDir, sessionId) {
  if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) return null;
  return path.join(getCliAccountHistoryDir(stateDir), `${sessionId.toLowerCase()}.jsonl`);
}

function normalizeEmail(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return email.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(email) ? email : null;
}

function readLastObservation(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const buffer = Buffer.alloc(Math.min(size, 2048));
    const length = fs.readSync(fd, buffer, 0, buffer.length, size - buffer.length);
    return JSON.parse(buffer.toString('utf8', 0, length).trimEnd().split('\n').at(-1));
  } finally {
    fs.closeSync(fd);
  }
}

function recordCliAccountObservation(payload, { stateDir, now = Date.now() } = {}) {
  const file = observationPath(stateDir, payload?.conversation_id || payload?.session_id || payload?.sessionId);
  if (!file || !Number.isSafeInteger(now) || now <= 0) return false;
  const state = String(payload.agent_state || '');
  const active = ACTIVE_STATES.has(state);
  const email = state === 'authenticating' || state === 'initializing' ? null : normalizeEmail(payload.email);
  let previous = null;
  try { previous = readLastObservation(file); } catch {}
  if (previous?.email === email && previous.active === active && now >= previous.at && now - previous.at < SAMPLE_INTERVAL_MS) return false;

  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  // Start a fresh line even if another process was interrupted mid-write.
  fs.appendFileSync(file, `\n${JSON.stringify({ at: now, email, active })}\n`, { mode: 0o600 });
  return true;
}

function loadCliAccountWindows(stateDir, sessionId) {
  const file = observationPath(stateDir, sessionId);
  if (!file) return [];
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return []; }

  // Ignore a partial final write. Concurrent callbacks may arrive out of order.
  const observations = new Map();
  for (const line of raw.slice(0, raw.lastIndexOf('\n') + 1).split('\n')) {
    if (!line) continue;
    try {
      const record = JSON.parse(line);
      if (!Number.isSafeInteger(record?.at) || record.at <= 0) continue;
      const email = normalizeEmail(record.email);
      const old = observations.get(record.at);
      observations.set(record.at, {
        at: record.at,
        email: old && old.email !== email ? null : email,
        active: old ? old.active && record.active === true : record.active === true
      });
    } catch {}
  }

  const windows = [];
  let previous;
  for (const observation of [...observations.values()].sort((a, b) => a.at - b.at)) {
    if (previous?.email && previous.email === observation.email &&
        observation.at - previous.at <= (previous.active ? MAX_ACTIVE_GAP_MS : MAX_IDLE_GAP_MS)) {
      const last = windows.at(-1);
      if (last?.endMs === previous.at) {
        last.endMs = observation.at;
      } else {
        windows.push({ email: observation.email, startMs: previous.at, endMs: observation.at });
      }
    }
    previous = observation;
  }
  return windows;
}

function lookupCliAccount(windows, startMs, endMs) {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return null;
  let low = 0;
  let high = windows.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (windows[mid].startMs <= startMs) low = mid + 1;
    else high = mid;
  }
  const window = windows[low - 1];
  return window && endMs <= window.endMs ? window.email : null;
}

module.exports = {
  getCliAccountHistoryDir,
  recordCliAccountObservation,
  loadCliAccountWindows,
  lookupCliAccount
};
