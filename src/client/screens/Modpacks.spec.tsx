import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, queryClient } from '@pterodactyl/sdk';
import { createExtensionTestHost, createTestServer } from '@pterodactyl/sdk/testing';
import AddonsScreen from './AddonsScreen';

const SERVER = 'abcd1234';
const NAME = 'My server';
const BROWSE = '/api/client/extensions/addonbrowser/';
const FOR_SERVER = `/api/client/servers/${SERVER}/extensions/addonbrowser/`;
const PROGRESS = '/api/client/extension-progress/addonbrowser/';
const IMAGES = [
    { id: 'ghcr.io/java:17', label: 'Java 17' },
    { id: 'ghcr.io/java:21', label: 'Java 21' },
];

let platform: 'modrinth' | 'curseforge';
let availability: Record<string, unknown>;
let progress: Record<string, unknown>;
let params: Record<string, unknown[]>;
let environment: { version: string | null; loader: string | null };
const originalAdapter = http.defaults.adapter;

const available = (changes: Record<string, unknown> = {}) => ({
    available: true,
    docker_images: IMAGES,
    recommended_image: 'ghcr.io/java:17',
    backup_limit: 2,
    backup_used: 0,
    current: null,
    ...changes,
});

const answer = (url: string): unknown => {
    if (url === FOR_SERVER + 'resolve-game') return { game: 'minecraft', supported: true };
    if (url === FOR_SERVER + 'server-environment') return { ...environment, version_source: null, loader_source: null };
    if (url === FOR_SERVER + 'installed') {
        return { enabled: true, compatible: true, installed: [{ modrinth_project_id: 'PACK', curseforge_project_id: 77, filename: 'pack.jar', disabled: false, matched_by: 'name' }], pending_verification: 0 };
    }
    if (url === FOR_SERVER + 'modpack-install-available') return availability;
    if (url === BROWSE + 'platforms') return { platforms: [platform], default: platform };
    if (url === BROWSE + 'game-versions') return { data: ['1.20.1'] };
    if (url === BROWSE + 'loaders') return ['fabric'];
    if (url === BROWSE + 'categories') return { data: [] };
    if (url === BROWSE + 'search' && platform === 'curseforge') {
        return { data: [{ id: 77, name: 'Pack', summary: 'A pack', authors: [{ name: 'me' }], downloadCount: 1, categories: [] }], pagination: { totalCount: 1 } };
    }
    if (url === BROWSE + 'search') {
        return { total_hits: 1, hits: [{ project_id: 'PACK', title: 'Pack', description: 'A pack', author: 'me', downloads: 1, icon_url: '', categories: [] }] };
    }
    if (url === BROWSE + 'files' && platform === 'curseforge') {
        return { data: [{ id: 4242, displayName: 'Pack 2.0', fileName: 'pack.zip', releaseType: 1, gameVersions: ['1.20.1', 'Forge'], downloadUrl: null }], pagination: { truncated: false } };
    }
    if (url === BROWSE + 'files') {
        return [{ id: 'xYz9', name: 'Pack 2.0', version_number: '2.0.0', version_type: 'release', game_versions: ['1.20.1'], loaders: ['fabric'], files: [{ url: 'https://cdn.modrinth.com/pack.mrpack', filename: 'pack.mrpack', primary: true, size: 100 }] }];
    }
    throw new Error(`unexpected request: ${url}`);
};

beforeEach(() => {
    window.localStorage.clear();
    platform = 'modrinth';
    availability = available();
    environment = { version: null, loader: null };
    progress = {};
    params = {};
    vi.spyOn(http, 'get').mockImplementation(async (url: string, config?: { params?: unknown }) => {
        (params[url] ??= []).push(config?.params);

        return { data: answer(url) } as never;
    });
    // The SDK's progress hook calls the instance itself, not http.get.
    http.defaults.adapter = async (config) => {
        const id = String(config.url).replace(PROGRESS, '');
        if (!String(config.url).startsWith(PROGRESS) || !progress[id]) throw new Error(`unexpected request: ${config.url}`);

        return { data: { data: { id, extension: 'addonbrowser', ...(progress[id] as object) } }, status: 200, statusText: 'OK', headers: {}, config };
    };
});

afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    http.defaults.adapter = originalAdapter;
});

function renderScreen(owner = true) {
    const host = createExtensionTestHost({
        extensionId: 'addonbrowser',
        prefix: 'ab',
        server: createTestServer({ identifier: SERVER, name: NAME, owner, permissions: ['file.create', 'file.read'] }),
    });
    const view = render(<AddonsScreen />, { wrapper: host.Wrapper });

    return { ...view, host };
}

async function openConfirmation() {
    fireEvent.click(await screen.findByRole('button', { name: 'Modpacks' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Versions of Pack' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Install this modpack: Pack 2.0' }));
    await screen.findByText(/All the files of this server will be deleted/);
}

