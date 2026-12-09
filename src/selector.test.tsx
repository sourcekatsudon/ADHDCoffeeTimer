import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  createSelectorController,
  Selector,
  SELECTOR_LEAVE_GRACE_MS,
  SELECTOR_MAX_HOVER_IDLE_MS,
  SELECTOR_OPEN_GRACE_MS,
  type SelectorCommand,
} from './selector';
import { initial, PRESETS } from './model';

describe('selector lifecycle controller', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('closes cleanly when selecting any of the 7 presets including the already selected value', async () => {
    for (const minutes of PRESETS) {
      const selected: number[] = [];
      const commands: SelectorCommand[] = [];
      const onClose = vi.fn();
      const controller = createSelectorController({
        selectPreset: async (m) => {
          selected.push(m);
        },
        sendCommand: async (kind) => {
          commands.push(kind);
        },
        onClose,
      });

      controller.onMount();
      controller.onMouseEnter();
      expect(controller.isHovering()).toBe(true);

      await controller.onChoosePreset(minutes);

      expect(selected).toEqual([minutes]);
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(controller.isHovering()).toBe(false);
      // No delayed hide-selector should fire after selection already closed.
      commands.length = 0;
      vi.advanceTimersByTime(SELECTOR_MAX_HOVER_IDLE_MS + 1000);
      expect(commands).toEqual([]);
      controller.dispose();
    }
  });

  it('preserves hover open grace and leave grace for normal pointer movement', () => {
    const commands: SelectorCommand[] = [];
    const onClose = vi.fn();
    const controller = createSelectorController({
      selectPreset: async () => {},
      sendCommand: async (kind) => {
        commands.push(kind);
      },
      onClose,
    });

    controller.onMount();
    expect(commands).toEqual(['selector-ready']);

    // Stays open during the grace period while moving from timer ring to selector.
    vi.advanceTimersByTime(SELECTOR_OPEN_GRACE_MS - 100);
    expect(onClose).not.toHaveBeenCalled();

    // Entering the selector cancels the open grace timer.
    controller.onMouseEnter();
    vi.advanceTimersByTime(SELECTOR_OPEN_GRACE_MS + 500);
    expect(onClose).not.toHaveBeenCalled();

    // Leaving schedules the short 800ms leave grace.
    controller.onMouseLeave();
    vi.advanceTimersByTime(SELECTOR_LEAVE_GRACE_MS - 50);
    expect(onClose).not.toHaveBeenCalled();
    vi.advanceTimersByTime(50);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(commands).toContain('hide-selector');
    controller.dispose();
  });

  it('recovers when mouseleave is dropped instead of sticking permanently', () => {
    const commands: SelectorCommand[] = [];
    const onClose = vi.fn();
    const controller = createSelectorController({
      selectPreset: async () => {},
      sendCommand: async (kind) => {
        commands.push(kind);
      },
      onClose,
    });

    controller.onMount();
    controller.onMouseEnter();

    // Active pointer movement inside selector extends the idle failsafe.
    vi.advanceTimersByTime(SELECTOR_MAX_HOVER_IDLE_MS - 1000);
    controller.onPointerActivity();
    vi.advanceTimersByTime(2000);
    expect(onClose).not.toHaveBeenCalled();

    // If mouseleave is dropped and no further activity arrives, failsafe closes it.
    vi.advanceTimersByTime(SELECTOR_MAX_HOVER_IDLE_MS);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(commands).toContain('hide-selector');
    expect(controller.isHovering()).toBe(false);
    controller.dispose();
  });

  it('closes immediately on explicit close, Escape, window blur, and hidden visibility', () => {
    for (const trigger of ['close', 'escape', 'blur', 'hidden'] as const) {
      const commands: SelectorCommand[] = [];
      const onClose = vi.fn();
      const controller = createSelectorController({
        selectPreset: async () => {},
        sendCommand: async (kind) => {
          commands.push(kind);
        },
        onClose,
      });

      controller.onMount();
      controller.onMouseEnter();
      expect(controller.isHovering()).toBe(true);

      if (trigger === 'close') void controller.close();
      if (trigger === 'escape') expect(controller.onKeyDown('Escape')).toBe(true);
      if (trigger === 'blur') controller.onBlur();
      if (trigger === 'hidden') controller.onHidden();

      expect(onClose).toHaveBeenCalledTimes(1);
      expect(controller.isHovering()).toBe(false);
      expect(commands).toContain('hide-selector');
      controller.dispose();
    }
  });

  it('recovers cleanly from preset IPC failure and command IPC failure without trapping the user', async () => {
    const errors: string[] = [];
    const onClose = vi.fn();
    const controller = createSelectorController({
      selectPreset: async () => {
        throw new Error('errorSave');
      },
      sendCommand: async () => {
        throw new Error('ipc unavailable');
      },
      onClose,
      onError: (message) => errors.push(message),
    });

    controller.onMount();
    controller.onMouseEnter();

    // Must not reject or leave hover stuck true.
    await expect(controller.onChoosePreset(30)).resolves.toBeUndefined();
    expect(errors.at(-1)).toContain('errorSave');
    expect(controller.isHovering()).toBe(false);

    // Explicit close still works immediately even when sendCommand rejects.
    await expect(controller.close()).resolves.toBeUndefined();
    expect(onClose).toHaveBeenCalledTimes(1);

    // Reopening clears the previous error and re-arms auto-hide.
    controller.onShow();
    expect(errors.at(-1)).toBe('');
    vi.advanceTimersByTime(SELECTOR_OPEN_GRACE_MS);
    expect(onClose).toHaveBeenCalledTimes(2);
    controller.dispose();
  });

  it('survives 35 rapid open, hover, select, close, and reopen cycles without stale hover or timer leaks', async () => {
    let hoveredDom = false;
    const chosen: number[] = [];
    const commands: SelectorCommand[] = [];
    const onClose = vi.fn();
    const controller = createSelectorController({
      selectPreset: async (m) => {
        chosen.push(m);
      },
      sendCommand: async (kind) => {
        commands.push(kind);
      },
      onClose,
      isHoveredNow: () => hoveredDom,
    });

    controller.onMount();
    for (let i = 0; i < 35; i++) {
      hoveredDom = false;
      controller.onShow();
      expect(controller.isHovering()).toBe(false);
      if (i % 3 === 0) {
        hoveredDom = true;
        controller.onMouseEnter();
        await controller.onChoosePreset(PRESETS[i % PRESETS.length]);
      } else if (i % 3 === 1) {
        hoveredDom = true;
        controller.onMouseEnter();
        controller.onBlur();
      } else {
        hoveredDom = true;
        controller.onMouseEnter();
        expect(controller.onKeyDown('Escape')).toBe(true);
      }
      expect(controller.isHovering()).toBe(false);
    }

    // Final reopen without entering must auto-hide after OPEN_GRACE (no stale hover).
    const closesBefore = onClose.mock.calls.length;
    hoveredDom = false;
    controller.onShow();
    vi.advanceTimersByTime(SELECTOR_OPEN_GRACE_MS);
    expect(onClose.mock.calls.length).toBe(closesBefore + 1);
    expect(chosen.length).toBe(12);
    expect(commands).toContain('hide-selector');
    controller.dispose();
  });
});

describe('selector markup', () => {
  it('renders an explicit localized close control and all 7 presets in interactive mode', () => {
    const markup = renderToStaticMarkup(<Selector state={initial} />);
    expect(markup).toContain('class="selector-close"');
    expect(markup).toContain('aria-label="時間選択を閉じる"');
    expect((markup.match(/class="selector-option/g) ?? []).length).toBe(7);
    expect(markup).toContain('aria-pressed="true"');
  });

  it('keeps exactly 7 preset buttons without a close button in studio gallery mode', () => {
    const markup = renderToStaticMarkup(<Selector state={initial} studio />);
    expect(markup).not.toContain('selector-close');
    expect((markup.match(/<button /g) ?? []).length).toBe(7);
  });
});
