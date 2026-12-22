<?php

namespace AddonBrowser\Support;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * One-time copy of the 1.x (Blueprint) tables into the `ext_addonbrowser_*`
 * ones, ids and links preserved. Idempotent: it only copies when the 1.x table
 * exists and the new one is empty. It never deletes a 1.x table by itself
 * (see dropLegacy(), only on an explicit admin request).
 */
class LegacyImport
{
    /** 1.x tables whose new tables reference each other (mod_files.mod_id). */
    private const LINKED = ['addonbrowser_mods', 'addonbrowser_mod_files'];

    /** 1.x table => [new table, columns]. Order matters: mod_files references mods. */
    private const TABLES = [
        'addonbrowser_mods' => ['ext_addonbrowser_mods', ['id', 'game', 'name', 'modrinth_project_id', 'curseforge_project_id', 'created_at', 'updated_at']],
        'addonbrowser_mod_files' => ['ext_addonbrowser_mod_files', ['id', 'game', 'mod_id', 'filename', 'filename_key', 'size', 'sha1', 'cf_fingerprint', 'modrinth_version_id', 'curseforge_file_id', 'source', 'created_at', 'updated_at']],
        'addonbrowser_stats' => ['ext_addonbrowser_stats', ['id', 'day', 'game', 'metric', 'total']],
    ];

    /**
     * @return array<string, array{legacy: int, target: int, copied: int, status: string}> by 1.x table name
     */
    public static function run(bool $dryRun): array
    {
        $report = [];
        $copy = [];
        // mod_files rows point at mods by id: the two are copied together or
        // not at all, otherwise files would end up on the wrong mods.
        $linkedTargetsInUse = self::anyHasRows(self::LINKED);

        foreach (self::TABLES as $legacy => [$target, $columns]) {
            if (! Schema::hasTable($legacy) || ! Schema::hasTable($target)) {
                $report[$legacy] = ['legacy' => 0, 'target' => 0, 'copied' => 0, 'status' => 'absent'];
                continue;
            }

            $legacyCount = DB::table($legacy)->count();
            $targetCount = DB::table($target)->count();

            if ($legacyCount === 0) {
                $status = 'empty';
            } elseif ($targetCount > 0 || (in_array($legacy, self::LINKED, true) && $linkedTargetsInUse)) {
                $status = 'skipped (target not empty)';
            } else {
                $status = $dryRun ? 'would copy' : 'copied';
                $copy[$legacy] = [$target, $columns];
            }
            $report[$legacy] = ['legacy' => $legacyCount, 'target' => $targetCount, 'copied' => 0, 'status' => $status];
        }

        if ($dryRun || $copy === []) {
            return $report;
        }

        DB::transaction(function () use ($copy, &$report) {
            foreach ($copy as $legacy => [$target, $columns]) {
                // Through the query builder so the panel's table prefix
                // applies to both tables, as it does to the checks above.
                DB::table($target)->insertUsing($columns, DB::table($legacy)->select($columns));
                $report[$legacy]['copied'] = DB::table($target)->count();
            }
        });

        return $report;
    }

    /** @param string[] $legacyTables */
    private static function anyHasRows(array $legacyTables): bool
    {
        foreach ($legacyTables as $legacy) {
            $target = self::TABLES[$legacy][0];
            if (Schema::hasTable($target) && DB::table($target)->exists()) {
                return true;
            }
        }

        return false;
    }

    /**
     * Drops the 1.x tables, only if each one's rows are all in the new table:
     * every 1.x id must exist there, a row count alone would let rows created
     * since the import hide 1.x rows that were never copied.
     *
     * @return array<string, string> by 1.x table name: dropped / absent / kept (reason)
     */
    public static function dropLegacy(): array
    {
        $result = [];
        // mod_files first (foreign key to mods).
        foreach (array_reverse(array_keys(self::TABLES)) as $legacy) {
            [$target] = self::TABLES[$legacy];
            if (! Schema::hasTable($legacy)) {
                $result[$legacy] = 'absent';
            } elseif (! Schema::hasTable($target)) {
                $result[$legacy] = 'kept (not fully imported)';
            } elseif (DB::table($legacy)->whereNotIn('id', DB::table($target)->select('id'))->exists()) {
                $result[$legacy] = 'kept (some 1.x rows are not in the 3.0 table: check, then drop it by hand)';
            } elseif ($legacy === 'addonbrowser_mods' && Schema::hasTable('addonbrowser_mod_files')) {
                // Its files' table was kept above, and still references it.
                $result[$legacy] = 'kept (its files table was kept)';
            } else {
                Schema::drop($legacy);
                $result[$legacy] = 'dropped';
            }
        }

        return $result;
    }
}
