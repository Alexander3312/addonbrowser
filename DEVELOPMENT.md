# Addon Browser — technical reference

This is the detailed "how it currently works" reference. For the pitch, see [`README.md`](README.md); for *why* things are built this way, see [`architecture-addonbrowser-addon.md`](architecture-addonbrowser-addon.md); for known gaps, see [`TODO.md`](TODO.md).

## Developing & testing

All commands run in the extension folder (`extensions/addonbrowser` in the panel) unless noted.

```bash
npm install
npm run typecheck && npm test && npm run build
```

From the panel root (as the web server user, `sudo -u www-data` on a typical install):

```bash
php artisan p:extension:doctor extensions/addonbrowser        # manifest, autoload, built files
php artisan p:extension:dev extensions/addonbrowser --enable  # build + publish (add --watch for a watcher)
php artisan p:extension:pack extensions/addonbrowser --output=addonbrowser.pteroext
```

If the web server user's Node is too old to build (the panel and its SDK need Node 22.12 or later), run the dev command with a `PATH` that points to a recent Node. The SDK is a local package (`packages/sdk` of the panel), referenced as `file:../../packages/sdk`. The CI (`.github/workflows/ci.yml`, Node 22) checks the public panel (`pterodactyl/panel`, branch `2.0-develop`) out *inside* the extension (`.panel/`, ignored by git), builds its SDK, links it where the lockfile expects it (`../../packages/sdk`, the extension's place inside a panel) so that `npm ci` installs exactly the locked versions, then runs the type-check, the specs and the build; it follows the tip of `2.0-develop`, so a failing build can come from the panel itself; a second job lints the PHP (`src`, `routes`, `database`, `scripts`), validates `composer.json` and checks `gameConfig.json` (`scripts/check-game-config.php`). Its actions are pinned by commit SHA.

Three ways to verify a change:

1. **Frontend**: Vitest with `createExtensionTestHost` / `createTestServer` from `@pterodactyl/sdk/testing` (`src/client/**/*.spec.ts(x)`). The API calls (`src/client/api.ts`, written by hand) go through the SDK's `http`, which the specs mock. On Node 25 or later, `vitest.config.mjs` turns off Node's own `localStorage` (`--no-experimental-webstorage`), which would otherwise hide jsdom's.
2. **Backend, on a dedicated development panel** — never on a production one: the extension writes to the database, to Redis and to servers' files. There is no PHPUnit suite; exercise the routes with `curl` (an account API key is `identifier` + token, sent as a Bearer token; client routes need a user with a server, admin routes a root admin) or from a script that boots the panel. Always test the three outcomes of an authorization: anonymous (401), unauthorized, allowed. On a server route, a user with no access to the server gets 404 (the panel hides the server); a user with access but without the needed permission gets 403.
3. **In the real world**, after publishing. Use a disposable test server for anything that writes files — never a server you actually care about.

`php artisan` commands that change panel state (`p:extension:dev`, queue restarts) must run as the web server user so that file ownership stays right.

## What's in the codebase

