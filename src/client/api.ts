import { http, httpErrorToHuman } from '@pterodactyl/sdk';
import type {
    AdminOverview,
    CategoriesResult,
    CurrentState,
    DownloadResult,
    FilesResult,
    Filters,
    InstalledResponse,
    ModpackAvailability,
    ModpackInstallRequest,
    ModpackInstallResult,
    Platform,
    PlatformsResult,
    ProjectType,
    ResolvedGame,
    SearchPage,
    ServerEnvironment,
} from './types';
import { normalizeCategories, normalizeClasses, normalizeFiles, normalizeSearch } from './normalize';

export const PAGE_SIZE = 12;

const browseUrl = (path: string) => `/api/client/extensions/addonbrowser/${path}`;
const adminUrl = (path: string) => `/api/admin/extensions/addonbrowser/${path}`;
const serverUrl = (server: string, path: string) => `/api/client/servers/${server}/extensions/addonbrowser/${path}`;

/** Query-string values: empty ones are left out. */
const clean = (params: Record<string, string | number | undefined>) =>
    Object.fromEntries(Object.entries(params).filter(([, value]) => value !== undefined && value !== ''));

export const queryKeys = {
    all: (server: string) => ['addonbrowser', server] as const,
};

export async function resolveGame(server: string): Promise<ResolvedGame> {
    const { data } = await http.get<ResolvedGame>(serverUrl(server, 'resolve-game'));

    return data;
}

export async function getServerEnvironment(server: string): Promise<ServerEnvironment> {
    const { data } = await http.get<ServerEnvironment>(serverUrl(server, 'server-environment'));

    return data;
}

export async function getInstalled(server: string): Promise<InstalledResponse> {
    const { data } = await http.get<InstalledResponse>(serverUrl(server, 'installed'));

    return data;
}

export async function getPlatforms(game: string): Promise<PlatformsResult> {
    const { data } = await http.get<PlatformsResult>(browseUrl('platforms'), { params: { game } });

    return data;
}

export async function getGameVersions(game: string): Promise<string[]> {
    const { data } = await http.get<{ data: string[] }>(browseUrl('game-versions'), { params: { game } });

    return data.data;
}

export async function getLoaders(game: string, platform: Platform): Promise<string[]> {
    const { data } = await http.get<string[]>(browseUrl('loaders'), { params: { game, platform } });

    return data;
}

export async function getCategories(game: string, platform: Platform, projectType: ProjectType): Promise<CategoriesResult> {
    const { data } = await http.get(browseUrl('categories'), { params: { game, platform, project_type: projectType } });

    return { categories: normalizeCategories(platform, data), classes: normalizeClasses(platform, data) };
}

export async function searchAddons(game: string, platform: Platform, filters: Filters, page: number): Promise<SearchPage> {
    const { data } = await http.get(browseUrl('search'), {
        params: clean({
            game,
            platform,
            project_type: filters.projectType,
            query: filters.query.trim(),
            classId: filters.classId,
            categoryId: filters.category,
            loader: filters.loader,
            sort: filters.sort,
            gameVersion: filters.gameVersion,
            offset: page * PAGE_SIZE,
            limit: PAGE_SIZE,
        }),
    });

    return normalizeSearch(platform, data);
}

export async function getFiles(platform: Platform, modId: string, gameVersion: string): Promise<FilesResult> {
    const { data } = await http.get(browseUrl('files'), { params: clean({ modId, platform, gameVersion }) });

    return normalizeFiles(platform, data);
}

/** The backend derives the file name from the URL; none is sent. */
export async function downloadAddon(server: string, downloadUrl: string): Promise<DownloadResult> {
    const { data } = await http.post<DownloadResult>(serverUrl(server, 'download'), { downloadUrl });

    return data;
}

export async function getModpackAvailability(server: string, platform: Platform, gameVersions: string[] = []): Promise<ModpackAvailability> {
    const { data } = await http.get<ModpackAvailability>(serverUrl(server, 'modpack-install-available'), { params: { platform, gameVersions } });

    return data;
}

/** Wipes and reinstalls the server: throttled to a few per hour, never sent again automatically. */
export async function installModpack(server: string, body: ModpackInstallRequest): Promise<ModpackInstallResult> {
    const { data } = await http.post<ModpackInstallResult>(serverUrl(server, 'install-modpack'), body);

    return data;
}

/** The panel's error formats, plus Laravel's `{ message }` (an abort() outside the panel's handler). */
export function errorMessage(error: unknown): string {
    const data = (error as { response?: { data?: unknown } } | null)?.response?.data;
    if (data && typeof data === 'object' && !('errors' in data) && !('error' in data) && 'message' in data && typeof data.message === 'string' && data.message) {
        return data.message;
    }

    return httpErrorToHuman(error);
}

export const adminQueryKey = (type: string) => ['addonbrowser', 'admin', 'overview', type] as const;

/** A game of gameConfig.json on the admin screen: static configuration only, never a setting value. */
export interface AdminGame {
    game: string;
    platforms: string[];
    egg_tags: string[];
    target_folder: string;
    allowed_extensions: string[];
    detection: boolean;
    detection_extensions: string[];
}

/** GET /overview with its games section (its own `error`, like the others). */
export type AdminOverviewResponse = AdminOverview & { games: { items: AdminGame[]; error: string | null } };

export async function getAdminOverview(type: string): Promise<AdminOverviewResponse> {
    const { data } = await http.get<AdminOverviewResponse>(adminUrl('overview'), { params: clean({ type }) });

    return data;
}

/** Read-only, but it calls the nodes: bounded and serialized by the backend. */
export async function computeCurrentState(): Promise<CurrentState> {
    const { data } = await http.post<CurrentState>(adminUrl('current-state'));

    return data;
}
