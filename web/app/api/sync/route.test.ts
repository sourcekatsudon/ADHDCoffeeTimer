import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import type { DeviceHistory, DeviceToken } from '../../../lib/store';

const mockState = vi.hoisted(() => ({
  ready: true,
  tokens: new Map<string, DeviceToken>(),
  docs: new Map<string, DeviceHistory>(),
  clock: 1_800_000_000_000,
}));

vi.mock('../../../lib/store', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/store')>('../../../lib/store');
  return {
    ...actual,
    storeReady: () => mockState.ready,
    readDocument: async (key: string) => {
      if (key.startsWith('focus/v1/token/')) {
        return mockState.tokens.get(key) ?? null;
      }
      const doc = mockState.docs.get(key);
      return doc ? structuredClone(doc) : null;
    },
    saveDeviceSnapshot: async (
      path: string,
      deviceId: string,
      deviceName: string,
      incoming: { start: number; seconds: number }[],
      now?: number,
      coverageDays?: number,
    ) => actual.saveDeviceSnapshot(path, deviceId, deviceName, incoming, now, coverageDays, {
      nowMs: () => ++mockState.clock,
      async read(p) {
        const doc = mockState.docs.get(p);
        return doc ? structuredClone(doc) : null;
      },
      async insert(p, payload) {
        if (mockState.docs.has(p)) return { conflict: true };
        mockState.docs.set(p, structuredClone(payload));
        return { conflict: false };
      },
      async update(p, expectedUpdatedAt, payload) {
        const cur = mockState.docs.get(p);
        if (!cur || cur.updatedAt !== expectedUpdatedAt) return { updated: false };
        mockState.docs.set(p, structuredClone(payload));
        return { updated: true };
      },
    }),
  };
});

import { POST } from './route';
import { devicePath, tokenPath } from '../../../lib/store';

const TOKEN = 'a'.repeat(64);
const USER = 'u'.repeat(64);
const DEVICE = '11111111-1111-4111-8111-111111111111';

function reqWith(body: unknown, token = TOKEN) {
  return new NextRequest('https://example.test/api/sync', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer ' + token,
    },
    body: JSON.stringify(body),
  });
}

describe('POST /api/sync', () => {
  beforeEach(() => {
    mockState.ready = true;
    mockState.tokens.clear();
    mockState.docs.clear();
    mockState.tokens.set(tokenPath(TOKEN), {
      userKey: USER,
      deviceId: DEVICE,
      expiresAt: Date.now() + 86400_000,
    });
  });

  it('preserves saved history on empty, partial, zero, and delete-marked requests while enforcing token scope', async () => {
    const nowSlot = Math.floor(Date.now() / 1000 / 900) * 900;
    const slotA = nowSlot - 3 * 86400;
    const slotB = nowSlot - 1 * 86400;
    const oldSlot = nowSlot - 90 * 86400;

    // Initial legacy sync
    let res = await POST(reqWith({
      deviceId: 'forged-device-id',
      deviceName: 'Main PC',
      historyWindowDays: 32,
      history: [{ start: slotA, seconds: 600 }, { start: slotB, seconds: 400 }],
    }));
    expect(res.status).toBe(200);
    const firstBody = await res.json();
    expect(firstBody).toMatchObject({ ok: true, mergeMode: 'union-max', supportsHistoryChunks: true });

    // Stored strictly under token's authenticated deviceId, never body.deviceId
    const path = devicePath(USER, DEVICE);
    expect(mockState.docs.has(devicePath(USER, 'forged-device-id'))).toBe(false);
    expect(mockState.docs.get(path)?.cells).toEqual([
      { start: slotA, seconds: 600 },
      { start: slotB, seconds: 400 },
    ]);

    // Legacy 8-day or 32-day client sends empty array + delete markers -> nothing erased!
    res = await POST(reqWith({
      deviceName: 'Main PC',
      historyWindowDays: 32,
      history: [],
      removed: [slotA, slotB],
      clear: true,
    }));
    expect(res.status).toBe(200);
    expect(mockState.docs.get(path)?.cells).toEqual([
      { start: slotA, seconds: 600 },
      { start: slotB, seconds: 400 },
    ]);

    // Zero / lower re-send -> never shrinks!
    res = await POST(reqWith({
      deviceName: 'Main PC',
      historyWindowDays: 8,
      history: [{ start: slotA, seconds: 0 }, { start: slotB, seconds: 100 }],
    }));
    expect(res.status).toBe(200);
    expect(mockState.docs.get(path)?.cells).toEqual([
      { start: slotA, seconds: 600 },
      { start: slotB, seconds: 400 },
    ]);

    // Chunked long-offline backfill (>32d) -> merged additively!
    res = await POST(reqWith({
      deviceName: 'Main PC',
      historyChunk: [{ start: oldSlot, seconds: 750 }, { start: slotB, seconds: 850 }],
    }));
    expect(res.status).toBe(200);
    expect(mockState.docs.get(path)?.cells).toEqual([
      { start: oldSlot, seconds: 750 },
      { start: slotA, seconds: 600 },
      { start: slotB, seconds: 850 },
    ]);
  });

  it('keeps existing validation and auth rejections intact', async () => {
    const nowSlot = Math.floor(Date.now() / 1000 / 900) * 900;
    const unauth = await POST(new NextRequest('https://example.test/api/sync', {
      method: 'POST',
      body: JSON.stringify({ history: [] }),
    }));
    expect(unauth.status).toBe(401);

    const overCap = await POST(reqWith({ history: [{ start: nowSlot, seconds: 901 }] }));
    expect(overCap.status).toBe(400);

    const future = await POST(reqWith({ history: [{ start: nowSlot + 3600, seconds: 60 }] }));
    expect(future.status).toBe(400);

    const badAlign = await POST(reqWith({ history: [{ start: nowSlot + 1, seconds: 60 }] }));
    expect(badAlign.status).toBe(400);
  });
});
