<?php

namespace AddonBrowser\Http\Controllers;

use AddonBrowser\Services\AddonGameMapService;
use AddonBrowser\Services\CurseForgeService;
use AddonBrowser\Services\ModpackInstallService;
use AddonBrowser\Services\ModrinthService;
use AddonBrowser\Support\AddonBrowserLogger;
use AddonBrowser\Support\EggSwitchBridge;
use AddonBrowser\Support\ModpackTracking;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Pterodactyl\Models\Server;

/**
 * Modpack installs, through eggswitch. Reserved to whoever eggswitch lets switch
 * the server's game (owner or root admin); the game always comes from the
 * server's egg tags. The install wipes the server: the pack and version are
 * checked on the platform before anything is requested.
 */
class ModpackController
{
    private const PLATFORMS = ['modrinth', 'curseforge'];

    public function __construct(
        private AddonGameMapService $gameMapService,
        private ModpackInstallService $installService,
        private ModrinthService $modrinthService,
        private CurseForgeService $curseForgeService,
    ) {
    }

    /**
     * Whether this user can install a modpack of this platform on this server,
     * the target egg's images (and a recommendation from the version's raw
     * game_versions), the backup slots, and the install already followed on the
     * server, if this user started it. `available: false` rather than a 403 for
     * everyone else, so the screen simply hides the feature.
     */
    public function availability(Request $request, Server $server): JsonResponse
    {
        $validated = $request->validate([
            'platform' => 'required|string|in:' . implode(',', self::PLATFORMS),
            'gameVersions' => 'nullable|array|max:100',
            'gameVersions.*' => 'string|max:32',
        ]);

        $unavailable = ['available' => false, 'docker_images' => [], 'recommended_image' => null, 'backup_limit' => 0, 'backup_used' => 0, 'current' => null];

        $user = $request->user();
        $game = $this->gameMapService->resolveGameForServer($server);
        if ($game === null || ! EggSwitchBridge::canSwitch($user, $server)) {
            return new JsonResponse($unavailable);
        }

        $tracked = ModpackTracking::get($server->uuid);
        $current = $tracked !== null && $tracked['progress_id'] !== null && ($tracked['user_uuid'] === $user->uuid || $user->root_admin)
            ? ['progress_id' => $tracked['progress_id'], 'platform' => $tracked['platform']]
            : null;

        $platform = $validated['platform'];
        if (! $server->canBeReinstalled()
            || ! in_array($platform, $this->gameMapService->availablePlatforms($game), true)
            || ($platform === 'curseforge' && ! $this->curseForgeService->isAvailable())
            || ! $this->installService->isAvailable($game, $platform)) {
            return new JsonResponse(['current' => $current] + $unavailable);
        }

        $images = collect($this->installService->dockerImages($game, $platform))
            ->map(fn ($image, $label) => ['id' => (string) $image, 'label' => (string) $label])
            ->values()
            ->all();

        return new JsonResponse([
            'available' => true,
            'docker_images' => $images,
            'recommended_image' => $this->installService->recommendedDockerImage($game, $platform, $validated['gameVersions'] ?? []),
            'backup_limit' => (int) $server->backup_limit,
            'backup_used' => $server->backups()->nonFailed()->count(),
            'current' => $current,
        ]);
    }

    public function install(Request $request, Server $server): JsonResponse
    {
        $validated = $request->validate([
            'platform' => 'required|string|in:' . implode(',', self::PLATFORMS),
            'projectId' => 'required|string|max:60',
            // Modrinth: version_number (never the version id). CurseForge: file id.
            'versionNumber' => 'required|string|max:60',
            'with_backup' => 'sometimes|boolean',
            // Checked again by eggswitch: a UI-only confirmation is never enough.
            'confirm_server_name' => 'required|string|max:191',
            // Checked by eggswitch against the egg's own images.
            'dockerImage' => 'nullable|string|max:255',
            'gameVersions' => 'nullable|array|max:100',
            'gameVersions.*' => 'string|max:32',
        ]);

        $user = $request->user();
        abort_unless(EggSwitchBridge::canSwitch($user, $server), 403, 'Only the owner of this server can install a modpack.');

        $game = $this->gameMapService->resolveGameForServer($server);
        abort_if($game === null, 422, AddonGameMapService::UNSUPPORTED_GAME_MESSAGE);

        $platform = $validated['platform'];
        $this->assertModpackVersionExists($game, $platform, $validated['projectId'], $validated['versionNumber']);
        // The egg gets exactly what was checked ("007" was checked as 7).
        if ($platform === 'curseforge') {
            $validated['projectId'] = (string) (int) $validated['projectId'];
            $validated['versionNumber'] = (string) (int) $validated['versionNumber'];
        }

        $result = $this->installService->install(
            $user,
            $server,
            $game,
            $platform,
            $validated['projectId'],
            $validated['versionNumber'],
            $validated['confirm_server_name'],
            (bool) ($validated['with_backup'] ?? false),
            $validated['dockerImage'] ?? null,
            $validated['gameVersions'] ?? [],
        );

        // Only what the tab uses, whatever eggswitch's model carries.
        return new JsonResponse([
            'data' => ['id' => $result['pending']->id, 'status' => $result['pending']->status],
            'progress_id' => $result['progress_id'],
        ], 202);
    }

    /**
     * The egg's script wipes the server first: a wrong pack or version would
     * leave it empty. Format per platform, then existence through the API (a
     * modpack, of this game on CurseForge, and the version belongs to it). A
     * leading "-" is refused: the egg passes both values to mrpack-install as
     * positional arguments, which would read them as options.
     */
    private function assertModpackVersionExists(string $game, string $platform, string $projectId, string $versionNumber): void
    {
        if (! in_array($platform, $this->gameMapService->availablePlatforms($game), true)
            || ! $this->installService->isAvailable($game, $platform)) {
            abort(422, 'No modpack egg available for this game/platform.');
        }

        $notFound = 'Modpack or version not found on this platform.';

        $validFormat = match ($platform) {
            'curseforge' => ctype_digit($projectId) && ctype_digit($versionNumber),
            'modrinth' => preg_match('/^[A-Za-z0-9_][\w-]*$/', $projectId) === 1
                && preg_match('/^[^\-\/\\\\\x00-\x1F][^\/\\\\\x00-\x1F]*$/u', $versionNumber) === 1,
            default => false,
        };
        abort_unless($validFormat, 422, $notFound);

        if ($platform === 'curseforge' && ! $this->curseForgeService->isAvailable()) {
            abort(503, 'CurseForge is not configured on this panel.');
        }

        try {
            $found = $platform === 'curseforge'
                ? $this->curseForgeService->findModpackFile($game, (int) $projectId, (int) $versionNumber)
                : $this->modrinthService->findModpackVersion($projectId, $versionNumber);
        } catch (\Throwable $ex) {
            AddonBrowserLogger::error('Modpack verification: platform API unavailable', ['platform' => $platform, 'projectId' => $projectId, 'versionNumber' => $versionNumber, 'exception' => $ex]);
            abort(503, 'Service unavailable, please try again later.');
        }

        abort_if($found === null, 422, $notFound);
    }
}
