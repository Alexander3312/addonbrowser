import { useState } from 'react';
import { Badge, Button, Card, Input, Label, NamedIcon, Select } from '@pterodactyl/sdk';
import type { Filters, Option, Platform, ProjectType } from '../types';
import { fromSelect, toSelectOptions, toSelectValue, withServerLabel } from './select';

const SORTS: Record<Platform, Option[]> = {
    modrinth: [
        { id: 'relevance', name: 'Relevance' },
        { id: 'downloads', name: 'Downloads' },
        { id: 'popularity', name: 'Popularity' },
        { id: 'newest', name: 'Newest' },
        { id: 'updated', name: 'Recently updated' },
    ],
    // CurseForge has no relevance sort: its first choice is popularity.
    curseforge: [
        { id: 'popularity', name: 'Popularity' },
        { id: 'downloads', name: 'Downloads' },
        { id: 'newest', name: 'Newest' },
        { id: 'updated', name: 'Recently updated' },
    ],
};

export const defaultSort = (platform: Platform): string => SORTS[platform][0].id;

/** The sort the platform offers: the current one, or its default when the platform doesn't have it. */
export const effectiveSort = (platform: Platform, sort: string): string =>
    SORTS[platform].some((option) => option.id === sort) ? sort : defaultSort(platform);

export const PLATFORM_LABELS: Record<Platform, string> = { modrinth: 'Modrinth', curseforge: 'CurseForge' };

/** Linked from the "Powered by" line. */
export const PLATFORM_SITES: Record<Platform, string> = { modrinth: 'https://modrinth.com', curseforge: 'https://www.curseforge.com' };

/** Each source's button takes one of the SDK's button colours, so the active theme decides the actual shade. */
const PLATFORM_COLORS = { modrinth: 'green', curseforge: 'orange' } as const;

const PROJECT_TYPES: { id: ProjectType; name: string; icon: string }[] = [
    { id: 'mod', name: 'Mods', icon: 'puzzle' },
    { id: 'modpack', name: 'Modpacks', icon: 'package' },
];

/** Remembers, per browser, whether the filters are folded. */
export const COLLAPSED_KEY = 'addonbrowser:filters-collapsed';

/** Folded by default, to keep the results in view: the summary recalls the version and loader. Storage may throw (private mode, blocked site data). */
export function readCollapsed(): boolean {
    try {
        return window.localStorage.getItem(COLLAPSED_KEY) !== '0';
    } catch {
        return true;
    }
}

function storeCollapsed(collapsed: boolean): void {
    try {
        window.localStorage.setItem(COLLAPSED_KEY, collapsed ? '1' : '0');
    } catch {
        // Not remembered: the choice still holds until the page is left.
    }
}

const PANEL_ID = 'ab-filters';
const TOGGLE_ID = 'ab-filters-toggle';

interface Props {
    /** Label of the server's game, shown in the header. */
    game: string;
    filters: Filters;
    onChange: (changes: Partial<Filters>) => void;
    /** Offers the Mods / Modpacks choice (owner or root admin, with a modpack egg for the source). */
    modpacks: boolean;
    platforms: Platform[];
    platform: Platform;
    onPlatformChange: (platform: Platform) => void;
    classes: Option[];
    categories: Option[];
    loaders: string[];
    gameVersions: string[];
    /** Version and loader the server runs, marked "(server)" in the lists. */
    serverVersion: string | null;
    serverLoader: string | null;
}

