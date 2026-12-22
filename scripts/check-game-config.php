<?php

/**
 * Validates resources/gameConfig.json (structure read by
 * src/Services/AddonGameMapService.php and src/client/gameConfig.ts) and its
 * consistency with the `when.eggTags` condition of the server screen in
 * extension.json.
 *
 * Plain PHP, no framework: `php scripts/check-game-config.php [config] [manifest]`.
 * Exits 0 when valid, 1 with one message per problem otherwise.
 */

$root = dirname(__DIR__);
$configPath = $argv[1] ?? $root . '/resources/gameConfig.json';
$manifestPath = $argv[2] ?? $root . '/extension.json';

$errors = [];

// Values the runtime only honours when it knows them; anything else silently
// turns the feature off. FilenameNormalizer has no dependency, so it is loaded
// as is; the version providers are the arms of GameVersionService::listVersions().
require_once $root . '/src/Services/FilenameNormalizer.php';
$normalizers = array_keys(\AddonBrowser\Services\FilenameNormalizer::TOKENS);
$versionProviders = ['minecraft'];

function fail(string $message): void
{
    fwrite(STDERR, "check-game-config: {$message}\n");
    exit(1);
}

function readJson(string $path): array
{
    $raw = @file_get_contents($path);
    if ($raw === false) {
        fail("cannot read {$path}");
    }
    try {
        $decoded = json_decode($raw, true, 512, JSON_THROW_ON_ERROR);
    } catch (JsonException $e) {
        fail("{$path} is not valid JSON: {$e->getMessage()}");
    }
    if (! is_array($decoded) || ($decoded !== [] && array_is_list($decoded))) {
        fail("{$path} must contain a JSON object");
    }

    return $decoded;
}

function isNonEmptyString(mixed $value): bool
{
    return is_string($value) && trim($value) !== '';
}

function isPositiveId(mixed $value): bool
{
    return is_int($value) && $value > 0 && $value <= 4294967295;
}

/** A list (possibly empty unless $nonEmpty) whose items all pass $check. */
function checkList(array &$errors, string $where, mixed $value, callable $check, string $itemDescription, bool $nonEmpty = true): void
{
    if (! is_array($value) || ! array_is_list($value)) {
        $errors[] = "{$where} must be a JSON array";
        return;
    }
    if ($nonEmpty && $value === []) {
        $errors[] = "{$where} must not be empty";
    }
    foreach ($value as $i => $item) {
        if (! $check($item)) {
            $errors[] = "{$where}[{$i}] must be {$itemDescription}, got " . json_encode($item);
        }
    }
    if (count($value) !== count(array_unique(array_map('json_encode', $value)))) {
        $errors[] = "{$where} contains duplicates";
    }
}

function checkKnownKeys(array &$errors, string $where, array $entry, array $known): void
{
    foreach (array_diff(array_keys($entry), $known) as $key) {
        $errors[] = "{$where}: unknown key \"{$key}\" (known: " . implode(', ', $known) . ')';
    }
}

$config = readJson($configPath);
$manifest = readJson($manifestPath);

$gameKeys = ['label', 'platforms', 'game_versions', 'loaders', 'target_folder', 'allowed_extensions', 'egg_tags', 'installed_detection', 'curseforge'];
$required = ['label', 'platforms', 'target_folder', 'allowed_extensions', 'egg_tags'];
$platforms = ['modrinth', 'curseforge'];
$extension = fn ($e) => isNonEmptyString($e) && $e === strtolower($e) && ! str_contains($e, '.') && ! preg_match('/\s/', $e);
$eggTag = fn ($t) => isNonEmptyString($t) && $t === strtolower(trim($t));
$lowerString = fn ($s) => isNonEmptyString($s) && $s === strtolower($s);

if ($config === []) {
    $errors[] = 'no game configured';
}

$allEggTags = [];

