import type { Addon, AddonFile, FilesResult, Option, Platform, ReleaseType, SearchPage } from './types';

const asArray = (value: unknown): any[] => (Array.isArray(value) ? value : []);

/** Modrinth answers `{ hits, total_hits }`, CurseForge `{ data, pagination.totalCount }`. */
export function normalizeSearch(platform: Platform, raw: any): SearchPage {
    if (platform === 'modrinth') {
        return {
            addons: asArray(raw?.hits).map(
                (hit): Addon => ({
                    id: String(hit.project_id),
                    platform,
                    title: hit.title ?? '',
                    description: hit.description ?? '',
                    author: hit.author ?? '',
                    downloads: Number(hit.downloads) || 0,
                    iconUrl: hit.icon_url ?? '',
                    categories: asArray(hit.categories),
                    updatedAt: hit.date_modified ?? '',
                })
            ),
            total: Number(raw?.total_hits) || 0,
        };
    }

    return {
        addons: asArray(raw?.data).map(
            (mod): Addon => ({
                id: String(mod.id),
                platform,
                title: mod.name ?? '',
                description: mod.summary ?? '',
                author: mod.authors?.[0]?.name ?? '',
                downloads: Number(mod.downloadCount) || 0,
                iconUrl: mod.logo?.thumbnailUrl ?? '',
                categories: asArray(mod.categories).map((category) => category.name),
                updatedAt: mod.dateModified ?? '',
            })
        ),
        total: Number(raw?.pagination?.totalCount) || 0,
    };
}

/** CurseForge mixes real game versions, loaders and tags ("Client", "Server") in `gameVersions`. */
const CURSEFORGE_LOADERS = ['forge', 'liteloader', 'fabric', 'quilt', 'neoforge'];
const isGameVersion = (tag: string) => /^\d{1,4}(\.\d{1,4}){0,2}$/.test(tag);

/** CurseForge numbers the types (1 release, 2 beta, 3 alpha), Modrinth names them; anything else is unknown. */
const CURSEFORGE_RELEASE_TYPES: Record<number, ReleaseType> = { 1: 'release', 2: 'beta', 3: 'alpha' };
const curseForgeReleaseType = (type: unknown): ReleaseType | null => (typeof type === 'number' ? (CURSEFORGE_RELEASE_TYPES[type] ?? null) : null);

const modrinthReleaseType = (type: unknown): ReleaseType | null => (type === 'release' || type === 'beta' || type === 'alpha' ? type : null);

/** A count the platform didn't send (or sent as something else) stays null rather than showing "0". */
const countOrNull = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null);

/** Beta and alpha versions, hidden by default in the versions list. An unknown type is not one. */
export const isPreRelease = (file: AddonFile): boolean => file.releaseType === 'beta' || file.releaseType === 'alpha';

/** Modrinth answers a list of versions, CurseForge `{ data, pagination.truncated }`. */
export function normalizeFiles(platform: Platform, raw: any): FilesResult {
    if (platform === 'modrinth') {
        return {
            truncated: false,
            files: asArray(raw).map((version): AddonFile => {
                const files = asArray(version.files);
                const file = files.find((candidate) => candidate.primary) ?? files[0];

                return {
                    id: String(version.id),
                    name: version.name || version.version_number || '',
                    fileName: file?.filename ?? '',
                    releaseType: modrinthReleaseType(version.version_type),
                    datePublished: version.date_published ?? '',
                    downloads: countOrNull(version.downloads),
                    size: Number(file?.size) || 0,
                    downloadUrl: file?.url ?? null,
                    gameVersions: asArray(version.game_versions),
                    loaders: asArray(version.loaders),
                    versionNumber: String(version.version_number ?? ''),
                    rawGameVersions: asArray(version.game_versions),
                };
            }),
        };
    }

    return {
        truncated: Boolean(raw?.pagination?.truncated),
        files: asArray(raw?.data).map((file): AddonFile => {
            const tags: string[] = asArray(file.gameVersions);

            return {
                id: String(file.id),
                name: file.displayName || file.fileName || '',
                fileName: file.fileName ?? '',
                releaseType: curseForgeReleaseType(file.releaseType),
                datePublished: file.fileDate ?? '',
                downloads: countOrNull(file.downloadCount),
                size: Number(file.fileLength) || 0,
                downloadUrl: file.downloadUrl || null,
                gameVersions: tags.filter(isGameVersion),
                loaders: tags.filter((tag) => CURSEFORGE_LOADERS.includes(tag.toLowerCase())).map((tag) => tag.toLowerCase()),
                versionNumber: String(file.id),
                rawGameVersions: tags,
            };
        }),
    };
}

/** Modrinth categories are `{ id, name }`; CurseForge ones also include classes (see normalizeClasses), left out here. */
export function normalizeCategories(platform: Platform, raw: any): Option[] {
    const items = asArray(raw?.data);

    if (platform === 'modrinth') {
        return items.map((item) => ({ id: String(item.id), name: String(item.name ?? item.id) }));
    }

    const seen = new Set<string>();

    return items
        .filter((item) => !item.isClass)
        .map((item): Option => ({
            id: String(item.id),
            name: String(item.name ?? item.id),
            ...(item.parentCategoryId ? { parentId: String(item.parentCategoryId) } : {}),
        }))
        .filter((option) => !seen.has(option.id) && seen.add(option.id))
        .sort((a, b) => a.name.localeCompare(b.name));
}

/** CurseForge classes, offered as "Browse by" only when the game has several. Modrinth has none. */
export function normalizeClasses(platform: Platform, raw: any): Option[] {
    if (platform !== 'curseforge') return [];

    return asArray(raw?.data)
        .filter((item) => item.isClass)
        .map((item): Option => ({ id: String(item.id), name: String(item.name ?? item.id) }))
        .sort((a, b) => a.name.localeCompare(b.name));
}

/** The backend takes this many game versions at most with a modpack. */
export const MAX_MODPACK_GAME_VERSIONS = 100;

/**
 * A version's game versions, cut to what the backend accepts. A longer list
 * (snapshots, tags) keeps its plain release versions first: they are what the
 * recommended Java image is picked from.
 */
export function capGameVersions(versions: string[]): string[] {
    // The backend also refuses an entry over 32 characters.
    const accepted = versions.filter((version) => version.length <= 32);
    if (accepted.length <= MAX_MODPACK_GAME_VERSIONS) return accepted;

    return [...accepted.filter(isGameVersion), ...accepted.filter((version) => !isGameVersion(version))].slice(0, MAX_MODPACK_GAME_VERSIONS);
}

/** Newest first, compared numerically (a plain sort would put 1.9 before 1.21). */
export function compareGameVersions(a: string, b: string): number {
    const pa = a.split('.').map((part) => parseInt(part, 10) || 0);
    const pb = b.split('.').map((part) => parseInt(part, 10) || 0);

    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const diff = (pb[i] ?? 0) - (pa[i] ?? 0);
        if (diff !== 0) return diff;
    }

    return 0;
}

export function formatBytes(bytes: number): string {
    if (bytes <= 0) return '';
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;

    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatCount(count: number): string {
    return new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(count);
}

/** A whole number with thousands separators (12,345). */
export function formatNumber(count: number): string {
    return new Intl.NumberFormat('en').format(count);
}
