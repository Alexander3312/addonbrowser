# Architecture — Addon Browser (`addonbrowser`)

Why the extension is built the way it is: the decisions that needed making, and the reasons behind them. The current implementation details live in `DEVELOPMENT.md`, known limitations in `TODO.md`, and what changed since the 1.x Blueprint version in `UPGRADING.md`.

---

## 1. Goal

Let a server's owner (or an authorized subuser) browse and install mods from Modrinth or CurseForge straight from the panel, without SFTP. The server's game is detected automatically from its egg's tags. The server's owner or a root admin can also install a whole modpack, through Egg Switch (section 6).

---

## 2. Security model

Three authorization levels:

**Level 1, browsing routes** (`/search`, `/categories`, `/loaders`, `/files`…): the panel's authentication plus `EnsureHasServerAccess` — the user must have access to at least one server (owner or subuser), or be a root admin. These routes touch no server data, they just relay a search to a public third-party API; without this level, an account with no server at all could use them as a relay to Modrinth and CurseForge, with the panel's CurseForge key. They are throttled per user (`60,1`, and `30,1` for `/files`, whose CurseForge listing costs several API calls) so abuse can't burn through the API quota shared by the whole panel.

**Level 2, routes tied to a specific server** (`resolve-game`, `server-environment`, `installed`, `download`, and the two modpack routes): the panel mounts them under its own server stack, which lets the owner, root admins and subusers through and refuses a server it can't act on (suspended, installing, being transferred…); then each action checks its own permission (`$request->user()->can(...)`) on every call — never cached, never inferred from a previous call. The mod routes need `file.create`; `installed` also needs `file.read`, the environment detection reads nothing without `file.read` and `file.read-content` (it reads manifests' contents), and `download` needs `file.update` when the target file already exists. The modpack routes are reserved to the users Egg Switch accepts (section 6).

The extension reuses the panel's own permissions rather than inventing one: writing a mod is the same permission as writing a file in the file manager (`file.create`), and revealing the names of the files already there is `file.read`. A custom subuser permission would add a checkbox for no gain. A modpack install is a much heavier action (wipe + reinstall), so it is gated more strictly: owner or root admin only, plus typing the server's name.

**Level 3, admin routes** (`routes/admin.php`): mounted by the panel under its `admin-api` group, root administrators only, no Application API keys. The extension does no check of its own and registers no write route: the screen only reads.

`POST /download` (the only route that actually writes to the server's disk, through the Wings daemon) has a stricter throttle (`20,1`) than browsing, and stacks several validation layers that don't depend on the frontend:

1. **`https` only + CDN host allow-list** (`ALLOWED_DOWNLOAD_HOSTS`, e.g. `cdn.modrinth.com`, `edge.forgecdn.net`): only a host explicitly listed in this constant is accepted as the file's origin, so the bytes can only come from a platform's own CDN.
2. **Anti-SSRF on redirects**: CurseForge always redirects (`edge.forgecdn.net` → `mediafilez.forgecdn.net`), so redirects can't just be blocked. They're followed **manually** (`allow_redirects: false` on the HTTP client), re-validating the destination host against the same allow-list, and the `https` scheme, at **every hop**, for at most 5 requests (4 redirects). An allowed host redirecting outside the allow-list is rejected (502) rather than blindly followed — otherwise a compromised (or just misconfigured) allowed host could be used as a bounce to any internal/arbitrary URL.
3. **File name taken from the URL**: the last path segment of `downloadUrl`, decoded, never a parameter sent by the browser — the frontend runs on the user's side, and a free `filename` unrelated to the URL would allow writing one mod's content under another's name. The allow-list guarantees where the bytes come from; taking the name from the URL guarantees it matches those bytes. Then explicit rejection of invalid UTF-8, separators (even once decoded, `%2F`), control characters / null bytes, and empty names, dot-only names (`.`, `..`) or names over 255 bytes.
4. **Maximum size**: 50MB, read as a stream and cut off mid-transfer (`Content-Length` header first, then the actual byte count), with a clean error. The file is buffered before being sent to Wings, and PHP's memory limit is commonly 128MB.
5. **Allowed extension**: re-checked against `AddonGameMapService::allowedExtensions($game)` — never trusting what the frontend shows as a filter; a game with no declared list allows nothing.
6. **Target folder**: `AddonGameMapService::targetFolder($game)`, a single folder per game (mods only), never sent by the client.

**What `download` does NOT do**: no in-app confirmation of the "type the server's name" kind — the action (downloading a file into a folder) is reversible (the file can be deleted afterwards), unlike a full wipe, so the friction is lower. A modpack install, which wipes the server, does ask for it.

---

## 3. Game detection: by egg tag

Nests no longer exist in 2.0; eggs carry **tags**. `AddonGameMapService::resolveGameFromEggTags(array $slugs)` compares the slugs of the egg's tags (case-insensitive) with `egg_tags` in `resources/gameConfig.json`; the first game in file order wins. **An unrecognized server isn't handled**: it gets a "not supported" message instead of the browser, and nothing that writes (details in `DEVELOPMENT.md`).

**No fallback, no default game**: every route tied to a server takes the game from the server's egg only, never from the request. A silent fallback (to `minecraft`, or to the request's `game`) would offer Minecraft mods to a Discord bot or Rust server. The browsing routes do take the game as a parameter, since they touch no server, but only a game listed in `gameConfig.json`.

