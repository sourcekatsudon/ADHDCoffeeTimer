import { expect, it, vi } from 'vitest';
import type { Snapshot } from './model';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => false, invoke: vi.fn() }));

it('boots on a WebView without structuredClone and isolates subscriber state', async () => {
  vi.stubGlobal('structuredClone', undefined);
  let off: (() => void) | undefined;
  try {
    const bridge = await import('./bridge');
    const snapshots: Snapshot[] = [];
    off = await bridge.subscribe((s) => snapshots.push(s));
    snapshots[0].settings.minutes = 90;
    await bridge.command('toggle');
    expect(snapshots[1].settings.minutes).toBe(25);
    expect(snapshots[1].status).toBe('running');
  } finally {
    off?.();
    vi.unstubAllGlobals();
  }
});

it('native timer ticks preserve large history and settings references', async () => {
  const { initial } = await import('./model');
  const { applyTimerTick } = await import('./bridge');
  const history = [{ start: 900, seconds: 17 }];
  const previous: Snapshot = { ...initial, history };
  const next = applyTimerTick(previous, {
    remainingSecs: 1499,
    status: 'running',
    clockMs: 1790000000000,
  });
  expect(next.remainingSecs).toBe(1499);
  expect(next.status).toBe('running');
  expect(next.clockMs).toBe(1790000000000);
  expect(next.history).toBe(history);
  expect(next.settings).toBe(previous.settings);
});

it('changes always-on-top without changing the rest or work settings', async () => {
  const bridge = await import('./bridge');
  const snapshots: Snapshot[] = [];
  const off = await bridge.subscribe((s) => snapshots.push(s));
  try {
    expect(snapshots[0].settings.alwaysOnTop).toBe(false);
    const existing = { ...snapshots[0].settings };
    await bridge.updateSetting('alwaysOnTop', true);
    expect(snapshots[1].settings).toEqual({ ...existing, alwaysOnTop: true });
    await bridge.updateSetting('alwaysOnTop', false);
    expect(snapshots[2].settings).toEqual(existing);
  } finally {
    off();
  }
});

it('disables and reenables fullscreen breaks without forgetting duration or window level', async () => {
  const bridge = await import('./bridge');
  const snapshots: Snapshot[] = [];
  const off = await bridge.subscribe((s) => snapshots.push(s));
  try {
    expect(snapshots.at(-1)?.settings.fullscreenBreakEnabled).toBe(true);
    await bridge.updateSetting('breakMinutes', 13);
    await bridge.updateSetting('alwaysOnTop', true);
    const existing = { ...snapshots.at(-1)!.settings };
    await bridge.updateSetting('fullscreenBreakEnabled', false);
    expect(snapshots.at(-1)!.settings).toEqual({ ...existing, fullscreenBreakEnabled: false });
    await bridge.updateSetting('fullscreenBreakEnabled', true);
    expect(snapshots.at(-1)!.settings).toEqual(existing);
  } finally {
    await bridge.updateSetting('breakMinutes', 1);
    await bridge.updateSetting('alwaysOnTop', false);
    off();
  }
});
