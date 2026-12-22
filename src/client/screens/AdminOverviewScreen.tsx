import { useState } from 'react';
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { Alert, Badge, Button, Label, PageContentBlock, Select, Spinner, Table, TitledGreyBox } from '@pterodactyl/sdk';
import type { BadgeProps } from '@pterodactyl/sdk';
import { adminQueryKey, computeCurrentState, errorMessage, getAdminOverview } from '../api';
import type { AdminGame } from '../api';
import { formatBytes, formatNumber } from '../normalize';
import { ANY, fromSelect, toSelectValue } from '../components/select';
import type { Collision, CollisionMod, CurrentState, JournalEntry, StateCounts, StateRow, StatRow } from '../types';

const PER_PAGE = 10;

/**
 * Pagination of a list already in memory (the backend bounds every list).
 * Back to the first page whenever `filter` changes: another list is shown.
 */
function usePages<T>(items: readonly T[], itemLabel: string, filter = '') {
    const [state, setState] = useState({ page: 1, filter });
    const page = state.filter === filter ? state.page : 1;
    const pages = Math.max(1, Math.ceil(items.length / PER_PAGE));
    const current = Math.min(page, pages);
    const rows = items.slice((current - 1) * PER_PAGE, current * PER_PAGE);

    return {
        rows,
        pagination: {
            page: current,
            perPage: PER_PAGE,
            total: items.length,
            count: rows.length,
            itemLabel,
            onPageSelect: (target: number) => setState({ page: target, filter }),
        },
    };
}

/**
 * Colour of a journal type, by severity: merge green, collision amber,
 * conflict red. A type the screen doesn't know stays neutral.
 */
const JOURNAL_TONES: Record<string, NonNullable<BadgeProps['tone']>> = { merge: 'success', collision: 'warning', conflict: 'danger' };

export const journalTone = (type: string): NonNullable<BadgeProps['tone']> => (Object.hasOwn(JOURNAL_TONES, type) ? JOURNAL_TONES[type] : 'neutral');

/** External link: only an address the backend validated. */
function ProjectLink({ label, url }: { label: string; url: string | null }) {
    return url === null ? (
        <span>{label}</span>
    ) : (
        <a href={url} target={'_blank'} rel={'noopener noreferrer'} className={'ab:underline'}>
            {label}
        </a>
    );
}

function ModCell({ mod }: { mod: CollisionMod }) {
    return (
        <div className={'ab:mb-2 ab:text-sm'}>
            <p className={'ab:font-semibold'}>
                {mod.name && `${mod.name} `}
                <span className={'ab:text-xs ab:font-normal ab:text-muted-foreground'}>#{mod.id}</span>{' '}
                <span className={'ab:font-normal ab:text-muted-foreground'}>
                    {mod.modrinth_id !== null && <ProjectLink label={`Modrinth ${mod.modrinth_id}`} url={mod.modrinth_url} />}
                    {mod.modrinth_id !== null && mod.curseforge_id !== null && ' · '}
                    {mod.curseforge_id !== null && <ProjectLink label={`CurseForge ${mod.curseforge_id}`} url={mod.curseforge_url} />}
                </span>
            </p>
            <ul className={'ab:text-xs ab:text-muted-foreground'}>
                {mod.files.map((file) => (
                    <li key={file.filename + file.source}>
                        {/* An empty file has no size to show. */}
                        {file.filename} ({[file.source, formatBytes(file.size)].filter(Boolean).join(', ')})
                    </li>
                ))}
                {mod.more_files > 0 && <li>+ {mod.more_files} more files</li>}
            </ul>
        </div>
    );
}

