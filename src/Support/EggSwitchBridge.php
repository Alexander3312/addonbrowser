<?php

namespace AddonBrowser\Support;

use Pterodactyl\Models\Server;
use Pterodactyl\Models\User;
use Pterodactyl\Facades\Extensions;

/**
 * The only class that names eggswitch's classes. eggswitch is an optional
 * dependency (no `requires.extensions`): its classes are autoloaded only while it
 * is enabled, so every other class goes through here and gets a clean "not
 * available" instead of a missing-class error.
 *
 * Uses only what it needs from eggswitch: the request service, the whitelist,
 * EggSwitchScopeService::canSwitch(), the request's `status` (STATUS_*
 * constants) and `failed_reason`. All of it is feature-checked, so a change on
 * that side turns modpack installs off instead of failing.
 */
final class EggSwitchBridge
{
    private const REQUEST_SERVICE = 'EggSwitch\\Services\\EggSwitchRequestService';

    private const SCOPE_SERVICE = 'EggSwitch\\Services\\EggSwitchScopeService';

    private const WHITELIST = 'EggSwitch\\Support\\EggWhitelist';

    private const PENDING = 'EggSwitch\\Models\\PendingReinstall';

    public const STATE_PENDING = 'pending';

    public const STATE_INSTALLING = 'installing';

    public const STATE_DONE = 'done';

    public const STATE_ABANDONED = 'abandoned';

    /** eggswitch can't be asked right now (disabled, or its request table unreadable). */
    public const STATE_UNKNOWN = 'unknown';

    public static function isAvailable(): bool
    {
        try {
            return Extensions::isAvailable('eggswitch')
                && method_exists(self::REQUEST_SERVICE, 'requestReinstallForAddon')
                && method_exists(self::SCOPE_SERVICE, 'canSwitch')
                && method_exists(self::WHITELIST, 'isAllowedForAddon')
                && class_exists(self::PENDING) && defined(self::PENDING . '::STATUS_WIPING');
        } catch (\Throwable) {
            return false;
        }
    }

    public static function isAllowedForAddon(int $eggId): bool
    {
        return self::isAvailable() && (self::WHITELIST)::isAllowedForAddon($eggId);
    }

    /** Owner or root admin: the only users eggswitch accepts for a switch. */
    public static function canSwitch(User $user, Server $server): bool
    {
        return self::isAvailable() && app(self::SCOPE_SERVICE)->canSwitch($user, $server);
    }

    /**
     * Passes eggswitch's exceptions through unchanged (403, 409, 422, 503,
     * validation): they are written for the user.
     *
     * @param array<string, string> $environment
     */
    public static function requestReinstall(User $user, Server $server, int $eggId, string $confirmServerName, bool $withBackup, array $environment, ?string $dockerImage): object
    {
        abort_unless(self::isAvailable(), 422, 'Modpack installs are not available on this panel.');

        return app(self::REQUEST_SERVICE)->requestReinstallForAddon($user, $server, $eggId, $confirmServerName, $withBackup, $environment, $dockerImage);
    }

    /**
     * State of an eggswitch request for the install watch, and its public failure
     * reason when it was abandoned. A request that no longer exists is
     * abandoned; eggswitch being unreachable only makes the state unknown: the
     * reinstall it started may well still be running.
     *
     * @return array{0: string, 1: ?string}
     */
    public static function requestState(int $pendingId): array
    {
        try {
            if (! self::isAvailable()) {
                return [self::STATE_UNKNOWN, null];
            }
            $row = (self::PENDING)::query()->whereKey($pendingId)->first(['status', 'failed_reason']);
            if ($row === null) {
                return [self::STATE_ABANDONED, null];
            }

            $pending = self::PENDING;
            $state = match ($row->status) {
                $pending::STATUS_WAITING_BACKUP, $pending::STATUS_READY_TO_WIPE => self::STATE_PENDING,
                $pending::STATUS_WIPING => self::STATE_INSTALLING,
                $pending::STATUS_DONE => self::STATE_DONE,
                default => self::STATE_ABANDONED,
            };

            return [$state, is_string($row->failed_reason) ? $row->failed_reason : null];
        } catch (\Throwable) {
            return [self::STATE_UNKNOWN, null];
        }
    }
}
