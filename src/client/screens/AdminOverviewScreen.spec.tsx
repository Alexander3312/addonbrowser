import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http } from '@pterodactyl/sdk';
import { createExtensionTestHost } from '@pterodactyl/sdk/testing';
import AdminOverviewScreen, { journalTone } from './AdminOverviewScreen';

const ADMIN = '/api/admin/extensions/addonbrowser/';

const counts = { files: 3, name: 1, cache: 1, collision: 1, unknown: 0, unverified: 0 };

let overview: Record<string, unknown>;
let state: Record<string, unknown>;
let calls: { url: string; params?: unknown }[];

const baseOverview = () => ({
    collisions: {
        items: [
            {
                game: 'minecraft',
                key: 'sodium',
                nb_mods: 2,
                mods: [
                    { id: 1, name: 'Sodium', modrinth_id: 'AANobbMI', modrinth_url: 'https://modrinth.com/project/AANobbMI', curseforge_id: null, curseforge_url: null, files: [{ filename: 'sodium.jar', source: 'download', size: 2048 }], more_files: 0 },
                    { id: 2, name: 'Fake <b>Sodium</b>', modrinth_id: 'bad id!', modrinth_url: null, curseforge_id: null, curseforge_url: null, files: [], more_files: 3 },
                ],
            },
        ],
        truncated: false,
        error: null,
    },
    journal: {
        type: null,
        entries: [
            { date: '2026-10-17T10:00:00+00:00', type: 'conflict', message: 'Refused a merge', context: '{\n "game": "minecraft"\n}' },
            { date: '2026-10-17T09:00:00+00:00', type: 'merge', message: 'Merged two mods', context: null },
            { date: '2026-10-17T08:00:00+00:00', type: 'mystery', message: 'Unknown type', context: null },
        ],
        malformed: 1,
        error: null,
    },
    journal_types: ['collision', 'merge', 'conflict'],
    stats: { games: { minecraft: [{ metric: 'verify_sha1_db', last7: 2, last30: 5, all: 9 }] }, since7: '2026-10-11', since30: '2026-09-18', error: null },
    games: {
        items: [
            { game: 'minecraft', platforms: ['modrinth', 'curseforge'], egg_tags: ['minecraft'], target_folder: 'mods', allowed_extensions: ['jar', 'zip'], detection: true, detection_extensions: ['jar'] },
            { game: 'palworld', platforms: ['curseforge'], egg_tags: ['palworld', 'pal'], target_folder: 'Pal/Mods', allowed_extensions: [], detection: false, detection_extensions: [] },
        ],
        error: null,
    },
    limits: { collision_keys: 100, journal_lines: 200, max_servers: 50, time_budget: 20 },
});

const baseState = () => ({
    busy: false,
    error: null,
    rows: [{ id: 1, uuid: 'u', name: 'fake-A', node: 'Node-A', game: 'minecraft', status: 'ok', reason: null, counts, cache_read: true }],
    totals: counts,
    servers_total: 1,
    not_computed: 0,
    games: ['minecraft'],
    seconds: 0.2,
    computed_at: '2026-10-17 12:00:00',
});

beforeEach(() => {
    overview = baseOverview();
    state = baseState();
    calls = [];
    vi.spyOn(http, 'get').mockImplementation(async (url: string, config?: { params?: unknown }) => {
        calls.push({ url, params: config?.params });
        if (url === ADMIN + 'overview') return { data: overview } as never;
        throw new Error(`unexpected request: ${url}`);
    });
    vi.spyOn(http, 'post').mockImplementation(async (url: string) => {
        calls.push({ url });
        if (url === ADMIN + 'current-state') return { data: state } as never;
        throw new Error(`unexpected request: ${url}`);
    });
});

afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
});

function renderScreen() {
    const host = createExtensionTestHost({ extensionId: 'addonbrowser', prefix: 'ab' });
    const view = render(<AdminOverviewScreen />, { wrapper: host.Wrapper });

    return { ...view, host };
}

