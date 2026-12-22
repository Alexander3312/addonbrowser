<?php

namespace AddonBrowser\Support;

use Pterodactyl\Models\Egg;

/**
 * Target egg of a modpack install, per game and platform, from the admin
 * settings (empty = modpacks off for that platform). The id alone grants
 * nothing: the egg must also be on eggswitch's "for other extensions" list, and
 * it must declare the variables the install passes, so a wrong id can't
 * reinstall a server with an unrelated egg.
 */
final class ModpackEggs
{
    private const SETTINGS = [
        'minecraft' => [
            'modrinth' => 'modpack_egg_minecraft_modrinth',
            'curseforge' => 'modpack_egg_minecraft_curseforge',
        ],
    ];

    /** Variables the egg must declare, per platform (see ModpackInstallService::environment()). */
    public const REQUIRED_VARIABLES = [
        'modrinth' => ['MODRINTH_PROJECT_ID', 'MODRINTH_VERSION_ID'],
        'curseforge' => ['PROJECT_ID', 'VERSION_ID'],
    ];

    /** Manifests the egg leaves at the server root: mrpack-install writes packstate.json since 0.23, modpack.json before. */
    private const MANIFESTS = [
        'modrinth' => ['packstate.json', 'modpack.json'],
        'curseforge' => ['manifest.json', 'client.manifest.json'],
    ];

    public static function eggIdFor(string $game, string $platform): ?int
    {
        $key = self::SETTINGS[strtolower(trim($game))][strtolower(trim($platform))] ?? null;
        if ($key === null) {
            return null;
        }

        $value = Settings::get($key);
        if (is_int($value)) {
            $id = $value;
        } elseif (is_string($value) && ctype_digit(trim($value))) {
            $id = (int) trim($value);
        } else {
            return null;
        }

        return $id >= 1 && $id <= 4294967295 ? $id : null;
    }

    /**
     * The configured egg, if it declares the platform's variables as editable and
     * viewable by the user: eggswitch replaces any other variable with its default,
     * and the egg would then wipe the server and fail.
     */
    public static function eggFor(string $game, string $platform): ?Egg
    {
        $id = self::eggIdFor($game, $platform);
        $required = self::REQUIRED_VARIABLES[strtolower(trim($platform))] ?? null;
        if ($id === null || $required === null) {
            return null;
        }

        $egg = Egg::query()->with('variables')->find($id);
        if ($egg === null) {
            return null;
        }

        $declared = $egg->variables
            ->filter(fn ($variable) => $variable->user_editable && $variable->user_viewable)
            ->pluck('env_variable')
            ->all();

        return array_diff($required, $declared) === [] ? $egg : null;
    }

    /** @return string[] */
    public static function manifestsFor(string $platform): array
    {
        return self::MANIFESTS[strtolower(trim($platform))] ?? [];
    }
}
