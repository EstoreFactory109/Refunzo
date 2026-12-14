import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Modal } from './Modal';

function Harness({ onYes = () => undefined }: { onYes?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>open it</button>
      <Modal open={open} title="Confirmation" size="sm" onClose={() => setOpen(false)} footer={<><button onClick={() => setOpen(false)}>No</button><button onClick={onYes}>Yes</button></>}>
        <span>Are you sure?</span>
      </Modal>
    </>
  );
}

describe('Modal', () => {
  it('renders nothing while closed; open shows an accessible dialog named by its title', async () => {
    render(<Harness />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await userEvent.click(screen.getByText('open it'));
    const dlg = screen.getByRole('dialog', { name: 'Confirmation' });
    expect(dlg).toHaveAttribute('aria-modal', 'true');
    expect(dlg).toHaveTextContent('Are you sure?');
  });

  it('focus moves into the dialog, the page behind cannot scroll, and both are restored on close', async () => {
    render(<Harness />);
    const opener = screen.getByText('open it');
    opener.focus();
    await userEvent.click(opener);
    expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement);
    expect(getComputedStyle(document.body).overflowY).toBe('hidden'); // antd locks the page scroll with a style rule
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(getComputedStyle(document.body).overflowY).not.toBe('hidden');
    expect(opener).toHaveFocus();
  });

  it('Escape, the close button and a click on the backdrop close it; a click inside does not', async () => {
    render(<Harness />);
    await userEvent.click(screen.getByText('open it'));
    await userEvent.click(screen.getByText('Are you sure?'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await userEvent.click(screen.getByText('open it'));
    fireEvent.mouseDown(document.querySelector('.ant-modal-wrap')!); fireEvent.click(document.querySelector('.ant-modal-wrap')!);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('Tab cycles inside the dialog (it never reaches the page behind)', async () => {
    render(<Harness />);
    await userEvent.click(screen.getByText('open it'));
    const dlg = screen.getByRole('dialog');
    for (let i = 0; i < 7; i++) {
      await userEvent.tab();
      expect(dlg).toContainElement(document.activeElement as HTMLElement);
    }
    for (let i = 0; i < 4; i++) {
      await userEvent.tab({ shift: true });
      expect(dlg).toContainElement(document.activeElement as HTMLElement);
    }
  });

  it('the footer buttons work', async () => {
    const onYes = vi.fn();
    render(<Harness onYes={onYes} />);
    await userEvent.click(screen.getByText('open it'));
    await userEvent.click(screen.getByText('Yes'));
    expect(onYes).toHaveBeenCalledTimes(1);
  });
});