function CollisionsSection({ data, limit }: { data: { items: Collision[]; truncated: boolean; error: string | null }; limit: number }) {
    const { rows, pagination } = usePages(data.items, 'collisions');

    return (
        <TitledGreyBox title={`Collisions (${data.items.length}${data.truncated ? '+' : ''})`}>
            <p className={'ab:mb-3 ab:text-sm ab:text-muted-foreground'}>
                Normalized file names shared by several mods of the mod reference. Such a file is never concluded by name: it goes to the hash verification.
            </p>
            {data.error !== null && <Alert type={'danger'}>{data.error}</Alert>}
            {data.truncated && <Alert type={'warning'}>Truncated: the first {limit} keys are shown.</Alert>}
            {data.error === null && (
                <Table
                    rows={rows}
                    keyOf={(row) => `${row.game}\0${row.key}`}
                    emptyState={'No collision in the mod reference.'}
                    pagination={pagination}
                    columns={[
                        { id: 'game', label: 'Game', cell: (row) => row.game },
                        {
                            id: 'key',
                            label: 'Key',
                            cell: (row) => (
                                <>
                                    <code className={'ab:break-all'}>{row.key}</code>
                                    <p className={'ab:text-xs ab:text-muted-foreground'}>{row.nb_mods} mods</p>
                                </>
                            ),
                        },
                        { id: 'mods', label: 'Mods', cell: (row) => row.mods.map((mod) => <ModCell key={mod.id} mod={mod} />) },
                    ]}
                />
            )}
        </TitledGreyBox>
    );
}

function JournalSection({ entries, listedType, lines, malformed, error, types, type, onType }: {
    entries: JournalEntry[];
    listedType: string | null;
    lines: number;
    malformed: number;
    error: string | null;
    types: string[];
    type: string;
    onType: (type: string) => void;
}) {
    const { rows, pagination } = usePages(entries, 'lines', type);

    return (
        <TitledGreyBox title={'Journal'}>
            <div className={'ab:mb-3 ab:max-w-xs'}>
                <div className={'ab:grid ab:gap-1'}>
                    <Label htmlFor={'ab-journal-type'}>Type</Label>
                    <Select
                        id={'ab-journal-type'}
                        value={toSelectValue(type)}
                        options={[{ value: ANY, label: 'All types' }, ...types.map((value) => ({ value, label: value }))]}
                        onChange={(value) => onType(fromSelect(value))}
                    />
                </div>
            </div>
            <p className={'ab:mb-3 ab:text-xs ab:text-muted-foreground'}>
                Last {lines} lines at most (newest first), read from the end of the journal and of its archive. A collision is noted at most
                once a day per server and key, a conflict once a day per game, file and reason; merges are always noted.
            </p>
            {malformed > 0 && <Alert type={'info'}>{malformed} malformed line(s) not shown.</Alert>}
            {error !== null && <Alert type={'danger'}>{error}</Alert>}
            {error === null && (
                <Table
                    rows={rows}
                    keyOf={(row) => `${row.date}|${row.type}|${row.message}|${row.context ?? ''}`}
                    // The type the entries were read for: while another type loads, the old list stays on screen.
                    emptyState={listedType ? 'No journal entry of this type.' : 'The journal is empty.'}
                    pagination={pagination}
                    columns={[
                        { id: 'date', label: 'Date', cell: (row) => row.date },
                        {
                            id: 'type',
                            label: 'Type',
                            cell: (row) => (
                                <Badge tone={journalTone(row.type)} variant={'soft'} size={'sm'}>
                                    {row.type}
                                </Badge>
                            ),
                        },
                        {
                            id: 'message',
                            label: 'Message',
                            cell: (row) => (
                                <div>
                                    <p>{row.message}</p>
                                    {row.context !== null && (
                                        <details>
                                            <summary className={'ab:cursor-pointer ab:text-xs ab:text-muted-foreground'}>Context</summary>
                                            <pre className={'ab:max-h-60 ab:overflow-auto ab:text-xs'}>{row.context}</pre>
                                        </details>
                                    )}
                                </div>
                            ),
                        },
                    ]}
                />
            )}
        </TitledGreyBox>
    );
}

/** Columns of the current state, in the order of the counts (`unverified` is part of `unknown`). */
const COUNT_COLUMNS: [keyof StateCounts, string][] = [
    ['files', 'Files'],
    ['name', 'By name'],
    ['cache', 'By cache'],
    ['collision', 'Collision'],
    ['unknown', 'Unknown'],
    ['unverified', 'Unverified (of unknown)'],
];

