# Upgrading from the Blueprint version (1.x)

Addon Browser 3.0 is a native extension for Pterodactyl Panel 2.0. It replaces the Blueprint extension for Pterodactyl 1.x (Addon Browser 2.0.x, on the `pterodactyl-1.x` branch), called "1.x" on this page. This page lists everything that changes for administrators and users, and what to do about it.

## Before you start

- **Blueprint is no longer used.** The extension is installed with the panel's own extension system (`php artisan p:extension:install`, or Admin → Extensions). See [Installation](README.md#installation).
- **Requirements**: Pterodactyl Panel 2.0, PHP 8.3, Redis, a running queue worker (`pteroq`), and PHP's `allow_url_fopen` turned on (the hash verification of installed mods, the game version detection, the modpack manifest capture and the admin screen's listing read files from Wings as a stream).
- **Egg Switch**: modpack installs need the 2.0 version of the [Egg Switch](https://github.com/Alexander3312/eggswitch) extension (2.0 or later). Without it, everything else works and the "Modpacks" mode is hidden.
- **1.x leftovers**: once the 3.0 extension works, the 1.x `config/addonbrowser.php` and the `.env` keys below can be removed from the panel.

## Settings

The `.env` keys are no longer read and are **not migrated**: enter them again in **Admin → Extensions → Addon Browser**.

| 1.x (`.env`) | 3.0 (Admin → Extensions → Addon Browser) |
|---|---|
| `CURSEFORGE_API_KEY` | CurseForge API key |
| `MODRINTH_API_KEY` | Modrinth API token |
| `ADDONBROWSER_MINECRAFT_MODPACK_EGG_MODRINTH` | Minecraft modpack egg (Modrinth) |
| `ADDONBROWSER_MINECRAFT_MODPACK_EGG_CURSEFORGE` | Minecraft modpack egg (CurseForge) |
| `ADDONBROWSER_LOG_LEVEL` | Log level |

- Changes take effect within a few seconds, queue workers included: there is no `php artisan config:cache` step any more.
- The two keys are stored encrypted and shown masked. Leaving a key field empty keeps the stored key, so a saved key can't be cleared from the form.
- The Modrinth token must look like a token (letters, digits, `_`, `-` and `.`, 8 to 512 characters), and the egg ids must be whole numbers: the form refuses anything else.
- The CurseForge key is now optional: without it, CurseForge is simply not offered and Modrinth keeps working (in 1.x a missing key broke every route). For a CurseForge-only game such as Hytale or Palworld, the tab then says that no source is available.

## Data

- **Tables are renamed** from `addonbrowser_*` to `ext_addonbrowser_*`, with the same columns.
- **The 1.x data is copied automatically** the first time the extension is enabled: if the 1.x tables exist and the new ones are empty, their rows are copied with their ids, in one transaction (the mods and their files together, or not at all). The 1.x tables are never dropped automatically.
- `php artisan addonbrowser:legacy-import --dry-run` shows what would be copied, and `php artisan addonbrowser:legacy-import` replays the copy (it does nothing if the data is already there). `--drop-legacy` drops a 1.x table only once every one of its ids is in the 3.0 table, after asking for confirmation. A mod merged with another since the upgrade no longer has its row, so the 1.x mods table is then kept: check it, then drop it by hand.
- **The verification cache is rebuilt**: its Redis keys are tied to the extension's version, so the hash verification of each server's mods runs again once after the upgrade. The old keys expire on their own.

## Games and where the Addons tab appears

- **Games are matched by egg tag, not by nest**: nests no longer exist in 2.0. Give each egg the tag of its game (`minecraft`, `hytale` or `palworld`), modpack eggs included, or the tab won't show on its servers.
- **`gameConfig.json` moved** to `resources/gameConfig.json`, and `nest_names` becomes `egg_tags`. A game you added yourself also needs its tag in `extension.json` (`when.eggTags`).
- **The tab only shows on servers of a supported game.** In 1.x it showed on every server, with a "not supported" message for the others.
- **The tab only shows to users with the `file.create` permission** on the server.

## Permissions and limits

Some rules are stricter than in 1.x:

- **Pre-selecting the server's game version and loader needs `file.read` and `file.read-content`** (it lists the server's folders and reads its manifests, as the file manager would). Without them, the filters simply start unselected.
- **Recognizing mods by their contents (hash verification) needs `file.read-content` as well as `file.read`**, since a hash is computed from a file's contents. With `file.read` alone, the "Installed" badge only comes from file names.
- **Replacing a file that already exists needs `file.update`**, as in the panel's file manager. `file.create` alone only adds new files. If the mods folder can't be listed to check this, the download is refused (503) rather than risking an overwrite.
- **Modpacks are reserved to the server's owner and root admins**, the users Egg Switch accepts. Subusers no longer see the mode at all, instead of getting an error at install time. Modpacks are also only offered on a server the panel can reinstall.
- **The modpack egg's variables must be editable and viewable by the user** (`MODRINTH_PROJECT_ID` and `MODRINTH_VERSION_ID`, or `PROJECT_ID` and `VERSION_ID`). An egg with admin-only variables is ignored: Egg Switch would reset them to their default and the install would fail.
- **Rate limits are counted separately**: browsing 60 requests per minute, a mod's versions list (`/files`) 30 per minute (a CurseForge listing can cost several API calls), and the server reads (game, environment, modpack availability) 60 per minute. In 1.x all of these shared one 60-per-minute counter. The admin screen is now limited too (60 per minute, 6 computations per minute).
- **Requests are validated more strictly**: the game must be one of `gameConfig.json`, a project id must have the platform's format, and a Modrinth modpack project or version can't start with `-`.
- **The modpack manifest captured after an install is read up to 512KB** (2MB in 1.x). The game version detection still reads manifests up to 2MB.
- **A server the user can't access answers 404**, from the panel's own server routes, instead of 403 or 422.
- **Two-factor authentication and session checks** are enforced by the panel itself: the 1.x middleware for them is gone.

