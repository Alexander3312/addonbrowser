import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import {
    Alert,
    Button,
    Card,
    ProgressBar,
    ServerContentBlock,
    Spinner,
    invalidateServerData,
    useCurrentServerRequired,
    useCurrentUser,
    useServerPermission,
    useServerWebsocketEvent,
} from '@pterodactyl/sdk';
import {
    PAGE_SIZE,
    errorMessage,
    getCategories,
    getInstalled,
    getGameVersions,
    getLoaders,
    getModpackAvailability,
    getPlatforms,
    getServerEnvironment,
    queryKeys,
    resolveGame,
    searchAddons,
} from '../api';
import AddonCard from '../components/AddonCard';
import FilterBar, { defaultSort, effectiveSort } from '../components/FilterBar';
import ModpackProgress from '../components/ModpackProgress';
import VersionsDialog from '../components/VersionsDialog';
import { gameLabel } from '../gameConfig';
import { formatNumber } from '../normalize';
import type { Addon, Filters, InstalledModFile, Platform, ProjectType } from '../types';
import { canInstallModpacks } from '../visibility';

/** While a verification runs, /installed is read again this often... */
const PENDING_POLL_MS = 10_000;
/** ...for this long at most (a batch lives 10 minutes at most). */
const PENDING_POLL_MAX_MS = 5 * 60_000;

const EMPTY_FILTERS: Filters = { projectType: 'mod', query: '', category: '', classId: '', loader: '', sort: 'relevance', gameVersion: '' };

/** Waits for the typing to pause before the search runs. */
function useDebounced<T>(value: T, delay: number): T {
    const [debounced, setDebounced] = useState(value);

    useEffect(() => {
        const timer = setTimeout(() => setDebounced(value), delay);

        return () => clearTimeout(timer);
    }, [value, delay]);

    return debounced;
}

export default function AddonsScreen() {
    const server = useCurrentServerRequired();
    const identifier = server.attributes.identifier;
    const canCreate = useServerPermission('file.create');

    const resolved = useQuery({
        queryKey: [...queryKeys.all(identifier), 'game'],
        queryFn: () => resolveGame(identifier),
        enabled: canCreate,
    });

    let body;
    if (!canCreate) {
        body = <Notice><Alert type={'warning'}>You need the permission to create files on this server to use the Addon Browser.</Alert></Notice>;
    } else if (resolved.isLoading) {
        body = <Notice><Spinner centered /></Notice>;
    } else if (resolved.isError) {
        body = <Notice><Alert type={'danger'}>{errorMessage(resolved.error)}</Alert></Notice>;
    } else if (!resolved.data?.supported || !resolved.data.game) {
        body = <Notice><Alert type={'warning'}>This server's game isn't recognized or isn't supported by the Addon Browser.</Alert></Notice>;
    } else {
        body = <Browser game={resolved.data.game} />;
    }

    return <ServerContentBlock title={'Addons'}>{body}</ServerContentBlock>;
}

/** What the tab shows instead of the browser (loading, a refusal, an error), under the same heading. */
function Notice({ children }: { children: ReactNode }) {
    return <Card title={'Addon Browser'}>{children}</Card>;
}