test('shows collisions, journal and statistics, and only links what the backend validated', async () => {
    const { host } = renderScreen();

    expect(await screen.findByText('Collisions (1)')).toBeTruthy();
    expect(screen.getByText('Refused a merge')).toBeTruthy();
    expect(screen.getByText('verify_sha1_db')).toBeTruthy();
    expect(screen.getByText(/1 malformed line/)).toBeTruthy();

    const link = screen.getByText('Modrinth AANobbMI').closest('a');
    expect(link?.getAttribute('href')).toBe('https://modrinth.com/project/AANobbMI');
    expect(link?.getAttribute('rel')).toBe('noopener noreferrer');
    // An id without a validated address stays plain text, and markup in a name is not interpreted.
    expect(screen.getByText('Modrinth bad id!').closest('a')).toBeNull();
    expect(screen.getByText('Fake <b>Sodium</b>')).toBeTruthy();
    host.dispose();
});

test('does not compute the current state until asked, then shows it', async () => {
    const { host } = renderScreen();
    await screen.findByText('Collisions (1)');
    expect(calls.map((call) => call.url)).toEqual([ADMIN + 'overview']);

    fireEvent.click(screen.getByRole('button', { name: 'Compute' }));

    expect(await screen.findByText('fake-A')).toBeTruthy();
    expect(calls.map((call) => call.url)).toContain(ADMIN + 'current-state');
    // Per-column counts, the unverified one included, and the totals.
    expect(screen.getAllByText('Unverified (of unknown)').length).toBeGreaterThan(0);
    expect(screen.getByLabelText('Totals')).toBeTruthy();
    host.dispose();
});

test('explains a busy computation', async () => {
    state = { ...baseState(), busy: true, rows: [] };
    const { host } = renderScreen();

    fireEvent.click(await screen.findByRole('button', { name: 'Compute' }));

    expect(await screen.findByText(/already running/)).toBeTruthy();
    host.dispose();
});

test('shows a section error without hiding the others', async () => {
    overview = { ...baseOverview(), collisions: { items: [], truncated: false, error: 'Could not read the collisions (see the extension logs).' } };
    const { host } = renderScreen();

    expect(await screen.findByText(/Could not read the collisions/)).toBeTruthy();
    await waitFor(() => expect(screen.getByText('verify_sha1_db')).toBeTruthy());
    host.dispose();
});

test('colours a journal type by severity, and leaves an unknown type neutral', async () => {
    expect(journalTone('merge')).toBe('success');
    expect(journalTone('collision')).toBe('warning');
    expect(journalTone('conflict')).toBe('danger');
    expect(journalTone('mystery')).toBe('neutral');
    expect(journalTone('toString')).toBe('neutral');

    const { host } = renderScreen();
    await screen.findByText('Refused a merge');

    // The type is a badge with the tone of its type, its text as is.
    const tone = (text: string) => screen.getAllByText(text).find((element) => element.closest('td'))?.getAttribute('data-tone');
    expect(tone('conflict')).toBe('danger');
    expect(tone('merge')).toBe('success');
    expect(tone('mystery')).toBe('neutral');
    host.dispose();
});

test('shows the id of each colliding mod and the number of mods of the key', async () => {
    const { host } = renderScreen();
    await screen.findByText('Collisions (1)');

    expect(screen.getByText('#1')).toBeTruthy();
    expect(screen.getByText('#2')).toBeTruthy();
    expect(screen.getByText('2 mods')).toBeTruthy();
    host.dispose();
});

test('lists the games of the configuration', async () => {
    const { host } = renderScreen();

    expect(await screen.findByText('Games (2)')).toBeTruthy();
    expect(screen.getByText('modrinth, curseforge')).toBeTruthy();
    expect(screen.getByText('palworld, pal')).toBeTruthy();
    expect(screen.getByText('Pal/Mods')).toBeTruthy();
    expect(screen.getByText('jar, zip')).toBeTruthy();
    expect(screen.getByText('On (jar)')).toBeTruthy();
    expect(screen.getByText('Off')).toBeTruthy();
    host.dispose();
});

test('shows a games error, and tolerates a response without games', async () => {
    overview = { ...baseOverview(), games: { items: [], error: 'Could not read the games (see the extension logs).' } };
    const first = renderScreen();
    expect(await screen.findByText(/Could not read the games/)).toBeTruthy();
    first.host.dispose();
    cleanup();

    const { games: _games, ...withoutGames } = baseOverview();
    overview = withoutGames;
    const { host } = renderScreen();
    expect(await screen.findByText('Games (0)')).toBeTruthy();
    host.dispose();
});

