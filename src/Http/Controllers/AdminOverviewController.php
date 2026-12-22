<?php

namespace AddonBrowser\Http\Controllers;

use AddonBrowser\Services\AdminOverviewService;
use AddonBrowser\Support\CollisionJournal;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * Addon Browser's admin screen, **read-only**: collisions in the mod
 * reference, journal (`addonbrowser-collisions.log`), event statistics, games
 * of gameConfig.json, and the servers' current state computed on demand. Root
 * administrators only: the `admin-api` middleware group of routes/admin.php
 * refuses everyone else.
 *
 * Every query is made by Services\AdminOverviewService; nothing here writes.
 * No path or game comes from the request: the only input is the journal
 * filter, checked against the known types.
 */
class AdminOverviewController
{
    public function __construct(private AdminOverviewService $overview)
    {
    }

    /** GET /overview — collisions, journal, statistics, games (the current state is not computed). */
    public function overview(Request $request): JsonResponse
    {
        $type = $request->query('type');
        $type = is_string($type) && in_array($type, CollisionJournal::TYPES, true) ? $type : null;

        return response()->json([
            'collisions' => $this->overview->collisions(),
            'journal' => $this->overview->journal($type),
            'journal_types' => CollisionJournal::TYPES,
            'stats' => $this->overview->stats(),
            'games' => $this->overview->games(),
            'limits' => [
                'collision_keys' => AdminOverviewService::MAX_COLLISION_KEYS,
                'journal_lines' => AdminOverviewService::JOURNAL_LIMIT,
                'max_servers' => AdminOverviewService::MAX_SERVERS,
                'time_budget' => AdminOverviewService::TIME_BUDGET,
            ],
        ]);
    }

    /** POST /current-state — the bounded, read-only computation (one at a time, see the service). */
    public function currentState(): JsonResponse
    {
        return response()->json($this->overview->currentState());
    }
}