function Browser({ game }: { game: string }) {
    const server = useCurrentServerRequired();
    const user = useCurrentUser();
    const queryClient = useQueryClient();
    const identifier = server.attributes.identifier;
    const key = queryKeys.all(identifier);

    const [chosenPlatform, setChosenPlatform] = useState<Platform | null>(null);
    const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
    const [page, setPage] = useState(0);
    // The mode of the clicked card, not the live one: a refetch that turns modpacks
    // off must not turn an open modpack into a download into the mods folder.
    const [selected, setSelected] = useState<{ addon: Addon; projectType: ProjectType } | null>(null);
    // Files just downloaded: shown as installed until /installed knows them (the mod reference records them in the background).
    const [recent, setRecent] = useState<InstalledModFile[]>([]);
    const [startedProgress, setStartedProgress] = useState<string | null>(null);
    const [dismissedProgress, setDismissedProgress] = useState<string | null>(null);

    const platforms = useQuery({ queryKey: [...key, 'platforms', game], queryFn: () => getPlatforms(game) });
    const available = platforms.data?.platforms ?? [];
    const platform = chosenPlatform && available.includes(chosenPlatform) ? chosenPlatform : platforms.data?.default ?? null;

    const modpackAvailability = useQuery({
        queryKey: [...key, 'modpack-availability', platform, []],
        queryFn: () => getModpackAvailability(identifier, platform as Platform),
        enabled: platform !== null && canInstallModpacks(user, server),
    });
    const modpacksAvailable = modpackAvailability.data?.available === true;
    // Until the availability of a newly chosen source is known, the mode stays
    // as chosen; refused or unknown (request failed), back to mods.
    const modpacksRefused = modpackAvailability.data?.available === false || modpackAvailability.isError;
    const projectType = modpacksRefused ? 'mod' : filters.projectType;
    const modpackMode = projectType === 'modpack';

    useEffect(() => {
        if (modpacksRefused && filters.projectType === 'modpack') {
            setFilters((current) => ({ ...current, projectType: 'mod', category: '', classId: '', gameVersion: '', loader: '' }));
            setPage(0);
        }
    }, [modpacksRefused, filters.projectType]);

    const progressId = [startedProgress, modpackAvailability.data?.current?.progress_id].find(Boolean) ?? null;
    const shownProgress = progressId !== dismissedProgress ? progressId : null;

    // The panel shows its installer screen during the reinstall: once it's over, nothing read before is current
    // (the files downloaded before may be gone with the wipe).
    useServerWebsocketEvent('install completed', async () => {
        setRecent([]);
        await Promise.all([
            invalidateServerData(server.attributes.uuid, ['server', 'files', 'startup', 'backups']),
            queryClient.invalidateQueries({ queryKey: ['extension-progress', 'addonbrowser'] }),
            queryClient.invalidateQueries({ queryKey: key }),
        ]);
    });

    const gameVersions = useQuery({ queryKey: [...key, 'versions', game], queryFn: () => getGameVersions(game) });
    const loaders = useQuery({
        queryKey: [...key, 'loaders', game, platform],
        queryFn: () => getLoaders(game, platform as Platform),
        enabled: platform !== null,
    });
    const categories = useQuery({
        queryKey: [...key, 'categories', game, platform, projectType],
        queryFn: () => getCategories(game, platform as Platform, projectType),
        enabled: platform !== null,
    });
    const environment = useQuery({ queryKey: [...key, 'environment'], queryFn: () => getServerEnvironment(identifier) });

    // Pre-selects the version and loader the server runs, for each source, in
    // mods mode only (a modpack brings its own), and never over a choice the
    // user already made. Each list is used as soon as it's known.
    const prefillKey = `${platform}:${projectType}`;
    const prefilled = useRef({ key: '', version: false, loader: false });
    const touched = useRef({ version: false, loader: false });
    useEffect(() => {
        if (prefilled.current.key !== prefillKey) {
            prefilled.current = { key: prefillKey, version: false, loader: false };
            touched.current = { version: false, loader: false };
        }
        if (!environment.data) return;

        const { version, loader } = environment.data;
        const changes: Partial<Filters> = {};
        if (!prefilled.current.version && gameVersions.data) {
            prefilled.current.version = true;
            if (!touched.current.version && !modpackMode && version && gameVersions.data.includes(version)) changes.gameVersion = version;
        }
        if (!prefilled.current.loader && loaders.data) {
            prefilled.current.loader = true;
            if (!touched.current.loader && !modpackMode && loader && loaders.data.includes(loader)) changes.loader = loader;
        }
        if (Object.keys(changes).length > 0) setFilters((current) => ({ ...current, ...changes }));
    }, [prefillKey, modpackMode, environment.data, gameVersions.data, loaders.data]);

    const debouncedQuery = useDebounced(filters.query, 350);
    // No loader for modpacks (a pack brings its own), whatever the filters hold.
    const searchFilters = {
        ...filters,
        projectType,
        query: debouncedQuery,
        loader: modpackMode ? '' : filters.loader,
        sort: effectiveSort(platform ?? 'modrinth', filters.sort),
    };

    const results = useQuery({
        queryKey: [...key, 'search', game, platform, searchFilters, page],
        queryFn: () => searchAddons(game, platform as Platform, searchFilters, page),
        enabled: platform !== null,
        placeholderData: keepPreviousData,
    });

    // Mods of the mods folder that the mod reference recognizes (needs file.read).
    const canRead = useServerPermission('file.read');
    // Set once a verification has been followed for PENDING_POLL_MAX_MS:
    // its counters would no longer move on screen.
    const [pollExpired, setPollExpired] = useState(false);
    const installed = useQuery({
        queryKey: [...key, 'installed'],
        queryFn: () => getInstalled(identifier),
        enabled: canRead,
        // While a verification runs (mods mode only: the mods folder says
        // nothing about a modpack), ask again until PENDING_POLL_MAX_MS: its
        // counters are what the progress below shows.
        refetchInterval: (query) => (query.state.data?.pending_verification && !pollExpired && !modpackMode ? PENDING_POLL_MS : false),
    });

    const installedIndex = useMemo(() => {
        const index: Record<Platform, Map<string, InstalledModFile[]>> = { modrinth: new Map(), curseforge: new Map() };
        const add = (platformKey: Platform, id: string | number | null, file: InstalledModFile) => {
            if (id === null) return;
            index[platformKey].set(String(id), [...(index[platformKey].get(String(id)) ?? []), file]);
        };
        const known = installed.data?.enabled ? installed.data.installed ?? [] : [];
        const names = new Set(known.map((file) => file.filename));
        const pendingFiles = installed.data?.enabled === false ? [] : recent.filter((file) => !names.has(file.filename));
        for (const file of [...known, ...pendingFiles]) {
            add('modrinth', file.modrinth_project_id, file);
            add('curseforge', file.curseforge_project_id, file);
        }

        return index;
    }, [installed.data, recent]);
    // The mods folder says nothing about a modpack.
    const installedFor = (addon: Addon, type: ProjectType = projectType): InstalledModFile[] =>
        type === 'modpack' ? [] : installedIndex[addon.platform].get(addon.id) ?? [];
    const pending = installed.data?.pending_verification ?? 0;
    const batchTotal = Math.max(installed.data?.verification_total ?? 0, pending);
    const hasPending = pending > 0;
    useEffect(() => {
        if (!hasPending) {
            setPollExpired(false);

            return;
        }
        const timer = setTimeout(() => setPollExpired(true), PENDING_POLL_MAX_MS);

        return () => clearTimeout(timer);
    }, [hasPending]);
    const verifying = hasPending && !pollExpired && !modpackMode;

    // Subcategories of the chosen class ("Browse by"), or all of them.
    const categoryOptions = (categories.data?.categories ?? []).filter(
        (category) => !filters.classId || category.parentId === filters.classId
    );

    const change = (changes: Partial<Filters>) => {
        if ('gameVersion' in changes) touched.current.version = true;
        if ('loader' in changes) touched.current.loader = true;
        // Another mode: the server's version and loader are pre-selected again.
        const reset = changes.projectType && changes.projectType !== filters.projectType ? { gameVersion: '', loader: '' } : {};
        setFilters((current) => ({ ...current, ...reset, ...changes }));
        setPage(0);
    };

    if (platforms.isLoading) return <Notice><Spinner centered /></Notice>;
    if (platforms.isError) return <Notice><Alert type={'danger'}>{errorMessage(platforms.error)}</Alert></Notice>;
    if (platform === null) {
        return (
            <Notice>
                <Alert type={'warning'}>
                    {user.rootAdmin
                        ? 'No source is available for this game: a CurseForge API key must be set in Admin → Extensions.'
                        : 'No source is available for this game yet: ask an administrator.'}
                </Alert>
            </Notice>
        );
    }

    const total = results.data?.total ?? 0;
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    // Not while the previous page is still on screen: its range would be wrong.
    const shown = results.isError || results.isPlaceholderData ? 0 : results.data?.addons.length ?? 0;
    const firstShown = page * PAGE_SIZE + 1;

    return (
        <div className={'ab:grid ab:gap-4'}>
            {shownProgress && <ModpackProgress id={shownProgress} onDismiss={() => setDismissedProgress(shownProgress)} />}

            <FilterBar
                game={gameLabel(game)}
                filters={{ ...filters, projectType }}
                onChange={change}
                modpacks={modpacksAvailable || modpackMode}
                platforms={available}
                platform={platform}
                onPlatformChange={(value) => {
                    // Loaders and categories differ by source: the server's are pre-selected again.
                    setChosenPlatform(value);
                    setFilters((current) => ({ ...current, category: '', classId: '', loader: '', gameVersion: modpackMode ? '' : current.gameVersion, sort: defaultSort(value) }));
                    setPage(0);
                }}
                classes={categories.data?.classes ?? []}
                categories={categoryOptions}
                loaders={loaders.data ?? []}
                gameVersions={gameVersions.data ?? []}
                serverVersion={environment.data?.version ?? null}
                serverLoader={environment.data?.loader ?? null}
            />

            {!modpackMode && installed.data?.enabled && installed.data.compatible === false && (
                <Alert type={'warning'}>This server has no mods folder: it doesn't look compatible with mods.</Alert>
            )}

            {verifying && (
                <div className={'ab:grid ab:gap-1'}>
                    <p className={'ab:text-xs ab:text-muted-foreground'}>
                        Checking the files of your mods folder — {batchTotal - pending} of {batchTotal} done.
                    </p>
                    <ProgressBar value={Math.round(((batchTotal - pending) * 100) / batchTotal)} label={'Mods folder check'} />
                </div>
            )}

            {shown > 0 && (
                <p className={'ab:text-sm ab:text-muted-foreground'}>
                    Showing {firstShown}–{firstShown + shown - 1} of {formatNumber(total)} {total === 1 ? 'result' : 'results'}
                </p>
            )}

            {results.isError ? (
                <Alert type={'danger'}>{errorMessage(results.error)}</Alert>
            ) : results.isLoading ? (
                <Spinner centered />
            ) : results.data && results.data.addons.length === 0 ? (
                <Alert type={'info'}>{modpackMode ? 'No modpack found.' : 'No mod found.'}</Alert>
            ) : (
                <ul className={`ab:grid ab:grid-cols-[repeat(auto-fill,minmax(21rem,1fr))] ab:gap-3 ${results.isPlaceholderData ? 'ab:opacity-60' : ''}`}>
                    {results.data?.addons.map((addon) => (
                        <AddonCard
                            key={`${addon.platform}:${addon.id}`}
                            addon={addon}
                            onSelect={(chosen) => setSelected({ addon: chosen, projectType })}
                            installed={installedFor(addon)}
                        />
                    ))}
                </ul>
            )}

            {/* Also past the first page when it holds nothing (an error, an empty page): the way back stays. */}
            {(page > 0 || total > PAGE_SIZE) && (
                <div className={'ab:flex ab:items-center ab:justify-between'}>
                    <Button size={'small'} isSecondary disabled={page === 0} onClick={() => setPage(page - 1)}>
                        Previous
                    </Button>
                    <span className={'ab:text-sm ab:text-muted-foreground'}>
                        Page {page + 1}
                        {total > 0 && ` of ${pages}`}
                    </span>
                    <Button size={'small'} isSecondary disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>
                        Next
                    </Button>
                </div>
            )}

            {selected && (
                <VersionsDialog
                    key={`${selected.addon.platform}:${selected.addon.id}:${selected.projectType}`}
                    addon={selected.addon}
                    projectType={selected.projectType}
                    initialGameVersion={filters.gameVersion}
                    initialLoader={selected.projectType === 'modpack' ? '' : filters.loader}
                    gameVersions={gameVersions.data ?? []}
                    serverVersion={environment.data?.version ?? null}
                    serverLoader={environment.data?.loader ?? null}
                    installed={installedFor(selected.addon, selected.projectType)}
                    onDownloaded={(file) => canRead && setRecent((current) => [...current.filter((known) => known.filename !== file.filename), file])}
                    onModpackInstalled={(id) => {
                        setSelected(null);
                        setStartedProgress(id);
                        // Without a new id, the one shown would be the previous install's, dismissed before.
                        if (id !== null) setDismissedProgress(null);
                    }}
                    onClose={() => setSelected(null)}
                />
            )}
        </div>
    );
}
