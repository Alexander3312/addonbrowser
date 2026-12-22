<?php

namespace AddonBrowser\Http\Controllers;

use AddonBrowser\Services\AddonGameMapService;
use AddonBrowser\Services\CurseForgeService;
use AddonBrowser\Services\GameVersionService;
use AddonBrowser\Services\ModrinthService;
use AddonBrowser\Support\AddonBrowserLogger;
use AddonBrowser\Support\ReferentialDispatcher;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * Browsing routes: they touch no server, only the Modrinth and CurseForge APIs.
 * The game always comes from the request but is checked against gameConfig.json
 * (422 otherwise); the platform, the CurseForge class and the loader are
 * checked against that config too, never passed on as received.
 */
class BrowseController
{
    /**
     * Requested sort → `index` parameter of the Modrinth search. The keys are
     * also the list of accepted values for `sort`.
     */
    private const SORT_MODRINTH = [
        'relevance' => 'relevance',
        'popularity' => 'follows',
        'follows' => 'follows',
        'downloads' => 'downloads',
        'newest' => 'newest',
        'updated' => 'updated',
    ];

    /**
     * Requested sort → `sortField` of the CurseForge search (descending).
     * CurseForge has no relevance sort: `relevance` and `follows` fall back on
     * popularity (2). 6 = total downloads, 11 = release date, 3 = update date.
     */
    private const SORT_CURSEFORGE = [
        'relevance' => 2,
        'popularity' => 2,
        'follows' => 2,
        'downloads' => 6,
        'newest' => 11,
        'updated' => 3,
    ];

    /**
     * Accepted format for a game version ("Game Version" filters): letters,
     * digits, dots and dashes, 32 characters at most. Enough for Minecraft
     * versions (1.21.1, 26.2) and prevents injecting anything else into a
     * Modrinth facet.
     */
    private const GAME_VERSION_RULE = 'nullable|string|max:32|regex:/^[0-9A-Za-z][0-9A-Za-z.\-]*$/';

    public function __construct(
        private AddonGameMapService $gameMapService,
        private ModrinthService $modrinthService,
        private CurseForgeService $curseForgeService,
        private GameVersionService $gameVersionService,
        private ReferentialDispatcher $referentialDispatcher
    ) {
    }

    /**
     * Search for addons on Modrinth or CurseForge.
     */
    public function search(Request $request): JsonResponse
    {
        $game = $this->validatedGame($request);
        $request->validate([
            'query' => 'nullable|string|max:256',
            'classId' => 'nullable|integer',
            // Text on Modrinth (e.g. "adventure"), integer on CurseForge: checked
            // afterwards depending on the platform. An `integer` rule here would
            // reject every Modrinth category.
            'categoryId' => 'nullable|string|max:64',
            'offset' => 'nullable|integer|min:0',
            'limit' => 'nullable|integer|min:1|max:50',
            'loader' => 'nullable|string|max:64',
            'sort' => 'nullable|string|in:' . implode(',', array_keys(self::SORT_MODRINTH)),
            'gameVersion' => self::GAME_VERSION_RULE,
            // `mod` (default) or `modpack`: a Modrinth facet, and the enforced
            // class on CurseForge. Never plugins.
            'project_type' => 'nullable|string|in:mod,modpack',
            'platform' => 'nullable|string|in:modrinth,curseforge',
        ]);

        $query = (string) $request->input('query', '');
        $classId = $request->input('classId');
        $categoryId = $request->input('categoryId');
        $offset = (int) $request->input('offset', 0);
        $limit = (int) $request->input('limit', 12);
        // Loader kept only if it's one of the game's loaders (never free text
        // passed on to the API).
        $loader = in_array($request->input('loader'), $this->gameMapService->loaders($game), true)
            ? $request->input('loader')
            : null;
        $sort = $request->input('sort') ?: 'relevance';
        $gameVersion = $request->input('gameVersion') ?: null;
        $projectType = $request->input('project_type') === 'modpack' ? 'modpack' : 'mod';
        $platform = $this->resolvePlatform($game, $request->input('platform'));

        if ($unavailable = $this->curseForgeUnavailable($platform)) {
            return $unavailable;
        }

        AddonBrowserLogger::debug('Addon search request', ['game' => $game, 'platform' => $platform, 'query' => $query, 'offset' => $offset, 'loader' => $loader, 'project_type' => $projectType]);

        try {
            if ($platform === 'modrinth') {
                // Category kept only if it's in the known list for this mode
                // (never free text injected into the facets).
                $knownCategories = array_column($this->modrinthService->getCategories($projectType)['data'] ?? [], 'id');
                $modrinthCategory = in_array($categoryId, $knownCategories, true) ? $categoryId : null;

                $result = $this->modrinthService->search(
                    $query ?: null,
                    $projectType,
                    $offset,
                    $limit,
                    self::SORT_MODRINTH[$sort],
                    $loader,
                    $modrinthCategory,
                    $gameVersion
                );
                AddonBrowserLogger::debug('Modrinth search result', ['result' => $result]);

                return new JsonResponse($result);
            }

            // Class enforced server-side (the game's mods or modpacks), never
            // the client's as is.
            [$allowed, $effectiveClassId] = $this->resolveCurseForgeClassId($game, $projectType, $classId);
            if (! $allowed) {
                return new JsonResponse(['data' => [], 'pagination' => ['index' => $offset, 'pageSize' => $limit, 'totalCount' => 0]]);
            }

            $result = $this->curseForgeService->search(
                $game,
                $query ?: null,
                $effectiveClassId,
                is_string($categoryId) && ctype_digit($categoryId) ? (int) $categoryId : null,
                $offset,
                $limit,
                self::SORT_CURSEFORGE[$sort],
                $loader,
                $gameVersion
            );
            AddonBrowserLogger::debug('CurseForge search result', ['result' => $result]);

            // Indexing of the recent files into the mod reference,
            // in the background: never changes the response.
            $this->referentialDispatcher->searched($game, $projectType, $result, $request->user()?->getAuthIdentifier());

            return new JsonResponse($result);
        } catch (\Exception $ex) {
            AddonBrowserLogger::error('Addon search error: ' . $ex->getMessage(), ['exception' => $ex]);

            return new JsonResponse([
                'data' => [],
                'pagination' => ['index' => $offset, 'pageSize' => $limit, 'totalCount' => 0],
            ]);
        }
    }

