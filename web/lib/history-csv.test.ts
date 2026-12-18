import { describe, expect, it } from 'vitest';
import { historyCsvRows } from './history-csv';
import type { DeviceHistory } from './store';

const now = 1800000000;
const old = Math.floor((now - 730 * 86400) / 900) * 900;
const recent = Math.floor((now - 86400) / 900) * 900;
const pc = (id: string, name: string, cells: DeviceHistory['cells']): DeviceHistory =>
  ({ version: 1, deviceId: id, deviceName: name, updatedAt: now * 1000, cells });

describe('complete CSV history', () => {
  it('exports years of retained records and each device with a capped total', () => {
    const rows = [...historyCsvRows([
      pc('a', 'PC "A", 日本語', [{ start: old, seconds: 180 }, { start: recent, seconds: 600 }]),
      pc('b', '=1+1', [{ start: recent, seconds: 500 }]),
    ], now)];
    expect(rows[0]).toBe('\uFEFFslot_start_utc,merged_seconds,"PC: PC ""A"", 日本語 [a]","PC: =1+1 [b]"\r\n');
    expect(rows[1]).toBe(new Date(old * 1000).toISOString() + ',180,180,\r\n');
    expect(rows[2]).toBe(new Date(recent * 1000).toISOString() + ',900,600,500\r\n');
    expect(rows).toHaveLength(3);
  });
  it('exports a valid header even when there is no recorded history', () => {
    expect([...historyCsvRows([], now)]).toEqual(['\uFEFFslot_start_utc,merged_seconds\r\n']);
  });
  it('keeps the maximum value for duplicate legacy slots within one PC without shrinking', () => {
    const rows = [...historyCsvRows([
      pc('a', 'PC A', [
        { start: recent, seconds: 600 },
        { start: recent, seconds: 120 },
        { start: recent, seconds: 0 },
      ]),
      pc('b', 'PC B', [
        { start: recent, seconds: 400 },
        { start: recent, seconds: 500 },
      ]),
    ], now)];
    expect(rows[1]).toBe(new Date(recent * 1000).toISOString() + ',900,600,500\r\n');
    expect(rows).toHaveLength(2);
  });
});
