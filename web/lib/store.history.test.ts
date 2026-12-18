import { describe, expect, it } from 'vitest';
import {
  devicePath,
  mergeDeviceSnapshot,
  mergeHistories,
  parseSyncPayload,
  saveDeviceSnapshot,
  type Cell,
  type DeviceHistory,
  type SnapshotStoreOps,
} from './store';

const TODAY = 1_800_000_000;
const day = 86400;
const at = (daysAgo: number) => Math.floor((TODAY - daysAgo * day) / 900) * 900;
const prior = (...cells: Cell[]): DeviceHistory =>
  ({ version: 1, deviceId: 'pc1', deviceName: 'PC 1', updatedAt: 1, cells });

function createMemoryStore(initial: Record<string, DeviceHistory> = {}) {
  const docs = new Map<string, DeviceHistory>(
    Object.entries(initial).map(([k, v]) => [k, structuredClone(v)]),
  );
  let clock = 1_700_000_000_000;
  const ops: SnapshotStoreOps = {
    nowMs: () => ++clock,
    async read(path) {
      const found = docs.get(path);
      return found ? structuredClone(found) : null;
    },
    async insert(path, payload) {
      if (docs.has(path)) return { conflict: true };
      docs.set(path, structuredClone(payload));
      return { conflict: false };
    },
    async update(path, expectedUpdatedAt, payload) {
      const current = docs.get(path);
      if (!current || current.updatedAt !== expectedUpdatedAt) return { updated: false };
      docs.set(path, structuredClone(payload));
      return { updated: true };
    },
  };
  return { docs, ops };
}