    /**
     * Categories (or classes) available for a game.
     */
    public function categories(Request $request): JsonResponse
    {
        $game = $this->validatedGame($request);
        $request->validate([
            'classId' => 'nullable|integer',
            'project_type' => 'nullable|string|in:mod,modpack',
            'platform' => 'nullable|string|in:modrinth,curseforge',
        ]);

        $classId = $request->input('classId');
        $projectType = $request->input('project_type') === 'modpack' ? 'modpack' : 'mod';
        $platform = $this->resolvePlatform($game, $request->input('platform'));

        if ($unavailable = $this->curseForgeUnavailable($platform)) {
            return $unavailable;
        }

        try {
            if ($platform === 'modrinth') {
                return new JsonResponse($this->modrinthService->getCategories($projectType));
            }

            // A game with a single mods class (Minecraft, Hytale) gets its
            // subcategories directly, without a list of classes. A game with
            // several (Palworld) gets its classes and their subcategories,
            // filtered to keep only mods.
            [$allowed, $effectiveClassId] = $this->resolveCurseForgeClassId($game, $projectType, $classId);
            if (! $allowed) {
                return new JsonResponse(['data' => []]);
            }

            $allowedClassIds = $projectType === 'modpack'
                ? [$this->curseForgeService->modpackClassId($game)]
                : $this->curseForgeService->modClassIds($game);
            $data = array_values(array_filter(
                $this->curseForgeService->getCategories($game, $effectiveClassId)['data'] ?? [],
                fn ($c) => in_array((int) (! empty($c['isClass']) ? ($c['id'] ?? 0) : ($c['classId'] ?? 0)), $allowedClassIds, true)
            ));

            return new JsonResponse(['data' => $data]);
        } catch (\Exception $ex) {
            AddonBrowserLogger::error('Categories fetch error: ' . $ex->getMessage());

            return new JsonResponse(['data' => []]);
        }
    }

    /**
     * Loaders offered for a game on a platform.
     */
    public function loaders(Request $request): JsonResponse
    {
        $game = $this->validatedGame($request);
        $request->validate(['platform' => 'nullable|string|in:modrinth,curseforge']);

        $platform = $this->resolvePlatform($game, $request->input('platform'));

        // The game's loaders (gameConfig.json), in their order, limited to those
        // the platform really knows. A game without loaders → empty list, and
        // the frontend hides the filter.
        $wanted = $this->gameMapService->loaders($game);
        if ($wanted === []) {
            return new JsonResponse([]);
        }

        if ($unavailable = $this->curseForgeUnavailable($platform)) {
            return $unavailable;
        }

        try {
            $supported = $platform === 'modrinth'
                ? $this->modrinthService->getLoaders('mod')
                : $this->curseForgeService->getModLoaderTypes();

            return new JsonResponse(array_values(array_intersect($wanted, $supported)));
        } catch (\Exception $ex) {
            AddonBrowserLogger::error('Loaders fetch error: ' . $ex->getMessage());

            return new JsonResponse([]);
        }
    }

