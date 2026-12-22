# TODO / Known limitations

Things that are known to be missing, incomplete, or worth revisiting. Written for the 3.0 extension (`main` branch, Pterodactyl 2.0); "1.x" means the Blueprint version (Addon Browser 2.0.x, for Pterodactyl 1.x). Not a promise of when (or whether) any of these will happen — just a place to keep track instead of losing them in commit messages.

## The Addons tab is gated statically

`when.eggTags` in `extension.json` is fixed at publish time, so a new game needs its tag in both the manifest and `resources/gameConfig.json`, and an administrator cannot turn a game off without editing the manifest. A dynamic gate (`when.runtime` plus a `visible` predicate reading `server.attributes.egg_tags`, and possibly an admin setting per game) would make `gameConfig.json` the single source of truth. It's static for now; a pull request is welcome.

## Settings are not migrated from the Blueprint version

The 1.x `.env` values (`CURSEFORGE_API_KEY`, `MODRINTH_API_KEY`, `ADDONBROWSER_LOG_LEVEL`, and the two modpack egg ids) are not read: they must be entered again in Admin → Extensions (see [`UPGRADING.md`](UPGRADING.md)). The tables are imported automatically (`addonbrowser:legacy-import`); the settings are not, since importing them would mean reading the panel's `.env`, which an extension has no business doing.

## Backend has no automated test suite

