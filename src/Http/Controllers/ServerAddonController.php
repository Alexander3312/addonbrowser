<?php

namespace AddonBrowser\Http\Controllers;

use AddonBrowser\Services\AddonGameMapService;
use AddonBrowser\Services\GameVersionService;
use AddonBrowser\Services\InstalledModsService;
use AddonBrowser\Support\AddonBrowserLogger;
use AddonBrowser\Support\ExternalApi;
use AddonBrowser\Support\ReferentialDispatcher;
use AddonBrowser\Support\ServerFiles;
use Illuminate\Http\Client\ConnectionException;
use Illuminate\Http\Exceptions\HttpResponseException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Pterodactyl\Enum\Permissions;
use Pterodactyl\Exceptions\Http\Connection\DaemonConnectionException;
use Pterodactyl\Models\Server;
use Symfony\Component\HttpKernel\Exception\HttpExceptionInterface;

/**
 * Routes that target one server. The routes' middleware stack only checks that
 * the user can see the server (owner, subuser or root admin) and that its state
 * allows the request; each action checks its own permission, and the game
 * always comes from the server's egg tags, never from the request.
 */
class ServerAddonController
{
    /**
     * Domains a file may be downloaded from (download()).
     * Add here the hostname (no scheme, no path) of any new CDN to support.
     */
    private const ALLOWED_DOWNLOAD_HOSTS = [
        // Modrinth CDN hosts (cdn.modrinth.com):
        'cdn.modrinth.com',
        // CurseForge CDN hosts (forgecdn.net):
        'edge.forgecdn.net',
        // edge.forgecdn.net redirects (302) to mediafilez.forgecdn.net, which
        // serves the file; media.forgecdn.net still appears in older URLs.
        'media.forgecdn.net',
        'mediafilez.forgecdn.net',
    ];

    /**
     * Largest file downloaded by download(). The file is held in memory once
     * before being sent to the daemon, and PHP's memory_limit is commonly 128 MB:
     * without a limit, a large .zip would end in a 500 error. 50 MB leaves a wide
     * margin over the size of mod files.
     */
    private const MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024;

    private const DOWNLOAD_TOO_LARGE_MESSAGE = 'File too large (50 MB maximum).';

    public function __construct(
        private AddonGameMapService $gameMapService,
        private GameVersionService $gameVersionService,
        private ServerFiles $files,
        private ReferentialDispatcher $referentialDispatcher
    ) {
    }

    /**
     * The game of this server, for the frontend to align search and download.
     * `game: null, supported: false` for an egg without a supported tag.
     */
    public function resolveGame(Request $request, Server $server): JsonResponse
    {
        $this->authorizeFileCreate($request, $server);

        $game = $this->gameMapService->resolveGameForServer($server);

        return new JsonResponse(['game' => $game, 'supported' => $game !== null]);
    }

    /**
     * Game version and loader installed on the server, to pre-select the
     * filters (never to force them). Each null if it couldn't be determined or
     * if the user lacks `file.read` or `file.read-content`; never an error for
     * that, even with the node unreachable.
     */
    public function serverEnvironment(Request $request, Server $server): JsonResponse
    {
        $this->authorizeFileCreate($request, $server);

        // The detection lists the server's directories (`file.read`) and reads
        // the contents of its manifests (`file.read-content`, as the panel's
        // file editor does): without both, nothing is read and the answer is
        // "unknown" (the tab stays usable, with its filters unselected).
        $game = $this->gameMapService->resolveGameForServer($server);
        $user = $request->user();
        if ($game === null || ! $user->can(Permissions::FileRead->value, $server) || ! $user->can(Permissions::FileReadContent->value, $server)) {
            return new JsonResponse(['version' => null, 'version_source' => null, 'loader' => null, 'loader_source' => null]);
        }

        return new JsonResponse($this->gameVersionService->detectServerEnvironment($server, $game));
    }

    /**
     * Mods of the server's target folder that the mod reference recognizes,
     * for the tab's "Installed" badge, and the state of the hash verification
     * (see InstalledModsService). Needs `file.create` (the tab) and
     * `file.read`: the response gives the exact names of the files in the
     * folder, so without `file.read` a subuser gets nothing more than the
     * panel shows them, and nothing is read on the server.
     *
     * Recognition by hash also needs `file.read-content`, as the panel's file
     * editor does: a hash is derived from a file's contents. Without it, only
     * the names are matched: no result from earlier hash verifications, no
     * verification started.
     */
    public function installed(Request $request, Server $server, InstalledModsService $detection): JsonResponse
    {
        $this->authorizeFileCreate($request, $server);

        if (! $request->user()->can(Permissions::FileRead->value, $server)) {
            return new JsonResponse(['enabled' => false]);
        }

        $game = $this->gameMapService->resolveGameForServer($server);
        if ($game === null || ! $detection->isEnabled($game)) {
            return new JsonResponse(['enabled' => false]);
        }

        try {
            $readContent = $request->user()->can(Permissions::FileReadContent->value, $server);

            return new JsonResponse($detection->detect($server, $game, $readContent));
        } catch (DaemonConnectionException $ex) {
            AddonBrowserLogger::warning('Installed mods: daemon unreachable', ['server' => $server->uuid, 'error' => $ex->getMessage()]);
        } catch (\Throwable $ex) {
            // Unexpected answer from Wings or another error: same response as
            // an unreachable node, detail in the logs.
            AddonBrowserLogger::error('Installed mods: unexpected error', ['server' => $server->uuid, 'exception' => $ex]);
        }

        return new JsonResponse(['success' => false, 'message' => 'Service unavailable, please try again later.'], 503);
    }