    /**
     * Versions (Modrinth) or files (CurseForge) of one project.
     */
    public function files(Request $request): JsonResponse
    {
        $request->validate([
            // Modrinth ids are alphanumeric (e.g. "AANobbMI"), CurseForge ones
            // are numeric: modId can't be validated as an integer for both.
            'modId' => 'required|string|max:64',
            'platform' => 'required|string|in:modrinth,curseforge',
            'gameVersion' => self::GAME_VERSION_RULE,
        ]);

        $modId = (string) $request->input('modId');
        $platform = (string) $request->input('platform');
        $gameVersion = $request->input('gameVersion') ?: null;

        if ($unavailable = $this->curseForgeUnavailable($platform)) {
            return $unavailable;
        }

        // Each platform's own id format, so nothing else reaches its API path.
        if ($platform === 'curseforge' ? ! ctype_digit($modId) : preg_match('/^[A-Za-z0-9]{1,64}$/', $modId) !== 1) {
            return new JsonResponse(['message' => 'Invalid project id.'], 422);
        }

        try {
            if ($platform === 'modrinth') {
                return new JsonResponse($this->modrinthService->getProjectVersions($modId, $gameVersion));
            }

            return new JsonResponse($this->curseForgeService->getModFiles((int) $modId, $gameVersion));
        } catch (\Exception $ex) {
            AddonBrowserLogger::error('Addon files fetch error: ' . $ex->getMessage());

            return new JsonResponse(['data' => []]);
        }
    }

    /**
     * Versions offered in the "Game Version" filter, newest first (an empty list
     * means no version filter for this game).
     */
    public function gameVersions(Request $request): JsonResponse
    {
        $game = $this->validatedGame($request);

        return new JsonResponse(['data' => $this->gameVersionService->listVersions($game)]);
    }

    /**
     * Platforms usable right now for a game: the configured ones, minus
     * CurseForge when no API key is saved. The frontend uses it to hide a
     * platform instead of offering one that would answer 503.
     */
    public function platforms(Request $request): JsonResponse
    {
        $game = $this->validatedGame($request);

        $available = array_values(array_filter(
            $this->gameMapService->availablePlatforms($game),
            fn (string $platform) => $platform !== 'curseforge' || $this->curseForgeService->isAvailable()
        ));

        return new JsonResponse([
            'platforms' => $available,
            'default' => $available[0] ?? null,
        ]);
    }

    /**
     * The `game` parameter, lowercased and required to be a game of
     * gameConfig.json: anything else is a 422, never passed on to the services.
     */
    private function validatedGame(Request $request): string
    {
        $game = $request->input('game');
        $request->merge(['game' => is_string($game) ? strtolower($game) : $game]);

        $request->validate(['game' => ['required', 'string', 'max:64', 'in:' . implode(',', $this->gameMapService->games())]]);

        return (string) $request->input('game');
    }

    /**
     * Resolves the effective platform for a request: the requested one if it's
     * one of those available for this game, otherwise the game's default
     * platform. A game like Hytale/Palworld only has CurseForge, even if the
     * client sends "modrinth".
     */
    private function resolvePlatform(string $game, mixed $requestedPlatform): string
    {
        $requested = is_string($requestedPlatform) ? strtolower($requestedPlatform) : null;

        if ($requested !== null && in_array($requested, $this->gameMapService->availablePlatforms($game), true)) {
            return $requested;
        }

        return $this->gameMapService->defaultPlatform($game);
    }

    /** A 503 when CurseForge is asked for and no API key is saved; null otherwise. */
    private function curseForgeUnavailable(string $platform): ?JsonResponse
    {
        if ($platform === 'curseforge' && ! $this->curseForgeService->isAvailable()) {
            return new JsonResponse(['message' => 'CurseForge is not configured on this panel.'], 503);
        }

        return null;
    }

    /**
     * CurseForge class enforced for a browsing request, never the client's as is.
     * Returns [allowed, classId]:
     * - `modpack` → the game's modpacks class (Minecraft only);
     * - `mod` → one of the game's "mods" classes. The requested one if it's in
     *   the list; otherwise, if there's only one, that one; otherwise null = all
     *   of the game's classes, which only brings back mods because the list then
     *   covers all its classes.
     * Not allowed (no known class for this mode) → the caller returns nothing,
     * rather than plugins, worlds or resource packs.
     *
     * @return array{0: bool, 1: ?int}
     */
    private function resolveCurseForgeClassId(string $game, string $projectType, mixed $requestedClassId): array
    {
        if ($projectType === 'modpack') {
            $modpackClassId = $this->curseForgeService->modpackClassId($game);

            return [$modpackClassId !== null, $modpackClassId];
        }

        $modClassIds = $this->curseForgeService->modClassIds($game);
        if ($modClassIds === []) {
            return [false, null];
        }

        $requested = is_numeric($requestedClassId) ? (int) $requestedClassId : null;
        if ($requested !== null && in_array($requested, $modClassIds, true)) {
            return [true, $requested];
        }

        return [true, count($modClassIds) === 1 ? $modClassIds[0] : null];
    }
}
