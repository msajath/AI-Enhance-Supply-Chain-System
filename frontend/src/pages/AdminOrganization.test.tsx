import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { apiClient } from '../services/api';
import { ApiError } from '../services/apiError';
import { emptyContext } from '../services/management';
import { AdminOrganizationPage } from './AdminOrganization';

const ok = (data: unknown) => ({ status: 200, data: { success: true, data } });

beforeEach(() => vi.restoreAllMocks());

const department = { id: 'd1', code: 'LOG', name: 'Logistics', cost_center_code: null, is_active: true };

function renderPage(onChanged = () => {}) {
  render(
    <MemoryRouter>
      <AdminOrganizationPage context={emptyContext} onChanged={onChanged} />
    </MemoryRouter>,
  );
  return userEvent.setup();
}

describe('AESCS-43 company and department administration', () => {
  it('saves a new department through the API', async () => {
    vi.spyOn(apiClient, 'get').mockResolvedValue(ok({ rows: [] }));
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue(ok({ row: department }));
    const user = renderPage();

    await user.click(screen.getByRole('button', { name: 'Departments' }));
    await user.click(screen.getByRole('button', { name: /create record/i }));
    await user.type(screen.getByLabelText(/department code/i), 'LOG');
    await user.type(screen.getByLabelText(/department name/i), 'Logistics');
    await user.click(screen.getByRole('button', { name: 'Save record' }));

    expect(post.mock.calls[0][0]).toBe('/api/v1/admin/departments');
    expect(post.mock.calls[0][1]).toMatchObject({ code: 'LOG', name: 'Logistics', is_active: true });
  });

  it('deactivates a department instead of deleting it', async () => {
    vi.spyOn(apiClient, 'get').mockResolvedValue(ok({ rows: [department] }));
    const patch = vi.spyOn(apiClient, 'patch').mockResolvedValue(ok({ row: department }));
    const user = renderPage();

    await user.click(screen.getByRole('button', { name: 'Departments' }));
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    await user.click(screen.getByRole('checkbox', { name: /active/i }));
    await user.click(screen.getByRole('button', { name: 'Save record' }));

    expect(patch.mock.calls[0][0]).toBe('/api/v1/admin/departments/d1');
    expect(patch.mock.calls[0][1]).toMatchObject({ is_active: false });
  });

  it('edits the company, refreshes the workspace and offers no company creation', async () => {
    vi.spyOn(apiClient, 'get').mockResolvedValue(
      ok({ rows: [{ id: 'org-1', code: 'QOR-HQ-01', name: 'Qorvenz', address: 'Colombo' }] }),
    );
    const patch = vi.spyOn(apiClient, 'patch').mockResolvedValue(ok({ row: {} }));
    const onChanged = vi.fn();
    const user = renderPage(onChanged);

    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    expect(screen.queryByRole('button', { name: /create/i })).not.toBeInTheDocument();
    const name = screen.getByLabelText(/organization name/i);
    await user.clear(name);
    await user.type(name, 'Qorvenz Lanka');
    await user.click(screen.getByRole('button', { name: 'Save record' }));

    expect(patch.mock.calls[0][0]).toBe('/api/v1/admin/settings/org-1');
    expect(patch.mock.calls[0][1]).toEqual({ name: 'Qorvenz Lanka', address: 'Colombo' });
    expect(onChanged).toHaveBeenCalled();
  });

  it('shows the server error when a department code is already used', async () => {
    vi.spyOn(apiClient, 'get').mockResolvedValue(ok({ rows: [department] }));
    vi.spyOn(apiClient, 'patch').mockRejectedValue(new ApiError('The record conflicts with existing data.', 'http', 409));
    const user = renderPage();

    await user.click(screen.getByRole('button', { name: 'Departments' }));
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    await user.click(screen.getByRole('button', { name: 'Save record' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('The record conflicts');
  });
});