The frontend has Vitest specs (`src/client/**/*.spec.ts(x)`, run by `npm test` and by CI). The PHP side has none: routes, jobs and services are verified by hand (see [`DEVELOPMENT.md`](DEVELOPMENT.md#developing--testing)), and nothing re-runs automatically after a backend change. A pull request adding PHPUnit or Pest tests is welcome.

## Server plugins (Paper, Spigot, Bukkit…) aren't supported

The extension currently only handles mods and modpacks, and plugins are filtered out along the way. **I don't plan to work on this myself, but a pull request adding it is very welcome.** Some pointers for whoever picks it up:

- Modrinth: searches are currently restricted to `project_type:mod`/`modpack`, and `ModrinthService::getLoaders()` drops every loader that supports `plugin` (Paper, Spigot, Purpur, Velocity…).
- CurseForge: `curseforge.mod_class_ids` in `gameConfig.json` currently only lists the mods classes (Minecraft's "Bukkit Plugins" class, 5, is excluded), and `MOD_LOADER_TYPES` leaves out `cauldron`.
- Downloads: each game currently has a single `target_folder` in `gameConfig.json` (`mods` for Minecraft), while plugins usually go to `plugins/`.
- Installed-mods detection currently only knows mod filenames; plugins would need their own rules (a normalizer in `FilenameNormalizer::TOKENS`).

## Several `pteroq` workers: a hash verification follow-up can still be dropped

The hash verification of installed mods runs as a chain of jobs (one run, then a follow-up job), guarded by a `WithoutOverlapping` lock that drops a duplicate instead of releasing it. The follow-up is dispatched with a 3-second delay (`VerifyInstalledModsJob::FOLLOW_UP_DELAY`), so a second worker doesn't pick it up while the run that dispatched it still holds the lock. If a run ever takes longer than that to return after dispatching, the follow-up is **discarded**: the batch is then never finished, its files stay "pending" until the batch expires **after 10 minutes** (`VerificationCache::PENDING_TTL`), and nothing is lost (the files are verified by a later batch). Releasing the follow-up for a few seconds instead of dropping it would close the gap entirely. A pull request is welcome.

## CI has no backend tests

The CI (described in [`DEVELOPMENT.md`](DEVELOPMENT.md#developing--testing)) type-checks, tests and builds the frontend, lints the PHP and checks `gameConfig.json` (structure, known normalizers and version providers, egg tags equal to the manifest's `when.eggTags`). Still missing:

- **PHPUnit/Pest tests** for authorization (anonymous 401 / no access to the server 404 / missing permission 403 / allowed) and for the download protections (host allow-list, redirects, size).
- **`p:extension:doctor`**: it needs a booted panel (a full `composer install` of the panel, an `APP_KEY`, a database driver that fails cleanly such as in-memory SQLite, and the built `dist/`), so it is only run locally for now. A pull request adding either is welcome.

## `gameConfig.json` has no admin UI

Adding or tweaking a game means editing `resources/gameConfig.json` (and the manifest's egg tags) and republishing the extension — there's no screen for it. The admin screen that does exist (read-only) lists the games as configured, and covers the mod reference (collisions, journal, stats, current state). A pull request is welcome.

## Hytale and Palworld are configured but untested end-to-end

Minecraft is the only game that has been tested through the whole flow (search, download, installed-mods detection). The per-game filtering logic is the same for every game, so Hytale and Palworld *should* work for search and download, but this hasn't been confirmed for either yet. They currently have no installed-mods detection (no `installed_detection` block in `gameConfig.json`), so they get no "Installed" badge; a pull request adding a normalizer for them is welcome.

## Loader mismatch isn't flagged

The installed-mods detection recognizes a mod by content/name, not by loader. A Forge build of a mod copied onto a Fabric server is recognized as "installed" with no warning that it's the wrong loader. Detecting the mod and detecting whether it's the *right* variant for this server are two different problems; only the first one is currently solved. A pull request is welcome.

## Modpacks installed before or outside the extension aren't indexed

Indexing a modpack's mods (from the manifest the modpack egg leaves on disk) only happens right after an install made through the extension, so a modpack installed earlier, or outside the extension, isn't indexed. Its mods only get recognized as they're found some other way (a direct download, a CurseForge search result, or the hash-based verification pass reading the files). No retroactive indexing command exists yet. A pull request is welcome.

## Modpack eggs aren't shipped

The eggs modpack installs rely on (a Modrinth modpack egg running `mrpack-install`, and a CurseForge modpack egg) aren't currently part of this repository: modpack installs only work after importing or creating such eggs and setting their ids. The extension does check that a configured egg declares the expected variables, but not what its install script actually does. The setup that works is described in the README's [Modpacks](README.md#modpacks) section. A pull request shipping ready-made eggs is welcome.

## No progress during the reinstall itself

While a server installs, the panel replaces every server page, the Addons tab included, with its own "Running Installer" page, and answers 409 to the server routes. The modpack progress is therefore only visible before the reinstall (safety backup) and after it. The panel can keep its "Running Installer" page on screen after the end until the page is reloaded; that comes from the panel, not from the extension.

## Java recommendation thresholds are hardcoded

`MinecraftJavaImages::THRESHOLDS` (which Minecraft versions need Java 8, 16, 17, 21, and `FALLBACK_LABEL` = Java 25 beyond that) is a hand-maintained list. When a new Minecraft release requires a newer Java, it has to be edited in code. It also relies on the target egg's Docker image labels starting with `Java <n>`: an egg labelled differently gets no recommendation. A pull request is welcome.

## Modrinth categories are hardcoded

`ModrinthService::getCategories()` returns two lists copied by hand from `GET /v2/tag/category` (19 mod categories, 10 modpack categories). If Modrinth adds or renames a category, the "Category" filter won't show it until the code is updated. Reading the list from the API and caching it for a few hours, the way loaders and game versions already are, would keep it current. A pull request is welcome.

## Modpacks are Minecraft-only

Other games get mods but no "Modpacks" mode. Supporting modpacks for another game needs a modpack egg for it (its id, as a setting like `modpack_egg_minecraft_modrinth`), its CurseForge modpack class (`curseforge.modpack_class_id` in `gameConfig.json`), the environment variables that egg expects (`ModpackInstallService::environment()`, `ModpackEggs::REQUIRED_VARIABLES`), and, for the installed-mods badge, the manifest that egg leaves on disk (`ModpackEggs::manifestsFor()`). Only the modpack class is in `gameConfig.json` so far. A pull request is welcome.

## Re-downloading a known mod still calls the platform API

After every download, `RecordDownloadedModJob` asks the platform about the file (Modrinth `version_files`, or CurseForge `mods/files` plus a Modrinth lookup to link both platforms) before writing to the mod reference — even when that exact file is already there. Nothing gets duplicated (`recordFile()` returns `unchanged`), but it costs one or two pointless API calls per re-download. A cheap shortcut: look the SHA1 up in the mod reference first (`findFilesBySha1()`) and stop if the file is already known *with the id of the platform it was downloaded from*. The API call is still needed when the file is only known from the other platform: that's how a mod gets its second id. A pull request is welcome.

## Game detection depends on the egg tag

An egg without the tag of a supported game never gets the Addons tab, and an egg with it always does. That includes an egg that manages its own mods (a full modpack egg): leave the tag off such an egg, or accept that users can still add mods to `/mods`. There is currently no per-server or per-egg override beyond tags. A pull request is welcome.

## Filename checks are written three times

A mod filename is checked in three places, each with its own rules: the download (`ServerAddonController::download()`, name taken from the platform's URL), `WingsFileReader::path()` (name taken from the Wings listing, before a file is read for hash verification) and `InstalledModsService::filterEntries()` (which files of the listing are shown). Names in the listing can be chosen by the server's users, so they are never trusted: whatever `filterEntries()` lets through, `WingsFileReader::path()` is the check that decides whether a file is read, and it refuses separators, control characters, invalid UTF-8 and names over 255 bytes (a file it refuses is listed, never read, and stays "unverified"). The three differ on details with no consequence: `filterEntries()` doesn't reject control characters, and the download accepts the DEL character (`0x7F`), which `WingsFileReader::path()` refuses. No published mod has such a name. A single shared check (one function used by all three) would keep them from drifting apart. A pull request is welcome.

## The modpack egg is loaded five times per availability check

`GET /modpack-install-available` calls `ModpackInstallService::isAvailable()`, `dockerImages()` and `recommendedDockerImage()`. Each of them loads the configured egg with its variables (`ModpackEggs::eggFor()`), and `dockerImages()` also goes through `isAvailable()`, so the egg is loaded five times (ten SQL queries) each time the modpack dialog opens. Loading the egg once in the controller and passing it to the three methods would remove the repeats; a static cache would not be a good fit (it would outlive a settings change inside a long-running queue worker). A pull request is welcome.

## Queued jobs after the extension is disabled

Background jobs (hash verification, mod reference indexing, modpack follow-up) that are still queued when the extension is disabled are not cancelled. The panel only autoloads enabled extensions and restarts the queue workers on every enable/disable, so these jobs fail when the worker tries to unserialize them: nothing of the extension runs, but they show up in `failed_jobs`. Re-enabling the extension before the worker reaches them lets them run normally (a hash verification job built by another version of the extension gives up by itself). A pull request is welcome.

## The mods folder check isn't shown again for a new batch after 5 minutes

The Addons tab follows a hash verification for 5 minutes at most, then hides its progress bar. If a new batch starts while the previous one is still being reported (the count of files left never drops to zero in between, for example after a download), the bar stays hidden and the tab doesn't follow the new batch; reopening the tab shows it again. Resetting the 5 minutes when the batch's size grows would fix it. A pull request is welcome.

## A Modrinth or CurseForge outage looks like an empty result

When a call to Modrinth or CurseForge fails (search, categories, loaders, a mod's versions), the backend logs it and answers with an empty result, so the user sees "No mod found." or an empty filter rather than an error. Modrinth's loaders and Minecraft's versions are cached: an error answer from the platform caches an empty list for 12 hours (a timeout isn't cached, and `/game-versions` then answers 500). Answering 503 (and not caching failures) would let the screen say what's going on. A pull request is welcome.

## A download from a slow CDN can outlast the browser

The file download itself (`ExternalApi::download()`) has no timeout of its own, so Laravel's default of 30 seconds applies, while the browser gives up after 20 seconds: on a very slow CDN, the user can see a failure for a file that is still being written. A shorter, explicit timeout would keep both in step. A pull request is welcome.

## Download URLs with an explicit port are accepted

The download checks the URL's scheme and host against the allow-list, but not its port or credentials, so `https://cdn.modrinth.com:6379/…` is fetched. The host is still the platform's CDN, so this can't reach an internal address; rejecting a port, a user or a password in the URL (and in every redirect) would make the check exact. A pull request is welcome.

## The Modrinth modpack project goes to the egg as typed

A Modrinth modpack install is checked against the API with the project as given (an id or a slug), and the egg then receives that same value and resolves it again during its install script. Passing the canonical project id returned by the check would remove the second resolution. A pull request is welcome.

## Changing the source resets the game version

Switching between Modrinth and CurseForge selects the server's game version again, even if the user had picked another one. Keeping the user's choice across sources would be friendlier. A pull request is welcome.

## A disabled download button only explains itself in a tooltip

When a version can't be downloaded (no downloadable file, or `file.update` missing to replace a file), the button is disabled and the reason is only in its `title`, which keyboard and screen-reader users don't get. Showing the reason as text in the row would fix it. A pull request is welcome.

## Every node error during a download is reported as "Service unavailable"

The download answers 503 "Service unavailable, please try again later." for any error coming from Wings, including a server busy with another operation or a full disk. Passing the panel's own status and message on would tell the user what to do. A pull request is welcome.

## No way to recompute the normalized keys on demand

The stored normalized keys are recomputed by a migration when the normalizer's rules change, so an upgrade needs nothing more. A "Recompute keys" button on the admin screen (next to the collisions) would help after a manual `addonbrowser:legacy-import`, which copies keys computed with older rules, or after restoring a backup: it would only rewrite the keys that changed, without merging anything or calling an API. A pull request is welcome.

## Same mod split over two rows, under different names

Two rows of the same mod (one with only a Modrinth id, one with only a CurseForge id, no shared file known yet) count as one in the detection when their names match once loader words are removed. When the names differ (an author prefix on one platform, for example), the key stays a collision until a shared file links them. Linking them by looking up a few more of their files on the other platform would end it, at the cost of extra API calls. A pull request is welcome.

## The admin screen's current state always covers the same servers

`AdminOverviewService::currentState()` computes at most `MAX_SERVERS` (50) servers, always the lowest ids. On a panel with more servers of a supported game, the others are never computed (the screen shows how many were left out). An offset or a "next servers" button would let an administrator walk through all of them. A pull request is welcome.