**Tag-level granularity**: tagging is per egg, so an administrator can keep the tab off an egg that isn't meant to receive mods one by one — typically a "full modpack" egg that installs every mod through its own install script — by simply not giving it the game's tag.

**The tab is gated by the manifest**: `when.eggTags` in `extension.json` is evaluated by the panel before any extension code runs, so a server of an unsupported game never even gets the tab. The price is a second place to keep in sync with `gameConfig.json` (`scripts/check-game-config.php` checks both agree); making the gate follow `gameConfig.json` is noted in `TODO.md`.

---

## 4. Configuration: extension settings, never a panel core file

The CurseForge key, the optional Modrinth token, the modpack egg ids and the log level are **settings registered by the extension**, stored in the panel database and edited in Admin → Extensions. The two keys are secret settings: encrypted at rest, shown masked, and never frontend settings, since every signed-in user can read those. `Support\Settings` reads them live (no `config:cache`) and never throws.

**A missing CurseForge key must not take the extension down.** `CurseForgeService` is injected into the browse controller, so a constructor that threw without a key would turn *every* route — including a Modrinth search that has nothing to do with CurseForge — into a 500. Instead `CurseForgeService::isAvailable()` is false, the platforms list leaves CurseForge out (a CurseForge-only game then has no source), and only the CurseForge calls answer 503.

**The general rule**: never make an extension depend on a value hand-added to a panel *core* file (`config/services.php`, `config/app.php`…): the panel's own updates overwrite them, and nothing makes such a patch stick. The extension's settings live in the panel database instead, and the `.env` is never read.

---

## 5. External services

- **Modrinth** (`ModrinthService`): public API, no key required. Used for Minecraft only (mods and modpacks, no other content type). Lists that rarely change (loaders, game versions) are cached, so a filter change doesn't cost a network call.
- **CurseForge** (`CurseForgeService`): requires an API key (the `curseforge_api_key` setting, see section 4). The only platform for non-Minecraft games, and Minecraft's second platform (`"platforms": ["modrinth", "curseforge"]` in `gameConfig.json`, chosen per tab on the frontend, re-checked by `resolvePlatform()`). The CurseForge `classId` is forced server-side for every game (`resolveCurseForgeClassId()`, details in `DEVELOPMENT.md`), never the client's: without it, a search could bring back plugins, worlds or resource packs. Games are mapped to their CurseForge `gameId` and classes in `gameConfig.json`, so a new CurseForge game only needs a config entry, not code.
- **Short timeouts on interactive calls** (`Support\ExternalApi`): 8s and one retry on connection errors only, so ~16s at worst, under the 20s after which the browser (axios) gives up. With the default 30s timeout, the browser would give up first and the user would only see a "timeout" whenever a platform's API hangs without answering. Batched job calls have no retry: they have their own time budget.

---

## 6. Modpack installs through an egg-whitelisting extension

Minecraft only for now (the only game with a modpack egg and a CurseForge modpack class, see `TODO.md`). Lets the user pick a whole modpack (rather than mod by mod) and trigger a reinstall to a dedicated egg, with environment variables matching the chosen modpack. See `DEVELOPMENT.md` for the current technical details.

**A generic, optional dependency**: `addonbrowser` doesn't do any egg switching or whitelisting itself — it fully delegates to `eggswitch`, so the rules about who may wipe a server live in one place. The dependency is **not** declared in the manifest (`requires.extensions`): the panel would then refuse to load Addon Browser at all, mods included, whenever Egg Switch is off, whereas only modpacks need it. `Support\EggSwitchBridge` is the only class that names Egg Switch's classes; it checks that Egg Switch is enabled and that what it uses exists (a feature check rather than a version number, since its classes are only autoloaded while it's enabled). The rest of the extension never references `eggswitch` directly. The decisions in short:

- **The modpack egg ids are extension settings**, one per (game, platform): they're panel-specific, so they're neither in the code nor in `gameConfig.json`. An egg that doesn't declare the variables the install passes is ignored, so a wrong id can't reinstall a server with an unrelated egg. These eggs aren't shipped with the extension: see `TODO.md`.
- **Egg Switch is called in-process**, through its request service resolved from the container (both extensions run in the same Laravel process) — no internal HTTP call, no duplicated security rule.
- **Availability check**: the availability route never returns the egg id or a variable name, only what the screen needs to offer the install. It's a server route, reserved to the users Egg Switch accepts (owner or root admin), so a subuser never even learns that modpacks exist on the server. Whether the egg is allowed for extensions is Egg Switch's decision, asked through the bridge.
- **Java version recommended by the backend** (`ModpackInstallService::recommendedDockerImage()`, `Support\MinecraftJavaImages`): the frontend passes the game versions as received from the platform, never a decision. And it's addonbrowser that picks the image, not Egg Switch: Egg Switch is a generic egg-switching mechanism and must know nothing about Minecraft; it only receives an image that's already been decided, which it re-checks against the target egg's images.
- **Frontend**: a "Modpacks" mode separate from the existing "Mods" mode (the target folder in `gameConfig.json` only applies to downloading a single mod, not to a modpack that triggers a full reinstall). A dedicated destructive-action confirmation dialog.
- **Modpack checked before calling Egg Switch**: the egg's script starts by wiping the server, so an invalid project/version pair would leave the server empty. A value starting with `-` is refused, since the egg passes both to `mrpack-install` as arguments, which would read it as an option.
- **Following the install**: the panel's `reinstall` event plus a polling watch as a fallback, reported through a progress snapshot owned by the requester (server routes answer 409 while the server installs, the panel's server-scoped progress route included).

