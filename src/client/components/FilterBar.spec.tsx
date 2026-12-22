import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createExtensionTestHost } from '@pterodactyl/sdk/testing';
import FilterBar, { COLLAPSED_KEY, defaultSort, effectiveSort } from './FilterBar';
import { withServerLabel } from './select';
import type { Filters, Option } from '../types';

const FILTERS: Filters = { projectType: 'mod', query: '', category: '', classId: '', loader: '', sort: 'relevance', gameVersion: '' };

async function renderBar(
    filters: Partial<Filters> = {},
    onChange = vi.fn(),
    lists: { classes?: Option[]; categories?: Option[]; loaders?: string[]; gameVersions?: string[] } = {}
) {
    const host = createExtensionTestHost({ extensionId: 'addonbrowser', prefix: 'ab' });
    render(
        <FilterBar
            game={'Minecraft'}
            filters={{ ...FILTERS, ...filters }}
            onChange={onChange}
            modpacks={false}
            platforms={['modrinth']}
            platform={'modrinth'}
            onPlatformChange={() => undefined}
            classes={lists.classes ?? []}
            categories={lists.categories ?? []}
            loaders={lists.loaders ?? ['fabric', 'forge']}
            gameVersions={lists.gameVersions ?? ['1.21.1', '1.20.1']}
            serverVersion={'1.21.1'}
            serverLoader={null}
        />,
        { wrapper: host.Wrapper }
    );

    return { host, onChange, toggle: await screen.findByRole('button', { name: 'Filters' }) };
}

beforeEach(() => window.localStorage.clear());

afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
});

test('starts folded, then unfolds and folds again on the toggle', async () => {
    const { host, toggle } = await renderBar();

    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('aria-controls')).toBe('ab-filters');
    expect(document.getElementById('ab-filters')).toBeTruthy();
    expect(document.getElementById('ab-sort')).toBeNull();
    // The search stays reachable while folded.
    expect(screen.getByRole('searchbox', { name: 'Search' })).toBeTruthy();

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById('ab-sort')).toBeTruthy();
    expect(window.localStorage.getItem(COLLAPSED_KEY)).toBe('0');

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(window.localStorage.getItem(COLLAPSED_KEY)).toBe('1');
    host.dispose();
});

test('remembers an unfolded panel', async () => {
    window.localStorage.setItem(COLLAPSED_KEY, '0');
    const { host, toggle } = await renderBar();

    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.queryByText('All versions')).toBeNull();
    host.dispose();
});

