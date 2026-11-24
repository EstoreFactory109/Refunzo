import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COLLAPSE_MS, mergeRefs, useCollapse, useDropdown } from './bootstrapBehaviour';

function Collapse() {
  const c = useCollapse<HTMLUListElement, HTMLButtonElement>();
  return (<><button ref={c.trigger} onClick={c.toggle}>t</button><ul ref={c.target} className="collapse show" data-testid="ul" /></>);
}
function Drop() {
  const d = useDropdown<HTMLLIElement>();
  return (<><span data-testid="out">out</span><li ref={d.rootRef} className={`dropdown${d.open ? ' show' : ''}`} data-testid="li"><a href="#" onClick={(e) => { e.preventDefault(); d.toggle(); }}>menu</a><div className={`dropdown-menu${d.open ? ' show' : ''}`} onClick={d.close} data-testid="menu"><a className="dropdown-item">item</a></div></li></>);
}

describe('useCollapse (Bootstrap collapse without jQuery)', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  it('animates through .collapsing, then ends hidden (collapse) and shown (collapse show) again; the trigger gets .collapsed', () => {
    render(<Collapse />);
    const ul = screen.getByTestId('ul'), btn = screen.getByText('t');
    fireEvent.click(btn);
    expect(ul.className).toBe('collapsing');
    expect(btn.classList.contains('collapsed')).toBe(true);
    act(() => { vi.advanceTimersByTime(COLLAPSE_MS); });
    expect(ul.className).toBe('collapse');
    fireEvent.click(btn);
    expect(ul.className).toBe('collapsing');
    expect(btn.classList.contains('collapsed')).toBe(false);
    act(() => { vi.advanceTimersByTime(COLLAPSE_MS); });
    expect(ul.className).toBe('collapse show');
  });
  it('ignores a click during the transition', () => {
    render(<Collapse />);
    const ul = screen.getByTestId('ul'), btn = screen.getByText('t');
    fireEvent.click(btn); fireEvent.click(btn);
    act(() => { vi.advanceTimersByTime(COLLAPSE_MS); });
    expect(ul.className).toBe('collapse');
  });
});

describe('useDropdown', () => {
  it('opens on click and closes on an outside click, on Escape, and on a click inside the menu', () => {
    render(<Drop />);
    const li = screen.getByTestId('li');
    fireEvent.click(screen.getByText('menu'));
    expect(li.classList.contains('show')).toBe(true);
    fireEvent.click(screen.getByTestId('out'));
    expect(li.classList.contains('show')).toBe(false);
    fireEvent.click(screen.getByText('menu'));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(li.classList.contains('show')).toBe(false);
    fireEvent.click(screen.getByText('menu'));
    fireEvent.click(screen.getByText('item'));
    expect(li.classList.contains('show')).toBe(false);
    fireEvent.click(screen.getByText('menu')); fireEvent.click(screen.getByText('menu'));
    expect(li.classList.contains('show')).toBe(false);
  });
});

describe('mergeRefs', () => {
  it('fills function and object refs', () => {
    const fn = vi.fn(); const obj = { current: null as HTMLDivElement | null };
    render(<div ref={mergeRefs(fn, obj, undefined)} />);
    expect(fn).toHaveBeenCalledWith(expect.any(HTMLDivElement));
    expect(obj.current).toBeInstanceOf(HTMLDivElement);
  });
});
