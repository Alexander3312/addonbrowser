<?php

use AddonBrowser\Http\Controllers\AdminOverviewController;
use Illuminate\Support\Facades\Route;

// Final URLs: /api/admin/extensions/addonbrowser/<path>. Root administrators
// only (the provider mounts this file under the panel's admin-api group). The
// third throttle parameter is an explicit key prefix: without it, Laravel
// shares one counter per user across every throttle:N,M group.
Route::get('/overview', [AdminOverviewController::class, 'overview'])
    ->middleware('throttle:60,1,addonbrowser-admin-read')
    ->name('overview');

// POST: can't be triggered by a plain link. Reads only, but it calls the nodes.
Route::post('/current-state', [AdminOverviewController::class, 'currentState'])
    ->middleware('throttle:6,1,addonbrowser-admin-state')
    ->name('current-state');
