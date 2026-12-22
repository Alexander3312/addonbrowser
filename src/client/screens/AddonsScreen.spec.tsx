import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { http } from '@pterodactyl/sdk';
import { createExtensionTestHost, createTestServer } from '@pterodactyl/sdk/testing';
import AddonsScreen from './AddonsScreen';

const SERVER = 'abcd1234';
const BROWSE = '/api/client/extensions/addonbrowser/';
const FOR_SERVER = `/api/client/servers/${SERVER}/extensions/addonbrowser/`;
const CDN_URL = 'https://cdn.modrinth.com/data/AANobbMI/versions/uMOpc5uV/sodium-fabric-0.8.13%2Bmc1.21.1.jar';

let game: { game: string | null; supported: boolean };
let calls: string[];
let installed: unknown;
let environment: { version: string | null; loader: string | null };

const answer = (url: string): unknown => {
    if (url === FOR_SERVER + 'resolve-game') return game;
    if (url === FOR_SERVER + 'server-environment') return { ...environment, version_source: null, loader_source: null };
    if (url === FOR_SERVER + 'installed') return typeof installed === 'function' ? installed() : installed;
    if (url === BROWSE + 'platforms') return { platforms: ['modrinth'], default: 'modrinth' };
    if (url === BROWSE + 'game-versions') return { data: ['1.21.1', '1.20.1'] };
    if (url === BROWSE + 'loaders') return ['fabric'];
    if (url === BROWSE + 'categories') return { data: [{ id: 'optimization', name: 'Optimization' }] };
    if (url === BROWSE + 'search') {
        return { total_hits: 1, hits: [{ project_id: 'AANobbMI', title: 'Sodium', description: 'Fast renderer', author: 'jelly', downloads: 5, icon_url: '', categories: [] }] };
    }
    if (url === BROWSE + 'files') {
        return [{ id: 'v1', name: 'Sodium 0.8.13', version_number: '0.8.13', version_type: 'release', game_versions: ['1.21.1'], loaders: ['fabric'], files: [{ url: CDN_URL, filename: 'sodium.jar', primary: true, size: 100 }] }];
    }
    throw new Error(`unexpected request: ${url}`);
};

beforeEach(() => {
    window.localStorage.clear();
    game = { game: 'minecraft', supported: true };
    calls = [];
    installed = { enabled: false };
    environment = { version: null, loader: null };
    vi.spyOn(http, 'get').mockImplementation(async (url: string) => {
        calls.push(url);

        return { data: answer(url) } as never;
    });
});

afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

/** The SDK Select only renders its options once opened; the filters panel starts folded. */
async function openSelect(id: string) {
    // An open Select hides the rest of the page from the accessibility tree.
    const toggle = await screen.findByRole('button', { name: 'Filters', hidden: true });
    if (toggle.getAttribute('aria-expanded') === 'false') fireEvent.click(toggle);
    await waitFor(() => expect(document.getElementById(id)).toBeTruthy());
    let node = document.getElementById(id)!.parentElement;
    while (node && !node.querySelector('button')) node = node.parentElement;
    fireEvent.click(node!.querySelector('button')!);
}

function renderScreen(permissions: string[]) {
    const host = createExtensionTestHost({ extensionId: 'addonbrowser', prefix: 'ab', server: createTestServer({ identifier: SERVER, owner: false, permissions }) });
    const view = render(<AddonsScreen />, { wrapper: host.Wrapper });

    return { ...view, host };
}

test('lists the results for a server that can create files', async () => {
    const { host } = renderScreen(['file.create', 'file.read']);

    expect(await screen.findByText('Sodium')).toBeTruthy();
    expect(screen.getByText('Fast renderer')).toBeTruthy();
    expect(calls).toContain(FOR_SERVER + 'resolve-game');
    host.dispose();
});

test('asks for file.create and calls nothing without it', async () => {
    const { host } = renderScreen(['control.console']);

    expect(await screen.findByText(/permission to create files/)).toBeTruthy();
    expect(calls).toEqual([]);
    host.dispose();
});

test('explains an unsupported game', async () => {
    game = { game: null, supported: false };
    const { host } = renderScreen(['file.create']);

    expect(await screen.findByText(/isn't recognized or isn't supported/)).toBeTruthy();
    expect(calls).not.toContain(BROWSE + 'search');
    host.dispose();
});

