<?php

namespace AddonBrowser\Support;

use AddonBrowser\Jobs\IndexCurseForgeSearchJob;
use AddonBrowser\Jobs\RecordDownloadedModJob;
use AddonBrowser\Services\AddonGameMapService;
use AddonBrowser\Services\CurseForgeService;
use AddonBrowser\Services\ModReferenceService;
use Illuminate\Support\Facades\Bus;
use Illuminate\Support\Facades\RateLimiter;

/**
 * Background jobs that feed the mod reference after a download
 * or a CurseForge search (`low` queue). Every method logs and swallows any
 * error: the response of the request that triggered it never changes.
 */
class ReferentialDispatcher
{
    public function __construct(
        private AddonGameMapService $gameMapService,
        private CurseForgeService $curseForgeService,
        private ModReferenceService $references
    ) {
    }

    /**
     * After a successful download: dispatch of the job that records the file,
     * with only the game, the URL reduced to `https://<host><path>` (no query
     * nor fragment: only the host and path are used by the job), the SHA1 and
     * the size (never the bytes, which would go through Redis). Nothing for a
     * game without installed-mods detection (`installed_detection`), nor for a
     * file whose extension isn't part of it (a `.zip`).
     */
    public function downloaded(string $game, string $url, string $content): void
    {
        try {
            if (! $this->references->acceptsGame($game)) {
                return;
            }

            $host = parse_url($url, PHP_URL_HOST);
            $path = parse_url($url, PHP_URL_PATH);
            if (! is_string($host) || ! is_string($path)
                || ! $this->gameMapService->hasInstalledDetectionExtension($game, rawurldecode(basename($path)))) {
                return;
            }

            Bus::dispatch(new RecordDownloadedModJob($game, 'https://' . $host . $path, sha1($content), strlen($content)));
        } catch (\Throwable $ex) {
            $this->logQuietly('Mod reference: download recording job not dispatched.', ['game' => $game, 'url' => $url, 'error' => $ex->getMessage()]);
        }
    }

    /**
     * After a CurseForge search: dispatch of the job indexing the recent
     * files, only in `mod` mode (a modpack isn't a file of `mods`) and for a
     * game with installed-mods detection. Minimal, bounded payload
     * (IndexCurseForgeSearchJob::payloadFromSearch()): only the mods whose
     * `gameId` is the game's, and whose extension is one of
     * `installed_detection.extensions`, never the raw response. The same page
     * is only indexed once every 10 minutes (claimDispatch()), and a user
     * doesn't trigger more than RATE_LIMIT_PER_MINUTE dispatches per minute
     * (RateLimiter): past that, the search answers normally, without indexing.
     */
    public function searched(string $game, string $projectType, array $result, int|string|null $userId): void
    {
        try {
            if ($projectType !== 'mod' || $userId === null || ! $this->references->acceptsGame($game)) {
                return;
            }

            $gameId = $this->curseForgeService->getGameId($game);
            if ($gameId === null) {
                return;
            }

            $files = IndexCurseForgeSearchJob::payloadFromSearch(
                $result,
                $gameId,
                $this->curseForgeService->modClassIds($game),
                $this->gameMapService->installedDetectionExtensions($game)
            );
            if ($files === []) {
                return;
            }

            $rateKey = IndexCurseForgeSearchJob::rateLimitKey($userId);
            if (RateLimiter::tooManyAttempts($rateKey, IndexCurseForgeSearchJob::RATE_LIMIT_PER_MINUTE)) {
                AddonBrowserLogger::debug('Mod reference: dispatch limit reached, search not indexed.', ['game' => $game]);

                return;
            }
            if (! IndexCurseForgeSearchJob::claimDispatch($game, $files)) {
                return;
            }
            RateLimiter::hit($rateKey, 60);

            Bus::dispatch(new IndexCurseForgeSearchJob($game, $gameId, $files));
        } catch (\Throwable $ex) {
            $this->logQuietly('Mod reference: search indexing job not dispatched.', ['game' => $game, 'error' => $ex->getMessage()]);
        }
    }

    private function logQuietly(string $message, array $context): void
    {
        try {
            AddonBrowserLogger::warning($message, $context);
        } catch (\Throwable $ex) {
            // Nothing more to do.
        }
    }
}
