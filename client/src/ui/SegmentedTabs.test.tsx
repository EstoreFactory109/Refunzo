import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { SegmentedTabs, TabPanel } from './SegmentedTabs';

function Harness() {
  const [v, setV] = useState('a');
  return (
    <>
      <SegmentedTabs ariaLabel="Lists" idPrefix="t" value={v} onChange={setV} tabs={[{ key: 'a', label: 'Active', count: 3 }, { key: 'b', label: 'Archived', count: 0 }, { key: 'c', label: 'Other' }]} />
      <TabPanel idPrefix="t" tab="a" value={v}>panel A</TabPanel>
      <TabPanel idPrefix="t" tab="b" value={v}>panel B</TabPanel>
      <TabPanel idPrefix="t" tab="c" value={v}>panel C</TabPanel>
    </>
  );
}

describe('SegmentedTabs / TabPanel', () => {
  it('a tablist of tabs with the open one selected, and only its panel rendered, linked both ways', () => {
    render(<Harness />);
    expect(screen.getByRole('tablist', { name: 'Lists' })).toBeInTheDocument();
    expect(screen.getAllByRole('tab')).toHaveLength(3);
    const a = screen.getByRole('tab', { name: /Active/ });
    expect(a).toHaveAttribute('aria-selected', 'true');
    expect(a).toHaveTextContent('3');
    const panel = screen.getByRole('tabpanel');
    expect(panel).toHaveTextContent('panel A');
    expect(a).toHaveAttribute('aria-controls', panel.id);
    expect(panel).toHaveAttribute('aria-labelledby', a.id);
    expect(screen.queryByText('panel B')).not.toBeInTheDocument();
  });

  it('a click switches the tab and the panel; only the open tab is in the Tab order', async () => {
    render(<Harness />);
    await userEvent.click(screen.getByRole('tab', { name: /Archived/ }));
    expect(screen.getByRole('tab', { name: /Archived/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('panel B')).toBeInTheDocument();
    expect(screen.queryByText('panel A')).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Archived/ })).toHaveAttribute('tabindex', '0');
    expect(screen.getByRole('tab', { name: /Active/ })).toHaveAttribute('tabindex', '-1');
  });

  it('arrow keys move (and wrap), Home / End jump', async () => {
    render(<Harness />);
    screen.getByRole('tab', { name: /Active/ }).focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByText('panel B')).toBeInTheDocument();
    await userEvent.keyboard('{End}');
    expect(screen.getByText('panel C')).toBeInTheDocument();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByText('panel A')).toBeInTheDocument();
    await userEvent.keyboard('{ArrowLeft}');
    expect(screen.getByText('panel C')).toBeInTheDocument();
    await userEvent.keyboard('{Home}');
    expect(screen.getByText('panel A')).toBeInTheDocument();
  });
});