test('download posts the file URL to the server route', async () => {
    const post = vi.spyOn(http, 'post').mockResolvedValue({ data: { success: true, path: '/mods/sodium.jar', game: 'minecraft', target_folder: 'mods' } } as never);
    const { host } = renderScreen(['file.create']);

    fireEvent.click(await screen.findByRole('button', { name: 'Versions of Sodium' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Download Sodium 0.8.13' }));

    await waitFor(() => expect(post).toHaveBeenCalledWith(FOR_SERVER + 'download', { downloadUrl: CDN_URL }));
    expect(await screen.findByRole('button', { name: 'Done Sodium 0.8.13' })).toBeTruthy();
    host.dispose();
});

test('marks a mod the mod reference recognizes as installed', async () => {
    installed = {
        enabled: true,
        compatible: true,
        installed: [{ modrinth_project_id: 'AANobbMI', curseforge_project_id: null, filename: 'sodium.jar', disabled: false, matched_by: 'name' }],
        pending_verification: 0,
    };
    const { host } = renderScreen(['file.create', 'file.read']);

    expect(await screen.findByText('Installed')).toBeTruthy();
    host.dispose();
});

test('does not ask what is installed without file.read', async () => {
    const { host } = renderScreen(['file.create']);

    expect(await screen.findByText('Sodium')).toBeTruthy();
    expect(calls).not.toContain(FOR_SERVER + 'installed');
    expect(screen.queryByText('Installed')).toBeNull();
    host.dispose();
});

test('shows the verification counters to anyone who can read files, then the result', async () => {
    let reads = 0;
    installed = () => {
        reads += 1;

        return reads === 1
            ? { enabled: true, compatible: true, installed: [], pending_verification: 2, verification_total: 5 }
            : {
                  enabled: true,
                  compatible: true,
                  installed: [{ modrinth_project_id: 'AANobbMI', curseforge_project_id: null, filename: 'x.jar', disabled: false, matched_by: 'cache' }],
                  pending_verification: 0,
                  verification_total: 0,
              };
    };
    const { host } = renderScreen(['file.create', 'file.read']);

    expect(await screen.findByText(/3 of 5 done/)).toBeTruthy();
    // The next read (a poll, here forced) brings the badge once the batch is over.
    await host.queryClient.invalidateQueries({ queryKey: ['addonbrowser', SERVER, 'installed'] });
    expect(await screen.findByText('Installed')).toBeTruthy();
    expect(reads).toBe(2);
    host.dispose();
});

test('marks a mod whose files are all disabled', async () => {
    installed = {
        enabled: true,
        compatible: true,
        installed: [{ modrinth_project_id: 'AANobbMI', curseforge_project_id: null, filename: 'sodium.jar.disabled', disabled: true, matched_by: 'name' }],
        pending_verification: 0,
    };
    const { host } = renderScreen(['file.create', 'file.read']);

    expect(await screen.findByText('Installed (disabled)')).toBeTruthy();
    host.dispose();
});

test('warns when the server has no mods folder', async () => {
    installed = { enabled: true, compatible: false };
    const { host } = renderScreen(['file.create', 'file.read']);

    expect(await screen.findByText(/no mods folder/)).toBeTruthy();
    host.dispose();
});

test('shows the categories and the last update on a card', async () => {
    const get = http.get as unknown as ReturnType<typeof vi.fn>;
    get.mockImplementation(async (url: string) => {
        calls.push(url);
        if (url === BROWSE + 'search') {
            return { data: { total_hits: 1, hits: [{ project_id: 'AANobbMI', title: 'Sodium', description: 'd', author: 'jelly', downloads: 5, icon_url: '', categories: ['optimization', 'utility'], date_modified: '2026-10-01T00:00:00Z' }] } };
        }

        return { data: answer(url) };
    });
    const { host } = renderScreen(['file.create']);

    expect(await screen.findByText('optimization')).toBeTruthy();
    expect(screen.getByText('utility')).toBeTruthy();
    expect(screen.getByText('updated')).toBeTruthy();
    expect(screen.getByText(new Date('2026-10-01T00:00:00Z').toLocaleDateString())).toBeTruthy();
    host.dispose();
});

test('labels the version and loader the server runs', async () => {
    environment = { version: '1.21.1', loader: 'fabric' };
    const { host } = renderScreen(['file.create']);

    await openSelect('ab-game-version');
    expect(await screen.findByText('1.21.1 (server)')).toBeTruthy();
    await openSelect('ab-loader');
    expect(await screen.findByText('fabric (server)')).toBeTruthy();
    host.dispose();
});

/** A CurseForge game whose categories hold these classes. */
function curseForgeClasses(classes: Array<{ id: number; name: string }>) {
    const params: Array<Record<string, unknown>> = [];
    (http.get as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (url: string, config?: { params?: Record<string, unknown> }) => {
        calls.push(url);
        if (url === BROWSE + 'search') params.push(config?.params ?? {});
        if (url === BROWSE + 'platforms') return { data: { platforms: ['curseforge'], default: 'curseforge' } };
        if (url === BROWSE + 'categories') {
            return { data: { data: [...classes.map((item) => ({ ...item, isClass: true })), { id: 10, name: 'Sub', parentCategoryId: 1 }] } };
        }
        if (url === BROWSE + 'search') return { data: { data: [], pagination: { totalCount: 0 } } };

        return { data: answer(url) };
    });

    return params;
}

test('sends the CurseForge class and offers "Browse by" only with several classes', async () => {
    const params = curseForgeClasses([
        { id: 1, name: 'Patch' },
        { id: 2, name: 'Pals' },
    ]);
    const { host } = renderScreen(['file.create']);

    await waitFor(() => expect(params.length).toBeGreaterThan(0));
    // CurseForge offers no relevance sort: the search starts on popularity.
    expect(params[0]).toMatchObject({ platform: 'curseforge', sort: 'popularity' });
    expect(params[0]).not.toHaveProperty('classId');

    await openSelect('ab-class');
    await pick('Patch');
    await waitFor(() => expect(params.at(-1)).toMatchObject({ platform: 'curseforge', classId: '1' }));
    host.dispose();
});

test('offers no "Browse by" for a CurseForge game with a single class', async () => {
    const params = curseForgeClasses([{ id: 1, name: 'Patch' }]);
    const { host } = renderScreen(['file.create']);

    fireEvent.click(await screen.findByRole('button', { name: 'Filters' }));
    // The category filter shows once the categories (and so the classes) are known.
    await waitFor(() => expect(document.getElementById('ab-category')).toBeTruthy());
    await waitFor(() => expect(params.length).toBeGreaterThan(0));
    expect(document.getElementById('ab-class')).toBeNull();
    expect(params.at(-1)).not.toHaveProperty('classId');
    host.dispose();
});

test('shows the badge right after a download, before the detection knows the file', async () => {
    installed = { enabled: true, compatible: true, installed: [], pending_verification: 0 };
    vi.spyOn(http, 'post').mockResolvedValue({ data: { success: true, path: '/mods/sodium.jar', game: 'minecraft', target_folder: 'mods' } } as never);
    const { host } = renderScreen(['file.create', 'file.read']);

    fireEvent.click(await screen.findByRole('button', { name: 'Versions of Sodium' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Download Sodium 0.8.13' }));

    // /installed still answers an empty list: the badge comes from the download itself.
    expect(await screen.findAllByText('Installed')).not.toHaveLength(0);
    host.dispose();
});

test('does not show the badge after a download when the server files cannot be read', async () => {
    vi.spyOn(http, 'post').mockResolvedValue({ data: { success: true, path: '/mods/sodium.jar', game: 'minecraft', target_folder: 'mods' } } as never);
    const { host } = renderScreen(['file.create']);

    fireEvent.click(await screen.findByRole('button', { name: 'Versions of Sodium' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Download Sodium 0.8.13' }));

    expect(await screen.findByRole('button', { name: 'Done Sodium 0.8.13' })).toBeTruthy();
    expect(screen.queryByText('Installed')).toBeNull();
    host.dispose();
});

test('opens the versions through a native button, so from the keyboard too', async () => {
    const { host } = renderScreen(['file.create']);

    const card = await screen.findByRole('button', { name: 'Versions of Sodium' });
    expect(card.tagName).toBe('BUTTON');
    // The results stay a list of items for screen readers.
    expect(card.closest('li')).not.toBeNull();
    fireEvent.click(card);

    expect(await screen.findByText('Sodium 0.8.13')).toBeTruthy();
    host.dispose();
});

/** Picks an option of the open Select (its options are rendered in a popup). */
async function pick(label: string) {
    fireEvent.click(await screen.findByRole('option', { name: label, hidden: true }));
}

test("never overrides a version chosen before the server's environment is known", async () => {
    let resolveEnvironment: (value: unknown) => void = () => undefined;
    const params: Array<Record<string, unknown>> = [];
    (http.get as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (url: string, config?: { params?: Record<string, unknown> }) => {
        calls.push(url);
        if (url === BROWSE + 'search') params.push(config?.params ?? {});
        if (url === FOR_SERVER + 'server-environment') {
            return new Promise((resolve) => {
                resolveEnvironment = resolve;
            });
        }

        return { data: answer(url) };
    });
    const { host } = renderScreen(['file.create']);

    await openSelect('ab-game-version');
    await pick('1.20.1');
    await waitFor(() => expect(params.at(-1)).toMatchObject({ gameVersion: '1.20.1' }));

    resolveEnvironment({ data: { version: '1.21.1', loader: 'fabric', version_source: null, loader_source: null } });
    // The loader the user never touched is pre-selected; the chosen version stays.
    await waitFor(() => expect(params.at(-1)).toMatchObject({ gameVersion: '1.20.1', loader: 'fabric' }));
    host.dispose();
});

test('shows how many results are listed, and the source the search comes from', async () => {
    const { host } = renderScreen(['file.create']);

    expect(await screen.findByText('Showing 1–1 of 1 result')).toBeTruthy();
    const source = screen.getByRole('link', { name: 'Modrinth (opens in a new tab)' });
    expect(source.getAttribute('href')).toBe('https://modrinth.com');
    expect(source.getAttribute('rel')).toBe('noopener noreferrer');
    host.dispose();
});

test('stops showing a verification that has been followed for 5 minutes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    let reads = 0;
    installed = () => {
        reads += 1;

        return { enabled: true, compatible: true, installed: [], pending_verification: 2, verification_total: 5 };
    };
    const { host } = renderScreen(['file.create', 'file.read']);

    expect(await screen.findByText(/3 of 5 done/)).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(5 * 60_000 + 1000));

    // The counters would no longer move: the bar goes, and so does the polling.
    expect(screen.queryByText(/3 of 5 done/)).toBeNull();
    const afterExpiry = reads;
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(reads).toBe(afterExpiry);
    host.dispose();
});

test('keeps the pager past the first page when a page comes back empty', async () => {
    const params: Array<Record<string, unknown>> = [];
    (http.get as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (url: string, config?: { params?: Record<string, unknown> }) => {
        calls.push(url);
        if (url === BROWSE + 'search') {
            params.push(config?.params ?? {});
            // The first page announces more results than the second one holds.
            if (config?.params?.offset) return { data: { total_hits: 0, hits: [] } };

            return { data: { total_hits: 30, hits: [{ project_id: 'AANobbMI', title: 'Sodium', description: 'd', author: 'jelly', downloads: 5, icon_url: '', categories: [] }] } };
        }

        return { data: answer(url) };
    });
    const { host } = renderScreen(['file.create']);

    fireEvent.click(await screen.findByRole('button', { name: 'Next' }));
    expect(await screen.findByText('No mod found.')).toBeTruthy();
    // Nothing is known past this page, but the way back stays.
    expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));

    expect(await screen.findByText('Sodium')).toBeTruthy();
    expect(params.map((sent) => sent.offset)).toEqual([0, 12]);
    host.dispose();
});

test('forgets the files downloaded before once the server is reinstalled', async () => {
    installed = { enabled: true, compatible: true, installed: [], pending_verification: 0 };
    vi.spyOn(http, 'post').mockResolvedValue({ data: { success: true, path: '/mods/sodium.jar', game: 'minecraft', target_folder: 'mods' } } as never);
    const { host } = renderScreen(['file.create', 'file.read']);

    fireEvent.click(await screen.findByRole('button', { name: 'Versions of Sodium' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Download Sodium 0.8.13' }));
    expect(await screen.findAllByText('Installed')).not.toHaveLength(0);

    // The reinstall wiped the files: /installed (still empty) is all there is to show.
    const reads = calls.filter((url) => url === FOR_SERVER + 'installed').length;
    host.emitWebsocket('install completed', '');
    await waitFor(() => expect(calls.filter((url) => url === FOR_SERVER + 'installed').length).toBeGreaterThan(reads));
    await waitFor(() => expect(screen.queryByText('Installed')).toBeNull());
    host.dispose();
});
