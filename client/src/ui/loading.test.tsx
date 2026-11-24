import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StatCard } from './StatCard';
import { TopProgress } from './TopProgress';
import { BusyButton } from './BusyButton';
import { BootFallback } from './BootFallback';
import { ChartSkeleton, CardListSkeleton, ChatSkeleton, PageSkeleton, ShellSkeleton } from './skeletons';
import { SkeletonText } from './Skeleton';
import { setSignedInHint } from '../lib/signedInHint';

afterEach(() => { window.localStorage.clear(); vi.restoreAllMocks(); });

describe('StatCard loading', () => {
  it('keeps the label and icon and shows a placeholder instead of the number', () => {
    render(<StatCard label="Open Cases" value={4} icon="fa-folder-open" loading />);
    const card = screen.getByText('Open Cases').closest('.ui-stat')!;
    expect(card).not.toHaveTextContent('4');
    expect(card.querySelector('.ui-skel')).not.toBeNull();
    expect(card.querySelector('.ui-stat-value')).toHaveAttribute('aria-busy', 'true');
  });
  it('shows the number once loaded', () => {
    render(<StatCard label="Open Cases" value={4} icon="fa-folder-open" />);
    expect(screen.getByText('Open Cases').closest('.ui-stat')).toHaveTextContent('4');
  });
});

describe('TopProgress', () => {
  it('announces loading (hidden status) only while active, and its slot is always there so nothing jumps', () => {
    const { container, rerender } = render(<TopProgress active={false} />);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(container.querySelector('.ui-progress-slot')).not.toBeNull();
    rerender(<TopProgress active />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading…');
    expect(container.querySelector('.ui-progress')).toHaveAttribute('aria-hidden', 'true');
    rerender(<TopProgress active={false} />);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});

describe('BusyButton', () => {
  it('is an ordinary button when not busy', async () => {
    const onClick = vi.fn();
    render(<BusyButton onClick={onClick}>Save</BusyButton>);
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onClick).toHaveBeenCalledOnce();
    expect(screen.getByRole('button')).not.toHaveAttribute('aria-busy');
    expect(screen.getByRole('button')).toHaveAttribute('type', 'button');
  });
  it('while busy it is disabled and marked busy, keeps its label (same name, same width) and shows the ring', async () => {
    const onClick = vi.fn();
    render(<BusyButton busy onClick={onClick}>Save</BusyButton>);
    const b = screen.getByRole('button', { name: 'Save' });
    expect(b).toBeDisabled();
    expect(b).toHaveAttribute('aria-busy', 'true');
    expect(b.querySelector('.ui-btn-spin')).not.toBeNull();
    await userEvent.click(b);
    expect(onClick).not.toHaveBeenCalled();
  });
  it('busyText replaces the label while busy; type and class pass through; a disabled button stays disabled when not busy', () => {
    const { rerender } = render(<BusyButton busy busyText="Signing in…" type="submit" className="btn btn-primary btn-block">Sign in</BusyButton>);
    const b = screen.getByRole('button', { name: 'Signing in…' });
    expect(b).toHaveAttribute('type', 'submit');
    expect(b).toHaveClass('btn-block');
    rerender(<BusyButton disabled>Save</BusyButton>);
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });
});

describe('skeleton shapes', () => {
  it('are decoration (aria-hidden) except where a hidden status announces the loading', () => {
    const { container } = render(<><ChartSkeleton /><CardListSkeleton rows={2} /><ChatSkeleton /><ShellSkeleton /><SkeletonText lines={2} /></>);
    for (const root of Array.from(container.children)) expect(root).toHaveAttribute('aria-hidden', 'true');
    expect(container.querySelectorAll('.ui-skel-card')).toHaveLength(2);
    expect(container.querySelectorAll('.ui-skel-bubble')).toHaveLength(3);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
  it('PageSkeleton (the content area while a page chunk loads) announces "Loading…" once', () => {
    render(<PageSkeleton />);
    expect(screen.getAllByRole('status')).toHaveLength(1);
  });
});

describe('BootFallback', () => {
  it('always has the hidden status; the shell frame only when this browser was signed in on that side', () => {
    const { container, rerender } = render(<BootFallback side="app" />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading…');
    expect(container.querySelector('.ux-skel-shell')).toBeNull();
    setSignedInHint('app', true);
    rerender(<BootFallback side="app" />);
    expect(container.querySelector('.ux-skel-shell')).not.toBeNull();
    rerender(<BootFallback side="admin" />);
    expect(container.querySelector('.ux-skel-shell')).toBeNull(); // the hint is per side
  });
});