test('sums up "all" when no version or loader is chosen', async () => {
    const { host } = await renderBar();

    expect(screen.getByText('All versions')).toBeTruthy();
    expect(screen.getByText('All loaders')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show all versions' })).toBeNull();
    host.dispose();
});

test('recalls the chosen version and loader, each removable in one click', async () => {
    const { host, onChange } = await renderBar({ gameVersion: '1.21.1', loader: 'fabric' });

    expect(screen.getByText(/Game version: 1\.21\.1 \(server\)/)).toBeTruthy();
    expect(screen.getByText(/Loader: fabric/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Show all versions' }));
    expect(onChange).toHaveBeenLastCalledWith({ gameVersion: '' });
    fireEvent.click(screen.getByRole('button', { name: 'Show all loaders' }));
    expect(onChange).toHaveBeenLastCalledWith({ loader: '' });
    // The clicked button goes away with its filter: focus is not lost to the page.
    expect(document.activeElement?.id).toBe('ab-filters-toggle');
    host.dispose();
});

test('recalls a chosen class and category too', async () => {
    const classes = [
        { id: '6', name: 'Mods' },
        { id: '12', name: 'Resource Packs' },
    ];
    const categories = [{ id: 'tech', name: 'Technology' }];
    const { host, onChange } = await renderBar({ classId: '6', category: 'tech' }, vi.fn(), { classes, categories });

    expect(screen.getByText(/Browse by: Mods/)).toBeTruthy();
    expect(screen.getByText(/Category: Technology/)).toBeTruthy();
    const clearClass = screen.getByRole('button', { name: 'Clear the Browse by filter' });
    const clearCategory = screen.getByRole('button', { name: 'Clear the category filter' });
    expect(clearClass.textContent).toBe('Clear');
    fireEvent.click(clearCategory);
    expect(onChange).toHaveBeenLastCalledWith({ category: '' });
    fireEvent.click(clearClass);
    expect(onChange).toHaveBeenLastCalledWith({ classId: '', category: '' });
    host.dispose();
});

test('a game without version or loader list leaves no empty summary', async () => {
    const { host } = await renderBar({}, vi.fn(), { loaders: [], gameVersions: [] });

    expect(document.querySelector('[data-summary]')).toBeNull();
    host.dispose();
});

test('sums up the chosen filters only while folded', async () => {
    const { host, toggle } = await renderBar({ gameVersion: '1.20.1' });

    expect(document.querySelector('[data-summary]')?.textContent).toContain('Game version: 1.20.1');
    fireEvent.click(toggle);
    expect(document.querySelector('[data-summary]')).toBeNull();
    host.dispose();
});

test('still folds and unfolds when the storage throws', async () => {
    const fail = () => {
        throw new Error('SecurityError');
    };
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(fail);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(fail);
    const { host, toggle } = await renderBar();

    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    host.dispose();
});

test('CurseForge starts on popularity, Modrinth on relevance', () => {
    expect(defaultSort('curseforge')).toBe('popularity');
    expect(defaultSort('modrinth')).toBe('relevance');
});

test('a sort the platform does not offer falls back to its default', () => {
    expect(effectiveSort('curseforge', 'relevance')).toBe('popularity');
    expect(effectiveSort('curseforge', 'downloads')).toBe('downloads');
    expect(effectiveSort('modrinth', 'relevance')).toBe('relevance');
});

test('marks the value the server runs', () => {
    expect(withServerLabel(['fabric', 'forge'], 'forge')).toEqual([{ id: 'fabric', name: 'fabric' }, { id: 'forge', name: 'forge (server)' }]);
    expect(withServerLabel(['fabric'], null)).toEqual([{ id: 'fabric', name: 'fabric' }]);
});

async function renderSources(platforms: ('modrinth' | 'curseforge')[], platform: 'modrinth' | 'curseforge', projectType: 'mod' | 'modpack' = 'mod') {
    const onPlatformChange = vi.fn();
    const host = createExtensionTestHost({ extensionId: 'addonbrowser', prefix: 'ab' });
    render(
        <FilterBar
            game={'Minecraft'}
            filters={{ ...FILTERS, projectType }}
            onChange={vi.fn()}
            modpacks={true}
            platforms={platforms}
            platform={platform}
            onPlatformChange={onPlatformChange}
            classes={[]}
            categories={[]}
            loaders={[]}
            gameVersions={[]}
            serverVersion={null}
            serverLoader={null}
        />,
        { wrapper: host.Wrapper }
    );
    await screen.findByRole('button', { name: 'Filters' });

    return { host, onPlatformChange };
}

test('offers the sources as buttons, only when the game has several', async () => {
    const one = await renderSources(['curseforge'], 'curseforge');
    expect(screen.queryByRole('group', { name: 'Source' })).toBeNull();
    // The header still says where the results come from.
    expect(screen.getByRole('link', { name: 'CurseForge (opens in a new tab)' }).getAttribute('href')).toBe('https://www.curseforge.com');
    expect(screen.getByText('Minecraft')).toBeTruthy();
    one.host.dispose();
    cleanup();

    const two = await renderSources(['modrinth', 'curseforge'], 'modrinth');
    const modrinth = screen.getByRole('button', { name: 'Modrinth' });
    const curseforge = screen.getByRole('button', { name: 'CurseForge' });
    expect(modrinth.getAttribute('aria-pressed')).toBe('true');
    expect(curseforge.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(modrinth);
    expect(two.onPlatformChange).not.toHaveBeenCalled();
    fireEvent.click(curseforge);
    expect(two.onPlatformChange).toHaveBeenCalledWith('curseforge');
    two.host.dispose();
});

test('names the source and the mode in the search box', async () => {
    const first = await renderSources(['modrinth', 'curseforge'], 'modrinth');
    expect(screen.getByRole('searchbox', { name: 'Search' }).getAttribute('placeholder')).toBe('Search Modrinth mods…');
    first.host.dispose();
    cleanup();

    const second = await renderSources(['modrinth', 'curseforge'], 'curseforge', 'modpack');
    expect(screen.getByRole('searchbox', { name: 'Search' }).getAttribute('placeholder')).toBe('Search CurseForge modpacks…');
    second.host.dispose();
});
