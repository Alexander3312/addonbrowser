<?php

use AddonBrowser\Services\FilenameNormalizer;
use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

// The panel may run the migrations before it registers the extension's
// autoloader, so the class is loaded by hand. It only uses PHP itself.
if (! class_exists(FilenameNormalizer::class)) {
    require_once __DIR__ . '/../../src/Services/FilenameNormalizer.php';
}

return new class extends Migration {
    /**
     * Recomputes the stored normalized keys with the current rules: keys computed
     * by earlier rules dropped a word glued to a version
     * (`create-confectionery1.20.1_v1.1.3.jar` gave `create`). Only the keys that
     * changed are written.
     */
    public function up(): void
    {
        if (! Schema::hasTable('ext_addonbrowser_mod_files')) {
            return;
        }

        $config = json_decode((string) @file_get_contents(__DIR__ . '/../../resources/gameConfig.json'), true) ?: [];
        $normalizer = new FilenameNormalizer();

        DB::table('ext_addonbrowser_mod_files')->select(['id', 'game', 'filename', 'filename_key'])->orderBy('id')
            ->chunkById(500, function ($rows) use ($config, $normalizer) {
                foreach ($rows as $row) {
                    $name = $config[strtolower($row->game)]['installed_detection']['normalizer'] ?? null;
                    if (! is_string($name) || ! $normalizer->has($name)) {
                        continue;
                    }
                    $key = $normalizer->key($row->filename, $name);
                    if ($key !== $row->filename_key) {
                        DB::table('ext_addonbrowser_mod_files')->where('id', $row->id)->update(['filename_key' => $key]);
                    }
                }
            });
    }

    public function down(): void
    {
        // The previous keys are not kept.
    }
};