describe('monotonic union-max device synchronization', () => {
  it('never shrinks or deletes saved slots on legacy 8-day, 32-day, empty, partial, or zero syncs', () => {
    const saved = prior(
      { start: at(20), seconds: 800 },
      { start: at(3), seconds: 600 },
      { start: at(1), seconds: 450 },
    );
    // Lower value does not shrink positive seconds (8-day or 32-day client).
    expect(mergeDeviceSnapshot(saved, [{ start: at(3), seconds: 300 }], TODAY, 8)).toEqual(saved.cells);
    expect(mergeDeviceSnapshot(saved, [{ start: at(3), seconds: 300 }], TODAY, 32)).toEqual(saved.cells);
    // Zero transmission does not shrink positive seconds.
    expect(mergeDeviceSnapshot(saved, [{ start: at(3), seconds: 0 }], TODAY, 32)).toEqual(saved.cells);
    // Empty array never deletes within either 8-day or 32-day windows.
    expect(mergeDeviceSnapshot(saved, [], TODAY, 8)).toEqual(saved.cells);
    expect(mergeDeviceSnapshot(saved, [], TODAY, 32)).toEqual(saved.cells);
    // Partial snapshot leaves missing slots intact and raises higher measurements.
    expect(mergeDeviceSnapshot(saved, [{ start: at(3), seconds: 750 }], TODAY, 8)).toEqual([
      { start: at(20), seconds: 800 },
      { start: at(3), seconds: 750 },
      { start: at(1), seconds: 450 },
    ]);
  });

  it('does not fabricate seconds for unmeasured slots', () => {
    const merged = mergeDeviceSnapshot(null, [{ start: at(2), seconds: 300 }, { start: at(0), seconds: 120 }], TODAY, 32);
    expect(merged).toEqual([{ start: at(2), seconds: 300 }, { start: at(0), seconds: 120 }]);
    expect(merged.find(c => c.start === at(1))).toBeUndefined();
  });

  it('preserves old records without an age cutoff and merges restored/out-of-order PCs identically', () => {
    const old = prior(
      { start: at(730), seconds: 600 },
      { start: at(40), seconds: 700 },
      { start: at(18), seconds: 500 },
    );
    expect(mergeDeviceSnapshot(old, [], TODAY, 32)).toEqual(old.cells);
    expect(mergeDeviceSnapshot(old, [], TODAY, 8)).toEqual(old.cells);

    // Restored old PC sends stale/older subset while server already has newer slots.
    const serverState = prior({ start: at(10), seconds: 500 }, { start: at(1), seconds: 800 });
    const restoredPcPayload: Cell[] = [{ start: at(45), seconds: 900 }, { start: at(10), seconds: 200 }];
    const forward = mergeDeviceSnapshot(serverState, restoredPcPayload, TODAY, 32);
    const reverse = mergeDeviceSnapshot(prior(...restoredPcPayload), serverState.cells, TODAY, 8);
    const expected = [
      { start: at(45), seconds: 900 },
      { start: at(10), seconds: 500 },
      { start: at(1), seconds: 800 },
    ];
    expect(forward).toEqual(expected);
    expect(reverse).toEqual(expected);
  });

  it('does not double count duplicate slots in any order and preserves max across legacy duplicates', () => {
    const asc = [{ start: at(1), seconds: 300 }, { start: at(1), seconds: 400 }];
    const desc = [{ start: at(1), seconds: 400 }, { start: at(1), seconds: 300 }];
    const withZero = [{ start: at(1), seconds: 400 }, { start: at(1), seconds: 0 }];
    const base = prior({ start: at(365), seconds: 100 });

    expect(mergeDeviceSnapshot(base, asc, TODAY, 32)).toEqual([
      { start: at(365), seconds: 100 },
      { start: at(1), seconds: 400 },
    ]);
    expect(mergeDeviceSnapshot(base, desc, TODAY, 32)).toEqual([
      { start: at(365), seconds: 100 },
      { start: at(1), seconds: 400 },
    ]);
    expect(mergeDeviceSnapshot(base, withZero, TODAY, 32)).toEqual([
      { start: at(365), seconds: 100 },
      { start: at(1), seconds: 400 },
    ]);

    // Legacy stored document containing duplicate slots within the same PC.
    const legacyDup = prior(
      { start: at(365), seconds: 100 },
      { start: at(1), seconds: 600 },
      { start: at(1), seconds: 150 },
    );
    expect(mergeHistories([legacyDup], -Infinity, TODAY)).toEqual([
      { start: at(365), seconds: 100 },
      { start: at(1), seconds: 600 },
    ]);
    // Separate PCs still sum and cap at 900s.
    expect(mergeHistories([legacyDup, prior({ start: at(1), seconds: 500 })], -Infinity, TODAY)).toEqual([
      { start: at(365), seconds: 100 },
      { start: at(1), seconds: 900 },
    ]);
    expect(mergeHistories([legacyDup], at(180), TODAY)).toEqual([{ start: at(1), seconds: 600 }]);
  });

  it('keeps separate devices isolated and handles concurrent initial INSERT (23505) without loss', async () => {
    const store = createMemoryStore();
    const pathA = devicePath('user1', 'pc-a');
    const pathB = devicePath('user1', 'pc-b');

    let readCount = 0;
    let releaseFirstRead!: () => void;
    const bothReadNull = new Promise<void>(resolve => { releaseFirstRead = resolve; });
    const coordinatedOps: SnapshotStoreOps = {
      ...store.ops,
      async read(path) {
        const res = await store.ops.read(path);
        if (path === pathA && res === null) {
          readCount++;
          if (readCount === 2) releaseFirstRead();
          else await bothReadNull;
        }
        return res;
      },
    };

    await Promise.all([
      saveDeviceSnapshot(pathA, 'pc-a', 'PC A', [
        { start: at(2), seconds: 400 },
        { start: at(1), seconds: 600 },
      ], TODAY, 32, coordinatedOps),
      saveDeviceSnapshot(pathA, 'pc-a', 'PC A', [
        { start: at(2), seconds: 700 },
        { start: at(3), seconds: 300 },
      ], TODAY, 8, coordinatedOps),
      saveDeviceSnapshot(pathB, 'pc-b', 'PC B', [
        { start: at(1), seconds: 500 },
      ], TODAY, 32, coordinatedOps),
    ]);

    expect(store.docs.get(pathA)?.cells).toEqual([
      { start: at(3), seconds: 300 },
      { start: at(2), seconds: 700 },
      { start: at(1), seconds: 600 },
    ]);
    expect(store.docs.get(pathB)?.cells).toEqual([{ start: at(1), seconds: 500 }]);
  });

  it('re-reads and merges without loss or shrinkage on concurrent CAS update conflict', async () => {
    const path = devicePath('user1', 'pc-a');
    const store = createMemoryStore({
      [path]: {
        version: 1,
        deviceId: 'pc-a',
        deviceName: 'PC A',
        updatedAt: 100,
        cells: [{ start: at(5), seconds: 500 }],
      },
    });

    let initialReads = 0;
    let releaseReads!: () => void;
    const bothReadInitial = new Promise<void>(resolve => { releaseReads = resolve; });
    let casConflicts = 0;
    const coordinatedOps: SnapshotStoreOps = {
      ...store.ops,
      async read(p) {
        const res = await store.ops.read(p);
        if (res?.updatedAt === 100) {
          initialReads++;
          if (initialReads === 2) releaseReads();
          else await bothReadInitial;
        }
        return res;
      },
      async update(p, expected, payload) {
        const result = await store.ops.update(p, expected, payload);
        if (!result.updated) casConflicts++;
        return result;
      },
    };

    await Promise.all([
      saveDeviceSnapshot(path, 'pc-a', 'PC A', [
        { start: at(5), seconds: 800 },
        { start: at(1), seconds: 600 },
      ], TODAY, 32, coordinatedOps),
      // Second concurrent writer sends empty/lower values that previously would overwrite!
      saveDeviceSnapshot(path, 'pc-a', 'PC A', [
        { start: at(5), seconds: 0 },
        { start: at(2), seconds: 450 },
      ], TODAY, 32, coordinatedOps),
    ]);

    expect(casConflicts).toBeGreaterThanOrEqual(1);
    expect(store.docs.get(path)?.cells).toEqual([
      { start: at(5), seconds: 800 },
      { start: at(2), seconds: 450 },
      { start: at(1), seconds: 600 },
    ]);
  });

  it('validates legacy history and chunk payloads, enforces 900s/3500 limits, and ignores delete flags', () => {
    // Accepts long-offline (>32d) cells in both history and historyChunk.
    const chunk = parseSyncPayload({
      deviceName: 'Work<PC>\\1',
      historyChunk: [{ start: at(120), seconds: 900 }, { start: at(45), seconds: 0 }],
      removed: [at(1)],
      deleted: [at(2)],
      clear: true,
    }, TODAY);
    expect(chunk).toEqual({
      ok: true,
      deviceName: 'WorkPC1',
      cells: [{ start: at(120), seconds: 900 }, { start: at(45), seconds: 0 }],
      isChunk: true,
    });

    // Rejects invalid inputs: >900s, negative seconds, future slot, unaligned slot, >3500 cells, ambiguous payload.
    expect(parseSyncPayload({ history: [{ start: at(1), seconds: 901 }] }, TODAY).ok).toBe(false);
    expect(parseSyncPayload({ history: [{ start: at(1), seconds: -1 }] }, TODAY).ok).toBe(false);
    expect(parseSyncPayload({ history: [{ start: at(1) + 1, seconds: 60 }] }, TODAY).ok).toBe(false);
    expect(parseSyncPayload({ history: [{ start: -900, seconds: 60 }] }, TODAY).ok).toBe(false);
    expect(parseSyncPayload({ history: [{ start: TODAY + 1800, seconds: 60 }] }, TODAY).ok).toBe(false);
    expect(parseSyncPayload({ history: [], historyChunk: [] }, TODAY).ok).toBe(false);
    expect(parseSyncPayload({}, TODAY).ok).toBe(false);
    const tooMany = Array.from({ length: 3501 }, (_, i) => ({ start: i * 900, seconds: 60 }));
    expect(parseSyncPayload({ historyChunk: tooMany }, TODAY).ok).toBe(false);
  });
});
