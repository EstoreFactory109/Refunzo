import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StartupSplash } from './StartupSplash';
import { BootFallback } from './BootFallback';

beforeEach(() => { vi.useFakeTimers(); window.__splashT0 = 1000; });
afterEach(() => { vi.useRealTimers(); delete window.__splashT0; });

describe('StartupSplash', () => {
  it('covers the app until loading has finished, then fades out at once (no waiting for the logo animation) and goes away', () => {
    vi.setSystemTime(0);
    vi.spyOn(performance, 'now').mockImplementation(() => Date.now() + 1000);
    const { container, rerender } = render(<><BootFallback side="app" /><StartupSplash /></>);
    expect(container.querySelector('.rf-startup')).not.toBeNull();

    rerender(<StartupSplash />); // the app has loaded
    act(() => { vi.advanceTimersByTime(100); });
    expect(container.querySelector('.rf-startup')).not.toHaveClass('is-fading'); // settling: a loading screen may come straight back

    act(() => { vi.advanceTimersByTime(50); }); // 150 ms without a loading screen: loaded
    expect(container.querySelector('.rf-startup')).toHaveClass('is-fading');
    act(() => { vi.advanceTimersByTime(200); });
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
