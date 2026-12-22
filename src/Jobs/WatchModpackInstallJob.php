<?php

namespace AddonBrowser\Jobs;

use AddonBrowser\Services\AddonGameMapService;
use AddonBrowser\Services\ModReferenceService;
use AddonBrowser\Support\AddonBrowserLogger;
use AddonBrowser\Support\EggSwitchBridge;
use AddonBrowser\Support\ModpackEggs;
use AddonBrowser\Support\ModpackTracking;
use AddonBrowser\Support\ServerFiles;
use AddonBrowser\Support\WingsFileReader;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Queue\Queueable;
use Illuminate\Support\Facades\Bus;
use Pterodactyl\Models\Server;

/**
 * Follows a modpack install, then captures the manifest the egg leaves at the
 * server root.
 *
 * Watch: one run every POLL_SECONDS (`release`), driven by the state of the
 * eggswitch request, which stays `wiping` until the panel reports the end of the
 * reinstall: backup/wipe pending or reinstall running → again; done → capture;
 * failed, cancelled or gone → progress failed, stop. The panel's `reinstall`
 * event (AddonBrowserProvider) dispatches a run with $reported set, which
 * captures without waiting for eggswitch's own listener. Only the first run that
 * claims the request captures. Lifetime: LIFETIME after the request;
 * `retryUntil` adds RETRY_MARGIN because the worker fails a job picked up after
 * it before handle() runs.
 *
 * Capture: root listing, then each manifest of ModpackEggs::manifestsFor() that
 * is a regular file of at most MAX_MANIFEST_BYTES, read with WingsFileReader.
 * Only well-formed entries are kept (Modrinth: `<target folder>/<name>` with a
 * SHA1; CurseForge: integer project and file ids), MAX_ENTRIES at most, then
 * ProcessModpackManifestJob checks them against the API and the disk. The
 * manifest can be edited by the server's user: nothing in it is trusted.
 *
 * No exception gets out, and nothing here can affect the install. `low` queue.
 */
class WatchModpackInstallJob implements ShouldQueue
{
    use Queueable;

    public const QUEUE = 'low';

    public const POLL_SECONDS = 30;

    /** Backup (up to ~10 min) plus a large pack's install. */
    public const LIFETIME = 2700;

    public const RETRY_MARGIN = 3600;

    /** 1000 entries fit in well under this; json_decode of a larger crafted file costs a lot of memory. */
    public const MAX_MANIFEST_BYTES = 512 * 1024;

    private const JSON_DEPTH = 16;

    public const READ_SECONDS = 10;

    public const MAX_ENTRIES = 1000;

    /** The mods are already on disk: processing can follow quickly. */
    public const PROCESS_DELAY = 10;

    private const SHA1 = '/^[0-9a-f]{40}$/';

    private const UINT32_MAX = 4294967295;

    public function __construct(
        public readonly int $pendingId,
        public readonly string $serverUuid,
        public readonly string $platform,
        public readonly int $requestedAt,
        public readonly ?string $progressId = null,
        public readonly bool $reported = false,
    ) {
        $this->onQueue(self::QUEUE);
    }

    public function retryUntil(): \DateTimeInterface
    {
        return (new \DateTimeImmutable())->setTimestamp($this->requestedAt + self::LIFETIME + self::RETRY_MARGIN);
    }

    public function handle(): void
    {
        try {
            $this->watch();
        } catch (\Throwable $ex) {
            self::log('warning', 'Modpack: install watch given up (unexpected error).', ['server' => $this->serverUuid ?? null, 'error' => $ex->getMessage()]);
        }
    }

