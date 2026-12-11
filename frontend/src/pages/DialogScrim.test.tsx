import { describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DialogScrim } from './Management';

function Harness({ onClose = () => {} }: { onClose?: () => void }) {
  const [open, setOpen] = useState(false);
  const close = () => { onClose(); setOpen(false); };
  return <>
    <button type="button" onClick={() => setOpen(true)}>Open</button>
    {open && <DialogScrim onClose={close}>
      <div role="dialog" aria-label="Example" onClick={e => e.stopPropagation()}>
        <input aria-label="First" /><button type="button">Last</button>
      </div>
    </DialogScrim>}
  </>;
}

describe('DialogScrim keyboard and focus behaviour (D-6)', () => {
  it('marks the dialog modal, focuses it, traps Tab and locks page scroll', async () => {
    render(<Harness />);
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByLabelText('First')).toHaveFocus();
    expect(document.body.style.overflow).toBe('hidden');
    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'Last' })).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByLabelText('First')).toHaveFocus();
    await userEvent.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Last' })).toHaveFocus();
  });

  it('closes on Escape, restores focus to the opener and unlocks scroll', async () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    const opener = screen.getByRole('button', { name: 'Open' });
    await userEvent.click(opener);
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
    expect(document.body.style.overflow).toBe('');
  });

  it('closes on a backdrop click but not on a click inside the dialog', async () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    fireEvent.click(screen.getByLabelText('First'));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('presentation'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps Escape on a refused close (request in flight) and leaves the dialog open', async () => {
    function Busy() {
      return <DialogScrim onClose={() => {}}><div role="dialog" aria-label="Busy"><button type="button">Wait</button></div></DialogScrim>;
    }
    render(<Busy />);
    await userEvent.keyboard('{Escape}');
    expect(screen.getByRole('dialog', { name: 'Busy' })).toBeInTheDocument();
    expect(document.body.style.overflow).toBe('hidden');
  });

  it('closes only the innermost of two nested dialogs on Escape', async () => {
    const outerClose = vi.fn();
    function Nested() {
      const [inner, setInner] = useState(true);
      return <DialogScrim onClose={outerClose}>
        <div role="dialog" aria-label="Outer"><button type="button">Outer action</button></div>
        {inner && <DialogScrim onClose={() => setInner(false)}><div role="dialog" aria-label="Inner"><button type="button">Inner action</button></div></DialogScrim>}
      </DialogScrim>;
    }
    render(<Nested />);
    expect(screen.getByRole('button', { name: 'Inner action' })).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Inner' })).not.toBeInTheDocument();
    expect(outerClose).not.toHaveBeenCalled();
    expect(document.body.style.overflow).toBe('hidden');
    await userEvent.keyboard('{Escape}');
    expect(outerClose).toHaveBeenCalledTimes(1);
  });
});