function StatsSection({ stats }: { stats: { games: Record<string, StatRow[]>; since7: string; since30: string; error: string | null } }) {
    const games = Object.entries(stats.games);

    return (
        <TitledGreyBox title={'Statistics'}>
            <p className={'ab:mb-3 ab:text-sm ab:text-muted-foreground'}>
                Events counted once, where they happen: hash verification jobs (one per file) and writes to the mod reference. Never counted when
                the Addons tab is opened. 7 days = since {stats.since7}, 30 days = since {stats.since30} (today included).
            </p>
            {stats.error !== null && <Alert type={'danger'}>{stats.error}</Alert>}
            {stats.error === null && games.length === 0 && <p className={'ab:text-sm ab:text-muted-foreground'}>No event recorded yet.</p>}
            {games.map(([game, rows]) => (
                <div key={game} className={'ab:mb-4'}>
                    <h4 className={'ab:mb-2 ab:font-semibold'}>{game}</h4>
                    <Table
                        rows={rows}
                        keyOf={(row) => row.metric}
                        emptyState={''}
                        columns={[
                            { id: 'metric', label: 'Metric', cell: (row) => <code>{row.metric}</code> },
                            { id: 'last7', label: '7 days', cell: (row) => formatNumber(row.last7) },
                            { id: 'last30', label: '30 days', cell: (row) => formatNumber(row.last30) },
                            { id: 'all', label: 'All time', cell: (row) => formatNumber(row.all) },
                        ]}
                    />
                </div>
            ))}
        </TitledGreyBox>
    );
}

const list = (values: string[]) => (values.length > 0 ? values.join(', ') : '—');

function GamesSection({ games }: { games: { items: AdminGame[]; error: string | null } }) {
    return (
        <TitledGreyBox title={games.error === null ? `Games (${games.items.length})` : 'Games'}>
            <p className={'ab:mb-3 ab:text-sm ab:text-muted-foreground'}>
                Games of gameConfig.json: a server belongs to a game through its egg's tags. Mods are downloaded into the target folder, with
                the allowed extensions only.
            </p>
            {games.error !== null && <Alert type={'danger'}>{games.error}</Alert>}
            {games.error === null && (
                <Table
                    rows={games.items}
                    keyOf={(row) => row.game}
                    emptyState={'No game configured.'}
                    columns={[
                        { id: 'game', label: 'Game', cell: (row) => <code>{row.game}</code> },
                        { id: 'platforms', label: 'Platforms', cell: (row) => list(row.platforms) },
                        { id: 'egg_tags', label: 'Egg tags', cell: (row) => list(row.egg_tags) },
                        { id: 'folder', label: 'Target folder', cell: (row) => <code>{row.target_folder}</code> },
                        { id: 'extensions', label: 'Extensions', cell: (row) => list(row.allowed_extensions) },
                        {
                            id: 'detection',
                            label: 'Installed-mods detection',
                            cell: (row) =>
                                row.detection ? (
                                    <Badge tone={'success'} variant={'soft'} size={'sm'}>
                                        On ({list(row.detection_extensions)})
                                    </Badge>
                                ) : (
                                    <Badge tone={'neutral'} variant={'soft'} size={'sm'}>
                                        Off
                                    </Badge>
                                ),
                        },
                    ]}
                />
            )}
        </TitledGreyBox>
    );
}

