<?php

namespace AddonBrowser\Support;

use Illuminate\Support\Facades\Log;

/**
 * Log verbosity of the Addon Browser extension, set independently of the
 * panel's global LOG_LEVEL through the extension's `log_level` setting
 * (Admin → Extensions → Addon Browser):
 *
 * - debug   : everything, including the raw Modrinth/CurseForge responses
 *             (very verbose, for one-off troubleshooting only)
 * - info    : normal events (requests received, summarized results)
 * - warning : unexpected responses from a third-party API, blocked attempts, etc.
 * - error   : errors only (default)
 * - none    : no log from the extension at all
 *
 * Every entry is prefixed with "[AddonBrowser]" so it stays easy to filter in
 * storage/logs/laravel.log even when the global LOG_LEVEL is more permissive.
 */
class AddonBrowserLogger
{
    private const LEVELS = [
        'debug' => 0,
        'info' => 1,
        'warning' => 2,
        'error' => 3,
        'none' => 4,
    ];

    private const DEFAULT_LEVEL = 'error';

    private const PREFIX = '[AddonBrowser] ';

    public static function debug(string $message, array $context = []): void
    {
        self::log('debug', $message, $context);
    }

    public static function info(string $message, array $context = []): void
    {
        self::log('info', $message, $context);
    }

    public static function warning(string $message, array $context = []): void
    {
        self::log('warning', $message, $context);
    }

    public static function error(string $message, array $context = []): void
    {
        self::log('error', $message, $context);
    }

    private static function log(string $level, string $message, array $context): void
    {
        if (self::LEVELS[$level] < self::threshold()) {
            return;
        }

        Log::{$level}(self::PREFIX . $message, $context);
    }

    /**
     * Configured verbosity threshold: the `log_level` setting of the extension
     * (Admin → Extensions → Addon Browser), read through Settings so a change
     * applies within seconds, queue workers included. Unreadable or unknown →
     * the default level.
     */
    private static function threshold(): int
    {
        $configured = strtolower(Settings::string('log_level', self::DEFAULT_LEVEL));

        return self::LEVELS[$configured] ?? self::LEVELS[self::DEFAULT_LEVEL];
    }
}
