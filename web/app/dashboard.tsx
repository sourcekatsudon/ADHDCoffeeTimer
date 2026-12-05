'use client';
import { useEffect, useMemo, useState } from 'react';
import DeveloperTokens from './developer-tokens';
import { ACTIVITY_RANGES, buildActivityDays, type ActivityRange } from '../lib/activity-grid';

type Cell = { start: number; seconds: number };
type Device = { id: string; name: string; updatedAt: number };
type HistoryResult = { history: Cell[]; totalSeconds: number; devices: Device[]; error?: string };
const formatMins = (seconds: number) => {
  const mins = Math.round(seconds / 60);
  return mins >= 60 ? Math.floor(mins / 60) + '時間 ' + (mins % 60) + '分' : mins + '分';
};
const dateLabel = (date: Date) =>
  (date.getMonth() + 1) + '/' + date.getDate() + ' ' + '日月火水木金土'[date.getDay()];
const n = (number: number) => String(number).padStart(2, '0');
const slotLabel = (date: Date, index: number, seconds: number) =>
  dateLabel(date) + ' ' + n(Math.floor(index / 4)) + ':' + n(index % 4 * 15) + '　' +
  (seconds > 0 ? formatMins(seconds) : '記録なし');

function Icon({ name }: { name: 'download' | 'refresh' | 'device' }) {
  return <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {name === 'download' ? <path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/> :
      name === 'refresh' ? <><path d="M20 7v5h-5M4 17v-5h5"/><path d="M19 11a7 7 0 0 0-12-5M5 13a7 7 0 0 0 12 5"/></> :
      <><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M12 17v4m-5 0h10"/></>}
  </svg>;
}

export default function Dashboard({ storageConfigured }: { storageConfigured: boolean }) {
  const [record, setRecord] = useState<(HistoryResult & { range: ActivityRange }) | null>(null);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [loading, setLoading] = useState(true);
  const [linking, setLinking] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [code, setCode] = useState('');
  const [expiry, setExpiry] = useState(0);
  const [copied, setCopied] = useState(false);
  const [range, setRange] = useState<ActivityRange>(7);
  const [refresh, setRefresh] = useState(0);
  const [selected, setSelected] = useState<{ day: number; index: number } | null>(null);

  useEffect(() => {
    if (!storageConfigured) { setLoading(false); return; }
    let active = true;
    let controller: AbortController | undefined;
    const load = async () => {
      controller?.abort();
      const request = new AbortController();
      controller = request;
      setLoading(true);
      try {
        const response = await fetch('/api/history?days=' + range, { cache: 'no-store', signal: request.signal });
        const result = await response.json() as HistoryResult;
        if (!response.ok) throw new Error(result.error ?? '履歴の取得に失敗しました');
        if (active && !request.signal.aborted) { setRecord({ ...result, range }); setError(''); }
      } catch (e) {
        if (active && !request.signal.aborted) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (active && !request.signal.aborted) setLoading(false);
      }
    };
    void load();
    const id = setInterval(() => void load(), 120_000);
    return () => { active = false; controller?.abort(); clearInterval(id); };
  }, [range, refresh, storageConfigured]);

  const ready = record?.range === range;
  const days = useMemo(() => buildActivityDays(record?.history ?? [], range), [record, range]);
  const today = record ? days[0]?.seconds ?? 0 : null;
  const total = ready ? days.reduce((sum, day) => sum + day.seconds, 0) : null;
  const selectedDay = selected && days.find(day => day.day.getTime() === selected.day);
  const detail = selectedDay && selected ? slotLabel(selectedDay.day, selected.index, selectedDay.cells[selected.index].seconds) : '';
  const changeRange = (next: ActivityRange) => { setSelected(null); setRange(next); setError(''); };

  async function issueCode() {
    setLinking(true); setActionError(''); setCopied(false);
    try {
      const res = await fetch('/api/pair', { method: 'POST' });
      const data = await res.json() as { code?: string; expiresAt?: number; error?: string };
      if (!res.ok || !data.code) throw new Error(data.error ?? '連携コードを作れませんでした');
      setCode(data.code); setExpiry(data.expiresAt ?? 0);
    } catch (e) { setActionError(e instanceof Error ? e.message : String(e)); }
    finally { setLinking(false); }
  }
  async function copyCode() {
    try { await navigator.clipboard.writeText(code); setCopied(true); }
    catch { setActionError('コピーできませんでした。コードを選択してコピーしてください。'); }
  }
  async function exportAll() {
    setExporting(true); setActionError('');
    try {
      const response = await fetch('/api/history/export', { cache: 'no-store' });
      if (!response.ok) {
        const body = await response.json().catch(() => ({})) as { error?: string };
        throw new Error(body.error ?? 'CSVのダウンロードに失敗しました。');
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url; anchor.download = 'focus-history-all.csv';
      document.body.appendChild(anchor); anchor.click(); anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (e) { setActionError(e instanceof Error ? e.message : String(e)); }
    finally { setExporting(false); }
  }

  return <div className="dashboard">
    <section className="overview" aria-label="集中時間の概要">
      <div className="overview-primary">
        <h1>集中の記録</h1>
        <span className="metric-label">今日の集中時間</span>
        <div className="hero-number">{today === null ? '—' : formatMins(today)}</div>
        <span className="date-caption">{record ? days[0].day.toLocaleDateString('ja-JP', { month: 'long', day: 'numeric', weekday: 'long' }) : '今日'}</span>
      </div>
      <div className="overview-secondary">
        <div className="secondary-stat">
          <span className="metric-label">直近{range}日間</span>
          <strong>{total === null ? '—' : formatMins(total)}</strong>
        </div>
        <div className="secondary-stat">
          <span className="metric-label">連携中のPC</span>
          <strong>{record ? record.devices.length + ' 台' : '—'}</strong>
        </div>
      </div>
    </section>

    {!storageConfigured && <div className="warning" role="status">クラウド保存領域が未接続です。</div>}
    {(error || actionError) && <div className="warning" role="alert">{[error, actionError].filter(Boolean).join('　')}</div>}

    <section className="history-panel" aria-labelledby="history-heading" aria-busy={loading}>
      <header className="history-heading">
        <div>
          <h2 id="history-heading">作業の足あと</h2>
          <p>15分ごとの集中時間</p>
        </div>
        <div className="history-actions">
          <button type="button" className="tiny-button refresh-button" onClick={() => setRefresh(v => v + 1)} disabled={loading || !storageConfigured} aria-label="履歴を更新"><Icon name="refresh"/><span>更新</span></button>
          <button type="button" className="tiny-button export-button" onClick={() => void exportAll()} disabled={exporting || !storageConfigured}><Icon name="download"/>{exporting ? '出力中…' : '全履歴CSV'}</button>
        </div>
      </header>
      <div className="history-toolbar">
        <div className="range-switch" role="group" aria-label="作業記録の表示期間">
          {ACTIVITY_RANGES.map(value => <button key={value} type="button" className={range === value ? 'active' : ''} aria-pressed={range === value} onClick={() => changeRange(value)}>{value}日</button>)}
        </div>
        <div className="legend" aria-label="集中時間の強さ：記録なしから15分">
          <span>記録なし</span><div className="legend-cells">{[0,1,2,3,4].map(level => <i key={level} data-level={level}/>)}</div><span>15分</span>
        </div>
      </div>
      {!ready ? <div className="history-placeholder" role="status">{error ? '履歴を読み込めませんでした。' : !storageConfigured ? '保存領域の接続が必要です。' : '履歴を読み込んでいます…'}</div> :
        <>
          {total === 0 && <p className="empty-note">この期間には、まだ集中の記録がありません。</p>}
          <div className={'activity-scroll' + (range > 7 ? ' activity-scroll-long' : '')} tabIndex={0} aria-label="日別集中履歴。横・縦にスクロールできます。">
            <div className="activity">
              <div className="ticks" aria-hidden="true"><span>日付</span><div className="tick-track">{[0,6,12,18,24].map(h => <span key={h} style={{ left: (h / 24 * 100) + '%' }}>{h}:00</span>)}</div><span>合計</span></div>
              {days.map((day, dayIndex) => {
                const stamp = day.day.getTime();
                const active = selected?.day === stamp ? selected.index : -1;
                return <div className={'activity-row' + (dayIndex === 0 ? ' today-row' : '') + (day.day.getDate() === 1 ? ' month-start' : '')} key={stamp}>
                  <div className="day-label"><b>{dateLabel(day.day)}</b>{dayIndex === 0 && <small>今日</small>}</div>
                  <div className="cell-row" tabIndex={0} role="group" aria-label={dateLabel(day.day) + 'の集中履歴。左右キーで15分枠を確認。'}
                    onFocus={() => setSelected(old => old?.day === stamp ? old : { day: stamp, index: 0 })}
                    onKeyDown={event => {
                      if (['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) {
                        event.preventDefault();
                        const index = event.key === 'Home' ? 0 : event.key === 'End' ? 95 : Math.max(0, Math.min(95, (active < 0 ? 0 : active) + (event.key === 'ArrowRight' ? 1 : -1)));
                        setSelected({ day: stamp, index });
                      }
                    }}>
                    {day.cells.map((cell, i) => <span key={i} className={'cell' + (active === i ? ' selected-cell' : '')} data-level={cell.seconds ? Math.max(1, Math.ceil(cell.seconds / 225)) : 0}
                      title={slotLabel(day.day, i, cell.seconds)} onClick={() => setSelected({ day: stamp, index: i })}/>)}
                  </div>
                  <div className="day-total">{day.seconds ? formatMins(day.seconds) : '—'}</div>
                </div>;
              })}
            </div>
          </div>
          <div className="history-caption"><span aria-live="polite">{detail || 'セルに触れると、その時間帯の記録を確認できます。'}</span><span>複数PCの重複は1枠15分まで</span></div>
        </>}
    </section>

    <section className="devices-section" aria-labelledby="devices-heading">
      <header className="section-title"><h2 id="devices-heading">PCの連携</h2><span>{record ? record.devices.length + ' 台' : '—'}</span></header>
      <div className="bottom-grid">
        <div className="device-list">
          {record?.devices.length ? <div className="devices">{record.devices.map(d => <div className="device" key={d.id}><span className="device-icon"><Icon name="device"/></span><div><b>{d.name}</b><small>最終同期：{new Date(d.updatedAt).toLocaleString('ja-JP')}</small></div></div>)}</div> : <p>{record ? 'まだPCが連携されていません。' : loading ? '連携状況を確認しています…' : '連携状況を取得できませんでした。'}</p>}
        </div>
        <div className="pair-section">
          <h3>PCを追加する</h3><p>PCアプリの「設定 → クラウド同期」に連携コードを入力してください。</p>
          {!code ? <button className="primary-button" disabled={linking || !storageConfigured} onClick={() => void issueCode()}>{linking ? '発行中…' : '連携コードを発行'}</button> :
            <div className="pairing"><div className="pair-code">{code}</div><button className="tiny-button" onClick={() => void copyCode()}>{copied ? 'コピー済み' : 'コピー'}</button><small>{new Date(expiry).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })}まで有効 · 1回だけ使用可能</small><button className="text-button" disabled={linking} onClick={() => void issueCode()}>新しいコードを発行</button></div>}
        </div>
      </div>
    </section>
    <details className="advanced"><summary>開発者API <span aria-hidden="true">＋</span></summary><DeveloperTokens storageConfigured={storageConfigured}/></details>
    <p className="privacy-note">入力内容・アプリ名・閲覧サイトは送信しません。連携したPCの15分ごとの稼働時間だけを保存します。</p>
  </div>;
}
