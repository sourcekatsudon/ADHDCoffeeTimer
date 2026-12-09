import { useEffect, useRef, useState } from 'react';
import { command, onEvent, preset } from './bridge';
import { localizeError, translate } from './i18n';
import { PRESETS, type Snapshot } from './model';

export const SELECTOR_OPEN_GRACE_MS = 1900;
export const SELECTOR_LEAVE_GRACE_MS = 800;
export const SELECTOR_MAX_HOVER_IDLE_MS = 12_000;

export type SelectorCommand =
  | 'hide-selector'
  | 'selector-enter'
  | 'selector-leave'
  | 'selector-ready';

export type SelectorDeps = {
  selectPreset: (minutes: number) => Promise<unknown>;
  sendCommand: (kind: SelectorCommand) => Promise<unknown>;
  onClose?: () => void;
  onError?: (message: string) => void;
  isHoveredNow?: () => boolean;
  setTimeoutFn?: typeof setTimeout;
  clearTimeoutFn?: typeof clearTimeout;
};

export function createSelectorController(deps: SelectorDeps) {
  const scheduleTimer = deps.setTimeoutFn ?? setTimeout;
  const cancelTimer = deps.clearTimeoutFn ?? clearTimeout;
  let hovering = false;
  let hideTimer: ReturnType<typeof setTimeout> | undefined;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  let session = 0;

  function clearTimers() {
    if (hideTimer !== undefined) {
      cancelTimer(hideTimer);
      hideTimer = undefined;
    }
    if (idleTimer !== undefined) {
      cancelTimer(idleTimer);
      idleTimer = undefined;
    }
  }

  function safeCommand(kind: SelectorCommand) {
    try {
      return Promise.resolve(deps.sendCommand(kind)).catch(() => {});
    } catch {
      return Promise.resolve();
    }
  }

  function armIdleFailsafe() {
    if (idleTimer !== undefined) {
      cancelTimer(idleTimer);
      idleTimer = undefined;
    }
    if (!disposed) {
      idleTimer = scheduleTimer(() => {
        void close();
      }, SELECTOR_MAX_HOVER_IDLE_MS);
    }
  }

  function scheduleHide(delay = SELECTOR_OPEN_GRACE_MS) {
    if (hideTimer !== undefined) {
      cancelTimer(hideTimer);
      hideTimer = undefined;
    }
    if (!hovering && !disposed) {
      hideTimer = scheduleTimer(() => {
        void close();
      }, delay);
    }
  }

  function close() {
    session += 1;
    hovering = false;
    clearTimers();
    deps.onError?.('');
    deps.onClose?.();
    return safeCommand('hide-selector');
  }

  function onMount() {
    void safeCommand('selector-ready');
    scheduleHide(SELECTOR_OPEN_GRACE_MS);
    armIdleFailsafe();
  }

  function onShow() {
    session += 1;
    deps.onError?.('');
    hovering = Boolean(deps.isHoveredNow?.());
    clearTimers();
    void safeCommand('selector-ready');
    if (hovering) {
      void safeCommand('selector-enter');
    } else {
      scheduleHide(SELECTOR_OPEN_GRACE_MS);
    }
    armIdleFailsafe();
  }

  function onMouseEnter() {
    hovering = true;
    if (hideTimer !== undefined) {
      cancelTimer(hideTimer);
      hideTimer = undefined;
    }
    armIdleFailsafe();
    void safeCommand('selector-enter');
  }

  function onPointerActivity() {
    if (hovering) {
      armIdleFailsafe();
    }
  }

  function onMouseLeave() {
    hovering = false;
    scheduleHide(SELECTOR_LEAVE_GRACE_MS);
    void safeCommand('selector-leave');
  }

  function onBlur() {
    void close();
  }

  function onHidden() {
    void close();
  }

  function onKeyDown(key: string) {
    if (key === 'Escape') {
      void close();
      return true;
    }
    return false;
  }

  async function onChoosePreset(minutes: number) {
    const activeSession = session;
    hovering = false;
    clearTimers();
    deps.onError?.('');
    try {
      await deps.selectPreset(minutes);
      if (!disposed && session === activeSession) {
        deps.onClose?.();
      }
    } catch (error) {
      if (!disposed && session === activeSession) {
        deps.onError?.(String(error));
        // Never trap the user after an IPC or persistence failure:
        // keep the close button active and re-arm auto-hide recovery.
        scheduleHide(SELECTOR_OPEN_GRACE_MS);
        armIdleFailsafe();
      }
    }
  }

  function dispose() {
    disposed = true;
    clearTimers();
  }

  return {
    close,
    onMount,
    onShow,
    onMouseEnter,
    onPointerActivity,
    onMouseLeave,
    onBlur,
    onHidden,
    onKeyDown,
    onChoosePreset,
    dispose,
    isHovering: () => hovering,
  };
}

export function Selector({
  state,
  studio = false,
  onClose,
}: {
  state: Snapshot;
  studio?: boolean;
  onClose?: () => void;
}) {
  const t = translate(state.settings.language);
  const [error, setError] = useState('');
  const navRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const controllerRef = useRef<ReturnType<typeof createSelectorController> | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = createSelectorController({
      selectPreset: (minutes) => preset(minutes, { closeSelector: true }),
      sendCommand: (kind) => command(kind),
      onClose: () => onCloseRef.current?.(),
      onError: setError,
      isHoveredNow: () => Boolean(navRef.current?.matches(':hover')),
    });
  }
  useEffect(() => {
    if (studio) return;
    const controller = controllerRef.current!;
    let off: (() => void) | undefined;
    let gone = false;
    const onKey = (event: KeyboardEvent) => {
      if (controller.onKeyDown(event.key)) {
        event.preventDefault();
      }
    };
    const onBlur = () => controller.onBlur();
    const onVisibility = () => {
      if (document.hidden) controller.onHidden();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', onVisibility);
    onEvent('selector-show', () => controller.onShow())
      .then((f) => {
        if (gone) f();
        else off = f;
      })
      .catch(() => {});
    controller.onMount();
    return () => {
      gone = true;
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVisibility);
      controller.dispose();
      off?.();
    };
  }, [studio]);
  return (
    <nav
      ref={navRef}
      className={`selector glass ${studio ? 'selector-studio' : ''}`}
      aria-label={t('presets')}
      onMouseEnter={() => {
        if (!studio) controllerRef.current?.onMouseEnter();
      }}
      onMouseMove={() => {
        if (!studio) controllerRef.current?.onPointerActivity();
      }}
      onMouseLeave={() => {
        if (!studio) controllerRef.current?.onMouseLeave();
      }}
    >
      {!studio && (
        <button
          type="button"
          className="selector-close"
          aria-label={t('closeSelector')}
          title={t('closeSelector')}
          onClick={() => {
            void controllerRef.current?.close();
          }}
        >
          ×
        </button>
      )}
      {PRESETS.map((m) => (
        <button
          type="button"
          key={m}
          aria-pressed={m === state.settings.minutes}
          className={`selector-option ${m === state.settings.minutes ? 'selected' : ''}`}
          onClick={() => {
            if (studio) {
              void preset(m).catch(() => {});
            } else {
              void controllerRef.current?.onChoosePreset(m);
            }
          }}
        >
          {m}
          <small>{t('minutesUnit')}</small>
        </button>
      ))}
      {!studio && error && (
        <span
          className="selector-error"
          role="alert"
          title={localizeError(error, state.settings.language)}
        >
          {t('saveFailed')}
        </span>
      )}
    </nav>
  );
}
