import { describe, expect, it, vi } from 'vitest';
import { initial } from './model';
import {
  chunkCells,
  partitionSyncHistory,
  syncNow,
  type HistoryCell,
} from './sync';

const NOW_SEC = 1_800_000_000;
const NOW_MS = NOW_SEC * 1000;
const DAY = 86400;
const slotAt = (daysAgo: number, offsetSlots = 0) =>
  Math.floor((NOW_SEC - daysAgo * DAY) / 900) * 900 + offsetSlots * 900;

function memoryStorage(initialEntries: Record<string, string> = {}): Storage {
  const data = new Map<string, string>(Object.entries(initialEntries));
  return {
    get length() { return data.size; },
    clear() { data.clear(); },
    getItem(key: string) { return data.get(key) ?? null; },
    key(index: number) { return Array.from(data.keys())[index] ?? null; },
    removeItem(key: string) { data.delete(key); },
    setItem(key: string, value: string) { data.set(key, value); },
  };
}

function linkedStorage(deviceId = 'pc-1') {
  return memoryStorage({
    'adhd-coffee-sync-v1': JSON.stringify({
      token: 'a'.repeat(64),
      deviceId,
      expiresAt: NOW_MS + 86400_000,
    }),
    'adhd-coffee-sync-device-v1-name': 'Work PC',
  });
}

/** Faithful simulation of the LEGACY /api/sync route before our fix,
 * used to verify that an old server never mistakes a sparse chunk for a snapshot. */
function simulateLegacyServer(initialCells: HistoryCell[], nowSec: number) {
  let stored = [...initialCells];
  const requests: Record<string, unknown>[] = [];
  const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    requests.push(body);
    const cells = body.history;
    if (!Array.isArray(cells) || cells.length > 3500) {
      return new Response(JSON.stringify({ error: 'Invalid history array.' }), { status: 400 });
    }
    for (const row of cells as HistoryCell[]) {
      if (!Number.isInteger(row.start) || row.start % 900 !== 0 ||
          row.start < nowSec - 32 * DAY || row.start > nowSec + 900 ||
          typeof row.seconds !== 'number' || !Number.isFinite(row.seconds) ||
          row.seconds < 0 || row.seconds > 900) {
        return new Response(JSON.stringify({ error: 'Invalid 15-minute activity cell.' }), { status: 400 });
      }
    }
    const coverageDays = body.historyWindowDays === 32 ? 32 : 8;
    const coverageStart = nowSec - coverageDays * DAY;
    const map = new Map<number, HistoryCell>();
    for (const cell of stored) {
      if (cell.start < coverageStart) map.set(cell.start, cell);
    }
    for (const cell of cells as HistoryCell[]) map.set(cell.start, cell);
    stored = Array.from(map.values()).sort((a, b) => a.start - b.start);
    return new Response(JSON.stringify({ ok: true, updatedAt: nowSec * 1000 }), { status: 200 });
  });
  return { fetchImpl, requests, getStored: () => stored };
}