## API

For anyone calling the routes directly:

- Browsing moved from `/extensions/addonbrowser/…` to `/api/client/extensions/addonbrowser/…`, with a new `GET /platforms`.
- Server actions moved to `/api/client/servers/{server}/extensions/addonbrowser/…`: the server is in the path instead of a `serverUuid` parameter.
- `modpack-install-available` is now a server route (it took a `game` in 1.x and answered for the whole panel); it also returns the backup slots (`backup_limit`, `backup_used`, no longer in `resolve-game`) and the install being followed (`current`). `POST /install-modpack` answers `{data: {id, status}, progress_id}` instead of the whole Egg Switch request.
- **Account API keys** (client keys) can call these routes, like any other client route of the panel. Application API keys can't.

## Interface changes

**Layout**
- The screens are built from the panel's own components and follow its theme: colours, fonts and corners come from the active theme instead of the fixed styling of 1.x. The layout stays close to 1.x: a header with the title, the "Powered by" line (now a link to the source's site) and the game, then the search, then the filters, then the results.

**Search and filters**
- The Modrinth and CurseForge buttons and the Mods/Modpacks buttons are in the header, as in 1.x. CurseForge only appears once its API key is set. Changing the source or the mode keeps your search text.
- The search box also names the mode ("Search Modrinth mods…" instead of "Search Modrinth addons..."). The "Updated" sort is now "Recently updated", and the menus start on "Any version", "Any loader", "Any category" and "Browse by: all".
- The filters ("Browse by" for CurseForge, Category, Loader, Game version, Sort by) are in their own block, opened by the "Filters" button, as in 1.x. Whether that block is open is remembered in your browser. Its summary line shows only while it's folded, also lists the category and "Browse by" choices, and says "All versions" / "All loaders" when nothing is chosen.
- Results stay on screen, dimmed, while a new page or a new search loads. The page buttons ("Previous", "Page N of M", "Next") only show when there is more than one page.
- New messages: "No mod found." or "No modpack found." for an empty search, "This server has no mods folder" instead of "Server not compatible with mods", and a message when no source is available for the game.
- Errors that the extension itself reports (invalid request, rate limit, missing CurseForge key, unreachable node) are shown where they happen, and download results are toasts ("Saved to …"), instead of a browser `alert()`. An outage of Modrinth or CurseForge still shows as an empty result, as in 1.x.

