<?php

use AddonBrowser\Support\LegacyImport;
use Illuminate\Database\Migrations\Migration;

// On the first enable, the panel runs the migrations before it registers the
// extension's autoloader, so the class is loaded by hand. It only uses Laravel.
if (! class_exists(LegacyImport::class)) {
    require_once __DIR__ . '/../../src/Support/LegacyImport.php';
}

return new class extends Migration {
    /**
     * Copies the data of the 1.x (Blueprint) tables, if any, into the new ones.
     * Never deletes anything; does nothing when there is nothing to import or
     * the new tables already hold data (see LegacyImport).
     */
    public function up(): void
    {
        LegacyImport::run(false);
    }

    public function down(): void
    {
        // Nothing to undo: the 1.x tables are left untouched.
    }
};