function StateSection({ limits }: { limits: { max_servers: number; time_budget: number } }) {
    const compute = useMutation<CurrentState, unknown>({ mutationFn: computeCurrentState });
    const state = compute.data;
    const { rows, pagination } = usePages<StateRow>(state?.rows ?? [], 'servers');

    return (
        <TitledGreyBox title={'Current state'}>
            <p className={'ab:mb-3 ab:text-sm ab:text-muted-foreground'}>
                Computed on demand, read-only: one listing of each server's mods folder (at most {limits.max_servers} servers and about{' '}
                {limits.time_budget} seconds), nothing is stored or verified.
            </p>
            <Button isLoading={compute.isPending} onClick={() => compute.mutate()}>
                Compute
            </Button>
            {state === undefined && !compute.isPending && !compute.isError && (
                <p className={'ab:mt-3 ab:text-sm ab:text-muted-foreground'}>Not computed yet.</p>
            )}
            {compute.isError && (
                <div className={'ab:mt-3'}>
                    <Alert type={'danger'}>{errorMessage(compute.error)}</Alert>
                </div>
            )}
            {state?.busy && (
                <div className={'ab:mt-3'}>
                    <Alert type={'info'}>A computation is already running: try again in a moment.</Alert>
                </div>
            )}
            {state?.error != null && (
                <div className={'ab:mt-3'}>
                    <Alert type={'danger'}>{state.error}</Alert>
                </div>
            )}
            {state !== undefined && !state.busy && state.error === null && (
                <div className={'ab:mt-3'}>
                    <p className={'ab:mb-2 ab:text-sm'}>
                        {state.servers_total} server(s){state.games.length > 0 && ` (${state.games.join(', ')})`}. Computed at {state.computed_at}{' '}
                        in {state.seconds} s.
                    </p>
                    <dl aria-label={'Totals'} className={'ab:mb-3 ab:flex ab:flex-wrap ab:gap-x-6 ab:gap-y-1 ab:text-sm'}>
                        {COUNT_COLUMNS.map(([key, label]) => (
                            <div key={key} className={'ab:flex ab:gap-1'}>
                                <dt className={'ab:text-muted-foreground'}>{label}:</dt>
                                <dd className={'ab:font-semibold'}>{formatNumber(state.totals[key])}</dd>
                            </div>
                        ))}
                    </dl>
                    {state.not_computed > 0 && <Alert type={'warning'}>{state.not_computed} server(s) not computed (limits reached).</Alert>}
                    <Table
                        rows={rows}
                        keyOf={(row) => String(row.id)}
                        emptyState={'No server of a game with detection enabled.'}
                        pagination={pagination}
                        columns={[
                            {
                                id: 'server',
                                label: 'Server',
                                cell: (row) => (
                                    <>
                                        {row.name} <span className={'ab:text-xs ab:text-muted-foreground'}>#{row.id}</span>
                                    </>
                                ),
                            },
                            { id: 'node', label: 'Node', cell: (row) => row.node },
                            { id: 'game', label: 'Game', cell: (row) => row.game ?? '—' },
                            ...COUNT_COLUMNS.map(([key, label]) => ({
                                id: key,
                                label,
                                cell: (row: StateRow) => (row.counts === null ? '' : formatNumber(row.counts[key])),
                            })),
                            {
                                id: 'status',
                                label: 'Status',
                                cell: (row) =>
                                    row.counts === null ? (
                                        <span className={'ab:flex ab:flex-wrap ab:items-center ab:gap-1'}>
                                            <Badge tone={row.status === 'not_computed' ? 'neutral' : 'danger'} variant={'soft'} size={'sm'}>
                                                {row.status === 'not_computed' ? 'Not computed' : 'Unavailable'}
                                            </Badge>
                                            {row.reason && <span className={'ab:text-xs ab:text-muted-foreground'}>{row.reason}</span>}
                                        </span>
                                    ) : (
                                        <span className={'ab:flex ab:flex-wrap ab:items-center ab:gap-1'}>
                                            <Badge tone={'success'} variant={'soft'} size={'sm'}>
                                                OK
                                            </Badge>
                                            {!row.cache_read && <span className={'ab:text-xs ab:text-muted-foreground'}>cache not read</span>}
                                        </span>
                                    ),
                            },
                        ]}
                    />
                </div>
            )}
        </TitledGreyBox>
    );
}

export default function AdminOverviewScreen() {
    const [type, setType] = useState('');
    const overview = useQuery({
        queryKey: adminQueryKey(type),
        queryFn: () => getAdminOverview(type),
        placeholderData: keepPreviousData,
    });

    return (
        <PageContentBlock title={'Addon Browser'}>
            <div className={'ab:grid ab:gap-4'}>
                <p className={'ab:text-sm ab:text-muted-foreground'}>
                    Read-only overview of the installed-mods detection: collisions in the mod reference, journal of collisions, merges and
                    conflicts, event statistics, and the current state of the servers (computed on demand). Nothing on this page changes any
                    data.
                </p>
                {overview.isError && <Alert type={'danger'}>{errorMessage(overview.error)}</Alert>}
                {overview.data === undefined && !overview.isError && <Spinner centered />}
                {overview.data !== undefined && (
                    <>
                        <CollisionsSection data={overview.data.collisions} limit={overview.data.limits.collision_keys} />
                        <JournalSection
                            entries={overview.data.journal.entries}
                            listedType={overview.data.journal.type}
                            lines={overview.data.limits.journal_lines}
                            malformed={overview.data.journal.malformed}
                            error={overview.data.journal.error}
                            types={overview.data.journal_types}
                            type={type}
                            onType={setType}
                        />
                        <StatsSection stats={overview.data.stats} />
                        <GamesSection games={overview.data.games ?? { items: [], error: null }} />
                        <StateSection limits={overview.data.limits} />
                    </>
                )}
            </div>
        </PageContentBlock>
    );
}
