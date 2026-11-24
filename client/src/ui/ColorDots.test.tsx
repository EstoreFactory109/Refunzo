import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ColorDots } from './ColorDots';

describe('ColorDots', () => {
  it('four radios named after the colour; the current one is checked', () => {
    render(<ColorDots value={2} onChange={() => undefined} />);
    expect(screen.getByRole('radiogroup', { name: 'Colour' })).toBeInTheDocument();
    expect(screen.getAllByRole('radio')).toHaveLength(4);
    expect(screen.getByRole('radio', { name: 'Colour: Yellow' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Colour: Red' })).not.toBeChecked();
  });
  it('a click reports the new value once; clicking the current colour reports nothing', async () => {
    const onChange = vi.fn();
    render(<ColorDots value={0} onChange={onChange} />);
    await userEvent.click(screen.getByRole('radio', { name: 'Colour: Green' }));
    expect(onChange).toHaveBeenCalledWith(3);
    await userEvent.click(screen.getByRole('radio', { name: 'Colour: Default' }));
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});
