import { describe, expect, it } from 'vitest';
import { mergeDeviceSnapshot, mergeHistories, type DeviceHistory } from './store';

const TODAY = 1_800_000_000;
const day = 86400;
const at = (daysAgo: number) => Math.floor((TODAY - daysAgo * day) / 900) * 900;
const prior = (...cells: { start: number; seconds: number }[]): DeviceHistory =>
  ({ version: 1, deviceId: 'pc1', deviceName: 'PC 1', updatedAt: 1, cells });

describe('month-long device synchronization', () => {
  it('retains old activity when a legacy eight-day PC overwrites recent data', () => {
    const old = prior({ start: at(20), seconds: 800 }, { start: at(3), seconds: 600 });
    const result = mergeDeviceSnapshot(old, [{ start: at(3), seconds: 300 }], TODAY, 8);
    expect(result).toEqual([{ start: at(20), seconds: 800 }, { start: at(3), seconds: 300 }]);
  });

  it('propagates cell deletion within the reported device window', () => {
    const old = prior({ start: at(20), seconds: 800 }, { start: at(3), seconds: 600 });
    expect(mergeDeviceSnapshot(old, [], TODAY, 8)).toEqual([{ start: at(20), seconds: 800 }]);
    expect(mergeDeviceSnapshot(old, [], TODAY, 32)).toEqual([]);
  });

  it('preserves historical records without an age cutoff', () => {
    const old = prior({ start: at(730), seconds: 600 }, { start: at(40), seconds: 700 }, { start: at(18), seconds: 500 });
    expect(mergeDeviceSnapshot(old, [], TODAY, 32)).toEqual(old.cells.slice(0, 2));
    expect(mergeDeviceSnapshot(old, [], TODAY, 8)).toEqual(old.cells);
  });
  it('does not double count a repeated slot and caps overlaps between PCs', () => {
    const incoming = [{ start: at(1), seconds: 300 }, { start: at(1), seconds: 400 }];
    const merged = mergeDeviceSnapshot(prior({ start: at(365), seconds: 100 }), incoming, TODAY, 32);
    expect(merged).toEqual([{ start: at(365), seconds: 100 }, { start: at(1), seconds: 400 }]);
    expect(mergeHistories([prior(...merged), prior({ start: at(1), seconds: 700 })], -Infinity, TODAY)).toEqual([{ start: at(365), seconds: 100 }, { start: at(1), seconds: 900 }]);
    expect(mergeHistories([prior(...merged)], at(180), TODAY)).toEqual([{ start: at(1), seconds: 400 }]);
  });
});
