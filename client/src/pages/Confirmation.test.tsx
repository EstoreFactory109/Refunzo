import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import Confirmation from './Confirmation';
import { renderAt } from './authTestUtils';

describe('Confirmation', () => {
  it('says the Amazon account is connected (and that data can take 48 hours) with one plain /app sign-in button', () => {
    renderAt(<Confirmation />, '/confirmation');
    expect(screen.getByRole('heading', { name: 'Amazon account connected' })).toBeInTheDocument();
    expect(screen.getByText('Thank you! You have successfully connected your Amazon account to Refunzo.')).toBeInTheDocument();
    expect(screen.getByText('Please note that it may take up to 48 Hours before we can pull and show all your data.')).toBeInTheDocument();
    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAccessibleName('Go to sign in');
    expect(links[0]).toHaveAttribute('href', '/app');
  });
});
