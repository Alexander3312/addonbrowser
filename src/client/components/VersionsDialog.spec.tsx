import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { http } from '@pterodactyl/sdk';
import { createExtensionTestHost, createTestServer } from '@pterodactyl/sdk/testing';
import type { Addon, InstalledModFile, Platform } from '../types';
import VersionsDialog from './VersionsDialog';

const FILES = '/api/client/extensions/addonbrowser/files';

let files: unknown;

beforeEach(() => {
    vi.spyOn(http, 'get').mockImplementation(async (url: string) => {
        if (url !== FILES) throw new Error(`unexpected request: ${url}`);

        return { data: files } as never;
    });
});

afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

function renderDialog(platform: Platform, installed: InstalledModFile[] = []) {
    const host = createExtensionTestHost({
        extensionId: 'addonbrowser',
        prefix: 'ab',
        server: createTestServer({ identifier: 'abcd1234', permissions: ['file.create', 'file.read'] }),
    });
    const addon: Addon = { id: '1', platform, title: 'Mod', description: '', author: '', downloads: 0, iconUrl: '', categories: [], updatedAt: '' };
    render(
        <VersionsDialog
            addon={addon}
            projectType={'mod'}
            initialGameVersion={''}
            initialLoader={''}
            gameVersions={[]}
            serverVersion={null}
            serverLoader={null}
            installed={installed}
            onDownloaded={() => undefined}
            onModpackInstalled={() => undefined}
            onClose={() => undefined}
        />,
        { wrapper: host.Wrapper }
    );

    return host;
}

const row = (name: string) => screen.getByText(name).closest('li') as HTMLElement;

test('shows the Modrinth downloads, and a stability badge on every version', async () => {
    files = [
        { id: 'r', name: 'Stable', version_type: 'release', downloads: 1234567, files: [] },
        { id: 'b', name: 'Testing', version_type: 'beta', downloads: 950, files: [] },
        { id: 'a', name: 'Early', version_type: 'alpha', files: [] },
    ];
    const host = renderDialog('modrinth');

    expect(await screen.findByText('Stable')).toBeTruthy();
    expect(row('Stable').textContent).toContain('1.2M downloads');
    expect(row('Stable').textContent).toContain('Release');
    expect(row('Stable').textContent).not.toMatch(/beta|alpha/i);
    // Pre-releases are hidden until asked for.
    expect(screen.queryByText('Testing')).toBeNull();

    fireEvent.click(screen.getByRole('switch', { name: 'Show beta and alpha versions' }));
    expect(row('Testing').textContent).toContain('Beta');
    expect(row('Testing').textContent).toContain('950 downloads');
    expect(row('Early').textContent).toContain('Alpha');
    expect(row('Early').textContent).not.toContain('downloads');
    host.dispose();
});

test('maps the CurseForge numbers, and shows an unknown type like a release', async () => {
    files = {
        data: [
            { id: 1, displayName: 'One', releaseType: 2, downloadCount: 15300, gameVersions: [] },
            { id: 2, displayName: 'Two', releaseType: 9, downloadCount: 0, gameVersions: [] },
        ],
        pagination: { truncated: false },
    };
    const host = renderDialog('curseforge');

    expect(await screen.findByText('Two')).toBeTruthy();
    expect(row('Two').textContent).toContain('0 downloads');
    expect(row('Two').textContent).toContain('Release');
    expect(row('Two').textContent).not.toMatch(/beta|alpha/i);
    expect(screen.queryByText('One')).toBeNull();

    fireEvent.click(screen.getByRole('switch', { name: 'Show beta and alpha versions' }));
    expect(row('One').textContent).toContain('Beta');
    expect(row('One').textContent).toContain('15.3K downloads');
    host.dispose();
});

test('marks an installed version, and says when its file is disabled', async () => {
    files = [
        { id: 'on', name: 'Enabled', version_type: 'release', files: [{ filename: 'mod-1.jar', primary: true }] },
        { id: 'off', name: 'Turned off', version_type: 'release', files: [{ filename: 'mod-2.jar', primary: true }] },
        { id: 'none', name: 'Absent', version_type: 'release', files: [{ filename: 'mod-3.jar', primary: true }] },
    ];
    const file = (filename: string, disabled: boolean): InstalledModFile => ({
        modrinth_project_id: '1',
        curseforge_project_id: null,
        filename,
        disabled,
        matched_by: 'name',
    });
    const host = renderDialog('modrinth', [file('mod-1.jar', false), file('mod-2.jar.disabled', true)]);

    expect(await screen.findByText('Enabled')).toBeTruthy();
    expect(row('Enabled').textContent).toContain('Installed');
    expect(row('Enabled').textContent).not.toContain('disabled');
    expect(row('Turned off').textContent).toContain('Installed (disabled)');
    expect(row('Absent').textContent).not.toContain('Installed');
    host.dispose();
});

