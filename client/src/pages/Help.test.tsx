import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import Help from './Help';
import { renderAt } from './authTestUtils';

describe('Help', () => {
  it('logged in: shows the heading', () => {
    renderAt(<Help />, '/help', { isUserLoggedIn: true });
    expect(screen.getByRole('heading', { name: 'Self support videos' })).toBeInTheDocument();
    expect(screen.getByTestId('path').textContent).toBe('/help');
  });

  it('not logged in: redirected to /', async () => {
    renderAt(<Help />, '/help');
    await waitFor(() => expect(screen.getByTestId('path').textContent).toBe('/'));
    expect(screen.queryByText('Self support videos')).not.toBeInTheDocument();
  });
});
