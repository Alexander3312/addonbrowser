<?php

namespace AddonBrowser\Support;

use Illuminate\Support\Facades\Cache;
use Pterodactyl\Services\Extensions\ExtensionJobProgress;

/**
 * The modpack install running on a server, kept in the cache for the watch,
 * the reinstall listener and the screen: eggswitch request id, platform,
 * requester, progress snapshot id. One per server; never throws.
 */
final class ModpackTracking
{
    private const PREFIX = 'addonbrowser_modpack_';

    private const CLAIM_PREFIX = 'addonbrowser_modpack_captured_';

    public const TTL = 7200;

    /** @param array{pending_id: int, platform: string, user_uuid: string, progress_id: ?string, requested_at: int} $entry */
    public static function put(string $serverUuid, array $entry): void
    {
        try {
            Cache::put(self::PREFIX . $serverUuid, $entry, self::TTL);
        } catch (\Throwable) {
        }
    }

    /** @return array{pending_id: int, platform: string, user_uuid: string, progress_id: ?string, requested_at: int}|null */
    public static function get(string $serverUuid): ?array
    {
        try {
            $entry = Cache::get(self::PREFIX . $serverUuid);
        } catch (\Throwable) {
            return null;
        }

        return is_array($entry) && is_int($entry['pending_id'] ?? null) && is_string($entry['platform'] ?? null)
            && is_string($entry['user_uuid'] ?? null) && is_int($entry['requested_at'] ?? null)
            ? $entry + ['progress_id' => null]
            : null;
    }

    /** Only the first caller (watch or listener) captures the manifest of a request. */
    public static function claimCapture(int $pendingId): bool
    {
        try {
            return Cache::add(self::CLAIM_PREFIX . $pendingId, 1, self::TTL);
        } catch (\Throwable) {
            return false;
        }
    }

    /** Moves the progress forward; an expired, finished or older-than-this snapshot is left alone. */
    public static function progress(?string $progressId, int $percent, string $message, string $status = 'running'): void
    {
        if ($progressId === null) {
            return;
        }

        try {
            $progress = app(ExtensionJobProgress::class);
            $current = $progress->find('addonbrowser', $progressId);
            if ($current === null || $current->status !== 'running' || ($current->percent > $percent && $status === 'running')) {
                return;
            }
            $progress->update('addonbrowser', $progressId, max($percent, $current->percent), $message, $status);
        } catch (\Throwable $ex) {
            AddonBrowserLogger::debug('Modpack: progress not updated.', ['error' => $ex->getMessage()]);
        }
    }
}
