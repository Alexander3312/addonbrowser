<?php

namespace AddonBrowser\Models;

use Illuminate\Database\Eloquent\Model;

class Stat extends Model
{
    protected $table = 'ext_addonbrowser_stats';

    public $timestamps = false;

    protected $fillable = ['day', 'game', 'metric', 'total'];

    protected $casts = [
        'total' => 'int',
    ];
}