    private function watch(): void
    {
        $context = ['server' => $this->serverUuid, 'pending' => $this->pendingId];

        if (time() > $this->requestedAt + self::LIFETIME) {
            self::log('warning', 'Modpack: install still not finished at the end of the watch, manifest not read.', $context);
            ModpackTracking::progress($this->progressId, 99, 'The install is taking too long to be followed. Check the server console.', 'failed');

            return;
        }

        [$state, $reason] = EggSwitchBridge::requestState($this->pendingId);
        if ($this->reported && ! in_array($state, [EggSwitchBridge::STATE_INSTALLING, EggSwitchBridge::STATE_DONE], true)) {
            // A reinstall that isn't this request's (a native one while the backup runs).
            return;
        }
        if (! $this->reported) {
            if ($state === EggSwitchBridge::STATE_ABANDONED) {
                self::log('info', 'Modpack: install abandoned (failure, cancellation or request gone), watch stopped.', $context);
                ModpackTracking::progress($this->progressId, 99, $reason ?? 'The install was cancelled or failed.', 'failed');

                return;
            }
            if ($state === EggSwitchBridge::STATE_PENDING || $state === EggSwitchBridge::STATE_UNKNOWN) {
                $this->again($state === EggSwitchBridge::STATE_PENDING ? 'request pending' : 'egg switch unavailable');

                return;
            }
            if ($state === EggSwitchBridge::STATE_INSTALLING) {
                ModpackTracking::progress($this->progressId, 30, 'Reinstalling the server with the modpack. The server pages stay unavailable until it ends.');
                $this->again('reinstall running');

                return;
            }
        }

        $server = Server::query()->where('uuid', $this->serverUuid)->first();
        if ($server === null) {
            self::log('info', 'Modpack: server deleted, watch stopped.', $context);
            ModpackTracking::progress($this->progressId, 99, 'The server was deleted.', 'failed');

            return;
        }
        if ($server->status === Server::STATUS_INSTALLING) {
            $this->again('install in progress');

            return;
        }
        if ($server->status !== null) {
            self::log('info', 'Modpack: install finished without success (or server suspended), manifest not read.', $context + ['status' => $server->status]);
            ModpackTracking::progress($this->progressId, 99, 'The modpack install script failed. Check the server console.', 'failed');

            return;
        }

        if (! ModpackTracking::claimCapture($this->pendingId)) {
            return;
        }

        ModpackTracking::progress($this->progressId, 90, 'Reading the modpack manifest.');
        // Wings reports a finished install even when the script failed: the
        // manifest the pack tool writes is the only proof the pack is there.
        if ($this->capture($server) === false) {
            ModpackTracking::progress($this->progressId, 99, 'The install script finished without installing the modpack. Check the server console.', 'failed');

            return;
        }
        ModpackTracking::progress($this->progressId, 100, 'Its mods are being recognized for the Installed badge.', 'completed');
    }

    private function again(string $why): void
    {
        if (time() + self::POLL_SECONDS > $this->requestedAt + self::LIFETIME) {
            self::log('warning', "Modpack: end of the watch ({$why}), manifest not read.", ['server' => $this->serverUuid, 'pending' => $this->pendingId]);
            ModpackTracking::progress($this->progressId, 99, 'The install is taking too long to be followed. Check the server console.', 'failed');

            return;
        }

        // An event-triggered run never loops: the regular watch is still running.
        if ($this->reported) {
            return;
        }

        self::log('debug', "Modpack: watching, {$why}.", ['server' => $this->serverUuid, 'pending' => $this->pendingId]);
        $this->release(self::POLL_SECONDS);
    }

    /** False when no manifest is at the root; null when it couldn't be looked at; true otherwise. */
    private function capture(Server $server): ?bool
    {
        $context = ['server' => $server->uuid, 'platform' => $this->platform];

        // Game from the server's egg tags again: nothing comes from the payload.
        $gameMap = app(AddonGameMapService::class);
        $game = $gameMap->resolveGameForServer($server);
        $manifests = ModpackEggs::manifestsFor($this->platform);
        if ($game === null || ! app(ModReferenceService::class)->acceptsGame($game) || $manifests === []) {
            self::log('info', 'Modpack: game without detection or platform without a manifest, nothing to read.', $context);

            return null;
        }
        $context['game'] = $game;

        try {
            $root = app(ServerFiles::class)->listEntries($server, '/');
        } catch (\Throwable $ex) {
            self::log('warning', 'Modpack: server root unreadable (node unreachable?), manifest not read.', $context + ['error' => $ex->getMessage()]);

            return null;
        }

        $sizes = [];
        foreach ($root as $entry) {
            if (is_array($entry) && ($entry['file'] ?? null) === true && empty($entry['directory']) && empty($entry['symlink'])
                && is_string($entry['name'] ?? null) && is_int($entry['size'] ?? null)) {
                $sizes[$entry['name']] = $entry['size'];
            }
        }

        $reader = app(WingsFileReader::class);
        $folder = $gameMap->targetFolder($game);
        $extensions = $gameMap->installedDetectionExtensions($game);
        $entries = [];
        $found = false;
        foreach ($manifests as $manifest) {
            if (! isset($sizes[$manifest])) {
                continue;
            }
            $found = true;
            if ($sizes[$manifest] > self::MAX_MANIFEST_BYTES) {
                self::log('warning', 'Modpack: manifest too large, ignored.', $context + ['manifest' => $manifest, 'size' => $sizes[$manifest]]);

                continue;
            }

            $content = '';
            $status = $reader->read($server, '/' . $manifest, $sizes[$manifest], function (string $chunk) use (&$content) {
                $content .= $chunk;
            }, self::READ_SECONDS);
            if ($status === WingsFileReader::READ_UNREACHABLE) {
                self::log('warning', 'Modpack: node unreachable while reading the manifest, nothing done.', $context + ['manifest' => $manifest]);

                return null;
            }
            if ($status !== WingsFileReader::READ_OK) {
                self::log('warning', 'Modpack: manifest unreadable, ignored.', $context + ['manifest' => $manifest, 'read' => $status]);

                continue;
            }

            $json = json_decode($content, true, self::JSON_DEPTH);
            unset($content);
            $extracted = is_array($json)
                ? ($this->platform === 'modrinth' ? self::modrinthEntries($json, $folder, $extensions) : self::curseForgeEntries($json))
                : null;
            if ($extracted === null) {
                self::log('warning', 'Modpack: malformed manifest or too many entries, ignored.', $context + ['manifest' => $manifest]);

                continue;
            }
            // CurseForge: server and client manifests, deduplicated by file id.
            $entries += $extracted;
        }

        if ($entries === []) {
            self::log('info', 'Modpack: no usable manifest entry, nothing to record.', $context + ['found' => $found]);

            return $found;
        }
        if (count($entries) > self::MAX_ENTRIES) {
            self::log('warning', 'Modpack: too many entries in the manifests, ignored.', $context + ['entries' => count($entries)]);

            return true;
        }

        Bus::dispatch((new ProcessModpackManifestJob($server->uuid, $this->platform, array_values($entries)))->delay(self::PROCESS_DELAY));

        self::log('info', 'Modpack: manifest captured, processing queued.', $context + ['entries' => count($entries)]);

        return true;
    }

