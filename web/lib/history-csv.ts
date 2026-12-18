import type { DeviceHistory } from './store';

function quote(value: string): string {
  // Neutralize spreadsheet expressions, even when prefixed by whitespace.
  const safe = /^[\s]*[=+\-@]/u.test(value) || /^[\t\r\n]/u.test(value) ? "'" + value : value;
  return '"' + safe.replace(/"/g, '""') + '"';
}

/** All stored cells, one row per UTC time slot. Empty device cells mean no
 * record, not zero. Device-specific values are retained and the combined
 * value matches the dashboard's 900-second cap. */
export function* historyCsvRows(devices: DeviceHistory[], now = Date.now() / 1000): Generator<string> {
  const ordered = [...devices].sort((a, b) => a.deviceId.localeCompare(b.deviceId));
  yield '\uFEFF' + ['slot_start_utc', 'merged_seconds', ...ordered.map(d =>
    quote('PC: ' + d.deviceName + ' [' + d.deviceId + ']'))].join(',') + '\r\n';
  const slots = new Map<number, Map<number, number>>();
  ordered.forEach((device, index) => {
    for (const cell of device.cells) {
      if (!Number.isSafeInteger(cell.start) || cell.start < 0 || cell.start % 900 !== 0 ||
          cell.start > now + 900 || !Number.isFinite(cell.seconds) ||
          cell.seconds < 0 || cell.seconds > 900) continue;
      let row = slots.get(cell.start);
      if (!row) { row = new Map(); slots.set(cell.start, row); }
      const existing = row.get(index);
      row.set(index, existing === undefined ? cell.seconds : Math.max(existing, cell.seconds));
    }
  });
  for (const start of Array.from(slots.keys()).sort((a, b) => a - b)) {
    const row = slots.get(start)!;
    const total = Math.min(900, Array.from(row.values()).reduce((sum, n) => sum + n, 0));
    yield [new Date(start * 1000).toISOString(), total,
      ...ordered.map((_, i) => row.get(i) ?? '')].join(',') + '\r\n';
  }
}
