import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AxiosError, AxiosHeaders } from 'axios';
import { apiClient } from '../services/api';
import { MaterialsPage } from './Materials';

type M = { id: string; code: string; name: string; unit: string; category: string; reorder_level: number };
const mockMaterials: M[] = [
  { id: 'm1', code: 'MAT-CMT-01', name: 'Portland Cement Grade 43', unit: 'bags', category: 'Cement', reorder_level: 100 },
  { id: 'm2', code: 'MAT-STL-16', name: 'Reinforcement Steel 16mm', unit: 'tons', category: 'Steel', reorder_level: 25 },
  { id: 'm3', code: 'MAT-SND-01', name: 'River Sand Fine', unit: 'm3', category: 'Aggregates', reorder_level: 50 },
  { id: 'm4', code: 'MAT-STL-12', name: 'Reinforcement Steel 12mm', unit: 'tons', category: 'Steel', reorder_level: 30 },
];
const CATEGORIES = ['Aggregates', 'Cement', 'Empty Category', 'Steel'];

/** Behaves like GET /procurement/catalog/materials: filters, orders by code and pages on the "server". */
function fakeServer(materials: M[] = mockMaterials, categories = CATEGORIES) {
  return vi.spyOn(apiClient, 'get').mockImplementation((async (url: string, config?: { params?: Record<string, string | number> }) => {
    expect(url).toBe('/api/v1/procurement/catalog/materials');
    const { q = '', category = '', page = 1, pageSize = 10 } = config?.params ?? {};
    const needle = String(q).toLowerCase();
    const hits = materials
      .filter(m => (!needle || `${m.code} ${m.name}`.toLowerCase().includes(needle)) && (!category || m.category === category))
      .sort((a, b) => a.code.localeCompare(b.code));
    const start = (Number(page) - 1) * Number(pageSize);
    return { data: { success: true, data: { rows: hits.slice(start, start + Number(pageSize)), total: hits.length, page: Number(page), pageSize: Number(pageSize), categories } } };
  }) as never);
}
const lastParams = (spy: ReturnType<typeof fakeServer>) => (spy.mock.calls.at(-1)?.[1] as { params: Record<string, unknown> }).params;
const httpError = (status: number, message = 'Access denied') =>
  new AxiosError(message, undefined, undefined, undefined, {
    status,
    data: { success: false, error: message },
    statusText: '',
    headers: new AxiosHeaders(),
    config: { headers: new AxiosHeaders() },
  });
const many = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `m-${i}`, code: `MAT-${String(i + 1).padStart(3, '0')}`, name: `Material Item ${i + 1}`, unit: 'kg', category: 'General', reorder_level: 10 }));

