# Addon Browser for Pterodactyl

**Addon Browser** is a native extension for Pterodactyl Panel 2.0 that adds an **Addons** tab to the server page: search, install and update mods and modpacks from [Modrinth](https://modrinth.com) and [CurseForge](https://www.curseforge.com) without ever touching SFTP.

> **Branches.** `main` (this one) targets Pterodactyl 2.0 and its native extension model. The [Blueprint](https://blueprint.zip/) version for Pterodactyl 1.x lives on the `pterodactyl-1.x` branch. Coming from it? Read [`UPGRADING.md`](UPGRADING.md).

## Features

- **Search & one-click install** for mods on Modrinth and CurseForge, written straight into the server's mod folder.
- **Automatic game detection** from the server's egg tags — nothing to pick manually, the tab adapts itself.
- **"Installed" badges** on search results (Minecraft): the extension recognizes mods already on the server, even the same mod published on both platforms, or renamed by hand — so you don't install the same mod twice under two different filenames (a common cause of a server crashing on boot). Files it can't tell apart by name are checked in the background, with a progress bar.
- **Full modpack installs** (Minecraft only for now), through the companion [Egg Switch](https://github.com/Alexander3312/eggswitch) extension if it's installed: the server is reinstalled with the pack, after a destructive-action confirmation and an optional backup.
- **Read-only admin screen** (Admin → Addon Browser): the configured games, naming collisions between known mods, a journal, usage statistics, and the current state of each server, computed on demand.

## Supported games

Minecraft (Modrinth + CurseForge), and the CurseForge-only games Hytale and Palworld. Only Minecraft has been tested end-to-end so far — the per-game filtering itself is the same for every game, so the right mods should still show up for the others. The "Installed" badges are currently Minecraft-only.

Modpacks are Minecraft-only for now: other games get mods, but no "Modpacks" mode.

## Requirements

- Pterodactyl Panel 2.0 (currently in beta) and PHP 8.3; `extension.json` has the exact versions.
- A running queue worker (`pteroq`) — the installed-mods detection works in the background.
- Redis.
- PHP's `allow_url_fopen` turned on (the background checks read files from the server as a stream).
- Outbound HTTPS to `api.modrinth.com`, `cdn.modrinth.com`, `api.curseforge.com` and `edge.forgecdn.net` (plus the CurseForge download hosts it redirects to).
- A free [CurseForge API key](https://console.curseforge.com/) to search CurseForge. Without one, only Modrinth is offered.
- Optional: a personal Modrinth token (not required, it only identifies your traffic).
- Your eggs must carry the tag of their game (`minecraft`, `hytale`, `palworld`): the **Addons** tab only shows on servers whose egg has one.
- Optional, for modpack installs: [Egg Switch](https://github.com/Alexander3312/eggswitch) 2.0 or later, and modpack eggs — see [Modpacks](#modpacks).

## Installation

1. Get a `.pteroext` package: download a release, or build one from this repository (see [`DEVELOPMENT.md`](DEVELOPMENT.md#developing--testing)).
2. **Admin → Extensions → Install**, choose the file and tick *Enable after install* — or, from the panel root:

   ```bash
   php artisan p:extension:install /path/to/addonbrowser.pteroext --enable
   ```

3. Open **Admin → Extensions → Addon Browser** and enter the CurseForge API key (and optionally the Modrinth token and the log level). The keys are stored encrypted and shown masked.
4. Make sure your queue worker is running — the installed-mods badge won't appear without it.

Users must reload the panel to see the new tab.

## Updating

Install the new package the same way (from the command line, add `--replace`). The extension stays enabled, and the panel applies the database changes and restarts the queue workers by itself.

**Coming from the Blueprint version (Addon Browser 2.0.x, for Pterodactyl 1.x)?** The settings must be entered again, the eggs must be tagged, and a few rules changed: everything is in [`UPGRADING.md`](UPGRADING.md). The mod reference (the database of known mods) is copied over automatically.

## Modpacks

Minecraft only. The server's owner (or a root admin) can replace the whole server with a modpack, in the "Modpacks" mode of the Addons tab. It's a full reinstall: every file of the server is deleted, with an optional safety backup first. Without the setup below, the Modpacks mode simply stays hidden.

1. Install and enable the [Egg Switch](https://github.com/Alexander3312/eggswitch) extension, version 2.0 or later.
2. Create (or reuse) one modpack egg per platform. Its install script must **wipe the server first**, then install the pack from these variables, which must be editable and viewable by the user:
   - **Modrinth**: `MODRINTH_PROJECT_ID` and `MODRINTH_VERSION_ID` (the version *number*, e.g. `13.5.0`, not the internal version id), typically with [`mrpack-install`](https://github.com/nothub/mrpack-install). `mrpack-install` releases are published as `.tar.gz` archives: the egg must download and unpack the archive, not a bare `mrpack-install-linux` binary.
   - **CurseForge**: `PROJECT_ID` and `VERSION_ID` (the numeric CurseForge file id). Keep the CurseForge API key as an admin-only variable of the egg (`API_KEY`): the extension never sends it.

     The easy way: import the community [CurseForge Generic egg](https://github.com/pelican-eggs/minecraft/tree/main/java/curseforge) from pelican-eggs. It already uses these variables, keeps `API_KEY` hidden from server owners, and leaves the manifest the extension reads. The only change it needs is the wipe, added at the very top of its install script, right after `#!/bin/bash`:

     ```bash
     find /mnt/server -mindepth 1 -delete
     ```

     Then set your CurseForge API key in the egg's `API_KEY` variable.
3. Give both eggs the `minecraft` tag, so the Addons tab keeps working on a reinstalled server.
4. In Egg Switch's admin screen, add both eggs to its list with **"for other extensions"** ticked.
5. Put their ids in **Admin → Extensions → Addon Browser** (*Minecraft modpack egg (Modrinth)* / *(CurseForge)*). An egg's id is the number in its address in the admin area (`/panel/eggs/<id>`). Empty means off for that platform; an egg that lacks the variables above is ignored.

When a modpack is installed, the extension pre-selects the right Java version for it. This works if the egg's Docker image labels start with `Java <n>` (e.g. `Java 21 (MC 1.20.5 - 1.21.x)`); otherwise there's simply no pre-selection. Which Minecraft versions need which Java is a list in `src/Support/MinecraftJavaImages.php`, updated by hand when a new Minecraft release moves to a newer Java.

The pack itself is downloaded and unpacked by the egg's install script, not by the extension. While the server reinstalls, the panel shows its own installer page; afterwards, the Addons tab shows the result. For the "Installed" badge to recognize the pack's mods right away, the egg should leave the pack's manifest at the server root: `packstate.json` or `modpack.json` (what `mrpack-install` leaves) for Modrinth, `manifest.json` or `client.manifest.json` for CurseForge. Without it, the mods are still recognized later, just more slowly.

## Uninstalling

`php artisan p:extension:remove addonbrowser` (or the **Remove** button). The extension's files and **its settings** are deleted (the keys and egg ids must be entered again after a reinstall); **its database tables are kept**, so the mod reference (the database of known mods) isn't lost. To erase that data too, drop the `ext_addonbrowser_*` tables and delete their rows (`2026_…_addonbrowser_…`) from the panel's `migrations` table.

## Adding or tweaking a game

Everything about a game lives in **`resources/gameConfig.json`**: its platforms, loaders, allowed file extensions, target folder, egg tags, installed-mods detection settings and CurseForge ids. A new game also needs its egg tag in `extension.json` (`when.eggTags`), so the tab shows on its servers. Details in [`DEVELOPMENT.md`](DEVELOPMENT.md#game-detection).

## Developing & local testing

See [`DEVELOPMENT.md`](DEVELOPMENT.md) for how the extension works, how to build and test it (on a dedicated development panel), [`architecture-addonbrowser-addon.md`](architecture-addonbrowser-addon.md) for the reasoning behind every non-obvious decision, and [`TODO.md`](TODO.md) for known gaps. Most of the code was written with heavy AI assistance (Claude).

## Contributing

Issues and pull requests are welcome — I'm still fairly new at this, so bear with me. Read `DEVELOPMENT.md` and `architecture-addonbrowser-addon.md` first if you're touching the installed-mods detection or the modpack flow — both carry non-obvious safety rules.

## License

Copyright (C) 2026 Alexander3312. Based on [BluePrint-Free-Plugins-Extension](https://github.com/fernsehheft/BluePrint-Free-Plugins-Extension) by fernsehheft. Licensed under the GNU GPLv3 — see [`LICENSE`](LICENSE).

## Acknowledgements

Based on [BluePrint-Free-Plugins-Extension](https://github.com/fernsehheft/BluePrint-Free-Plugins-Extension/tree/main) by fernsehheft, heavily modified.

- Modrinth API & team
- The Pterodactyl contributors
- Blueprint Framework maintainers
- Everyone else who’s pitched in along the way!
