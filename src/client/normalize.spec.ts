import { describe, expect, test } from 'vitest';
import { capGameVersions, compareGameVersions, formatBytes, isPreRelease, normalizeCategories, normalizeClasses, normalizeFiles, normalizeSearch } from './normalize';

describe('normalizeSearch', () => {
    test('reads Modrinth hits', () => {
        const page = normalizeSearch('modrinth', {
            total_hits: 2,
            hits: [{ project_id: 'AANobbMI', title: 'Sodium', description: 'Fast', author: 'jelly', downloads: 10, icon_url: 'i.png', categories: ['optimization'] }],
        });

        expect(page.total).toBe(2);
        expect(page.addons[0]).toMatchObject({ id: 'AANobbMI', platform: 'modrinth', title: 'Sodium', author: 'jelly', categories: ['optimization'] });
    });

    test('reads CurseForge mods', () => {
        const page = normalizeSearch('curseforge', {
            pagination: { totalCount: 5850 },
            data: [{ id: 1430352, name: 'BetterMap', summary: 'Map', authors: [{ name: 'a' }], downloadCount: 9, logo: { thumbnailUrl: 't.png' }, categories: [{ name: 'Map' }] }],
        });

        expect(page.total).toBe(5850);
        expect(page.addons[0]).toMatchObject({ id: '1430352', platform: 'curseforge', author: 'a', iconUrl: 't.png', categories: ['Map'] });
    });

    test('tolerates an empty answer', () => {
        expect(normalizeSearch('modrinth', null)).toEqual({ addons: [], total: 0 });
        expect(normalizeSearch('curseforge', {})).toEqual({ addons: [], total: 0 });
    });
});

describe('normalizeFiles', () => {
    test('picks the primary Modrinth file', () => {
        const { files } = normalizeFiles('modrinth', [
            {
                id: 'v1',
                version_number: '1.0',
                version_type: 'beta',
                game_versions: ['1.21.1'],
                loaders: ['fabric'],
                files: [
                    { url: 'https://cdn.modrinth.com/sources.jar', filename: 'sources.jar', primary: false, size: 1 },
                    { url: 'https://cdn.modrinth.com/mod.jar', filename: 'mod.jar', primary: true, size: 2048 },
                ],
            },
        ]);

        expect(files[0]).toMatchObject({ downloadUrl: 'https://cdn.modrinth.com/mod.jar', fileName: 'mod.jar', releaseType: 'beta', loaders: ['fabric'] });
    });

    test('splits CurseForge tags into game versions and loaders, and keeps a missing URL null', () => {
        const { files, truncated } = normalizeFiles('curseforge', {
            pagination: { truncated: true },
            data: [{ id: 7, displayName: 'Mod 1', fileName: 'mod.jar', releaseType: 1, gameVersions: ['Client', 'Fabric', '1.21.8', '1.21'], downloadUrl: null, fileLength: 10 }],
        });

        expect(truncated).toBe(true);
        expect(files[0]).toMatchObject({ id: '7', releaseType: 'release', gameVersions: ['1.21.8', '1.21'], loaders: ['fabric'], downloadUrl: null });
    });
});

