import { useState } from 'react';
import { emit } from '@tauri-apps/api/event';
import type { Snapshot } from './model';
import { getSyncHistory, native } from './bridge';

export const CLOUD_BASE = 'https://adhd-coffee-focus.vercel.app';
export const RECENT_SYNC_WINDOW_DAYS = 32;
export const SYNC_CHUNK_SIZE = 1000;
const KEY = 'adhd-coffee-sync-v1';
const DEVICE_KEY = 'adhd-coffee-sync-device-v1';
const LAST_KEY = 'adhd-coffee-sync-last-v1';
const SYNCED_OLDER_KEY = 'adhd-coffee-sync-older-through-v1';
const MIN_INTERVAL_MS = 30 * 60 * 1000; // One upload per 30 minutes, only on linked PCs

export type HistoryCell = Snapshot['history'][number];
type Connection = { token: string; deviceId: string; expiresAt: number };
type OlderProgress = { deviceId: string; through: number };
export type SyncDependencies = {
  fetchImpl?: typeof fetch;
  loadHistory?: () => Promise<HistoryCell[]>;
  nowMs?: () => number;
  isNative?: boolean;
  storage?: Storage;
  chunkSize?: number;
};

const stored = (storage: Storage = localStorage): Connection | null => {
  try {
    const value = JSON.parse(storage.getItem(KEY) ?? 'null') as Connection | null;
    return value && typeof value.token === 'string' && typeof value.deviceId === 'string' ? value : null;
  } catch { return null; }
};
function readSyncedOlderThrough(storage: Storage, id: string): number {
  try {
    const raw = JSON.parse(storage.getItem(SYNCED_OLDER_KEY) ?? 'null') as OlderProgress | null;
    if (raw && raw.deviceId === id && Number.isSafeInteger(raw.through)) return raw.through;
  } catch {}
  return -1;
}
function writeSyncedOlderThrough(storage: Storage, id: string, through: number): void {
  storage.setItem(SYNCED_OLDER_KEY, JSON.stringify({ deviceId: id, through }));
}
function deviceId() {
  let id = localStorage.getItem(DEVICE_KEY);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(DEVICE_KEY, id);
  }
  return id;
}
const asError = async (response: Response): Promise<Error> => {
  const data = await response.json().catch(() => null) as { error?: string } | null;
  return new Error(data?.error ?? 'HTTP ' + response.status);
};
export async function pairPc(code: string): Promise<void> {
  const response = await fetch(CLOUD_BASE + '/api/device/redeem', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: code.trim().toUpperCase(), deviceId: deviceId() }),
  });
  if (!response.ok) throw await asError(response);
  const data = await response.json() as Connection;
  if (!/^[a-f0-9]{64}$/i.test(data.token)) throw new Error('Invalid device token');
  localStorage.setItem(KEY, JSON.stringify(data));
  localStorage.removeItem(LAST_KEY);
  localStorage.removeItem(SYNCED_OLDER_KEY);
  if (native) void emit('focus-sync-link-changed').catch(() => {});
}
export function disconnectPc() {
  localStorage.removeItem(KEY);
  localStorage.removeItem(LAST_KEY);
  localStorage.removeItem(SYNCED_OLDER_KEY);
  if (native) void emit('focus-sync-link-changed').catch(() => {});
}
export function connectedPc(storage: Storage = localStorage) {
  const c = stored(storage);
  return c !== null && c.expiresAt > Date.now();
}
export function lastSyncAt(storage: Storage = localStorage): number {
  return Number(storage.getItem(LAST_KEY) ?? '0') || 0;
}

/** Normalize, deduplicate by max seconds, and separate the standard 32-day
 * recent sync window (always sent whole) from older offline history (chunked). */
