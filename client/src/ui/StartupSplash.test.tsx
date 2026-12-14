import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StartupSplash, msUntilFilled } from './StartupSplash';
import { BootFallback } from './BootFallback';

beforeEach(() => { vi.useFakeTimers(); window.__splashT0 = 1000; });
afterEach(() => { vi.useRealTimers(); delete window.__splashT0; });

describe('msUntilFilled', () => {
  it('waits for the first drawing to be filled in, whatever the phase', () => {
    expect(msUntilFilled(1000)).toBe(2160);       // just opened: the whole first drawing
    expect(msUntilFilled(1000 + 2000)).toBe(160); // nearly filled
  });
  it('is 0 while the logo is fully coloured, otherwise waits for the next coloured hold', () => {
    expect(msUntilFilled(1000 + 2400)).toBe(0);
    expect(msUntilFilled(1000 + 3000 + 2300)).toBe(0);
    expect(msUntilFilled(1000 + 2700)).toBe(300 + 2160); // just missed: the next drawing's hold
    expect(msUntilFilled(1000 + 3000 + 500)).toBe(1660);
  });
});

describe('StartupSplash', () => {
  it('covers the app until loading has finished and the logo has been drawn once, then fades out and goes away', () => {
    vi.setSystemTime(0);
    vi.spyOn(performance, 'now').mockImplementation(() => Date.now() + 1000);
    const { container, rerender } = render(<><BootFallback side="app" /><StartupSplash /></>);
    expect(container.querySelector('.rf-startup')).not.toBeNull();

    rerender(<StartupSplash />); // the app has loaded at once...
    act(() => { vi.advanceTimersByTime(1000); });
    expect(container.querySelector('.rf-startup')).not.toHaveClass('is-fading'); // ...but the first drawing is not finished

    act(() => { vi.advanceTimersByTime(1200); }); // 2.2 s: the logo is coloured
    expect(container.querySelector('.rf-startup')).toHaveClass('is-fading');
    act(() => { vi.advanceTimersByTime(400); });
    expect(container.querySelector('.rf-startup')).toBeNull();
  });
  it('stays while a loading screen is still up', () => {
    vi.setSystemTime(0);
    vi.spyOn(performance, 'now').mockImplementation(() => Date.now() + 1000);
    const { container } = render(<><BootFallback side="admin" /><StartupSplash /></>);
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(container.querySelector('.rf-startup')).not.toHaveClass('is-fading');
  });
});