    /**
     * Entries of mrpack-install's manifest directly in the target folder, with a
     * name accepted by WingsFileReader::path() and a SHA1. Two formats:
     * `packstate.json` (0.23+, `hashes: {path: {sha1, sha512}}`) and
     * `modpack.json` (older, `file: {path: {Hash}}`). Null if the shape is wrong
     * or past MAX_ENTRIES.
     *
     * @param string[] $extensions
     * @return array<string, array{filename: string, sha1: string}>|null
     */
    public static function modrinthEntries(array $json, string $folder, array $extensions): ?array
    {
        [$files, $hashKey] = is_array($json['hashes'] ?? null) ? [$json['hashes'], 'sha1'] : [$json['file'] ?? null, 'Hash'];
        if (! is_array($files)) {
            return null;
        }

        $prefix = trim($folder, '/') . '/';
        $entries = [];
        foreach ($files as $path => $file) {
            if (! is_string($path) || ! str_starts_with($path, $prefix)) {
                continue;
            }
            $name = substr($path, strlen($prefix));
            $sha1 = is_array($file) && is_string($file[$hashKey] ?? null) ? strtolower($file[$hashKey]) : null;
            if ($sha1 === null || preg_match(self::SHA1, $sha1) !== 1
                || WingsFileReader::path($folder, $name, $extensions) === null
                || str_ends_with(strtolower($name), '.disabled')) {
                continue;
            }
            $entries[$name] = ['filename' => $name, 'sha1' => $sha1];
            if (count($entries) > self::MAX_ENTRIES) {
                return null;
            }
        }

        return $entries;
    }

    /**
     * `files[]` of a CurseForge manifest with integer ids within bounds, keyed by
     * `cf<file_id>`. Null if the shape is wrong or past MAX_ENTRIES.
     *
     * @return array<string, array{project_id: int, file_id: int}>|null
     */
    public static function curseForgeEntries(array $json): ?array
    {
        $files = $json['files'] ?? null;
        if (! is_array($files) || ! array_is_list($files) || count($files) > self::MAX_ENTRIES) {
            return null;
        }

        $entries = [];
        foreach ($files as $file) {
            $projectId = is_array($file) ? ($file['projectID'] ?? null) : null;
            $fileId = is_array($file) ? ($file['fileID'] ?? null) : null;
            if (! is_int($projectId) || $projectId <= 0 || $projectId > self::UINT32_MAX
                || ! is_int($fileId) || $fileId <= 0 || $fileId > self::UINT32_MAX) {
                continue;
            }
            $entries['cf' . $fileId] = ['project_id' => $projectId, 'file_id' => $fileId];
        }

        return $entries;
    }

    private static function log(string $level, string $message, array $context = []): void
    {
        try {
            AddonBrowserLogger::{$level}($message, $context);
        } catch (\Throwable) {
        }
    }
}