export function partitionSyncHistory(
  cells: HistoryCell[],
  nowSec: number,
  syncedOlderThrough: number,
  includeAllOlder: boolean,
): { recent: HistoryCell[]; older: HistoryCell[] } {
  const recentCutoff = nowSec - RECENT_SYNC_WINDOW_DAYS * 86400;
  const bySlot = new Map<number, number>();
  for (const row of cells) {
    if (!Number.isSafeInteger(row.start) || row.start < 0 || row.start % 900 !== 0 ||
        row.start > nowSec + 900 || !Number.isFinite(row.seconds) || row.seconds <= 0) continue;
    const clamped = Math.min(900, row.seconds);
    const existing = bySlot.get(row.start);
    bySlot.set(row.start, existing === undefined ? clamped : Math.max(existing, clamped));
  }
  const sorted = Array.from(bySlot, ([start, seconds]) => ({ start, seconds }))
    .sort((a, b) => a.start - b.start);
  const recent: HistoryCell[] = [];
  const older: HistoryCell[] = [];
  for (const cell of sorted) {
    if (cell.start >= recentCutoff) {
      recent.push(cell);
    } else if (includeAllOlder || cell.start > syncedOlderThrough) {
      older.push(cell);
    }
  }
  return { recent, older };
}

export function chunkCells(cells: HistoryCell[], chunkSize = SYNC_CHUNK_SIZE): HistoryCell[][] {
  const size = Math.max(1, Math.min(3500, Math.floor(chunkSize)));
  const chunks: HistoryCell[][] = [];
  for (let i = 0; i < cells.length; i += size) {
    chunks.push(cells.slice(i, i + size));
  }
  return chunks;
}

let sending = false;
export async function syncNow(
  state: Snapshot,
  force = false,
  deps: SyncDependencies = {},
): Promise<boolean> {
  const isNative = deps.isNative ?? native;
  const storage = deps.storage ?? localStorage;
  const nowMs = deps.nowMs ?? Date.now;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const loadHistory = deps.loadHistory ?? getSyncHistory;
  const chunkSize = deps.chunkSize ?? SYNC_CHUNK_SIZE;
  if (!isNative || !state.settings.historyEnabled) return false;
  const connection = stored(storage);
  if (!connection || !(nowMs() < connection.expiresAt)) return false;
  if (sending) return false;
  if (!force && nowMs() - lastSyncAt(storage) < MIN_INTERVAL_MS) return false;
  // A second window can disconnect or replace this link while we await I/O.
  // The device ID survives pairing, so it cannot identify the link by itself.
  const stillLinked = () => {
    const current = stored(storage);
    return current?.token === connection.token && current.deviceId === connection.deviceId &&
      current.expiresAt === connection.expiresAt && nowMs() < current.expiresAt;
  };
  sending = true;
  try {
    const allCells = await loadHistory();
    if (!stillLinked()) return false;
    const nowSec = Math.floor(nowMs() / 1000);
    const syncedOlderThrough = readSyncedOlderThrough(storage, connection.deviceId);
    const { recent, older } = partitionSyncHistory(allCells, nowSec, syncedOlderThrough, force);
    const deviceName = storage.getItem(DEVICE_KEY + '-name') || 'Windows PC';

    // A legacy server rejects this payload before changing any records. Even a
    // full local file can be missing slots that exist only on the server.
    const postCells = async (historyChunk: HistoryCell[]) => {
      const response = await fetchImpl(CLOUD_BASE + '/api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + connection.token },
        body: JSON.stringify({ deviceId: connection.deviceId, deviceName, historyChunk }),
      });
      if (!response.ok) throw await asError(response);
      const json = await response.json().catch(() => null) as {
        ok?: boolean;
        mergeMode?: string;
        supportsHistoryChunks?: boolean;
      } | null;
      if (json?.ok !== true || json.mergeMode !== 'union-max' || json.supportsHistoryChunks !== true) {
        throw new Error('The server did not confirm that focus history was saved.');
      }
    };

    if (!recent.length && !older.length && !force) return false;
    if (recent.length || !older.length) {
      await postCells(recent);
      if (!stillLinked()) return false;
    }
    let progressed = syncedOlderThrough;
    for (const chunk of chunkCells(older, chunkSize)) {
      if (!stillLinked()) return false;
      await postCells(chunk);
      if (!stillLinked()) return false;
      const tail = chunk[chunk.length - 1].start;
      if (tail > progressed) {
        progressed = tail;
        writeSyncedOlderThrough(storage, connection.deviceId, progressed);
      }
    }
    if (!stillLinked()) return false;
    storage.setItem(LAST_KEY, String(nowMs()));
    return true;
  } catch (error) {
    if (!stillLinked()) return false;
    throw error;
  } finally { sending = false; }
}