describe('normalizeFiles release types and downloads', () => {
    test('reads the Modrinth version_type and downloads', () => {
        const { files } = normalizeFiles('modrinth', [
            { id: 'a', version_type: 'release', downloads: 1234 },
            { id: 'b', version_type: 'beta', downloads: 0 },
            { id: 'c', version_type: 'alpha' },
        ]);

        expect(files.map((file) => [file.releaseType, file.downloads])).toEqual([
            ['release', 1234],
            ['beta', 0],
            ['alpha', null],
        ]);
    });

    test('maps the CurseForge releaseType numbers and downloadCount', () => {
        const { files } = normalizeFiles('curseforge', {
            data: [
                { id: 1, releaseType: 1, downloadCount: 5 },
                { id: 2, releaseType: 2, downloadCount: 1500000 },
                { id: 3, releaseType: 3 },
            ],
        });

        expect(files.map((file) => [file.releaseType, file.downloads])).toEqual([
            ['release', 5],
            ['beta', 1500000],
            ['alpha', null],
        ]);
    });

    test('keeps unknown or malformed values null', () => {
        const modrinth = normalizeFiles('modrinth', [
            { id: 'a', version_type: 'snapshot', downloads: '12' },
            { id: 'b', version_type: '<b>beta</b>', downloads: -1 },
            { id: 'c' },
        ]).files;
        const curseforge = normalizeFiles('curseforge', {
            data: [{ id: 1, releaseType: 4, downloadCount: Number.NaN }, { id: 2, releaseType: '2', downloadCount: null }, { id: 3 }],
        }).files;

        for (const file of [...modrinth, ...curseforge]) {
            expect(file.releaseType).toBeNull();
            expect(file.downloads).toBeNull();
            expect(isPreRelease(file)).toBe(false);
        }
    });
});

describe('normalizeCategories', () => {
    test('drops CurseForge classes and duplicates', () => {
        const options = normalizeCategories('curseforge', {
            data: [{ id: 6, name: 'Mods', isClass: true }, { id: 2, name: 'B' }, { id: 1, name: 'A' }, { id: 1, name: 'A' }],
        });

        expect(options).toEqual([{ id: '1', name: 'A' }, { id: '2', name: 'B' }]);
    });

    test('keeps the class a CurseForge subcategory belongs to', () => {
        const options = normalizeCategories('curseforge', { data: [{ id: 2, name: 'B', parentCategoryId: 85196 }] });

        expect(options).toEqual([{ id: '2', name: 'B', parentId: '85196' }]);
    });
});

describe('normalizeClasses', () => {
    test('lists the CurseForge classes, and none for Modrinth', () => {
        const raw = { data: [{ id: 2, name: 'B' }, { id: 7, name: 'Zed', isClass: true }, { id: 6, name: 'Alpha', isClass: true }] };

        expect(normalizeClasses('curseforge', raw)).toEqual([{ id: '6', name: 'Alpha' }, { id: '7', name: 'Zed' }]);
        expect(normalizeClasses('modrinth', raw)).toEqual([]);
    });
});

test('normalizeSearch keeps the last update date', () => {
    expect(normalizeSearch('modrinth', { hits: [{ project_id: 'a', date_modified: '2026-10-01T00:00:00Z' }] }).addons[0].updatedAt).toBe('2026-10-01T00:00:00Z');
    expect(normalizeSearch('curseforge', { data: [{ id: 1, dateModified: '2026-09-01T00:00:00Z' }] }).addons[0].updatedAt).toBe('2026-09-01T00:00:00Z');
});

test('compareGameVersions sorts newest first, numerically', () => {
    expect(['1.9', '1.21', '1.21.1', '1.8.9'].sort(compareGameVersions)).toEqual(['1.21.1', '1.21', '1.9', '1.8.9']);
});

test('formatBytes', () => {
    expect(formatBytes(0)).toBe('');
    expect(formatBytes(2048)).toBe('2 KB');
    expect(formatBytes(1292934)).toBe('1.2 MB');
});

test('capGameVersions keeps up to 100 versions, the release ones first', () => {
    const short = ['24w14a', '1.20.1'];
    expect(capGameVersions(short)).toEqual(short);
    // The backend refuses an entry over 32 characters.
    expect(capGameVersions(['1.20.1', 'x'.repeat(33)])).toEqual(['1.20.1']);

    const snapshots = Array.from({ length: 105 }, (_, index) => `24w${index}a`);
    const capped = capGameVersions([...snapshots, '1.20.1', 'Forge']);
    expect(capped).toHaveLength(100);
    expect(capped.slice(0, 2)).toEqual(['1.20.1', '24w0a']);
});