describe('desktop chunked sync and legacy server compatibility', () => {
  it('partitions recent 32-day cells from older offline backlog and clamps to 900s', () => {
    const cells: HistoryCell[] = [
      { start: slotAt(90), seconds: 1200 },
      { start: slotAt(45), seconds: 300 },
      { start: slotAt(45), seconds: 500 },
      { start: slotAt(5), seconds: 600 },
      { start: slotAt(1), seconds: 0 },
    ];
    const { recent, older } = partitionSyncHistory(cells, NOW_SEC, -1, false);
    expect(recent).toEqual([{ start: slotAt(5), seconds: 600 }]);
    expect(older).toEqual([
      { start: slotAt(90), seconds: 900 },
      { start: slotAt(45), seconds: 500 },
    ]);
    expect(chunkCells(older, 1)).toEqual([[older[0]], [older[1]]]);
  });

  it('uploads recent history then chunks long-offline backlog and resumes cleanly after failure', async () => {
    const storage = linkedStorage();
    const recent = [{ start: slotAt(2), seconds: 600 }, { start: slotAt(1), seconds: 450 }];
    const older = Array.from({ length: 5 }, (_, i) => ({
      start: slotAt(80 - i * 5),
      seconds: 300 + i * 60,
    }));
    const localHistory = [...older, ...recent];

    const uploaded = new Map<number, number>();
    const payloads: Record<string, unknown>[] = [];
    let callCount = 0;
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      callCount++;
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      payloads.push(body);
      // Fail on the 3rd request (2nd older chunk) to simulate network drop mid-backfill.
      if (callCount === 3) {
        return new Response(JSON.stringify({ error: 'Temporary outage' }), { status: 503 });
      }
      const list = (body.history ?? body.historyChunk) as HistoryCell[];
      for (const c of list) {
        uploaded.set(c.start, Math.max(uploaded.get(c.start) ?? 0, c.seconds));
      }
      return new Response(
        JSON.stringify({ ok: true, updatedAt: NOW_MS, mergeMode: 'union-max', supportsHistoryChunks: true }),
        { status: 200 },
      );
    });

    await expect(syncNow(initial, false, {
      isNative: true,
      storage,
      nowMs: () => NOW_MS,
      fetchImpl,
      loadHistory: async () => localHistory,
      chunkSize: 2,
    })).rejects.toThrow('Temporary outage');

    expect(payloads[0]).toMatchObject({ historyChunk: recent });
    expect(payloads[0]).not.toHaveProperty('history');
    expect(payloads[1]).toMatchObject({ historyChunk: older.slice(0, 2) });
    expect(payloads[1]).not.toHaveProperty('history');
    // Local history is never deleted, and LAST_KEY was not written so retry is allowed immediately.
    expect(storage.getItem('adhd-coffee-sync-last-v1')).toBeNull();
    expect(localHistory).toHaveLength(7);

    // Retry immediately: already-acked older chunk 0..1 is skipped; remaining 2..4 succeed!
    const retryStart = payloads.length;
    const ok = await syncNow(initial, false, {
      isNative: true,
      storage,
      nowMs: () => NOW_MS + 60_000,
      fetchImpl,
      loadHistory: async () => localHistory,
      chunkSize: 2,
    });
    expect(ok).toBe(true);
    const retryPayloads = payloads.slice(retryStart);
    expect(retryPayloads[0]).toMatchObject({ historyChunk: recent });
    expect(retryPayloads[1]).toMatchObject({ historyChunk: older.slice(2, 4) });
    expect(retryPayloads[2]).toMatchObject({ historyChunk: older.slice(4, 5) });
    expect(uploaded.size).toBe(7);

    // Subsequent automatic sync after interval does not re-upload already-synced older chunks.
    const nextStart = payloads.length;
    await syncNow(initial, false, {
      isNative: true,
      storage,
      nowMs: () => NOW_MS + 31 * 60_000,
      fetchImpl,
      loadHistory: async () => localHistory,
      chunkSize: 2,
    });
    expect(payloads.slice(nextStart)).toHaveLength(1);
    expect(payloads[nextStart]).toMatchObject({ historyChunk: recent });
  });

  it('never lets a legacy server mistake sparse chunks for snapshots and preserves older records until upgrade', async () => {
    const storage = linkedStorage();
    const recent = [{ start: slotAt(10), seconds: 700 }, { start: slotAt(2), seconds: 500 }];
    const older = [{ start: slotAt(60), seconds: 800 }, { start: slotAt(40), seconds: 600 }];
    const localHistory = [...older, ...recent];

    const serverExisting = [
      { start: slotAt(100), seconds: 900 },
      { start: slotAt(10), seconds: 850 },
      { start: slotAt(3), seconds: 600 },
    ];
    const legacy = simulateLegacyServer(serverExisting, NOW_SEC);
    await expect(syncNow(initial, false, {
      isNative: true,
      storage,
      nowMs: () => NOW_MS,
      fetchImpl: legacy.fetchImpl,
      loadHistory: async () => localHistory,
      chunkSize: 1,
    })).rejects.toThrow('Invalid history array.');
    expect(legacy.requests).toHaveLength(1);
    expect(legacy.requests[0]).not.toHaveProperty('history');
    expect(legacy.getStored()).toEqual(serverExisting);
    expect(storage.getItem('adhd-coffee-sync-last-v1')).toBeNull();
    // Older backlog watermark was NOT advanced, so upgrading the server recovers all older cells.
    expect(storage.getItem('adhd-coffee-sync-older-through-v1')).toBeNull();

    // Now the server is upgraded to union-max + chunk support: next sync recovers `older`!
    const upgradedReceived: HistoryCell[] = [];
    const upgradedFetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      const list = (body.history ?? body.historyChunk) as HistoryCell[];
      upgradedReceived.push(...list);
      return new Response(
        JSON.stringify({ ok: true, updatedAt: NOW_MS + 1000, mergeMode: 'union-max', supportsHistoryChunks: true }),
        { status: 200 },
      );
    });
    await syncNow(initial, false, {
      isNative: true,
      storage,
      nowMs: () => NOW_MS + 31 * 60_000,
      fetchImpl: upgradedFetch,
      loadHistory: async () => localHistory,
      chunkSize: 1,
    });
    expect(upgradedReceived).toContainEqual(older[0]);
    expect(upgradedReceived).toContainEqual(older[1]);
  });

  it('does not wipe a legacy server when only older offline cells exist (no recent cells)', async () => {
    const storage = linkedStorage();
    const serverExisting = [{ start: slotAt(5), seconds: 750 }];
    const legacy = simulateLegacyServer(serverExisting, NOW_SEC);
    const olderOnly = [{ start: slotAt(50), seconds: 600 }];

    await expect(syncNow(initial, false, {
      isNative: true,
      storage,
      nowMs: () => NOW_MS,
      fetchImpl: legacy.fetchImpl,
      loadHistory: async () => olderOnly,
      chunkSize: 2,
    })).rejects.toThrow('Invalid history array.');

    // Legacy server rejected `historyChunk` with 400 and kept its existing recent data intact!
    expect(legacy.requests[0]).toMatchObject({ historyChunk: olderOnly });
    expect(legacy.requests[0]).not.toHaveProperty('history');
    expect(legacy.getStored()).toEqual(serverExisting);
    expect(storage.getItem('adhd-coffee-sync-older-through-v1')).toBeNull();
  });

  it('keeps the upload pending when a 200 response does not acknowledge the merge', async () => {
    const storage = linkedStorage();
    await expect(syncNow(initial, false, {
      isNative: true,
      storage,
      nowMs: () => NOW_MS,
      loadHistory: async () => [{ start: slotAt(60), seconds: 300 }],
      fetchImpl: async () => new Response('{}', { status: 200 }),
    })).rejects.toThrow('did not confirm');
    expect(storage.getItem('adhd-coffee-sync-older-through-v1')).toBeNull();
    expect(storage.getItem('adhd-coffee-sync-last-v1')).toBeNull();
  });

  it('skips automatic empty uploads when local history is empty', async () => {
    const storage = linkedStorage();
    const fetchImpl = vi.fn();
    const sent = await syncNow(initial, false, {
      isNative: true,
      storage,
      nowMs: () => NOW_MS,
      fetchImpl,
      loadHistory: async () => [],
    });
    expect(sent).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('sync ownership across async boundaries', () => {
  const ack = () => Response.json({ ok: true, mergeMode: 'union-max', supportsHistoryChunks: true });
  const state = { ...initial, settings: { ...initial.settings, historyEnabled: true } };
  const rows = [slotAt(1), slotAt(50), slotAt(45)].map(start => ({ start, seconds: 30 }));
  const key = 'adhd-coffee-sync-v1';
  const last = 'adhd-coffee-sync-last-v1';
  const older = 'adhd-coffee-sync-older-through-v1';

  it.each(['load', 'first post', 'old chunk', 'replace', 'expiry', 'last ack'])(
    'stops at %s and preserves the next link',
    async stage => {
      const storage = linkedStorage();
      let now = NOW_MS;
      const stop = () => {
        if (stage === 'expiry') now += DAY * 1000;
        else if (stage === 'replace') {
          const link = JSON.parse(storage.getItem(key)!);
          storage.setItem(key, JSON.stringify({ ...link, token: 'b'.repeat(64) }));
          storage.setItem(last, '123');
          storage.setItem(older, 'new-link-progress');
        } else {
          storage.removeItem(key);
          storage.removeItem(last);
          storage.removeItem(older);
        }
      };
      let posts = 0;
      const interruptedAt = stage === 'load' ? 0 : stage === 'old chunk' ? 2 : stage === 'last ack' ? 3 : 1;
      const deps = {
        storage, isNative: true, nowMs: () => now, chunkSize: 1,
        loadHistory: async () => {
          if (!interruptedAt) stop();
          return rows;
        },
        fetchImpl: async () => {
          if (++posts === interruptedAt) stop();
          return ack();
        },
      };
      expect(await syncNow(state, true, deps)).toBe(false);
      expect(posts).toBe(interruptedAt);
      expect(storage.getItem(last)).toBe(stage === 'replace' ? '123' : null);
      expect(storage.getItem(older)).toBe(stage === 'replace' ? 'new-link-progress' : null);
      storage.setItem(key, linkedStorage('fresh').getItem(key)!);
      const subsequent = vi.fn(async () => ack());
      expect(await syncNow(state, true, { ...deps, nowMs: () => NOW_MS,
        loadHistory: async () => rows, fetchImpl: subsequent })).toBe(true);
      expect(subsequent).toHaveBeenCalledTimes(3);
    },
  );

  it('does not start a sync at the expiration boundary', async () => {
    const storage = linkedStorage();
    const loadHistory = vi.fn(async () => rows);
    expect(await syncNow(state, true, { storage, isNative: true, nowMs: () => NOW_MS + DAY * 1000,
      loadHistory, fetchImpl: async () => ack() })).toBe(false);
    expect(loadHistory).not.toHaveBeenCalled();
  });
});