| What | File(s) |
|---|---|
| Manifest (screens, permissions, egg-tag gating, requirements) | `extension.json` |
| Provider: routes, settings form, console command, listener of the panel's `reinstall` event | `src/AddonBrowserProvider.php` (migrations are loaded by the panel from `database/migrations/`) |
| Game ↔ egg tag resolution, per-game config (platforms, folders, extensions) | `src/Services/AddonGameMapService.php` + `resources/gameConfig.json` |
| Modrinth client | `src/Services/ModrinthService.php` |
| CurseForge client | `src/Services/CurseForgeService.php` (+ `CurseForgeUnavailableException`) |
| Search / browse routes | `src/Http/Controllers/BrowseController.php`, `src/Http/Middleware/EnsureHasServerAccess.php` |
| Server routes (resolve-game, environment, installed, download) | `src/Http/Controllers/ServerAddonController.php` |
| Extension logs (adjustable verbosity) | `src/Support/AddonBrowserLogger.php` |
| Settings (CurseForge key, Modrinth token, the two modpack egg ids, log level) | registered in `AddonBrowserProvider::boot()` (Admin → Extensions), read live through `src/Support/Settings.php` |
| External API calls (timeouts, retries, User-Agent, Modrinth token) | `src/Support/ExternalApi.php` |
| Routes | `routes/client.php`, `routes/server.php`, `routes/admin.php` |
| Client UI (search, filters, versions, download, badge, progress) | `src/client/screens/AddonsScreen.tsx`, `src/client/components/`, `src/client/api.ts`, `normalize.ts`, `gameConfig.ts` |
| Game-version / loader detection from what's actually installed | `src/Services/GameVersionService.php` |
| Server files through the panel (list, read, write, exists) | `src/Support/ServerFiles.php` |
| Mod reference: tables, models | `database/migrations/` + `src/Models/Mod.php`, `ModFile.php`, `Stat.php` |
| Writing to the mod reference (linking, merging, conflicts) | `src/Services/ModReferenceService.php` + `ModReferenceResult.php` |
| Mod filename normalization | `src/Services/FilenameNormalizer.php` |
| Text journal of collisions, merges and conflicts | `src/Support/CollisionJournal.php` → `storage/logs/addonbrowser-collisions.log` |
| Feeding the mod reference in the background (after a download, after a CurseForge search) | `src/Jobs/RecordDownloadedModJob.php`, `src/Jobs/IndexCurseForgeSearchJob.php`, dispatched through `src/Support/ReferentialDispatcher.php` |
| Installed-mods detection on a server (`GET installed`, name/cache steps, launching a hash-verification batch) | `src/Services/InstalledModsService.php` |
| Per-server verification cache (Redis hash: keys, reads, cleanup, writes; set of files currently being verified) | `src/Support/VerificationCache.php` |
| Hash-based verification (job, bounded streaming read, CurseForge fingerprint) | `src/Jobs/VerifyInstalledModsJob.php`, `src/Support/WingsFileReader.php`, `src/Support/CurseForgeFingerprint.php` |
| Usage statistics (table, counters) | `src/Models/Stat.php`, `src/Support/AddonStats.php` |
| Read-only admin screen (collisions, journal, stats, current state) | `routes/admin.php`, `src/Http/Controllers/AdminOverviewController.php`, `src/Services/AdminOverviewService.php`, `src/client/screens/AdminOverviewScreen.tsx` |
| 1.x → 3.0 data import | `database/migrations/…_import_legacy_addonbrowser_tables.php`, `src/Support/LegacyImport.php`, `src/Console/LegacyImportCommand.php` |
| Modpack installs (Egg Switch bridge, egg settings, install, watch, manifest indexing) | `src/Http/Controllers/ModpackController.php`, `src/Services/ModpackInstallService.php`, `src/Support/{EggSwitchBridge,ModpackEggs,ModpackTracking,MinecraftJavaImages}.php`, `src/Jobs/{WatchModpackInstallJob,ProcessModpackManifestJob}.php` |

## HTTP API

Routes are mounted by the panel under three prefixes, with its own authentication, two-factor and rate-limit middleware (the extension does no sign-in of its own). Each throttle has an explicit key prefix (`throttle:N,M,<prefix>`) — without one, Laravel's rate limiter keys on the user alone, regardless of route, so a permissive route and a strict one would share the same counter.

**Client** (`routes/client.php`, `/api/client/extensions/addonbrowser/…`, throttle `60,1` except `/files`). Needs `EnsureHasServerAccess`: the user must own or be a subuser on at least one server, or be a root admin — it closes off the search endpoints as an open relay to Modrinth/CurseForge for an account with no server. All of them but `/files` take the game as a `game` parameter, validated against `gameConfig.json` (422 for an unknown game, `BrowseController::validatedGame()`): they relay a public search and touch no server. `/files` validates the mod id's format for the platform (422 "Invalid project id."). CurseForge calls answer 503 when no API key is set.

| Route | Role |
|---|---|
| `GET /search` | Search Modrinth or CurseForge (Minecraft: either, via `platform`; other games: CurseForge only) |
| `GET /categories`, `GET /loaders`, `GET /game-versions` | Filters |
| `GET /files` | Versions/files of a mod. Own throttle (`30,1`): a CurseForge listing costs up to 10 API calls with the panel's key, starts no new page after about 10 seconds (the list is then marked truncated and not cached; a call already started can still run longer), cached 10 minutes per (mod, version) |
| `GET /platforms` | Platforms of a game |

**Server** (`routes/server.php`, `/api/client/servers/{server}/extensions/addonbrowser/…`). The panel's stack lets the owner, root admins and subusers through (anyone else gets 404), and refuses a server it can't act on (409: suspended, installing or failed to install, being transferred or restored, or on a node under maintenance); each action then checks its own permission, on every call. These routes take the game from the server's egg, never from the request.

| Route | Throttle | Permission | Role |
|---|---|---|---|
| `GET /resolve-game` | `60,1` | `file.create` | Game of the server, from its egg tags |
| `GET /server-environment` | `60,1` | `file.create` (empty fields without `file.read` and `file.read-content`) | Detected game version + loader |
| `GET /installed` | `30,1` (own counter) | `file.create` **and** `file.read` (names only without `file.read-content`) | Mods already on this server (the badge) |
| `POST /download` | `20,1` | `file.create` (+ `file.update` if the file exists) | Downloads a file from Modrinth/CurseForge and writes it to the server |
| `GET /modpack-install-available` | `60,1` | owner or root admin (others get `available: false`) | Modpack egg available for the platform, its images, the recommended one, backup slots, the install this user is following |
| `POST /install-modpack` | `5,60` | owner or root admin | Full reinstall with a modpack, through Egg Switch |