/** The screen's own availability check (no game versions: no image to recommend). */
const AVAILABILITY_KEY = ['addonbrowser', SERVER, 'modpack-availability', 'modrinth', []];

const confirmButton = () => screen.getByRole('button', { name: 'Reinstall with this modpack' }) as HTMLButtonElement;
const typeName = (value: string) => fireEvent.change(screen.getByLabelText(/Type the server name/), { target: { value } });

test('does not ask for modpacks for a subuser, nor offer them', async () => {
    const { host } = renderScreen(false);

    expect(await screen.findByText('Pack')).toBeTruthy();
    expect(params[FOR_SERVER + 'modpack-install-available']).toBeUndefined();
    expect(screen.queryByRole('button', { name: 'Modpacks' })).toBeNull();
    host.dispose();
});

test('hides the toggle when the backend says modpacks are unavailable', async () => {
    availability = { ...available(), available: false, docker_images: [] };
    const { host } = renderScreen();

    expect(await screen.findByText('Pack')).toBeTruthy();
    // Once the answer is applied, not merely asked for: before it, there is no toggle either.
    await waitFor(() => expect(host.queryClient.getQueryState(AVAILABILITY_KEY)?.status).toBe('success'));
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(screen.queryByRole('button', { name: 'Modpacks' })).toBeNull();
    host.dispose();
});

test('the toggle searches modpacks, without the installed badge', async () => {
    const { host } = renderScreen();

    expect(await screen.findByText('Installed')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Modpacks' }));

    await waitFor(() => expect(params[BROWSE + 'search'].at(-1)).toMatchObject({ project_type: 'modpack' }));
    expect(params[BROWSE + 'categories'].at(-1)).toMatchObject({ project_type: 'modpack' });
    expect(params[BROWSE + 'search'][0]).toMatchObject({ project_type: 'mod' });
    await waitFor(() => expect(screen.queryByText('Installed')).toBeNull());
    host.dispose();
});

test('the reinstall button waits for the exact server name', async () => {
    const post = vi.spyOn(http, 'post');
    const { host } = renderScreen();
    await openConfirmation();

    expect(confirmButton().disabled).toBe(true);
    typeName('My serve');
    expect(confirmButton().disabled).toBe(true);
    typeName(NAME);
    expect(confirmButton().disabled).toBe(false);
    expect(post).not.toHaveBeenCalled();
    host.dispose();
});

test('the backup cannot be asked for without a free slot', async () => {
    availability = available({ backup_limit: 1, backup_used: 1 });
    const { host } = renderScreen();
    await openConfirmation();

    const checkbox = screen.getByRole('checkbox');
    expect(checkbox.getAttribute('aria-checked')).toBe('false');
    expect(checkbox.hasAttribute('data-disabled')).toBe(true);
    expect(screen.getByText(/Every backup slot is used/)).toBeTruthy();
    host.dispose();
});

test('Modrinth: posts the version_number, the backup and the recommended image', async () => {
    const post = vi.spyOn(http, 'post').mockResolvedValue({ data: { data: { id: 1, status: 'pending' }, progress_id: 'job-1' } } as never);
    progress['job-1'] = { status: 'running', percent: 10, message: 'Creating the safety backup.' };
    const { host } = renderScreen();
    await openConfirmation();

    await waitFor(() => expect(params[FOR_SERVER + 'modpack-install-available']).toContainEqual({ platform: 'modrinth', gameVersions: ['1.20.1'] }));
    typeName(NAME);
    fireEvent.click(confirmButton());

    await waitFor(() =>
        expect(post).toHaveBeenCalledWith(FOR_SERVER + 'install-modpack', {
            platform: 'modrinth',
            projectId: 'PACK',
            versionNumber: '2.0.0',
            confirm_server_name: NAME,
            with_backup: true,
            dockerImage: 'ghcr.io/java:17',
            gameVersions: ['1.20.1'],
        })
    );
    expect(await screen.findByText('Creating the safety backup.')).toBeTruthy();
    expect(screen.queryByText(/All the files of this server will be deleted/)).toBeNull();
    expect(post).toHaveBeenCalledTimes(1);
    host.dispose();
});

test('CurseForge: posts the file id, without a backup when there is no slot', async () => {
    platform = 'curseforge';
    availability = available({ backup_limit: 0 });
    const post = vi.spyOn(http, 'post').mockResolvedValue({ data: { data: { id: 1, status: 'pending' }, progress_id: null } } as never);
    const { host } = renderScreen();
    await openConfirmation();

    expect(screen.getByText('This server has no backup slot.')).toBeTruthy();
    typeName(NAME);
    fireEvent.click(confirmButton());

    await waitFor(() =>
        expect(post).toHaveBeenCalledWith(
            FOR_SERVER + 'install-modpack',
            expect.objectContaining({ platform: 'curseforge', projectId: '77', versionNumber: '4242', with_backup: false, gameVersions: ['1.20.1', 'Forge'] })
        )
    );
    host.dispose();
});

test("shows the server's error and keeps the dialog open", async () => {
    vi.spyOn(http, 'post').mockRejectedValue(
        Object.assign(new Error('Request failed with status code 409'), { isAxiosError: true, response: { status: 409, data: { message: 'A reinstall is already pending for this server.' } } })
    );
    const { host } = renderScreen();
    await openConfirmation();

    typeName(NAME);
    fireEvent.click(confirmButton());

    expect(await screen.findAllByText('A reinstall is already pending for this server.')).not.toHaveLength(0);
    expect(confirmButton().disabled).toBe(false);
    host.dispose();
});

test.each([
    ['running', 'Reinstalling the server with the modpack...', 'Installing the modpack'],
    ['completed', 'Its mods are being recognized for the Installed badge.', 'Modpack installed'],
    ['failed', 'The reinstall failed.', 'Modpack install failed'],
])('shows a %s install found on the server, and can dismiss it', async (status, message, title) => {
    availability = available({ current: { progress_id: 'job-2', platform: 'modrinth' } });
    progress['job-2'] = { status, percent: status === 'running' ? 60 : 100, message };
    const { host } = renderScreen();

    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.getByText(title)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(message)).toBeNull();
    host.dispose();
});

