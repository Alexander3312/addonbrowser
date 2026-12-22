<?php

namespace AddonBrowser\Services;

use AddonBrowser\Jobs\WatchModpackInstallJob;
use AddonBrowser\Support\AddonBrowserLogger;
use AddonBrowser\Support\EggSwitchBridge;
use AddonBrowser\Support\MinecraftJavaImages;
use AddonBrowser\Support\ModpackEggs;
use AddonBrowser\Support\ModpackTracking;
use Illuminate\Support\Facades\Bus;
use Pterodactyl\Models\Server;
use Pterodactyl\Models\User;
use Pterodactyl\Services\Extensions\ExtensionJobProgress;
use Symfony\Component\HttpKernel\Exception\HttpException;

/**
 * Translates "this modpack, this version" into a call to eggswitch. It repeats
 * none of eggswitch's checks (owner, whitelist, variables, node, backup slot,
 * double request): it picks the egg, the image and the environment, then hands
 * over to EggSwitchRequestService::requestReinstallForAddon(). The pack itself
 * is downloaded and unpacked by the egg's install script, never here.
 */
class ModpackInstallService
{
    public function __construct(private ExtensionJobProgress $progress)
    {
    }

    public function isAvailable(string $game, string $platform): bool
    {
        $egg = ModpackEggs::eggFor($game, $platform);

        return $egg !== null && EggSwitchBridge::isAllowedForAddon($egg->id);
    }

    /** @return array<string, string> label => image */
    public function dockerImages(string $game, string $platform): array
    {
        if (! $this->isAvailable($game, $platform)) {
            return [];
        }

        $images = ModpackEggs::eggFor($game, $platform)?->docker_images;

        return is_array($images) ? $images : [];
    }

    /** @param string[] $gameVersions */
    public function recommendedDockerImage(string $game, string $platform, array $gameVersions): ?string
    {
        $images = $this->dockerImages($game, $platform);

        return $images === [] ? null : MinecraftJavaImages::recommendFromGameVersions($images, $gameVersions);
    }

    /**
     * @param string[] $gameVersions
     * @return array{pending: object, progress_id: ?string}
     */
    public function install(
        User $user,
        Server $server,
        string $game,
        string $platform,
        string $projectId,
        string $versionNumber,
        string $confirmServerName,
        bool $withBackup,
        ?string $dockerImage,
        array $gameVersions,
    ): array {
        $egg = ModpackEggs::eggFor($game, $platform);
        if ($egg === null || ! EggSwitchBridge::isAllowedForAddon($egg->id)) {
            throw new HttpException(422, 'No modpack egg available for this game/platform.');
        }

        // An explicit choice wins; eggswitch checks it against the egg's images.
        $image = $dockerImage ?? $this->recommendedDockerImage($game, $platform, $gameVersions);

        $pending = EggSwitchBridge::requestReinstall($user, $server, $egg->id, $confirmServerName, $withBackup, self::environment($platform, $projectId, $versionNumber), $image);

        return ['pending' => $pending, 'progress_id' => $this->watch($pending, $user, $server, $platform, $withBackup)];
    }

    /**
     * Variables passed to the egg. SERVER_JARFILE, API_KEY and the rest get the
     * egg's defaults from eggswitch. Modrinth: mrpack-install expects the
     * version_number, not the API's version id.
     *
     * @return array<string, string>
     */
    public static function environment(string $platform, string $projectId, string $versionNumber): array
    {
        return match (strtolower(trim($platform))) {
            'modrinth' => ['MODRINTH_PROJECT_ID' => $projectId, 'MODRINTH_VERSION_ID' => $versionNumber],
            'curseforge' => ['PROJECT_ID' => $projectId, 'VERSION_ID' => $versionNumber],
            default => [],
        };
    }

    /** Progress, tracking entry and watch job. Never throws: the reinstall is already requested. */
    private function watch(object $pending, User $user, Server $server, string $platform, bool $withBackup): ?string
    {
        $progressId = null;

        try {
            if (! is_int($pending->id ?? null)) {
                AddonBrowserLogger::warning('Modpack: unexpected eggswitch request, install not watched.', ['server' => $server->uuid]);

                return null;
            }
            $requestedAt = ($pending->requested_at ?? null) instanceof \DateTimeInterface ? $pending->requested_at->getTimestamp() : time();

            // User job, not a server one: the panel refuses every server route,
            // its progress route included, while the server installs.
            $snapshot = $this->progress->begin('addonbrowser', $user);
            $progressId = $snapshot->id;
            ModpackTracking::progress($progressId, 5, $withBackup ? 'Creating the safety backup.' : 'Starting the reinstall.');

            ModpackTracking::put($server->uuid, [
                'pending_id' => $pending->id,
                'platform' => strtolower(trim($platform)),
                'user_uuid' => $user->uuid,
                'progress_id' => $progressId,
                'requested_at' => $requestedAt,
            ]);

            Bus::dispatch((new WatchModpackInstallJob($pending->id, $server->uuid, strtolower(trim($platform)), $requestedAt, $progressId))
                ->delay(WatchModpackInstallJob::POLL_SECONDS));
        } catch (\Throwable $ex) {
            AddonBrowserLogger::warning('Modpack: install watch not started.', ['server' => $server->uuid, 'error' => $ex->getMessage()]);
        }

        return $progressId;
    }
}
