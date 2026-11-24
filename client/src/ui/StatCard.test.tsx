import { act, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StatCard, useCountUp } from './StatCard';

describe('StatCard', () => {
  it('shows label, prefix and the number with thousands separators (no animation under test)', () => {
    render(<StatCard label="Expected Refund" value={12376} prefix="$" icon="fa-coins" foot="last 9 months" />);
    const card = screen.getByText('Expected Refund').closest('.ui-stat')!;
    expect(card).toHaveTextContent('$12,376');
    expect(card).toHaveTextContent('last 9 months');
  });
});

describe('useCountUp', () => {
  let frames: ((t: number) => void)[] = [];
  beforeEach(() => {
    frames = [];
    vi.stubGlobal('requestAnimationFrame', (cb: (t: number) => void) => { frames.push(cb); return frames.length; });
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    vi.spyOn(performance, 'now').mockReturnValue(1000);
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
  const step = (t: number) => act(() => { const f = frames.shift(); f?.(t); });

  it('without animation it is the target at once and follows changes', () => {
    const { result, rerender } = renderHook(({ n }) => useCountUp(n, { animate: false }), { initialProps: { n: 5 } });
    expect(result.current).toBe(5);
    rerender({ n: 9 });
    expect(result.current).toBe(9);
  });

  it('with animation it counts up from 0 to the target and then stays', () => {
    const { result } = renderHook(() => useCountUp(100, { animate: true, duration: 700 }));
    expect(result.current).toBe(0);
    step(1000 + 350);
    expect(result.current).toBeGreaterThan(50);
    expect(result.current).toBeLessThan(100);
    step(1000 + 700);
    expect(result.current).toBe(100);
    expect(frames).toHaveLength(0);
  });
});