**CurseForge modpacks**: same flow, through the CurseForge modpack egg. The version is the numeric CurseForge **file id**, never a display name, since CurseForge has no other stable notion of a version. The CurseForge API key isn't sent: it stays an admin-only variable of the egg, so the key never passes through the extension. CurseForge mixes a file's actual game versions, its loader and tags (`Client`, `Server`) into `gameVersions`: the frontend separates them so the filters mean the same thing as on Modrinth.

---

## 7. Installed-mods detection

Full implementation in `DEVELOPMENT.md` (mod reference, lookup steps, feeding, cache, hash verification, modpacks, admin screen) — here, only the decisions that needed making, and why.

- **No normalizer, no write** to the mod reference: a game with no declared normalizer gets no generic fallback, so a key is never computed with the wrong rules (a false "installed" is worse than no badge).
- **Binary collation** (`utf8mb4_bin`) on Modrinth ids and the normalized key, instead of the panel's: equality between two mods must be strict, case and accents included.
- **The same mod on two rows doesn't block the name match**: a mod known once per platform without a shared file (different versions), or published as one project per loader, stays on separate rows (a name is no proof for a merge), but names equal apart from loader words let step 1 conclude rather than send every such file to hash verification. Any other word in the name keeps the collision: a fork must not borrow the original's badge.
- **Two mods are merged only if no id conflicts**, for every data source (search results included). A merge can't be undone; when in doubt, refuse rather than guess — it only costs a missing badge on one platform.
- **A mod is created with both ids right away** as soon as Modrinth confirms the same file (same SHA1, same size) as a CurseForge result, rather than waiting for one of the two mods to already exist. Otherwise, the order in which mods are discovered (search before download, or the other way round) could leave the same mod on two unlinked rows.
- **The CurseForge fingerprint never writes to the mod reference on its own** (32 bits, real collisions, easy to forge): it also needs the same official SHA1 and size. On its own, with a matching name, it's only worth a badge for that one server, never a shared entry.
- **`file.create` then `file.read`** for `/installed`: the response reveals the exact names of the server's files, which the panel already only shows with `file.read` (see the security model in section 2). Recognizing a file by its hash also needs `file.read-content`, since it amounts to reading the file: without it, only names are matched.
- **`compatible: false` only if the folder's absence is proven** (Wings returns the same 500 error for a missing folder as for many other failures): any other doubt gives a 503; better to show no badge than to wrongly claim a server is incompatible.
- **A single worker for the whole panel** (`pteroq`) dictated most of the jobs' pacing rules: short runs, so a long verification never blocks the panel's own tasks; a read budget shared across all servers, so one server can't monopolize the nodes; one batch at a time per server; and a job lifetime with a wide margin, so a late job stops cleanly instead of failing (details in `DEVELOPMENT.md`).
- **Modpacks are indexed from the manifest the egg leaves on disk**, never by re-downloading the pack: each entry is still re-checked against the official API and against the disk before being recorded — a tampered manifest can only skew its own server's badge, never the shared mod reference.
- **Egg Switch stays confined to `EggSwitchBridge`**: watching an install only sees five states (pending, installing, done, abandoned, unknown), never Egg Switch's raw statuses, so a change on its side has a single place to adapt.
- **The admin screen is entirely read-only** and only shares the badge's side-effect-free steps (never the journal, the servers' cache or the queue); its compute button strictly bounds the load it can put on nodes (number of servers, timeouts, size read), one computation at a time for the whole panel.

---

## 8. Frontend: native SDK components, no theme classes

The screens are built on the panel's own SDK components plus literal Tailwind utilities under the extension's prefix (`ab:`, declared in the manifest), so they follow whatever theme the panel runs without any extra work. There is no home-made design system: components unrelated to the rest of the panel would look out of place under any theme.

**No theme class names**: the panel's theme system styles the SDK components itself, so there is no `addonbrowser-*` class API for a theme to target, and nothing in the extension assumes a theme addon exists.

**The frontend never decides anything that matters**: the game, the target folder, the file name, the CurseForge class, the platforms offered and the permissions come from the backend, which checks them again on every call; the screens only filter what they display (a mod's versions by loader or stability, for instance) and relay the user's choices. Everything that can reach the user as text goes through React (no `dangerouslySetInnerHTML`), and external links are either fixed in the code or validated by the backend.