test('goes back to the first journal page when the type filter changes', async () => {
    const lines = (type: string, count: number) =>
        Array.from({ length: count }, (_, index) => ({ date: '2026-10-17T10:00:00+00:00', type, message: `${type} line ${index + 1}`, context: null }));
    (http.get as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (url: string, config?: { params?: { type?: string } }) => {
        calls.push({ url, params: config?.params });
        const type = config?.params?.type;
        const entries = type ? lines(type, 12) : [...lines('merge', 12), ...lines('collision', 13)];

        return { data: { ...baseOverview(), journal: { ...baseOverview().journal, type: type ?? null, entries } } };
    });
    const { host } = renderScreen();

    await screen.findByText('merge line 1');
    const journal = () => screen.getByText('merge line 1', { exact: true }).closest('[data-ui="card"][data-part="root"]') as HTMLElement;
    fireEvent.click(within(journal()).getByRole('button', { name: 'Next page' }));
    expect(await screen.findByText('merge line 11')).toBeTruthy();

    // Another list: page 2 of the old one means nothing for it.
    let node = document.getElementById('ab-journal-type')!.parentElement;
    while (node && !node.querySelector('button')) node = node.parentElement;
    fireEvent.click(node!.querySelector('button')!);
    fireEvent.click(await screen.findByRole('option', { name: 'merge', hidden: true }));

    await waitFor(() => expect(calls.at(-1)?.params).toMatchObject({ type: 'merge' }));
    expect(await screen.findByText('merge line 1')).toBeTruthy();
    expect(screen.queryByText('merge line 11')).toBeNull();
    host.dispose();
});

test('formats the statistics, explains them, and colours the state of each server', async () => {
    overview = { ...baseOverview(), stats: { ...baseOverview().stats, games: { minecraft: [{ metric: 'verify_sha1_db', last7: 1234, last30: 56789, all: 1234567 }] } } };
    state = {
        ...baseState(),
        rows: [
            { id: 1, uuid: 'u', name: 'fake-A', node: 'Node-A', game: 'minecraft', status: 'ok', reason: null, counts, cache_read: false },
            { id: 2, uuid: 'v', name: 'fake-B', node: 'Node-A', game: 'minecraft', status: 'unavailable', reason: 'Node offline', counts: null, cache_read: false },
            { id: 3, uuid: 'w', name: 'fake-C', node: 'Node-B', game: 'minecraft', status: 'not_computed', reason: null, counts: null, cache_read: false },
        ],
        servers_total: 3,
        not_computed: 1,
    };
    const { host } = renderScreen();

    expect(await screen.findByText('1,234,567')).toBeTruthy();
    expect(screen.getByText('56,789')).toBeTruthy();
    expect(screen.getByText(/Never counted when the Addons tab is opened/)).toBeTruthy();
    expect(screen.getByText(/7 days = since 2026-10-11/)).toBeTruthy();

    expect(screen.getByText('Not computed yet.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Compute' }));
    await screen.findByText('fake-C');
    expect(screen.queryByText('Not computed yet.')).toBeNull();

    const badge = (text: string) => screen.getAllByText(text).find((element) => element.closest('td'))?.getAttribute('data-tone');
    expect(badge('OK')).toBe('success');
    expect(badge('Unavailable')).toBe('danger');
    expect(badge('Not computed')).toBe('neutral');
    expect(screen.getByText('cache not read')).toBeTruthy();
    expect(screen.getByText('Node offline')).toBeTruthy();
    host.dispose();
});

test('says when no journal line has the chosen type', async () => {
    (http.get as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (url: string, config?: { params?: { type?: string } }) => {
        calls.push({ url, params: config?.params });
        const type = config?.params?.type;

        return { data: { ...baseOverview(), journal: { ...baseOverview().journal, type: type ?? null, entries: type ? [] : baseOverview().journal.entries } } };
    });
    const { host } = renderScreen();

    await screen.findByText('Refused a merge');
    let node = document.getElementById('ab-journal-type')!.parentElement;
    while (node && !node.querySelector('button')) node = node.parentElement;
    fireEvent.click(node!.querySelector('button')!);
    fireEvent.click(await screen.findByRole('option', { name: 'collision', hidden: true }));

    expect(await screen.findByText('No journal entry of this type.')).toBeTruthy();
    host.dispose();
});