export function SyncSettings({ state }: { state: Snapshot }) {
  const japanese = state.settings.language === 'ja';
  const [paired, setPaired] = useState(() => connectedPc());
  const [last, setLast] = useState(() => lastSyncAt());
  const [code, setCode] = useState('');
  const [name, setName] = useState(() => localStorage.getItem(DEVICE_KEY + '-name') || 'Windows PC');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  async function act(operation: () => Promise<void>) {
    setBusy(true); setError(''); setMessage('');
    try { await operation(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setPaired(connectedPc()); setLast(lastSyncAt()); setBusy(false); }
  }
  return <section className="setting-group sync-setting">
    <div className="setting-row">
      <div>
        <span>{japanese ? 'クラウド同期（複数PC）' : 'Cloud sync (multiple PCs)'}</span>
        <small>{japanese ? 'Googleアカウントごとに作業履歴を統合。連携したPCだけ同期します。' : 'Merge focus history by Google account; opt-in on each PC.'}</small>
      </div>
      <span className={'sync-state' + (paired ? ' connected' : '')}>{paired ? (japanese ? '連携済み' : 'Linked') : (japanese ? '未接続' : 'Not linked')}</span>
    </div>
    <div className="sync-website"><a href={CLOUD_BASE} target="_blank" rel="noreferrer">
      {japanese ? 'Googleでログインして連携コードを発行 ↗' : 'Sign in with Google & get pairing code ↗'}
    </a><button type="button" className="sound-preview" onClick={() => void navigator.clipboard.writeText(CLOUD_BASE)}>
      {japanese ? 'URLコピー' : 'Copy URL'}
    </button></div>
    {!paired ? <>
      <div className="sync-connect-row">
        <label htmlFor="sync-code">{japanese ? '連携コード' : 'Pairing code'}</label>
        <input id="sync-code" autoComplete="off" spellCheck={false} inputMode="text"
          maxLength={16} placeholder="1234ABCD5678EF90" value={code}
          onChange={e => setCode(e.target.value.toUpperCase().replace(/[^0-9A-F]/g, ''))} />
        <button className="sound-preview" type="button" disabled={busy || !native || code.length !== 16}
          onClick={() => void act(async () => {
            await pairPc(code);
            setMessage(japanese ? '連携しました。' : 'Connected.');
            await syncNow(state, true);
            setLast(lastSyncAt());
            setCode('');
          })}>{busy ? '…' : (japanese ? '連携する' : 'Connect')}</button>
      </div>
    </> : <>
      <div className="sync-connect-row">
        <label htmlFor="sync-name">{japanese ? 'このPCの名前' : 'PC name'}</label>
        <input id="sync-name" maxLength={32} value={name} onChange={e => { setName(e.target.value); localStorage.setItem(DEVICE_KEY + '-name', e.target.value); }} />
      </div>
      <div className="sync-actions">
        <button className="sound-preview" type="button" disabled={busy || !state.settings.historyEnabled}
          onClick={() => void act(async () => {
            const sent = await syncNow(state, true);
            if (!sent) throw new Error('Could not start sync.');
            setMessage(japanese ? '同期しました。' : 'Synced.');
          })}>{japanese ? '今すぐ同期' : 'Sync now'}</button>
        <button className="sound-preview" type="button" onClick={() => {
          disconnectPc(); setPaired(false); setMessage(japanese ? 'このPCの連携を解除しました。' : 'Disconnected this PC.');
        }}>{japanese ? '連携解除' : 'Disconnect'}</button>
      </div>
      <small>{japanese ? '最終同期：' : 'Last synced: '}{last ? new Date(last).toLocaleString() : (japanese ? '未同期' : 'Never')}</small>
    </>}
    {!state.settings.historyEnabled && <small className="sync-error">{japanese ? '作業記録OFF中は同期しません。' : 'History is OFF, so sync is paused.'}</small>}
    {error && <small className="sync-error" role="alert">{error}</small>}
    {message && <small className="sync-message">{message}</small>}
    {!native && <small>{japanese ? 'クラウド同期はWindows/macOSアプリで利用できます。' : 'Cloud sync is available in the native app.'}</small>}
  </section>;
}
