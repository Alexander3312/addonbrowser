export type Platform = 'modrinth' | 'curseforge';

export type ProjectType = 'mod' | 'modpack';

/** A mod as listed in the results, the same shape for both platforms. */
export interface Addon {
    id: string;
    platform: Platform;
    title: string;
    description: string;
    author: string;
    downloads: number;
    iconUrl: string;
    categories: string[];
    /** ISO date of the last update, empty if unknown. */
    updatedAt: string;
}

export interface SearchPage {
    addons: Addon[];
    total: number;
}

export type ReleaseType = 'release' | 'beta' | 'alpha';

/** One downloadable version of a mod. `downloadUrl` is null when the author disabled third-party downloads. */
export interface AddonFile {
    id: string;
    name: string;
    fileName: string;
    /** Null when the platform sent a type this side doesn't know: shown like a release, without badge. */
    releaseType: ReleaseType | null;
    datePublished: string;
    /** Null when the platform sent no count. */
    downloads: number | null;
    size: number;
    downloadUrl: string | null;
    gameVersions: string[];
    loaders: string[];
    /** What a modpack install names the version by: Modrinth's version_number (not its id), CurseForge's file id. */
    versionNumber: string;
    /** The platform's own list, tags included: the backend recommends a Java image from it. */
    rawGameVersions: string[];
}

export interface FilesResult {
    files: AddonFile[];
    /** CurseForge only: more files exist than the ones loaded. */
    truncated: boolean;
}

export interface Option {
    id: string;
    name: string;
    /** CurseForge subcategory: the class it belongs to. */
    parentId?: string;
}

/** CurseForge also lists classes ("Browse by", for a game with several mod classes); Modrinth has none. */
export interface CategoriesResult {
    categories: Option[];
    classes: Option[];
}

export interface ResolvedGame {
    game: string | null;
    supported: boolean;
}

export interface ServerEnvironment {
    version: string | null;
    version_source: string | null;
    loader: string | null;
    loader_source: string | null;
}

export interface PlatformsResult {
    platforms: Platform[];
    default: Platform | null;
}

export interface DownloadResult {
    success: boolean;
    path: string;
    game: string;
    target_folder: string;
}

/** A file of the mods folder that the mod reference recognizes (GET /installed). `filename` may end in `.disabled`. */
export interface InstalledModFile {
    modrinth_project_id: string | null;
    curseforge_project_id: number | null;
    filename: string;
    disabled: boolean;
    matched_by: 'name' | 'cache';
}

/**
 * GET /installed. `enabled: false`: no detection (game, permission). While
 * `pending_verification > 0` a hash verification runs: `verification_total`
 * is the size of the running batch, `pending_verification` of them are left
 * to check. The same for everyone who may read the server's files.
 */
export interface InstalledResponse {
    enabled: boolean;
    compatible?: boolean;
    installed?: InstalledModFile[];
    pending_verification?: number;
    verification_total?: number;
    unverified_overflow?: number;
}

export interface Filters {
    projectType: ProjectType;
    query: string;
    category: string;
    /** CurseForge class ("Browse by"). */
    classId: string;
    loader: string;
    sort: string;
    gameVersion: string;
}

/**
 * GET /modpack-install-available. `available: false` for anyone but the owner
 * and root admins, or without a modpack egg for the platform. `current`: the
 * install this user started on the server in the last hours, to show its end.
 */
export interface ModpackAvailability {
    available: boolean;
    docker_images: { id: string; label: string }[];
    recommended_image: string | null;
    backup_limit: number;
    backup_used: number;
    current: { progress_id: string; platform: Platform } | null;
}

export interface ModpackInstallRequest {
    platform: Platform;
    projectId: string;
    versionNumber: string;
    confirm_server_name: string;
    with_backup: boolean;
    dockerImage: string | null;
    gameVersions: string[];
}

export interface ModpackInstallResult {
    data: { id: number; status: string };
    progress_id: string | null;
}

/** A mod of a collision, with the links the backend validated (never build one from an id here). */
export interface CollisionMod {
    id: number;
    name: string;
    modrinth_id: string | null;
    modrinth_url: string | null;
    curseforge_id: number | null;
    curseforge_url: string | null;
    files: { filename: string; source: string; size: number }[];
    more_files: number;
}

export interface Collision {
    game: string;
    key: string;
    nb_mods: number;
    mods: CollisionMod[];
}

export interface JournalEntry {
    date: string;
    type: string;
    message: string;
    context: string | null;
}

export interface StatRow {
    metric: string;
    last7: number;
    last30: number;
    all: number;
}

/** GET /api/admin/extensions/addonbrowser/overview. Each section carries its own `error`. */
export interface AdminOverview {
    collisions: { items: Collision[]; truncated: boolean; error: string | null };
    journal: { type: string | null; entries: JournalEntry[]; malformed: number; error: string | null };
    journal_types: string[];
    stats: { games: Record<string, StatRow[]>; since7: string; since30: string; error: string | null };
    limits: { collision_keys: number; journal_lines: number; max_servers: number; time_budget: number };
}

export interface StateCounts {
    files: number;
    name: number;
    cache: number;
    collision: number;
    unknown: number;
    unverified: number;
}

export interface StateRow {
    id: number;
    uuid: string;
    name: string;
    node: string;
    game: string | null;
    status: 'ok' | 'unavailable' | 'not_computed';
    reason: string | null;
    counts: StateCounts | null;
    cache_read: boolean;
}

/** POST /current-state. `busy`: another computation holds the panel-wide lock, nothing was computed. */
export interface CurrentState {
    busy: boolean;
    error: string | null;
    rows: StateRow[];
    totals: StateCounts;
    servers_total: number;
    not_computed: number;
    games: string[];
    seconds: number;
    computed_at: string;
}
