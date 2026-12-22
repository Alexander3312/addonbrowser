import { useEffect, useMemo, useRef, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import {
    Alert,
    Badge,
    Button,
    Dialog,
    Label,
    Select,
    Spinner,
    Switch,
    invalidateServerData,
    toast,
    useCurrentServerRequired,
    useExtensionAction,
    useServerPermission,
} from '@pterodactyl/sdk';
import { downloadAddon, errorMessage, getFiles, queryKeys } from '../api';
import { compareGameVersions, formatBytes, formatCount, isPreRelease } from '../normalize';
import type { Addon, AddonFile, InstalledModFile, ProjectType } from '../types';
import { PLATFORM_LABELS } from './FilterBar';
import ModpackConfirmDialog from './ModpackConfirmDialog';
import { fromSelect, toSelectOptions, toSelectValue, withServerLabel } from './select';

type DownloadState = 'downloading' | 'success' | 'error';

interface Props {
    addon: Addon;
    /** A modpack's versions offer to reinstall the server with it, not a download. */
    projectType: ProjectType;
    /** Filters of the search, kept as the starting point. */
    initialGameVersion: string;
    initialLoader: string;
    /** The game's full version list; empty for a game without one. */
    gameVersions: string[];
    /** Version and loader the server runs, marked "(server)" in the lists. */
    serverVersion: string | null;
    serverLoader: string | null;
    /** Files of the mods folder that belong to this mod. */
    installed: InstalledModFile[];
    /** A file was just saved: lets the list show it as installed before the server detection knows it. */
    onDownloaded: (file: InstalledModFile) => void;
    /** The reinstall was requested; its progress id, if the backend could follow it. */
    onModpackInstalled: (progressId: string | null) => void;
    onClose: () => void;
}

export default function VersionsDialog({
    addon,
    projectType,
    initialGameVersion,
    initialLoader,
    gameVersions,
    serverVersion,
    serverLoader,
    installed,
    onDownloaded,
    onModpackInstalled,
    onClose,
}: Props) {
    const server = useCurrentServerRequired();
    const queryClient = useQueryClient();
    const identifier = server.attributes.identifier;
    const uuid = server.attributes.uuid;

    const [gameVersion, setGameVersion] = useState(initialGameVersion);
    const [loader, setLoader] = useState(initialLoader);
    const [showPreReleases, setShowPreReleases] = useState(false);
    const [states, setStates] = useState<Record<string, DownloadState>>({});
    const [confirming, setConfirming] = useState<AddonFile | null>(null);
    const modpack = projectType === 'modpack';

    // The game version is filtered by the platform's API; the rest on this side.
    const files = useQuery({
        queryKey: [...queryKeys.all(identifier), 'files', addon.platform, addon.id, gameVersion],
        queryFn: () => getFiles(addon.platform, addon.id, gameVersion),
        placeholderData: keepPreviousData,
    });

    const all = useMemo(() => files.data?.files ?? [], [files.data]);

    const versionOptions = useMemo(
        () => (gameVersions.length > 0 ? gameVersions : [...new Set(all.flatMap((file) => file.gameVersions))].sort(compareGameVersions)),
        [gameVersions, all]
    );

    // Only the loaders that exist given the other filters: no combination that matches nothing.
    const loaderOptions = useMemo(
        () => [...new Set(all.filter((file) => showPreReleases || !isPreRelease(file)).flatMap((file) => file.loaders))].sort(),
        [all, showPreReleases]
    );

    // A loader the mod doesn't have stays in the menu, marked: the filter stays applied and the empty list explains it.
    const loaderUnavailable = Boolean(loader) && !files.isLoading && !loaderOptions.includes(loader);
    const loaderMenu = withServerLabel(loaderUnavailable ? [...loaderOptions, loader] : loaderOptions, serverLoader).map((option) =>
        loaderUnavailable && option.id === loader ? { ...option, name: `${loader} (no version)` } : option
    );

    const visible = all.filter(
        (file) => (!loader || file.loaders.includes(loader)) && (showPreReleases || !isPreRelease(file))
    );
    const hiddenPreReleases = showPreReleases
        ? 0
        : all.filter((file) => isPreRelease(file) && (!loader || file.loaders.includes(loader))).length;

    // A disabled mod keeps its name followed by `.disabled`. When both copies
    // are present, the enabled one wins: the version is in use.
    const installedByName = new Map<string, InstalledModFile>();
    for (const entry of installed) {
        const name = entry.filename.replace(/\.disabled$/i, '');
        const known = installedByName.get(name);
        if (!known || (known.disabled && !entry.disabled)) installedByName.set(name, entry);
    }
    const installedFile = (file: AddonFile) => installedByName.get(file.fileName);
    const isInstalled = (file: AddonFile) => installedByName.has(file.fileName);
    // Only an enabled copy is overwritten by a download (a disabled one keeps
    // its `.disabled` name), and overwriting needs file.update on the backend.
    const replaces = (file: AddonFile) => installedFile(file)?.disabled === false;
    const canReplace = useServerPermission('file.update');

    // Each outcome is cleared after a while; a new attempt on the same version
    // cancels the previous attempt's timer, so it never clears the new state.
    const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
    useEffect(() => {
        const pending = timers.current;

        return () => pending.forEach(clearTimeout);
    }, []);
    const setState = (id: string, state: DownloadState) => {
        clearTimeout(timers.current.get(id));
        timers.current.delete(id);
        setStates((previous) => ({ ...previous, [id]: state }));
    };
    const clearLater = (id: string) => {
        timers.current.set(
            id,
            setTimeout(() => {
                timers.current.delete(id);
                setStates((previous) => {
                    const next = { ...previous };
                    delete next[id];

                    return next;
                });
            }, 3000)
        );
    };

    const download = useExtensionAction('download', async (file: AddonFile) => {
        if (!file.downloadUrl || states[file.id] === 'downloading' || (replaces(file) && !canReplace)) return;

        setState(file.id, 'downloading');
        try {
            const result = await downloadAddon(identifier, file.downloadUrl);
            setState(file.id, 'success');
            clearLater(file.id);
            toast.success(`Saved to ${result.path}`);
            onDownloaded({
                modrinth_project_id: addon.platform === 'modrinth' ? addon.id : null,
                curseforge_project_id: addon.platform === 'curseforge' ? Number(addon.id) : null,
                filename: result.path.split('/').pop() ?? file.fileName,
                disabled: false,
                matched_by: 'name',
            });
            await invalidateServerData(uuid, ['files']);
            await queryClient.invalidateQueries({ queryKey: [...queryKeys.all(identifier), 'installed'] });
        } catch (error) {
            setState(file.id, 'error');
            clearLater(file.id);
            toast.error(errorMessage(error));
        }
    });

    const actionLabel = (file: AddonFile): string => {
        switch (states[file.id]) {
            case 'downloading':
                return 'Downloading…';
            case 'success':
                return 'Done';
            case 'error':
                return 'Failed';
            default:
                return replaces(file) ? 'Reinstall' : installed.length > 0 ? 'Install another version' : 'Download';
        }
    };
    // An enabled copy of this version is in the mods folder.
    const inUse = (file: AddonFile): boolean => !modpack && installedFile(file)?.disabled === false;
    // Every row has the same buttons: the version's name tells them apart for a screen reader.
    const accessibleLabel = (label: string, file: AddonFile): string => (label.includes(' ') ? `${label}: ${file.name}` : `${label} ${file.name}`);

    if (confirming) {
        return <ModpackConfirmDialog addon={addon} file={confirming} onCancel={() => setConfirming(null)} onInstalled={onModpackInstalled} />;
    }

    return (
        <Dialog
            open
            onClose={onClose}
            title={addon.title}
            description={`${PLATFORM_LABELS[addon.platform]} • ${modpack ? 'Choose the version to reinstall the server with.' : 'Choose a version to download into the mods folder.'}`}
        >
            <div className={'ab:grid ab:gap-3'}>
                <div className={'ab:grid ab:gap-3 ab:sm:grid-cols-2'}>
                    {versionOptions.length > 0 && (
                        <div className={'ab:grid ab:gap-1'}>
                            <Label htmlFor={'ab-dialog-version'}>Game version</Label>
                            <Select
                                id={'ab-dialog-version'}
                                value={toSelectValue(gameVersion)}
                                options={toSelectOptions('Any version', withServerLabel(versionOptions, serverVersion))}
                                onChange={(value) => setGameVersion(fromSelect(value))}
                            />
                        </div>
                    )}
                    {loaderMenu.length > 0 && (
                        <div className={'ab:grid ab:gap-1'}>
                            <Label htmlFor={'ab-dialog-loader'}>Loader</Label>
                            <Select
                                id={'ab-dialog-loader'}
                                value={toSelectValue(loader)}
                                options={toSelectOptions('Any loader', loaderMenu)}
                                onChange={(value) => setLoader(fromSelect(value))}
                            />
                        </div>
                    )}
                </div>
                <Switch label={'Show beta and alpha versions'} checked={showPreReleases} onChange={setShowPreReleases} />

                {files.isLoading ? (
                    <Spinner centered />
                ) : files.isError ? (
                    <Alert type={'danger'}>{errorMessage(files.error)}</Alert>
                ) : visible.length === 0 ? (
                    <Alert type={'info'}>
                        {['No', loader, 'version', gameVersion && `for ${gameVersion}`].filter(Boolean).join(' ')}
                        {hiddenPreReleases > 0 ? `: ${hiddenPreReleases} beta/alpha hidden, turn on "Show beta and alpha versions" to see them.` : '.'}
                    </Alert>
                ) : (
                    <ul className={'ab:grid ab:max-h-96 ab:grid-cols-[minmax(0,1fr)] ab:gap-2 ab:overflow-y-auto'}>
                        {visible.map((file) => (
                            <li
                                key={file.id}
                                // The version in use stands out, as the installed badge alone is easy to miss in a long list.
                                data-installed={inUse(file) ? '' : undefined}
                                className={`ab:flex ab:flex-col ab:items-stretch ab:gap-2 ab:rounded-md ab:border ab:p-2 ab:sm:flex-row ab:sm:items-center ab:sm:gap-3 ${
                                    inUse(file) ? 'ab:border-success' : 'ab:border-border'
                                }`}
                            >
                                <div className={'ab:min-w-0 ab:flex-1'}>
                                    <p className={'ab:flex ab:items-center ab:gap-2 ab:text-sm ab:font-medium'}>
                                        <span className={'ab:truncate'}>{file.name}</span>
                                        <Badge
                                            tone={file.releaseType === 'alpha' ? 'danger' : file.releaseType === 'beta' ? 'warning' : 'neutral'}
                                            variant={'soft'}
                                            size={'sm'}
                                            className={'ab:shrink-0'}
                                        >
                                            {file.releaseType === 'alpha' ? 'Alpha' : file.releaseType === 'beta' ? 'Beta' : 'Release'}
                                        </Badge>
                                        {!modpack && isInstalled(file) && (
                                            <Badge tone={installedFile(file)?.disabled ? 'neutral' : 'success'} variant={'soft'} size={'sm'}>
                                                {installedFile(file)?.disabled ? 'Installed (disabled)' : 'Installed'}
                                            </Badge>
                                        )}
                                    </p>
                                    {/* Wraps on a phone, where one line would cut the downloads and date off. */}
                                    <p className={'ab:text-xs ab:text-muted-foreground ab:sm:truncate'}>
                                        {[
                                            file.gameVersions.slice(0, 4).join(', '),
                                            file.loaders.join(', '),
                                            formatBytes(file.size),
                                            file.downloads !== null && `${formatCount(file.downloads)} downloads`,
                                            file.datePublished && new Date(file.datePublished).toLocaleDateString(),
                                        ]
                                            .filter(Boolean)
                                            .join(' · ')}
                                    </p>
                                </div>
                                {modpack ? (
                                    <Button size={'small'} aria-label={accessibleLabel('Install this modpack', file)} onClick={() => setConfirming(file)}>
                                        Install this modpack
                                    </Button>
                                ) : (
                                    <Button
                                        size={'small'}
                                        aria-label={accessibleLabel(actionLabel(file), file)}
                                        // Not isLoading: the panel's skin hides the label behind its spinner, and the label is what says "Downloading…".
                                        aria-busy={states[file.id] === 'downloading'}
                                        disabled={!file.downloadUrl || states[file.id] === 'downloading' || states[file.id] === 'success' || (replaces(file) && !canReplace)}
                                        title={
                                            !file.downloadUrl
                                                ? addon.platform === 'curseforge'
                                                    ? 'The author disabled downloads outside CurseForge.'
                                                    : 'This version has no downloadable file.'
                                                : replaces(file) && !canReplace
                                                  ? 'Replacing a file needs the file update permission.'
                                                  : undefined
                                        }
                                        color={states[file.id] === 'success' ? 'green' : states[file.id] === 'error' ? 'red' : 'primary'}
                                        onClick={() => download(file)}
                                    >
                                        {actionLabel(file)}
                                    </Button>
                                )}
                            </li>
                        ))}
                    </ul>
                )}
                {files.data?.truncated && (
                    <p className={'ab:text-xs ab:text-muted-foreground'}>Only the most recent files are listed. Pick a game version to narrow the list.</p>
                )}
            </div>
        </Dialog>
    );
}