export default function FilterBar({
    game,
    filters,
    onChange,
    modpacks,
    platforms,
    platform,
    onPlatformChange,
    classes,
    categories,
    loaders,
    gameVersions,
    serverVersion,
    serverLoader,
}: Props) {
    const [collapsed, setCollapsed] = useState(readCollapsed);
    const toggle = () => {
        setCollapsed(!collapsed);
        storeCollapsed(!collapsed);
    };
    const mark = (value: string, server: string | null) => (value === server ? `${value} (server)` : value);
    const nameOf = (options: Option[], id: string) => options.find((option) => option.id === id)?.name ?? id;

    // The clicked button disappears with its filter: keyboard focus goes back to the toggle.
    const clear = (label: string, changes: Partial<Filters>, ariaLabel?: string) => (
        <button
            type={'button'}
            aria-label={ariaLabel}
            className={'ab:underline ab:hover:text-foreground'}
            onClick={() => {
                onChange(changes);
                document.getElementById(TOGGLE_ID)?.focus();
            }}
        >
            {label}
        </button>
    );

    // No loader for modpacks: a pack brings its own.
    const showLoaders = loaders.length > 0 && filters.projectType !== 'modpack';

    const summary = [
        gameVersions.length > 0 &&
            (filters.gameVersion ? (
                <span key={'version'}>
                    Game version: {mark(filters.gameVersion, serverVersion)} · {clear('Show all versions', { gameVersion: '' })}
                </span>
            ) : (
                <span key={'version'}>All versions</span>
            )),
        showLoaders &&
            (filters.loader ? (
                <span key={'loader'}>
                    Loader: {mark(filters.loader, serverLoader)} · {clear('Show all loaders', { loader: '' })}
                </span>
            ) : (
                <span key={'loader'}>All loaders</span>
            )),
        classes.length > 1 && filters.classId && (
            <span key={'class'}>
                Browse by: {nameOf(classes, filters.classId)} · {clear('Clear', { classId: '', category: '' }, 'Clear the Browse by filter')}
            </span>
        ),
        categories.length > 0 && filters.category && (
            <span key={'category'}>
                Category: {nameOf(categories, filters.category)} · {clear('Clear', { category: '' }, 'Clear the category filter')}
            </span>
        ),
    ].filter(Boolean);

    const what = filters.projectType === 'modpack' ? 'modpacks' : 'mods';

    // Layout only in the extension's classes: colours, borders and type come from the SDK
    // components and the theme's tokens, so a panel theme restyles all of it.
    return (
        <div className={'ab:grid ab:gap-4'}>
            <Card>
                <div className={'ab:flex ab:flex-wrap ab:items-center ab:gap-x-6 ab:gap-y-3'}>
                    <div className={'ab:flex ab:min-w-0 ab:flex-1 ab:items-center ab:gap-3'}>
                        <span aria-hidden={'true'} className={'ab:flex ab:size-12 ab:shrink-0 ab:items-center ab:justify-center ab:rounded-md ab:bg-accent ab:text-accent-foreground'}>
                            <NamedIcon name={'box'} size={24} />
                        </span>
                        <div className={'ab:min-w-0'}>
                            <h2 className={'ab:text-xl ab:font-semibold ab:text-foreground'}>Addon Browser</h2>
                            <p className={'ab:text-sm ab:text-muted-foreground'}>
                                Powered by the{' '}
                                <a className={'ab:underline ab:hover:text-foreground'} href={PLATFORM_SITES[platform]} target={'_blank'} rel={'noopener noreferrer'}>
                                    {PLATFORM_LABELS[platform]}
                                    <span className={'ab:sr-only'}> (opens in a new tab)</span>
                                </a>{' '}
                                API
                            </p>
                        </div>
                    </div>
                    <p className={'ab:flex ab:items-center ab:gap-2 ab:text-xs ab:text-muted-foreground'}>
                        <span className={'ab:uppercase ab:tracking-wide'}>Game</span>
                        <Badge tone={'neutral'} variant={'soft'}>
                            {game}
                        </Badge>
                    </p>
                    {platforms.length > 1 && (
                        <div role={'group'} aria-label={'Source'} className={'ab:flex ab:flex-wrap ab:gap-2'}>
                            {platforms.map((value) => (
                                <Button
                                    key={value}
                                    size={'small'}
                                    color={PLATFORM_COLORS[value]}
                                    isSecondary={value !== platform}
                                    aria-pressed={value === platform}
                                    onClick={() => value !== platform && onPlatformChange(value)}
                                >
                                    {PLATFORM_LABELS[value]}
                                </Button>
                            ))}
                        </div>
                    )}
                    {modpacks && (
                        <div role={'group'} aria-label={'Project type'} className={'ab:flex ab:flex-wrap ab:gap-2'}>
                            {PROJECT_TYPES.map((type) => (
                                <Button
                                    key={type.id}
                                    size={'small'}
                                    isSecondary={filters.projectType !== type.id}
                                    aria-pressed={filters.projectType === type.id}
                                    onClick={() => filters.projectType !== type.id && onChange({ projectType: type.id, category: '', classId: '' })}
                                >
                                    <span className={'ab:inline-flex ab:items-center ab:gap-2'}>
                                        <NamedIcon name={type.icon} size={16} aria-hidden={'true'} />
                                        {type.name}
                                    </span>
                                </Button>
                            ))}
                        </div>
                    )}
                </div>
            </Card>

            <Card className={'ab:grid ab:gap-2'}>
                <div className={'ab:flex ab:gap-2'}>
                    <div className={'ab:relative ab:min-w-0 ab:flex-1'}>
                        <NamedIcon
                            name={'search'}
                            size={16}
                            aria-hidden={'true'}
                            className={'ab:pointer-events-none ab:absolute ab:top-1/2 ab:start-3 ab:-translate-y-1/2 ab:text-muted-foreground'}
                        />
                        <Input
                            type={'search'}
                            aria-label={'Search'}
                            placeholder={`Search ${PLATFORM_LABELS[platform]} ${what}…`}
                            value={filters.query}
                            onChange={(event) => onChange({ query: event.target.value })}
                            className={'ab:ps-9'}
                        />
                    </div>
                    <Button id={TOGGLE_ID} isSecondary aria-expanded={!collapsed} aria-controls={PANEL_ID} onClick={toggle} className={'ab:shrink-0'}>
                        <span className={'ab:inline-flex ab:items-center ab:gap-2'}>
                            <NamedIcon name={'sliders-horizontal'} size={16} aria-hidden={'true'} />
                            Filters
                        </span>
                    </Button>
                </div>
                {/* The filters that narrow the results (version and loader often pre-selected from the server), each removable in one click. */}
                {collapsed && summary.length > 0 && (
                    <p data-summary={''} className={'ab:flex ab:flex-wrap ab:gap-x-3 ab:gap-y-1 ab:text-xs ab:text-muted-foreground'}>
                        {summary}
                    </p>
                )}
            </Card>

            {/* Always in the page, so that aria-controls points at something; only shown when unfolded. */}
            <div id={PANEL_ID} className={collapsed ? 'ab:hidden' : ''}>
                {!collapsed && (
                    <Card className={'ab:grid ab:gap-3 ab:sm:grid-cols-2 ab:lg:grid-cols-4'}>
                        {classes.length > 1 && (
                            <div className={'ab:grid ab:gap-1 ab:content-start'}>
                                <Label htmlFor={'ab-class'}>Browse by</Label>
                                <Select
                                    id={'ab-class'}
                                    value={toSelectValue(filters.classId)}
                                    options={toSelectOptions('Browse by: all', classes)}
                                    onChange={(value) => onChange({ classId: fromSelect(value), category: '' })}
                                />
                            </div>
                        )}
                        {categories.length > 0 && (
                            <div className={'ab:grid ab:gap-1 ab:content-start'}>
                                <Label htmlFor={'ab-category'}>Category</Label>
                                <Select
                                    id={'ab-category'}
                                    value={toSelectValue(filters.category)}
                                    options={toSelectOptions('Any category', categories)}
                                    onChange={(value) => onChange({ category: fromSelect(value) })}
                                />
                            </div>
                        )}
                        {showLoaders && (
                            <div className={'ab:grid ab:gap-1 ab:content-start'}>
                                <Label htmlFor={'ab-loader'}>Loader</Label>
                                <Select
                                    id={'ab-loader'}
                                    value={toSelectValue(filters.loader)}
                                    options={toSelectOptions('Any loader', withServerLabel(loaders, serverLoader))}
                                    onChange={(value) => onChange({ loader: fromSelect(value) })}
                                />
                            </div>
                        )}
                        {gameVersions.length > 0 && (
                            <div className={'ab:grid ab:gap-1 ab:content-start'}>
                                <Label htmlFor={'ab-game-version'}>Game version</Label>
                                <Select
                                    id={'ab-game-version'}
                                    value={toSelectValue(filters.gameVersion)}
                                    options={toSelectOptions('Any version', withServerLabel(gameVersions, serverVersion))}
                                    onChange={(value) => onChange({ gameVersion: fromSelect(value) })}
                                />
                            </div>
                        )}
                        <div className={'ab:grid ab:gap-1 ab:content-start'}>
                            <Label htmlFor={'ab-sort'}>Sort by</Label>
                            <Select
                                id={'ab-sort'}
                                value={effectiveSort(platform, filters.sort)}
                                options={SORTS[platform].map((sort) => ({ value: sort.id, label: sort.name }))}
                                onChange={(value) => onChange({ sort: String(value) })}
                            />
                        </div>
                    </Card>
                )}
            </div>
        </div>
    );
}
