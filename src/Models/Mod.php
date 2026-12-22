<?php

namespace AddonBrowser\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\HasMany;

class Mod extends Model
{
    protected $table = 'ext_addonbrowser_mods';

    protected $fillable = ['game', 'name', 'modrinth_project_id', 'curseforge_project_id'];

    protected $casts = [
        'curseforge_project_id' => 'int',
    ];

    public function files(): HasMany
    {
        return $this->hasMany(ModFile::class, 'mod_id');
    }
}
