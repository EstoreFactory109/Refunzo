import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Notice } from './Notice';
import { Steps } from './Steps';
import { Field } from './Field';

describe('Notice', () => {
  it('an error is an alert; the other tones are polite status messages; each has its colour class', () => {
    const { rerender } = render(<Notice tone="error">bad</Notice>);
    expect(screen.getByRole('alert')).toHaveTextContent('bad');
    rerender(<Notice tone="success">good</Notice>);
    expect(screen.getByRole('status')).toHaveClass('tone-green');
    rerender(<Notice tone="info">fyi</Notice>);
    expect(screen.getByRole('status')).toHaveClass('tone-blue');
    rerender(<Notice tone="warning">careful</Notice>);
    expect(screen.getByRole('status')).toHaveClass('tone-amber');
  });
  it('a static notice is a note (not announced as a live status)', () => {
    render(<Notice static>always there</Notice>);
    expect(screen.getByRole('note')).toHaveTextContent('always there');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
  it('a dismiss button appears only with onClose', async () => {
    const onClose = vi.fn();
    const { rerender } = render(<Notice>hello</Notice>);
    expect(screen.queryByRole('button', { name: 'Dismiss' })).not.toBeInTheDocument();
    rerender(<Notice onClose={onClose}>hello</Notice>);
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('Steps', () => {
  it('marks finished steps, the current step (aria-current) and the rest', () => {
    render(<Steps steps={['Email', 'Verify', 'Details', 'Connect']} current={2} />);
    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(4);
    expect(items[0]).toHaveClass('is-done');
    expect(items[1]).toHaveClass('is-done');
    expect(items[2]).toHaveClass('is-current');
    expect(items[2]).toHaveAttribute('aria-current', 'step');
    expect(items[3]).not.toHaveClass('is-done');
    expect(items[3]).toHaveTextContent('4');
  });
});

describe('Field', () => {
  it('a label tied to its control; a hint, replaced by the error when there is one', () => {
    const { rerender } = render(<Field label="Name" htmlFor="n" hint="as on the invoice"><input id="n" /></Field>);
    expect(screen.getByLabelText('Name')).toBeInTheDocument();
    expect(screen.getByText('as on the invoice')).toBeInTheDocument();
    rerender(<Field label="Name" htmlFor="n" hint="as on the invoice" error="Name is required."><input id="n" /></Field>);
    expect(screen.getByRole('alert')).toHaveTextContent('Name is required.');
    expect(screen.queryByText('as on the invoice')).not.toBeInTheDocument();
  });
});