Without `file.read`, or for an unsupported game, `/installed` answers `{"enabled": false}` and reads nothing: the response reveals exact filenames. `POST /download` only takes `downloadUrl`; the target folder comes from the game's config, never from the client, and there is no `filename` parameter — the name is the last path segment of `downloadUrl` (see "Download security"). `ServerFiles::exists()` and the `/installed` listing decide whether a directory is missing through its parent (`ServerFiles::directoryIsMissing()`), because Wings answers 500, not 404, for a missing directory; when the node doesn't answer at all, nothing is retried.

**Admin** (`routes/admin.php`, `/api/admin/extensions/addonbrowser/…`): `GET /overview` (`60,1`) and `POST /current-state` (`6,1`). The panel's `admin-api` group refuses non-root users (403) and Application API keys; see "Admin screen & stats".

### Installed-mods progress and panel internals

- Progress of the hash verification batch: `/installed` returns `pending_verification` (files left) and `verification_total` (size of the batch, kept in Redis `addonbrowser:<version>:total:<server uuid>` for the batch's lifetime) to **everyone who has `file.read` on the server**, the same data and the same condition as the badges. In mods mode, the screen re-reads `/installed` every 10 s while `pending_verification > 0`, for 5 minutes at most; past that, the progress bar is hidden. `ExtensionJobProgress` is not used: a snapshot without a permission is private to its creator, and a snapshot permission has to be one the extension declares (`ext.addonbrowser.*`), which would add a subuser permission for no gain.
- A batch is started at most once per server every 2 minutes; the listing is capped at 5,000 files per request for the name step, and 2,000 files (in name order) for the cache step and the batches (the rest counts in `unverified_overflow`). At most 20 collision lines are journaled per request.
- Files abandoned because a streamed read is impossible are reported by **one** warning per batch run (`files` = how many), not one per file. Warnings only show with the log level at `warning` or lower (the default, `error`, hides them).
- **Panel internals relied on** (not documented for extensions, to re-check on every panel update): `Support/ServerFiles` uses the `Pterodactyl\Contracts\Files\*` interfaces; `Support/WingsFileReader` uses `Pterodactyl\Services\Daemon\DaemonConnection::forNode()->request()` with `stream => true` for the bounded reads (hash verification, modpack manifests, the server environment's manifest, the admin listing). It needs PHP's `allow_url_fopen`; without it, these reads answer `unsupported`. The file contracts load a whole file in memory, so `WingsFileReader` **never falls back** to them: if the internal client is missing or changed, it answers `unsupported`, the file is abandoned (30 min) and detection by name and cache carries on. The admin screen's bounded directory listing (`AdminOverviewService::listing()`) uses the same `DaemonConnection` call and answers "unsupported" the same way, without a fallback.
- Tables: `ext_addonbrowser_{mods,mod_files,stats}`; the 1.x tables are copied once by a migration and by `php artisan addonbrowser:legacy-import [--dry-run] [--drop-legacy]` (never dropped without `--drop-legacy`). After a change of the normalizer's rules, a migration recomputes the stored normalized keys (only the ones that changed).

## Game detection

Eggs carry **tags** (nests no longer exist in 2.0). `AddonGameMapService::resolveGameFromEggTags()` / `resolveGameForServer()` match the slugs of the server's egg tags (case-insensitive) with the `egg_tags` of each game in `resources/gameConfig.json`; the first game in file order wins. An unrecognized server isn't handled at all: `resolve-game` returns `game: null, supported: false`, the tab shows a "game not recognized or not supported" message instead of the browser, and `download` replies 422. There's no fallback game. The server routes never read the game from the request; the browsing routes do (they touch no server), and refuse any game that isn't in `gameConfig.json`.

The Addons screen is also gated in `extension.json` (`when.eggTags.any`), which is static: **a new game needs its tag slug in both `gameConfig.json` and the manifest** (a dynamic gate is in `TODO.md`). `gameConfig.json` is read relative to the PHP file and kept in memory for the life of a PHP process: after editing it, publish again (`p:extension:dev`) and restart the queue workers (`php artisan queue:restart`); web requests read it afresh. Besides the keys above, each game has a `label` (shown on screen) and, optionally, `game_versions` (where its list of versions comes from).

Settings are read live (no `config:cache`; `Support\Settings` re-reads them when its copy is older than 5 seconds, so queue workers see a change too): `Settings::string('log_level')`, and `CurseForgeService::isAvailable()` is false without a key (a missing key never fails construction, so Modrinth keeps working; controllers answer 503 for CurseForge calls). The Modrinth token must match `^[A-Za-z0-9_\-.]{8,512}$` (the settings form refuses anything else, and `ExternalApi` ignores an invalid stored value). The log level is `debug`, `info`, `warning`, `error` (default) or `none`; `debug` also logs raw API responses.

**CurseForge game and classes**, declared per game in `gameConfig.json` (`curseforge`: `game_id` — Minecraft 432, Hytale 70216, Palworld 85196 — `mod_class_ids`, optional `modpack_class_id`) and forced server-side, never taken from the client (`resolveCurseForgeClassId()`): Minecraft Mods (6) / Modpacks (4471), Hytale Mods (9137), Palworld's five classes (all of them mods — it has no separate modpack class). A game's class ids are listed by CurseForge's `GET /v1/categories?gameId=…` (entries with `isClass: true`). Modrinth's loader filter also excludes every plugin-platform loader it happens to also tag as mod-compatible (`bukkit`, `paper`, `spigot`, `purpur`, `folia`, `velocity`, `waterfall`, `bungeecord`, `sponge`, `geyser`), plus `datapack` and `java-agent` — addonbrowser only ever deals in mods and modpacks, for every game.

**Game version and loader detection** (`GameVersionService::detectServerEnvironment()`, `GET /server-environment`) reads what's *actually installed*, never the egg's variables (often just `"latest"`): first a modpack manifest if one exists (`packstate.json`'s or `modpack.json`'s `dependencies`, or `manifest.json`/`client.manifest.json`'s `minecraft.version`/`minecraft.modLoaders`), then, failing that, version strings baked into installed library paths (e.g. `libraries/net/minecraftforge/forge/<version>-…`, `libraries/net/fabricmc/intermediary/<version>`) and the loader guessed from which loader-specific library folder exists at all. The manifest is read as a bounded stream (`WingsFileReader`, 2MB and 5 seconds at most, since the request waits for it). Result is cached per server (1 day if both were found, 10 minutes otherwise; the key includes the egg id and the server's `installed_at`, so a reinstall or an egg change refreshes it) and called separately from `resolve-game` so a slow node never blocks the rest of the tab. Without `file.read` and `file.read-content` (it lists folders and reads file contents, like the file manager), nothing is read and both fields are empty.

## Download security

See [the security model](architecture-addonbrowser-addon.md#2-security-model) for the reasoning behind each layer. One behavior not covered there: on any error, the response only ever contains a clean, generic message — the actual exception detail goes to the logs, never to the client. An invalid file name, a host outside the allow-list, a disallowed extension, an unsupported game or a file over 50MB ("File too large (50 MB maximum).") replies 422; a missing permission replies 403 ("You do not have permission to replace this file." when `file.update` is needed); a redirect outside the allow-list, too many redirects or a platform error replies 502; an unreachable node replies 503 ("Service unavailable, please try again later.") and an unreachable download host 503 ("The download platform isn't responding, please try again later."); anything else replies with a generic 500. There's no automatic retry. The download from the CDN has no timeout of its own, so Laravel's default (30 seconds) applies (see `TODO.md`). Overwriting a file that already exists needs `file.update`: the target folder is listed first, and if that listing fails without proving the folder is missing, the download replies 503 rather than risk an overwrite. The body is spooled to a temporary stream (in memory up to 1MB, then on disk) rather than grown as one string.

## Mod reference

Three tables: the two below, written through a single service (`ModReferenceService`), never through raw queries elsewhere, and the statistics table (see "Admin screen & stats").

**`ext_addonbrowser_mods`** — one row per mod, independent of platform: `game` (indexed), `name`, `modrinth_project_id` and `curseforge_project_id` (nullable, **unique across all games**, at least one set). On MySQL/MariaDB, the Modrinth id column uses `utf8mb4_bin` collation rather than the panel's default — two ids differing only by case must never be treated as equal.

**`ext_addonbrowser_mod_files`** — one row per known *file* of a mod (not one row per mod): `game`, `mod_id` (foreign key, cascades on delete), `filename` (exact official name), `filename_key` (normalized name), `size`, `sha1` (char 40), `cf_fingerprint`, `modrinth_version_id`, `curseforge_file_id`, `source` (`download`, `modpack_index`, `hash_lookup`, `search_result`). Indexes: `(game, filename_key)`, unique `(game, sha1)`, `mod_id`. Same binary collation on `filename_key` and `modrinth_version_id`.

**Filename normalization** (`FilenameNormalizer`): turns `sodium-fabric-0.5.8+mc1.20.1.jar` into the stable key `sodium`, plus a `.disabled` flag. Token categories (version patterns, loaders, qualifiers) are grouped per normalizer and selected per game via `installed_detection.normalizer` in `gameConfig.json` (`AddonGameMapService::normalizer()`) — a game with no normalizer declared simply can't write to the mod reference at all (`has()` lets code check this first), rather than falling back to generic rules that could produce a confidently-wrong key. The algorithm works on valid UTF-8 input (case-folding, Unicode-aware digit detection); digits from very recent Unicode scripts may not be recognized by PHP's regex engine, which only affects names no published mod uses. A word glued to a version is cut off before versions are removed (`create-confectionery1.20.1_v1.1.3.jar` → `create-confectionery`, not `create`), unless that word is a loader, a qualifier or `v` (`mc1.20.1` stays a version). No version survives into a key, and a Fabric/NeoForge pair of the same mod (e.g. `lithium-fabric-…` / `lithium-neoforge-…`) produces the same key — that's the point, it's exactly the duplicate that needs catching.

**`ModReferenceService::recordFile($game, $project, $file, $source)`** returns one of `created`, `updated`, `merged`, `unchanged`, `conflict`, `rejected`. Only accepts official API data (name, size, hash) — the normalized key is computed here from the official name, never trusted from a caller. An id that's already set is never overwritten; a project's name is only required to *create* a mod (per-file API responses don't include it). Idempotent on `(game, sha1)`: a known file is never duplicated, only its missing details get filled in. Runs in a transaction with row locks, up to 3 attempts (MariaDB can deadlock two concurrent creations under `REPEATABLE-READ`), plus a second pass on a unique-constraint violation from concurrent writers. Logging and the collision journal never fail or cancel a write.

## Background jobs feeding the mod reference

Three jobs, queue `low`, `$tries = 1` (Pterodactyl's standard queue worker, `pteroq`, runs `--tries=3`; retrying a job here would only delay real server tasks for data that's just a convenience) — every exception is caught and logged, never rethrown.

**`RecordDownloadedModJob`**, dispatched by `download()` after a successful write, for a game with detection enabled and a file whose extension is part of it (`installed_detection.extensions`), with only the game, a query-stripped URL, the SHA1 and the size — never the file's bytes. For Modrinth: a batched `version_files` lookup by SHA1. For CurseForge: the file id is read straight out of the download URL (`/files/<a>/<b>/<name>` → `a × 1000 + b`), then `mods/files`, requiring the official SHA1 and size to match the downloaded bytes exactly before anything is recorded. Either way, if the file turns out to also exist on the other platform with the same SHA1 and size, that platform's id gets attached too.

`ProcessModpackManifestJob` is the third one: see "Modpack installs feeding the mod reference".

**`IndexCurseForgeSearchJob`**, dispatched after a CurseForge search in mod mode, for a game with detection enabled. Builds its payload only from *our own* API response (never trusts anything else), capped at 300 files, deduplicated. Dispatch is deduplicated per page for 10 minutes and rate limited to 10 dispatches per minute per user. Runs in short batches (100 files, ~20s, up to 5 runs), re-querying Modrinth in one batched call per run for any SHA1 still unlinked. Negative results (SHA1 unknown to Modrinth, a Modrinth project that isn't a mod, or a rejected write) are cached for a day, keyed by (game, SHA1, reason), so a replayed search costs no API calls for files already resolved one way or the other.

## `GET /installed` — detection without a hash

(`InstalledModsService`) Recomputed from the real directory listing on every call — never stored, so a deleted file disappears from the badge without anything to reconcile.

1. Resolve the game, require `file.create` then `file.read` on the target server (a subuser with only `file.create` gets `{"enabled": false}` without anything being read, since the response reveals exact filenames the panel wouldn't otherwise show them).
2. List the target folder. Only ordinary files (never directories or symlinks) with a detected extension are kept. The folder's absence is only ever reported as `compatible: false` if it's *proven* by listing the parent folder — Wings returns the same 500 for a missing folder as for several unrelated errors, so any other doubt returns a 503 instead of a false "incompatible".
3. **Name match**: one query (chunked at 500 distinct keys) checks every file's normalized key against the mod reference. A key matching exactly one mod's known files → installed. A key matching several mods' files → no conclusion, logged as a collision (deduplicated to once a day per server and key) — never a guess. Exception (`InstalledModsService::sameMod()`, also used to leave them out of the admin screen's collisions): mods whose names are equal once lowercased, cut into words and stripped of the loader words (`Neo/Forge` = `neoforge`) are one mod on several rows (once per platform, or once per loader); the file is reported installed for all of them (one entry with both ids for a Modrinth-only + CurseForge-only pair). A fork with a word of its own (`Animatica Refabricated`, `ModernFix-mVUS`) stays a collision.
4. **Cache match**: a per-server Redis hash records the outcome of past hash-based verifications (see below), so a renamed-but-known file, or a file already confirmed unrelated to any known mod, doesn't need re-reading.
5. If neither concludes for a file, it may enter a hash-verification batch (next section).

Steps 4 and 5 need `file.read-content` too: their results come from the files' contents, as the panel's file editor would read them. With `file.read` alone, only step 3 runs: no cache read or cleanup, no batch, and `pending_verification` stays 0.

## Hash-based verification

(`VerifyInstalledModsJob`, `WingsFileReader`, `CurseForgeFingerprint`) The fallback for files the name alone can't resolve — most notably real cross-platform naming collisions: *Fabric API* and *Forgified Fabric API* both normalize to `fabric-api`, and *Lithium* / *Lithium Energy* both normalize to `lithium`. A file's SHA1 settles it; the cache then remembers the outcome so the file is never re-read for it.

- Up to 30 unresolved files per batch, smallest first, capped at 50MB each, one batch at a time per server (an atomic Redis reservation prevents two concurrent requests from launching two batches).
- Each file is read once for its SHA1 (checked against the mod reference, then a single batched Modrinth lookup). Files still unresolved get a second streaming read for the CurseForge fingerprint (32-bit, real collisions, trivial to forge — it's only ever used as a search key: a fingerprint match only gets written to the shared mod reference if the official SHA1 and size also match; a fingerprint match with only a plausible name gets a badge for *this server only*, nothing shared).
- Reads are bounded streams (`WingsFileReader`), cut off past 50MB or past the time budget, with the exact byte count cross-checked against the directory listing — a file that changed mid-read is simply abandoned, not half-hashed.
- Runs stay short (~20s) and redispatch with their accumulated state, up to 10 minutes and 40 runs per batch, under a global byte-read budget shared across the whole panel (300MB/minute) and a per-server lock. A batch's `retryUntil` is always set an hour past its real deadline — Laravel fails a job picked up after `retryUntil` *before* even running it, landing it in `failed_jobs`; the real 10-minute limit is enforced inside the job itself.
- Abandoned files (unreachable node/API, an interrupted read) are excluded from new batches for 30 minutes, so a client polling every 10 seconds doesn't keep re-attempting the same doomed read.

**Cache format** (`VerificationCache`, a Redis hash per server): field key is `name|size|modified-time`, value is `{status, sha1, fingerprint?, curseforge_project_id?, checked_at}`. The cache key is prefixed with the extension's own installed version, read fresh on every call — a version bump invalidates everything at once rather than mixing two versions' worth of assumptions. Capped at 2,000 fields per server; past that, the whole key is dropped and rebuilt rather than let an unbounded number of fields accumulate. The key lives 90 days, extended on every read and write.

**Where the state lives**: the verification cache and batch sets use Redis directly (`addonbrowser:<version>:…`, under the panel's Redis prefix); everything else (modpack tracking, deduplication and negative caches, the server environment, CurseForge file lists, journal deduplication, rate limiters, the admin lock) goes through the panel's default cache store, which must support atomic locks (Redis does).

## Modpacks

### Installing a modpack

Minecraft only: it's the only game with modpack egg settings (`modpack_egg_minecraft_modrinth`, `modpack_egg_minecraft_curseforge`) and a CurseForge modpack class (`curseforge.modpack_class_id` in `gameConfig.json`).

**Egg Switch is optional.** There is no `requires.extensions`: with it, the panel would refuse to load Addon Browser at all, mods included, whenever Egg Switch is disabled. `Support\EggSwitchBridge` is the only class that names `EggSwitch\*` classes; it checks that the extension is enabled (`Extensions::isAvailable('eggswitch')`) and that the classes, methods and constants it uses exist (a feature check, not a version check). Everything else asks the bridge, so the extension behaves the same without Egg Switch, just without modpacks.

`ModpackEggs::eggFor()` reads the egg id from the settings and keeps it only if the egg declares the platform's variables (`REQUIRED_VARIABLES`) as editable and viewable by the user (Egg Switch replaces any other variable with its default, and the egg would wipe the server and fail); the egg must also be allowed "for other extensions" in Egg Switch. `GET /modpack-install-available` and `POST /install-modpack` are server routes, reserved to the users Egg Switch accepts (owner or root admin, `EggSwitchScopeService::canSwitch()`); a subuser gets `available: false` and the mode stays hidden.

`POST /install-modpack` checks the (`projectId`, `versionNumber`) pair before anything — format, then one API call that it's really a modpack (of the right game, for CurseForge) and that the version belongs to it, by its `version_number` (the Modrinth endpoint also accepts a version id, which `mrpack-install` refuses) — because the egg's script **wipes the server first**. Availability also requires a server the panel can reinstall (not created with `skip_scripts`). A project or version starting with `-` is refused: the Modrinth egg passes both to `mrpack-install` as positional arguments, which would read them as options. Then `ModpackInstallService::install()` picks the image (the user's choice, or `MinecraftJavaImages`' recommendation from the version's `game_versions`) and the environment, and calls `EggSwitchRequestService::requestReinstallForAddon()`, which does every other check (owner, server name, whitelist, variables, image, node, backup slot, double request). Its exceptions reach the user unchanged. On success the route answers 202 with the request (`data.id`, `data.status`) and the `progress_id` to follow; a user Egg Switch refuses gets 403 ("Only the owner of this server can install a modpack."), an unknown pack or version 422 ("Modpack or version not found on this platform.").

**A trap worth knowing**: `mrpack-install` expects Modrinth's **`version_number`** (e.g. `"13.5.0"`), not the internal version **id** (e.g. `"jmTldfTf"`). The frontend always sends `version_number`; for CurseForge, `versionNumber` is the numeric file id.

The variables passed to the egg are built in `ModpackInstallService::environment()`: `MODRINTH_PROJECT_ID` / `MODRINTH_VERSION_ID` for Modrinth, `PROJECT_ID` / `VERSION_ID` for CurseForge (`VERSION_ID` = the file id, never `displayName`/`fileName`). The CurseForge `API_KEY` is never sent: it's an admin-only variable of the egg, whose `default_value` Egg Switch applies. A CurseForge id such as `007` is normalized (`7`) before it's checked and passed on, so the egg gets exactly what was verified.

### Following the install

- `install()` creates a progress snapshot with `ExtensionJobProgress::begin('addonbrowser', $user)`: a **user** job, not a server one, because while the server installs the panel answers 409 to every server route, its own server-scoped progress route included. It's visible to the requester and root admins.
- `ModpackTracking` keeps the request in the cache per server (Egg Switch request id, platform, requester, progress id; 2 hours), so the screen can show the result after a reload (`current` in `/modpack-install-available`) and the listener can find it.
- `WatchModpackInstallJob` follows the Egg Switch request every 30 seconds, for up to 45 minutes. Egg Switch keeps it `wiping` until the panel reports the end of the reinstall, then `done`/`failed`. The provider also listens to the panel's `reinstall` event (`listenToServerOperations`) and dispatches an immediate capture. `ModpackTracking::claimCapture()` lets only the first of the two capture.
- The progress is marked `completed` once the manifest is captured; indexing goes on in the background. It is also marked `completed` when the capture couldn't run at all (node unreachable, or a game without detection): only a missing manifest marks it failed. A reinstall event is only acted on while the Egg Switch request is installing or done, so a native reinstall during the safety backup doesn't touch the modpack's progress.

### Modpack installs feeding the mod reference

After a modpack install, its mods get recorded from the **manifest the egg's install script leaves on disk** — never by re-downloading the pack.

- `ModpackEggs::manifestsFor()`: `packstate.json` (mrpack-install 0.23+, `hashes` by path) or `modpack.json` (older, `file` by path) for Modrinth, `manifest.json`/`client.manifest.json` for CurseForge.
- Wings reports a finished install even when the egg's script failed, so an install that leaves no manifest at the root is reported as failed, for both platforms: the manifest is the only proof the pack is there.
- The capture lists the server root, reads each manifest that is a regular file of at most 512KB (depth 16) as a bounded stream (`WingsFileReader`), and keeps only the entries it needs (name + SHA1 for Modrinth, project/file id pairs for CurseForge, 1000 at most) for `ProcessModpackManifestJob`.
- That job re-verifies every entry against the official API **and** against the real directory listing (exact name and size) before recording anything — a manifest is writable by the server's owner, so nothing in it is trusted at face value. Mods the manifest lists but that aren't on disk (client-only mods) are skipped, not an error.
- CurseForge entries are checked through `POST /v1/mods/files` and `/v1/mods`, then handed to `IndexCurseForgeSearchJob` with `source = modpack_index`, reusing the same Modrinth-linking and type-checking logic as a search result.

## Admin screen & stats

Read-only. React screen at `/panel/addonbrowser` (root admins), fed by `GET /api/admin/extensions/addonbrowser/overview` (collisions, journal with `?type=`, the journal types, stats, the configured games and the limits shown on screen) and `POST …/current-state` (the on-demand computation, 6/min). `routes/admin.php` is mounted by the panel under its `admin-api` group, which refuses non-root users (403) and Application API keys: the controller does no check of its own and there is no write route. All queries live in `AdminOverviewService`.

- **Collisions**: the same "which key matches more than one mod" query used for the badge, without the same mod on several rows (`sameMod()`, see step 3 above), capped at 100 keys / 5,000 file rows.
- **Journal**: last 200 lines of `storage/logs/addonbrowser-collisions.log` and of its archive (the journal is rotated to `addonbrowser-collisions.log.1` at 1MB), read from the end in 64KB blocks (capped at 256KB per file) so memory use stays flat regardless of file size.
- **Stats**: totals per game and per metric over 7 days, 30 days, and all-time, from the `ext_addonbrowser_stats` table (`day`, `game`, `metric`, `total`, unique on the three; upserted `total = total + n`, a failed write is swallowed, never breaks the caller). Every metric is counted exactly once, at the point the underlying event is final (after a transaction commits, or when a file is actually removed from a verification batch) — never inside `GET /installed` itself. Metrics: `mod_created`, `mod_linked`, `mod_merged`, `conflict_refused`, `file_added_<source>` (one per `source` value) from `ModReferenceService`; `verify_sha1_db`, `verify_modrinth`, `verify_cf_fingerprint`, `verify_cf_match`, `verify_unknown`, `verify_abandoned`, `verify_too_large` from the hash-verification job.
- **Current state** ("Compute" button, a `POST`): walks every server whose egg has a tag listed in `egg_tags` of a game with detection enabled, does one directory listing per server, and classifies files the same way the badge does, with no side effects (nothing written to the cache, the journal, or a job queue). Bounded to 50 servers and a 20-second budget; each listing itself is capped at a few seconds and a 4MB stream, and a lock (60 seconds) allows only one computation at a time for the whole panel: a second request meanwhile answers `busy`.

## External API calls

All requests to Modrinth, CurseForge and the CDNs go through `Support\ExternalApi` — no direct HTTP client calls anywhere else in the extension.

- **Interactive calls** (search, versions, categories): 8s timeout, one retry on a connection failure or timeout only (never on an HTTP error response, which is passed through as-is).
- **Batched job calls** (`version_files`, `projects`, `mods/files`, `mods`, `fingerprints`): their own timeouts (10s, 5s to connect), no retry (jobs have their own time budget).
- **Cached lists**: Modrinth's loaders and Minecraft's versions are cached for 12 hours. An error answer from the platform caches an empty list for as long, so a filter can stay empty for that time; a timeout isn't cached (and `/game-versions` then answers 500). More generally, a failed Modrinth or CurseForge call (search, categories, loaders, versions of a mod) answers 200 with an empty result, not an error (see `TODO.md`).
- **User-Agent**: `pterodactyl-addonbrowser/<version> (<panel host>)`, the format Modrinth's API docs ask for.
- **Modrinth token** (optional, secret setting `modrinth_api_key`): sent only to `api.modrinth.com`. It doesn't raise the rate limit, it just identifies the traffic — give it no write scopes.

## Theme hooks

There are none: the screens use the SDK's components and Tailwind utilities under the extension's prefix (`ab:`), themed by the panel's own theme system. There is no public class-name API to keep stable.

## Known gotchas worth remembering

- **Two error formats.** The panel renders validation errors and every `abort()` as `{"errors": [{"code", "status", "detail"}]}`, while the responses the extension builds itself (`JsonResponse`, e.g. the download errors, `EnsureHasServerAccess`, the modpack errors) are `{"message": ...}` or `{"success": false, "message": ...}`. Use `errorMessage(error)` from `src/client/api.ts`, which reads both (it falls back to the SDK's `httpErrorToHuman`).
- **Account API keys are `identifier` + token.** When testing with `curl`, the Bearer value is the key's `identifier` (prefix `ptlc_` for client keys) followed by the random part — the plain token alone gives 401. Delete the test keys afterwards.
- **A missing throttle prefix shares its rate-limit counter with every other unprefixed route for the same user** (`throttle:N,M` vs. `throttle:N,M,<prefix>` — Laravel's default key is the user alone). Always give every `throttle:` middleware its own prefix, or a permissive route and a strict one end up sharing one counter.
- **Removing the extension erases its settings but keeps its tables** (panel behavior). To erase the data, drop `ext_addonbrowser_*` and delete the extension's rows from the `migrations` table: the panel doesn't, so a reinstall would otherwise not recreate the tables.
- **`Pagination` from the SDK expects a Laravel-style paginated object**; the admin screen uses `Table`'s built-in `pagination` prop instead, over lists the backend already bounds, and the Addons screen has its own Previous/Next buttons (the search is paginated by the platform).