    /**
     * Downloads a mod from an allowed CDN into the game's mods folder.
     */
    public function download(Request $request, Server $server): JsonResponse
    {
        $this->authorizeFileCreate($request, $server);

        $request->validate([
            // 2048 characters at most: a CDN URL is much shorter.
            'downloadUrl' => 'required|url|max:2048',
        ]);

        // Game resolved only from the server's egg tags, never from the request:
        // a server whose game isn't recognized gets nothing.
        $game = $this->gameMapService->resolveGameForServer($server);
        if ($game === null) {
            return new JsonResponse(['success' => false, 'message' => AddonGameMapService::UNSUPPORTED_GAME_MESSAGE], 422);
        }

        $url = (string) $request->input('downloadUrl');

        // Filename derived from the URL, never from a request parameter: a
        // `filename` sent by the browser would be free, unrelated to the file
        // actually downloaded (one mod's content saved under another's name).
        // Both CDNs end the URL with the official name, encoded:
        // cdn.modrinth.com/data/<project>/versions/<version>/<name> and
        // edge.forgecdn.net/files/<id÷1000>/<id mod 1000>/<name>.
        // rawurldecode and not urldecode: a literal `+` in the path stays a `+`.
        // basename() on the raw path isolates the last segment; a separator that
        // would only appear once decoded (%2F, %5C) is rejected below rather
        // than silently truncated.
        $urlPath = parse_url($url, PHP_URL_PATH);
        $filename = is_string($urlPath) ? rawurldecode(basename($urlPath)) : '';

        // Only rejects the truly dangerous characters: leftover path
        // separators, null byte, control characters.
        // `!== 0` and not a plain boolean test: on an invalid UTF-8 name
        // (possible once the URL is decoded, e.g. %FF%00), preg_match with /u
        // returns false instead of 1, which would let the null byte through.
        if (! mb_check_encoding($filename, 'UTF-8') || preg_match('/[\/\\\\\x00-\x1F]/u', $filename) !== 0) {
            return new JsonResponse(['success' => false, 'message' => 'Invalid filename.'], 422);
        }

        // Rejects a name that's empty or made only of dots (., ..)
        if (trim($filename, '.') === '') {
            return new JsonResponse(['success' => false, 'message' => 'Invalid filename.'], 422);
        }

        // 255 bytes: the filename limit of common file systems.
        if (strlen($filename) > 255) {
            return new JsonResponse(['success' => false, 'message' => 'Invalid filename.'], 422);
        }

        // A single target folder per game (gameConfig.json), never chosen by
        // the client: addonbrowser only downloads mods.
        $targetFolder = $this->gameMapService->targetFolder($game);

        $host = parse_url($url, PHP_URL_HOST);
        if (strtolower((string) parse_url($url, PHP_URL_SCHEME)) !== 'https'
            || ! in_array($host, self::ALLOWED_DOWNLOAD_HOSTS, true)) {
            return new JsonResponse(['success' => false, 'message' => 'Download domain not allowed.'], 422);
        }

        $extension = strtolower(pathinfo($filename, PATHINFO_EXTENSION));
        if (! in_array($extension, $this->gameMapService->allowedExtensions($game), true)) {
            return new JsonResponse(['success' => false, 'message' => "Extension not allowed: .$extension"], 422);
        }

        try {
            // Replacing a file that already exists needs `file.update`, like the
            // panel's own file writes: `file.create` alone only adds new files.
            $permission = $this->files->exists($server, '/' . $targetFolder, $filename)
                ? Permissions::FileUpdate
                : Permissions::FileCreate;
            abort_unless($request->user()->can($permission->value, $server), 403, 'You do not have permission to replace this file.');

            // Redirects followed by hand (allow_redirects disabled on the HTTP
            // client): edge.forgecdn.net always redirects with a 302 to
            // mediafilez.forgecdn.net for the actual file, so blocking every
            // redirect would break CurseForge downloads.
            // A hop is only followed if its Location points to a whitelisted
            // host; otherwise it's blocked, which prevents an allowed host from
            // redirecting the server-side request to an arbitrary target (SSRF).
            // Bounded to 5 hops to avoid an infinite loop.
            $currentUrl = $url;
            $response = null;

            for ($hop = 0; $hop < 5; $hop++) {
                // stream: the body is only read on demand, in chunks (see
                // below), so it can be cut past MAX_DOWNLOAD_BYTES during the
                // transfer rather than after being fully loaded into memory.
                $response = ExternalApi::download()->withOptions(['allow_redirects' => false, 'stream' => true])->get($currentUrl);

                if (! $response->redirect()) {
                    break;
                }

                // Only its status and headers are used: the streamed body
                // would otherwise keep its connection open until the end of
                // the request, one more per hop.
                $response->toPsrResponse()->getBody()->close();

                $location = $response->header('Location');
                $nextHost = $location ? parse_url($location, PHP_URL_HOST) : null;
                $nextScheme = $location ? strtolower((string) parse_url($location, PHP_URL_SCHEME)) : null;

                if (! $nextHost || $nextScheme !== 'https' || ! in_array($nextHost, self::ALLOWED_DOWNLOAD_HOSTS, true)) {
                    AddonBrowserLogger::warning('Addon download blocked: redirect to a non-whitelisted host', [
                        'url' => $currentUrl,
                        'status' => $response->status(),
                        'location' => $location,
                    ]);

                    return new JsonResponse([
                        'success' => false,
                        'message' => 'The download server returned an unexpected redirect.',
                    ], 502);
                }

                $currentUrl = $location;
            }

            if ($response->redirect()) {
                AddonBrowserLogger::warning('Addon download blocked: too many redirects', ['url' => $url]);

                return new JsonResponse([
                    'success' => false,
                    'message' => 'Too many redirects during the download.',
                ], 502);
            }

            if (! $response->successful()) {
                $response->toPsrResponse()->getBody()->close();

                return new JsonResponse([
                    'success' => false,
                    'message' => 'The download from the platform (Modrinth/CurseForge) failed.',
                ], 502);
            }

            // Immediate refusal if the CDN already announces a size that's too
            // large, then an actual count while reading: Content-Length may be
            // missing or wrong, it's never the only check.
            $announced = $response->header('Content-Length');
            if ($announced !== '' && ctype_digit($announced) && (int) $announced > self::MAX_DOWNLOAD_BYTES) {
                return new JsonResponse(['success' => false, 'message' => self::DOWNLOAD_TOO_LARGE_MESSAGE], 422);
            }

            // Spooled to a temporary file while counting, then read back in one
            // piece: a string grown chunk by chunk gets reallocated (copied) as
            // it grows, which would double the memory peak.
            $stream = $response->toPsrResponse()->getBody();
            $spool = fopen('php://temp/maxmemory:1048576', 'w+b');
            try {
                $received = 0;
                while (! $stream->eof()) {
                    $chunk = $stream->read(1024 * 1024);
                    $received += strlen($chunk);
                    if ($received > self::MAX_DOWNLOAD_BYTES) {
                        $stream->close();

                        return new JsonResponse(['success' => false, 'message' => self::DOWNLOAD_TOO_LARGE_MESSAGE], 422);
                    }
                    fwrite($spool, $chunk);
                }
                rewind($spool);
                $content = (string) stream_get_contents($spool);
            } finally {
                fclose($spool);
            }

            $path = '/' . $targetFolder . '/' . $filename;
            $this->files->write($server, $path, $content);

            // Recorded in the mod reference, in the background:
            // never changes the download's response.
            $this->referentialDispatcher->downloaded($game, $url, $content);

            return new JsonResponse([
                'success' => true,
                'path' => $path,
                'game' => $game,
                'target_folder' => $targetFolder,
            ]);
        } catch (DaemonConnectionException $ex) {
            // Clean messages only: the exception's detail goes to the logs,
            // never into the response (it could contain internal information:
            // cURL message, URL…). Node or platform unreachable: no retry, one
            // message and that's it.
            AddonBrowserLogger::error('Addon download: daemon unreachable', ['server' => $server->uuid, 'exception' => $ex]);

            return new JsonResponse([
                'success' => false,
                'message' => 'Service unavailable, please try again later.',
            ], 503);
        } catch (ConnectionException $ex) {
            AddonBrowserLogger::error('Addon download: download host unreachable', ['url' => $url, 'exception' => $ex]);

            return new JsonResponse([
                'success' => false,
                'message' => 'The download platform isn\'t responding, please try again later.',
            ], 503);
        } catch (HttpResponseException|HttpExceptionInterface $ex) {
            // 403 from abort_unless() and the like: not an unexpected error.
            throw $ex;
        } catch (\Throwable $ex) {
            AddonBrowserLogger::error('Addon download: unexpected error', ['server' => $server->uuid, 'url' => $url, 'exception' => $ex]);

            return new JsonResponse([
                'success' => false,
                'message' => 'Unexpected error during the download.',
            ], 500);
        }
    }

    /**
     * The routes' stack lets every subuser through; the extension adds a file
     * permission: all of its server routes need `file.create`.
     */
    private function authorizeFileCreate(Request $request, Server $server): void
    {
        abort_unless($request->user()->can(Permissions::FileCreate->value, $server), 403, 'You do not have permission to add files on this server.');
    }
}