describe('MaterialsPage (AESCS-49)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('shows a loading state, then materials from the backend', async () => {
    fakeServer();
    render(<MaterialsPage />);
    expect(screen.getByRole('status')).toHaveTextContent(/loading materials/i);
    expect(await screen.findByText('Portland Cement Grade 43')).toBeInTheDocument();
    expect(screen.getByText('River Sand Fine')).toBeInTheDocument();
    expect(screen.getByText(/Showing 1–4 of 4 materials/)).toBeInTheDocument();
  });

  it('reads the server-side catalog endpoint (catalog.read, D-5) with page 1 of 10 and no filters', async () => {
    const get = fakeServer();
    render(<MaterialsPage />);
    await screen.findByText('Portland Cement Grade 43');
    expect(get).toHaveBeenCalledWith('/api/v1/procurement/catalog/materials', expect.objectContaining({ withCredentials: true }));
    expect(lastParams(get)).toEqual({ page: 1, pageSize: 10 });
  });

  it('lists every organization category, including ones without materials', async () => {
    fakeServer();
    render(<MaterialsPage />);
    await screen.findByText('Portland Cement Grade 43');
    const options = within(screen.getByLabelText(/filter by category/i)).getAllByRole('option').map(o => o.textContent);
    expect(options).toEqual(['All categories', ...CATEGORIES]);
  });

  it('searches by keyword on the server (trimmed), matching name and code', async () => {
    const get = fakeServer();
    render(<MaterialsPage />);
    await screen.findByText('Portland Cement Grade 43');
    await userEvent.type(screen.getByLabelText(/search materials/i), '  stl  ');
    await waitFor(() => expect(screen.queryByText('Portland Cement Grade 43')).not.toBeInTheDocument());
    expect(screen.getByText('Reinforcement Steel 16mm')).toBeInTheDocument();
    expect(screen.getByText('Reinforcement Steel 12mm')).toBeInTheDocument();
    expect(lastParams(get)).toEqual({ page: 1, pageSize: 10, q: 'stl' });
  });

  it('keeps focus in the search box while results load', async () => {
    fakeServer();
    render(<MaterialsPage />);
    await screen.findByText('Portland Cement Grade 43');
    const box = screen.getByLabelText(/search materials/i);
    await userEvent.type(box, 'steel');
    await waitFor(() => expect(screen.queryByText('Portland Cement Grade 43')).not.toBeInTheDocument());
    expect(box).toHaveFocus();
    expect(box).toBeEnabled();
  });

  it('filters by category and combines it with the keyword', async () => {
    const get = fakeServer();
    render(<MaterialsPage />);
    await screen.findByText('Portland Cement Grade 43');
    await userEvent.selectOptions(screen.getByLabelText(/filter by category/i), 'Steel');
    await waitFor(() => expect(screen.queryByText('Portland Cement Grade 43')).not.toBeInTheDocument());
    await userEvent.type(screen.getByLabelText(/search materials/i), '16mm');
    await waitFor(() => expect(screen.queryByText('Reinforcement Steel 12mm')).not.toBeInTheDocument());
    expect(screen.getByText('Reinforcement Steel 16mm')).toBeInTheDocument();
    expect(lastParams(get)).toEqual({ page: 1, pageSize: 10, q: '16mm', category: 'Steel' });
  });

  it('shows the no-results state for an empty category and clears filters from it', async () => {
    fakeServer();
    render(<MaterialsPage />);
    await screen.findByText('Portland Cement Grade 43');
    await userEvent.selectOptions(screen.getByLabelText(/filter by category/i), 'Empty Category');
    expect(await screen.findByText('No materials found in "Empty Category".')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(await screen.findByText('Portland Cement Grade 43')).toBeInTheDocument();
  });

  it('resets filters cleanly', async () => {
    fakeServer();
    render(<MaterialsPage />);
    await screen.findByText('Portland Cement Grade 43');
    await userEvent.type(screen.getByLabelText(/search materials/i), 'sand');
    await waitFor(() => expect(screen.queryByText('Portland Cement Grade 43')).not.toBeInTheDocument());
    await userEvent.click(screen.getByRole('button', { name: /reset filters/i }));
    await waitFor(() => expect(screen.getByText('Portland Cement Grade 43')).toBeInTheDocument());
    expect(screen.getByLabelText(/search materials/i)).toHaveValue('');
  });

  it('pages on the server: next, previous, first and last page, page size, and back to page 1 when filters change', async () => {
    const get = fakeServer(many(23));
    render(<MaterialsPage />);
    expect(await screen.findByText('Material Item 1')).toBeInTheDocument();
    const prev = screen.getByRole('button', { name: /previous page/i }), next = screen.getByRole('button', { name: /next page/i });
    expect(prev).toBeDisabled();
    expect(screen.getByText('Page 1 of 3')).toBeInTheDocument();
    await userEvent.click(next);
    expect(await screen.findByText('Material Item 11')).toBeInTheDocument();
    expect(screen.queryByText('Material Item 10')).not.toBeInTheDocument();
    await userEvent.click(next);
    expect(await screen.findByText('Material Item 23')).toBeInTheDocument();
    expect(screen.getByText(/Showing 21–23 of 23 materials/)).toBeInTheDocument();
    await waitFor(() => expect(next).toBeDisabled());
    await userEvent.click(prev);
    expect(await screen.findByText('Material Item 20')).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText(/items per page/i), '25');
    expect(await screen.findByText('Material Item 23')).toBeInTheDocument();
    expect(screen.getByText('Page 1 of 1')).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText(/items per page/i), '10');
    await userEvent.click(await screen.findByRole('button', { name: /next page/i }));
    await screen.findByText('Material Item 11');
    await userEvent.type(screen.getByLabelText(/search materials/i), 'Item 2');
    await waitFor(() => expect(lastParams(get)).toEqual({ page: 1, pageSize: 10, q: 'Item 2' }));
  });

  it('shows the empty-catalog state when the organization has no materials', async () => {
    fakeServer([], []);
    render(<MaterialsPage />);
    expect(await screen.findByText('No materials in catalog')).toBeInTheDocument();
  });

  it('renders meaningful empty state when search finds no matches', async () => {
    fakeServer();
    render(<MaterialsPage />);
    await screen.findByText('Portland Cement Grade 43');
    await userEvent.type(screen.getByLabelText(/search materials/i), 'nonexistentxyz');
    expect(await screen.findByText(/no matching materials/i)).toBeInTheDocument();
    expect(screen.getByText('No materials match "nonexistentxyz".')).toBeInTheDocument();
  });

  it('renders error state and handles retry on network failure', async () => {
    const server = fakeServer();
    const real = server.getMockImplementation()!;
    server.mockImplementationOnce(() => Promise.reject(httpError(500, 'Server error')));
    render(<MaterialsPage />);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    server.mockImplementation(real);
    await userEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(await screen.findByText('Portland Cement Grade 43')).toBeInTheDocument();
    expect(server).toHaveBeenCalledTimes(2);
  });

  it('shows a permission error for a 403', async () => {
    vi.spyOn(apiClient, 'get').mockRejectedValue(httpError(403));
    render(<MaterialsPage />);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('does not offer registration without permission', async () => {
    fakeServer();
    render(<MaterialsPage />);
    await screen.findByText('Portland Cement Grade 43');
    expect(screen.queryByRole('button', { name: /register new material/i })).not.toBeInTheDocument();
  });

  it('registers a new material via modal when authorized, then reloads the page', async () => {
    const get = fakeServer();
    const postSpy = vi.spyOn(apiClient, 'post').mockResolvedValue({
      data: { success: true, data: { row: { id: 'm-new', code: 'MAT-NEW', name: 'New Timber', unit: 'pcs', category: 'Timber', reorder_level: 20 } } },
    } as never);

    render(<MaterialsPage canRegister />);
    await screen.findByText('Portland Cement Grade 43');
    const callsBefore = get.mock.calls.length;

    await userEvent.click(screen.getByRole('button', { name: /register new material/i }));
    expect(screen.getByRole('heading', { name: /register material/i })).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/material code \*/i), 'MAT-NEW');
    await userEvent.type(screen.getByLabelText(/material name \*/i), 'New Timber');
    await userEvent.type(screen.getByLabelText(/unit of measure \*/i), 'pcs');
    await userEvent.type(screen.getByLabelText(/category \*/i), 'Timber');
    await userEvent.click(screen.getByRole('button', { name: /save material/i }));

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith(
        '/api/v1/warehouse/materials',
        expect.objectContaining({ code: 'MAT-NEW', name: 'New Timber', unit: 'pcs', category: 'Timber' }),
        expect.objectContaining({ withCredentials: true })
      );
    });
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(callsBefore));
  });
  it('never labels the previous page\'s rows with the page still loading', async () => {
    const server = fakeServer(many(15));
    render(<MaterialsPage />);
    await screen.findByText('Page 1 of 2');
    const real = server.getMockImplementation()!;
    let release: () => void = () => {};
    server.mockImplementationOnce(((...args: Parameters<typeof real>) => new Promise(resolve => { release = () => resolve(real(...args)); })) as never);
    await userEvent.click(screen.getByRole('button', { name: /next page/i }));
    expect(screen.getByText('Page 1 of 2')).toBeVisible(); // rows on screen are still page 1
    expect(screen.getByRole('table', { name: 'Materials Table' })).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('button', { name: /next page/i })).toBeDisabled();
    release();
    expect(await screen.findByText('Page 2 of 2')).toBeVisible();
    expect(screen.getByText('Showing 11–15 of 15 materials')).toBeVisible();
    expect(screen.getByText('MAT-011')).toBeVisible();
  });
});
