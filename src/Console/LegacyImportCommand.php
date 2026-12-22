<?php

namespace AddonBrowser\Console;

use AddonBrowser\Support\LegacyImport;
use Illuminate\Console\Command;

class LegacyImportCommand extends Command
{
    protected $signature = 'addonbrowser:legacy-import {--dry-run : Only show what would be copied} {--drop-legacy : Drop the 1.x tables once fully imported}';

    protected $description = 'Import the Blueprint (1.x) Addon Browser tables into the 3.0 extension tables';

    public function handle(): int
    {
        $report = LegacyImport::run((bool) $this->option('dry-run'));

        $this->table(
            ['1.x table', 'rows (1.x)', 'rows (3.0 before)', 'status'],
            collect($report)->map(fn ($r, $table) => [$table, $r['legacy'], $r['target'], $r['status']])->values()->all()
        );

        if ($this->option('drop-legacy')) {
            if ($this->option('dry-run')) {
                $this->warn('--drop-legacy ignored with --dry-run.');
            } elseif ($this->confirm('Drop the 1.x tables that are fully imported? This cannot be undone.', false)) {
                foreach (LegacyImport::dropLegacy() as $table => $outcome) {
                    $this->line("{$table}: {$outcome}");
                }
            }
        }

        return self::SUCCESS;
    }
}