foreach ($config as $game => $entry) {
    $where = "game \"{$game}\"";

    if (! is_string($game) || $game === '' || $game !== strtolower($game)) {
        $errors[] = "{$where}: game keys must be non-empty lowercase strings";
    }
    if (! is_array($entry) || ($entry !== [] && array_is_list($entry))) {
        $errors[] = "{$where} must be a JSON object";
        continue;
    }

    checkKnownKeys($errors, $where, $entry, $gameKeys);
    foreach (array_diff($required, array_keys($entry)) as $key) {
        $errors[] = "{$where}: missing required key \"{$key}\"";
    }

    if (array_key_exists('label', $entry) && ! isNonEmptyString($entry['label'])) {
        $errors[] = "{$where}.label must be a non-empty string";
    }

    if (array_key_exists('platforms', $entry)) {
        checkList($errors, "{$where}.platforms", $entry['platforms'], fn ($p) => in_array($p, $platforms, true), 'one of ' . implode('/', $platforms));
    }

    if (array_key_exists('game_versions', $entry) && ! in_array($entry['game_versions'], $versionProviders, true)) {
        $errors[] = "{$where}.game_versions must be one of " . implode('/', $versionProviders);
    }

    if (array_key_exists('loaders', $entry)) {
        checkList($errors, "{$where}.loaders", $entry['loaders'], $lowerString, 'a non-empty lowercase string', false);
    }

    if (array_key_exists('target_folder', $entry)) {
        $folder = $entry['target_folder'];
        if (! isNonEmptyString($folder)) {
            $errors[] = "{$where}.target_folder must be a non-empty string";
        } else {
            if (str_starts_with($folder, '/') || str_starts_with($folder, '\\') || preg_match('/^[A-Za-z]:/', $folder)) {
                $errors[] = "{$where}.target_folder must be relative, got \"{$folder}\"";
            }
            if (in_array('..', preg_split('#[/\\\\]#', $folder), true)) {
                $errors[] = "{$where}.target_folder must not contain \"..\", got \"{$folder}\"";
            }
            if (str_contains($folder, "\0")) {
                $errors[] = "{$where}.target_folder must not contain NUL bytes";
            }
        }
    }

    if (array_key_exists('allowed_extensions', $entry)) {
        checkList($errors, "{$where}.allowed_extensions", $entry['allowed_extensions'], $extension, 'a non-empty lowercase extension without dot');
    }

    if (array_key_exists('egg_tags', $entry)) {
        checkList($errors, "{$where}.egg_tags", $entry['egg_tags'], $eggTag, 'a non-empty lowercase string');
        if (is_array($entry['egg_tags'])) {
            foreach ($entry['egg_tags'] as $tag) {
                if (is_string($tag)) {
                    if (isset($allEggTags[$tag])) {
                        $errors[] = "{$where}.egg_tags: tag \"{$tag}\" is already used by game \"{$allEggTags[$tag]}\"";
                    }
                    $allEggTags[$tag] ??= $game;
                }
            }
        }
    }

    if (array_key_exists('installed_detection', $entry)) {
        $detection = $entry['installed_detection'];
        $dWhere = "{$where}.installed_detection";
        if (! is_array($detection) || ($detection !== [] && array_is_list($detection))) {
            $errors[] = "{$dWhere} must be a JSON object";
        } else {
            checkKnownKeys($errors, $dWhere, $detection, ['extensions', 'normalizer']);
            foreach (array_diff(['extensions', 'normalizer'], array_keys($detection)) as $key) {
                $errors[] = "{$dWhere}: missing required key \"{$key}\"";
            }
            if (array_key_exists('extensions', $detection)) {
                checkList($errors, "{$dWhere}.extensions", $detection['extensions'], $extension, 'a non-empty lowercase extension without dot');
            }
            if (array_key_exists('normalizer', $detection) && ! in_array($detection['normalizer'], $normalizers, true)) {
                $errors[] = "{$dWhere}.normalizer must be one of " . implode('/', $normalizers);
            }
        }
    }

    $usesCurseForge = is_array($entry['platforms'] ?? null) && in_array('curseforge', $entry['platforms'], true);
    if ($usesCurseForge && ! array_key_exists('curseforge', $entry)) {
        $errors[] = "{$where}: platform curseforge is listed but the \"curseforge\" block is missing";
    }
    if (array_key_exists('curseforge', $entry)) {
        $cf = $entry['curseforge'];
        $cWhere = "{$where}.curseforge";
        if (! is_array($cf) || ($cf !== [] && array_is_list($cf))) {
            $errors[] = "{$cWhere} must be a JSON object";
        } else {
            checkKnownKeys($errors, $cWhere, $cf, ['game_id', 'mod_class_ids', 'modpack_class_id']);
            if (! isPositiveId($cf['game_id'] ?? null)) {
                $errors[] = "{$cWhere}.game_id must be a positive integer";
            }
            if (array_key_exists('mod_class_ids', $cf)) {
                // Empty = no mods offered on CurseForge (AddonGameMapService::curseForgeModClassIds()).
                checkList($errors, "{$cWhere}.mod_class_ids", $cf['mod_class_ids'], 'isPositiveId', 'a positive integer', false);
            }
            if (array_key_exists('modpack_class_id', $cf) && ! isPositiveId($cf['modpack_class_id'])) {
                $errors[] = "{$cWhere}.modpack_class_id must be a positive integer";
            }
        }
    }
}

// The server screen must be offered exactly on the servers whose egg maps to
// a configured game: a manifest tag without a game shows a screen that cannot
// resolve its game; a game tag missing from the manifest is never reachable.
$screen = null;
foreach ($manifest['ui']['screens'] ?? [] as $candidate) {
    if (($candidate['area'] ?? null) === 'server' && ($candidate['id'] ?? null) === 'addons') {
        $screen = $candidate;
    }
}

if ($screen === null) {
    $errors[] = "{$manifestPath}: server screen \"addons\" not found in ui.screens";
} else {
    $manifestTags = $screen['when']['eggTags']['any'] ?? null;
    if (! is_array($manifestTags) || ! array_is_list($manifestTags)) {
        $errors[] = "{$manifestPath}: server screen \"addons\" must declare when.eggTags.any as a list";
    } else {
        $manifestTags = array_map(fn ($t) => strtolower(trim((string) $t)), $manifestTags);
        $configTags = array_keys($allEggTags);
        foreach (array_diff($configTags, $manifestTags) as $tag) {
            $errors[] = "egg tag \"{$tag}\" (game \"{$allEggTags[$tag]}\") is missing from when.eggTags.any of the server screen in extension.json";
        }
        foreach (array_diff($manifestTags, $configTags) as $tag) {
            $errors[] = "egg tag \"{$tag}\" in when.eggTags.any of extension.json is not mapped to any game in gameConfig.json";
        }
    }
}

if ($errors !== []) {
    fwrite(STDERR, 'check-game-config: ' . count($errors) . " problem(s) in {$configPath}:\n");
    foreach ($errors as $error) {
        fwrite(STDERR, "  - {$error}\n");
    }
    exit(1);
}

echo 'check-game-config: OK (' . count($config) . ' games, ' . count($allEggTags) . " egg tags)\n";
exit(0);
