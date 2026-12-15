import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FocusBreakScreen, breakFrame } from './focus-break';
import { initial } from './model';

describe('Windows focus break view', () => {
  it('starts at 60 and does not round down a partial final second', () => {
    expect(breakFrame(61_000, 60_000)).toEqual({ seconds: 60, fraction: 1 });
    expect(breakFrame(35_001, 60_000).seconds).toBe(36);
    expect(breakFrame(1, 60_000).seconds).toBe(1);
    expect(breakFrame(-1, 60_000)).toEqual({ seconds: 0, fraction: 0 });
  });

  it('renders a labelled countdown and a real focused cancel button', () => {
    const markup = renderToStaticMarkup(
      <FocusBreakScreen lang="ja" frame={breakFrame(60_000, 60_000)} cancel={() => {}} disable={() => {}} />,
    );
    expect(markup).toContain('role="timer"');
    expect(markup).toContain('>60<');
    expect(markup).toContain('<button');
    expect(markup).toContain('今回だけスキップ');
    expect(markup).toContain('次回からオフ');
    expect(markup).toContain('autofocus');
  });

  it('defaults to one minute without changing the existing focus duration', () => {
    expect(initial.settings.breakMinutes).toBe(1);
    expect(initial.settings.defaultMinutes).toBe(25);
  });
});
