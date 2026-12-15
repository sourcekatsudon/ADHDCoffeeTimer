import { invoke, isTauri } from '@tauri-apps/api/core';
import { useEffect, useRef, useState } from 'react';
import { languageInfo, localizeError, translate, type Language } from './i18n';
import { themeById } from './themes';

export function breakFrame(remainingMs: number, durationMs: number) {
  const ms = Math.max(0, Math.min(durationMs, remainingMs));
  return { seconds: Math.ceil(ms / 1_000), fraction: ms / durationMs };
}

export function FocusBreakScreen({
  lang,
  theme = 'mist-blue',
  frame,
  cancel,
  disable,
  disabling = false,
  error = '',
}: {
  lang: Language;
  theme?: string;
  frame: ReturnType<typeof breakFrame>;
  cancel: () => void;
  disable: () => void;
  disabling?: boolean;
  error?: string;
}) {
  const t = translate(lang);
  return (
    <main className="focus-break" lang={lang} dir={languageInfo(lang).dir} style={themeById(theme).style}>
      <section className="focus-break-panel" aria-labelledby="focus-break-title">
        <h1 id="focus-break-title">{t('focusBreak')}</h1>
        <div className="focus-break-dial" role="timer" aria-label={t('focusBreakRemaining')}>
          <svg viewBox="0 0 112 112" aria-hidden="true">
            <circle className="focus-break-track" cx="56" cy="56" r="51" />
            <circle className="focus-break-progress" cx="56" cy="56" r="51" pathLength="1"
              strokeDasharray={`${frame.fraction} 1`} visibility={frame.fraction > 0 ? 'visible' : 'hidden'}
              transform="rotate(-90 56 56)" />
          </svg>
          <div className="focus-break-readout">
            <span>{new Intl.NumberFormat(languageInfo(lang).locale).format(frame.seconds)}</span>
            <small>{t('secondsUnit')}</small>
          </div>
        </div>
        <div className="focus-break-actions">
          <button className="focus-break-skip" type="button" autoFocus onClick={cancel}>
            {t('focusBreakSkipOnce')} <span className="focus-break-key" aria-hidden="true">Esc</span>
          </button>
          <button className="focus-break-disable" type="button" onClick={disable}
            disabled={disabling} aria-busy={disabling}>
            {t('focusBreakTurnOff')}
          </button>
          {error && <p className="focus-break-error" role="alert">{localizeError(error, lang)}</p>}
        </div>
      </section>
    </main>
  );
}

type BreakState = { language: Language; theme: string; durationMs: number; remainingMs: number };

export function FocusBreakView() {
  const native = isTauri();
  const [state, setState] = useState<BreakState | null>(null);
  const [remaining, setRemaining] = useState(60_000);
  const [closed, setClosed] = useState(false);
  const cancelling = useRef(false);
  const disablingRef = useRef(false);
  const [disabling, setDisabling] = useState(false);
  const [error, setError] = useState('');
  const deadline = useRef(0);
  const cancel = () => {
    if (cancelling.current) return;
    if (!native) {
      setClosed(true);
      return;
    }
    cancelling.current = true;
    void invoke('cancel_focus_break').catch(() => { cancelling.current = false; });
  };

  const disable = () => {
    if (disablingRef.current || cancelling.current) return;
    if (!native) {
      setClosed(true);
      return;
    }
    disablingRef.current = true;
    setDisabling(true);
    setError('');
    void invoke('disable_focus_break').catch((reason) => {
      disablingRef.current = false;
      setDisabling(false);
      setError(String(reason));
    });
  };

  useEffect(() => {
    document.body.dataset.view = 'focus-break';
    document.title = 'ADHD Coffee Time';
    let gone = false;
    const initial = native
      ? invoke<BreakState>('get_focus_break')
      : Promise.resolve<BreakState>({
          language: new URLSearchParams(location.search).get('lang') === 'en' ? 'en' : 'ja',
          theme: 'mist-blue', durationMs: 60_000, remainingMs: 60_000,
        });
    void initial.then((value) => {
      if (gone) return;
      deadline.current = performance.now() + value.remainingMs;
      setRemaining(value.remainingMs);
      setState(value);
    }).catch(() => { /* Native deadline skips any view that is not ready. */ });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        e.preventDefault();
        cancel();
      }
    };
    document.addEventListener('keyup', onKey);
    return () => {
      gone = true;
      document.removeEventListener('keyup', onKey);
    };
  }, [native]);

  useEffect(() => {
    if (!state || closed) return;
    if (native) void invoke('focus_break_ready').catch(() => {});
    const tick = () => {
      const ms = deadline.current - performance.now();
      setRemaining(ms);
      if (!native && ms <= 0) setClosed(true);
    };
    const id = window.setInterval(tick, 100);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [native, state, closed]);

  if (!state || closed) return null;
  return <FocusBreakScreen lang={state.language} theme={state.theme}
    frame={breakFrame(remaining, state.durationMs)} cancel={cancel}
    disable={disable} disabling={disabling} error={error} />;
}