test('refreshes the server data when the install ends', async () => {
    const { host } = renderScreen();

    expect(await screen.findByText('Pack')).toBeTruthy();
    const reads = params[FOR_SERVER + 'installed'].length;
    host.emitWebsocket('install completed', '');

    await waitFor(() => expect(params[FOR_SERVER + 'installed'].length).toBeGreaterThan(reads));
    host.dispose();
});

const lastSearch = () => params[BROWSE + 'search']?.at(-1) as Record<string, unknown> | undefined;

test("pre-selects the server's version and loader for mods only: a modpack brings its own", async () => {
    environment = { version: '1.20.1', loader: 'fabric' };
    const { host } = renderScreen();

    await waitFor(() => expect(lastSearch()).toMatchObject({ project_type: 'mod', gameVersion: '1.20.1', loader: 'fabric' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Modpacks' }));

    await waitFor(() => expect(lastSearch()).toMatchObject({ project_type: 'modpack' }));
    expect(lastSearch()).not.toHaveProperty('gameVersion');
    expect(lastSearch()).not.toHaveProperty('loader');
    // Nor offered as a filter.
    fireEvent.click(screen.getByRole('button', { name: 'Filters', hidden: true }));
    await waitFor(() => expect(document.getElementById('ab-game-version')).toBeTruthy());
    expect(document.getElementById('ab-loader')).toBeNull();

    // Back to mods: the server's version and loader are selected again (the
    // search itself comes from the cache).
    fireEvent.click(screen.getByRole('button', { name: 'Mods', hidden: true }));
    const value = (id: string) => (document.getElementById(id) as HTMLInputElement | null)?.value;
    await waitFor(() => expect(value('ab-loader')).toBe('fabric (server)'));
    expect(value('ab-game-version')).toBe('1.20.1 (server)');
    host.dispose();
});

test('goes back to mods when the modpack check of a newly chosen source fails', async () => {
    const get = http.get as unknown as ReturnType<typeof vi.fn>;
    get.mockImplementation(async (url: string, config?: { params?: Record<string, unknown> }) => {
        (params[url] ??= []).push(config?.params);
        if (url === BROWSE + 'platforms') return { data: { platforms: ['modrinth', 'curseforge'], default: 'modrinth' } };
        if (url === FOR_SERVER + 'modpack-install-available' && config?.params?.platform === 'curseforge') throw new Error('Server error.');
        if (url === BROWSE + 'search' && config?.params?.platform === 'curseforge') return { data: { data: [], pagination: { totalCount: 0 } } };

        return { data: answer(url) };
    });
    // The failed check is not retried here, so the fallback shows right away.
    const defaults = queryClient.getDefaultOptions();
    queryClient.setDefaultOptions({ ...defaults, queries: { ...defaults.queries, retry: false } });
    onTestFinished(() => queryClient.setDefaultOptions(defaults));
    const { host } = renderScreen();

    fireEvent.click(await screen.findByRole('button', { name: 'Modpacks' }));
    await waitFor(() => expect(lastSearch()).toMatchObject({ platform: 'modrinth', project_type: 'modpack' }));

    fireEvent.click(within(screen.getByRole('group', { name: 'Source' })).getByRole('button', { name: 'CurseForge' }));

    await waitFor(() => expect(lastSearch()).toMatchObject({ platform: 'curseforge', project_type: 'mod' }));
    host.dispose();
});

test('the mods folder check is neither shown nor followed in modpacks mode', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    onTestFinished(() => {
        vi.useRealTimers();
    });
    let reads = 0;
    const get = http.get as unknown as ReturnType<typeof vi.fn>;
    get.mockImplementation(async (url: string, config?: { params?: Record<string, unknown> }) => {
        (params[url] ??= []).push(config?.params);
        if (url === FOR_SERVER + 'installed') {
            reads += 1;

            return { data: { enabled: true, compatible: true, installed: [], pending_verification: 2, verification_total: 5 } };
        }

        return { data: answer(url) };
    });
    const { host } = renderScreen();

    expect(await screen.findByText(/3 of 5 done/)).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Modpacks' }));
    await waitFor(() => expect(screen.queryByText(/3 of 5 done/)).toBeNull());
    const inModpacks = reads;
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(reads).toBe(inModpacks);

    // Back to mods: shown and followed again.
    fireEvent.click(screen.getByRole('button', { name: 'Mods', hidden: true }));
    expect(await screen.findByText(/3 of 5 done/)).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(10_500));
    expect(reads).toBeGreaterThan(inModpacks);
    host.dispose();
});

test('an open modpack stays a modpack when the availability turns modpacks off', async () => {
    const { host } = renderScreen();

    fireEvent.click(await screen.findByRole('button', { name: 'Modpacks' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Versions of Pack' }));
    expect(await screen.findByRole('button', { name: 'Install this modpack: Pack 2.0' })).toBeTruthy();

    // The screen falls back to mods; the dialog opened from a modpack card must not offer a download.
    availability = { ...available(), available: false, docker_images: [] };
    await host.queryClient.invalidateQueries({ queryKey: AVAILABILITY_KEY });
    // The screen is back to mods: no mode toggle left.
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Modpacks', hidden: true })).toBeNull());
    expect(screen.getByRole('button', { name: 'Install this modpack: Pack 2.0', hidden: true })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^(Download|Install another version)/, hidden: true })).toBeNull();
    host.dispose();
});

test('an install without a progress id does not bring back the dismissed one, and asks the availability again', async () => {
    availability = available({ current: { progress_id: 'job-old', platform: 'modrinth' } });
    progress['job-old'] = { status: 'completed', percent: 100, message: 'The previous install.' };
    vi.spyOn(http, 'post').mockResolvedValue({ data: { data: { id: 1, status: 'pending' }, progress_id: null } } as never);
    const { host } = renderScreen();

    expect(await screen.findByText('The previous install.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    await openConfirmation();
    const asked = params[FOR_SERVER + 'modpack-install-available'].length;
    typeName(NAME);
    fireEvent.click(confirmButton());

    // The install in progress is asked again...
    await waitFor(() => expect(params[FOR_SERVER + 'modpack-install-available'].length).toBeGreaterThan(asked));
    await waitFor(() => expect(screen.queryByText(/All the files of this server will be deleted/)).toBeNull());
    // ...and until it answers, the dismissed one stays dismissed.
    expect(screen.queryByText('The previous install.')).toBeNull();
    host.dispose();
});

test('sends at most 100 game versions, the release ones first', async () => {
    const snapshots = Array.from({ length: 120 }, (_, index) => `24w${String(index).padStart(2, '0')}a`);
    const get = http.get as unknown as ReturnType<typeof vi.fn>;
    get.mockImplementation(async (url: string, config?: { params?: Record<string, unknown> }) => {
        (params[url] ??= []).push(config?.params);
        if (url === BROWSE + 'files') {
            return {
                data: [
                    { id: 'xYz9', name: 'Pack 2.0', version_number: '2.0.0', version_type: 'release', game_versions: [...snapshots, '1.20.1'], loaders: ['fabric'], files: [{ url: 'https://cdn.modrinth.com/pack.mrpack', filename: 'pack.mrpack', primary: true, size: 100 }] },
                ],
            };
        }

        return { data: answer(url) };
    });
    const post = vi.spyOn(http, 'post').mockResolvedValue({ data: { data: { id: 1, status: 'pending' }, progress_id: null } } as never);
    const { host } = renderScreen();
    await openConfirmation();

    const expected = ['1.20.1', ...snapshots.slice(0, 99)];
    expect(params[FOR_SERVER + 'modpack-install-available']).toContainEqual({ platform: 'modrinth', gameVersions: expected });
    typeName(NAME);
    fireEvent.click(confirmButton());

    await waitFor(() => expect(post).toHaveBeenCalledWith(FOR_SERVER + 'install-modpack', expect.objectContaining({ gameVersions: expected })));
    host.dispose();
});