**Cards**
- The author shows as "by …" (hidden when unknown), and downloads in short form ("1.2M downloads") instead of "1234.5k". A mod without an icon gets an empty square instead of an image loaded from an outside placeholder site.
- With `file.read`, the "Installed" badge appears as soon as a download ends, before the background detection knows the file (Minecraft).

**Versions dialog**
- A mod's CurseForge file list is cached for 10 minutes, so a file published in the meantime can take that long to appear.
- It shows each file's game versions, loaders and size, and the downloads only when the platform gives them. Its subtitle names the source and says what the choice does ("Choose a version to download into the mods folder.").
- "Reinstall" is offered only for an enabled copy (a `.disabled` copy keeps its name, so a download adds a new file). A disabled button says why: the author allows no download outside CurseForge, or `file.update` is missing.
- The beta/alpha checkbox is a switch ("Show beta and alpha versions"), the empty-list and "most recent files only" messages are reworded, and the buttons say "Done" and "Failed" instead of "Success" and "Error". The installed version is still outlined (only an enabled copy: a `.disabled` one has just its badge), and every version still has its type badge (Release, Beta or Alpha).

**Mods folder check**
- The verification shows "X of Y done" with a progress bar.

**Modpacks**
- The confirmation is titled "Install …?" and its button "Reinstall with this modpack"; the typed server name is compared without surrounding spaces.
- The safety backup is ticked by default. Without a free slot, it says whether the server has no slot or all of them are used. The backup slots are read when the dialog opens.
- If modpacks turn out to be unavailable for the chosen source, the dialog says so and doesn't let you confirm.
- Instead of an "Install started" dialog, a toast and a progress box follow the install on the page, also after a reload (for the user who started it and root admins), until the pack is in place. The tab's data refreshes by itself when the panel reports the end of the reinstall; the panel's own installer page may need a reload.
- `packstate.json`, the manifest recent `mrpack-install` versions leave, is recognized along with `modpack.json`.

**Admin screen**
- The overview is a native page with its own entry (Admin → Addon Browser); Admin → Extensions → Addon Browser now holds the settings.
- It adds the list of configured games. The collisions, journal and current-state lists are paginated, and the journal type filter is a menu (changing it no longer discards a computed current state).
- Smaller changes: empty lists say "No collision in the mod reference.", "The journal is empty.", "No event recorded yet." and "No server of a game with detection enabled.", the collisions column is "Mods" instead of "Mods and known files", collision file sizes in KB/MB, the totals above the current-state table instead of a footer row, "Context" instead of "Details" in the journal, and a spinner instead of "Computing…".

## Removed

- **Theme class names**: 1.x put stable `addonbrowser-*` classes on every element for theme addons. The 3.0 screens are styled by the panel's theme system, so these classes are gone.

## Uninstalling

`php artisan p:extension:remove addonbrowser` keeps the database tables, but **erases the settings** (the keys and egg ids must be entered again after a reinstall). To erase the data as well, drop the `ext_addonbrowser_*` tables and delete their rows (`2026_…_addonbrowser_…`) from the panel's `migrations` table, otherwise a reinstall won't recreate them. The 1.x tables, if you kept them, can be dropped with `addonbrowser:legacy-import --drop-legacy` before removing the extension.
