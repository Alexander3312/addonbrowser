<?php

namespace AddonBrowser\Support;

use Pterodactyl\Facades\Extensions;

/**
 * Read access to the extension's admin settings (Admin → Extensions). Never
 * throws: outside a booted panel, or before the settings are saved, the default
 * is returned, so a missing key can only disable a feature, not cause a 500.
 *
 * The panel's settings object keeps its rows for the life of the process, so
 * a long-running queue worker reading through it would never see a key, token
 * or log level changed afterwards. The rows are therefore re-read here once
 * the snapshot is older than a few seconds: a change applies to every process
 * within that delay, while a burst of reads still costs a single query.
 */
final class Settings
{
    private const TTL_SECONDS = 5.0;

    /** @var array<string, mixed>|null */
    private static ?array $values = null;

    private static float $loadedAt = 0.0;

    public static function get(string $key, mixed $default = null): mixed
    {
        $values = self::values();

        return array_key_exists($key, $values) && $values[$key] !== null
            ? $values[$key]
            : $default;
    }

    public static function string(string $key, string $default = ''): string
    {
        $value = self::get($key);

        return is_string($value) ? trim($value) : $default;
    }

    /** @return array<string, mixed> */
    private static function values(): array
    {
        $now = microtime(true);
        if (self::$values !== null && $now - self::$loadedAt < self::TTL_SECONDS) {
            return self::$values;
        }

        try {
            // all() queries the rows every time, unlike get().
            self::$values = Extensions::settings('addonbrowser')->all();
        } catch (\Throwable) {
            // Unreadable: no setting, and a new attempt on the next call
            // rather than an empty snapshot kept for the whole TTL.
            self::$values = null;

            return [];
        }
        self::$loadedAt = $now;

        return self::$values;
    }
}
