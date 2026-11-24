import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { FileDrop } from './FileDrop';

const file = (name = 'a.pdf') => new File(['x'], name, { type: 'application/pdf' });

describe('FileDrop', () => {
  it('shows a click-or-drop area with the file input named by its label, the accept list and the hint', () => {
    render(<FileDrop label="Attachment" accept=".pdf,.png" hint=".pdf, .png only" onFiles={() => undefined} />);
    const input = screen.getByLabelText('Attachment');
    expect(input).toHaveAttribute('type', 'file');
    expect(input).toHaveAttribute('accept', '.pdf,.png');
    expect(screen.getByText(/\.pdf, \.png only/)).toBeInTheDocument();
    expect(screen.getByText(/Click to choose a file/)).toBeInTheDocument();
  });

  it('choosing a file reports it; "multiple" is passed on', async () => {
    const onFiles = vi.fn();
    render(<FileDrop label="Files" multiple onFiles={onFiles} />);
    expect(screen.getByLabelText('Files')).toHaveAttribute('multiple');
    await userEvent.upload(screen.getByLabelText('Files'), [file('a.pdf'), file('b.pdf')]);
    expect(onFiles).toHaveBeenCalledTimes(1);
    expect((onFiles.mock.calls[0]![0] as FileList).length).toBe(2);
  });

  it('dropping files on the area reports them and highlights while dragging over', () => {
    const onFiles = vi.fn();
    const { container } = render(<FileDrop label="Attachment" onFiles={onFiles} />);
    const zone = container.querySelector('.ui-dropzone')!;
    fireEvent.dragOver(zone);
    expect(zone).toHaveClass('is-over');
    fireEvent.drop(zone, { dataTransfer: { files: [file()] } });
    expect(onFiles).toHaveBeenCalledTimes(1);
    expect(zone).not.toHaveClass('is-over');
  });

  it('once a file is chosen it shows the name with a Remove button instead of the area', async () => {
    const onRemove = vi.fn();
    render(<FileDrop label="Attachment" chosen="proof.pdf" onFiles={() => undefined} onRemove={onRemove} />);
    expect(screen.getByText('proof.pdf')).toBeInTheDocument();
    expect(screen.queryByLabelText('Attachment')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(onRemove).toHaveBeenCalledTimes(1);
  });

  it('disabled blocks a drop', () => {
    const onFiles = vi.fn();
    const { container } = render(<FileDrop label="Attachment" disabled onFiles={onFiles} />);
    fireEvent.drop(container.querySelector('.ui-dropzone')!, { dataTransfer: { files: [file()] } });
    expect(onFiles).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Attachment')).toBeDisabled();
  });
});