test('names the source under the title', async () => {
    files = { data: [], pagination: { truncated: false } };
    const host = renderDialog('curseforge');

    expect(await screen.findByText(/^CurseForge • /)).toBeTruthy();
    host.dispose();
});

test('a retry keeps its own outcome on screen for the full delay', async () => {
    files = [{ id: 'v', name: 'Only', version_type: 'release', files: [{ filename: 'mod.jar', primary: true, url: 'https://cdn.modrinth.com/mod.jar' }] }];
    const post = vi.spyOn(http, 'post').mockRejectedValue(new Error('Node unreachable.'));
    const host = renderDialog('modrinth');
    await screen.findByText('Only');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

    fireEvent.click(screen.getByRole('button', { name: 'Download Only' }));
    await advance(0);
    expect(screen.getByRole('button', { name: 'Failed Only' })).toBeTruthy();

    // Retried 2 s later, failing again: the first attempt's timer (due at 3 s)
    // must not clear the second outcome, shown until 2 + 3 = 5 s.
    await advance(2000);
    fireEvent.click(screen.getByRole('button', { name: 'Failed Only' }));
    await advance(1500);
    expect(post).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: 'Failed Only' })).toBeTruthy();

    await advance(1600);
    expect(screen.getByRole('button', { name: 'Download Only' })).toBeTruthy();
    host.dispose();
});

test('names each action after its version, keeping the visible label', async () => {
    files = [
        { id: 'a', name: 'First', version_type: 'release', files: [{ filename: 'mod-1.jar', primary: true, url: 'https://cdn.modrinth.com/mod-1.jar' }] },
        { id: 'b', name: 'Second', version_type: 'release', files: [{ filename: 'mod-2.jar', primary: true, url: 'https://cdn.modrinth.com/mod-2.jar' }] },
    ];
    const installed: InstalledModFile = { modrinth_project_id: '1', curseforge_project_id: null, filename: 'mod-1.jar', disabled: false, matched_by: 'name' };
    const host = renderDialog('modrinth', [installed]);

    const reinstall = await screen.findByRole('button', { name: 'Reinstall First' });
    expect(reinstall.textContent).toBe('Reinstall');
    expect(screen.getByRole('button', { name: 'Install another version: Second' }).textContent).toBe('Install another version');
    host.dispose();
});

test.each([
    ['modrinth', [{ id: 'v', name: 'Only', version_type: 'release', files: [] }], 'This version has no downloadable file.'],
    ['curseforge', { data: [{ id: 1, displayName: 'Only', releaseType: 1, gameVersions: [], downloadUrl: null }], pagination: { truncated: false } }, 'The author disabled downloads outside CurseForge.'],
] as const)('explains a %s version without a download URL', async (platform, answer, reason) => {
    files = answer;
    const host = renderDialog(platform);

    const button = (await screen.findByRole('button', { name: 'Download Only' })) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('title')).toBe(reason);
    host.dispose();
});

test('outlines the version in use, not a disabled copy', async () => {
    files = [
        { id: 'on', name: 'Enabled', version_type: 'release', files: [{ filename: 'mod-1.jar', primary: true }] },
        { id: 'off', name: 'Turned off', version_type: 'release', files: [{ filename: 'mod-2.jar', primary: true }] },
    ];
    const file = (filename: string, disabled: boolean): InstalledModFile => ({ modrinth_project_id: '1', curseforge_project_id: null, filename, disabled, matched_by: 'name' });
    const host = renderDialog('modrinth', [file('mod-1.jar', false), file('mod-2.jar.disabled', true)]);

    expect(await screen.findByText('Enabled')).toBeTruthy();
    expect(row('Enabled').hasAttribute('data-installed')).toBe(true);
    expect(row('Turned off').hasAttribute('data-installed')).toBe(false);
    host.dispose();
});

test('says the file is downloading while it is fetched', async () => {
    files = [{ id: 'v', name: 'Only', version_type: 'release', files: [{ filename: 'mod.jar', primary: true, url: 'https://cdn.modrinth.com/mod.jar' }] }];
    let finish: (value: unknown) => void = () => undefined;
    vi.spyOn(http, 'post').mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const host = renderDialog('modrinth');
    await screen.findByText('Only');

    fireEvent.click(screen.getByRole('button', { name: 'Download Only' }));
    const busy = await screen.findByRole('button', { name: 'Downloading… Only' });
    // The label itself says it, not a spinner drawn over a hidden label.
    expect(busy.textContent).toContain('Downloading…');
    expect(busy.getAttribute('aria-busy')).toBe('true');
    expect((busy as HTMLButtonElement).disabled).toBe(true);

    await act(async () => finish({ data: { success: true, path: '/mods/mod.jar', game: 'minecraft', target_folder: 'mods' } }));
    expect(await screen.findByRole('button', { name: 'Done Only' })).toBeTruthy();
    host.dispose();
});
