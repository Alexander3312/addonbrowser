<?php

use AddonBrowser\Http\Controllers\BrowseController;
use AddonBrowser\Http\Middleware\EnsureHasServerAccess;
use Illuminate\Support\Facades\Route;

// Final URLs: /api/client/extensions/addonbrowser/<path>. Authentication, 2FA and
// the panel's client throttle come from the provider; EnsureHasServerAccess
// adds "has at least one server", so these routes can't serve as an open relay.
// The third throttle parameter is an explicit key prefix: without it, Laravel
// shares one counter per user across every throttle:N,M group.
Route::middleware([EnsureHasServerAccess::class, 'throttle:60,1,addonbrowser-read'])->group(function () {
    Route::get('/search', [BrowseController::class, 'search'])->name('search');
    Route::get('/categories', [BrowseController::class, 'categories'])->name('categories');
    Route::get('/loaders', [BrowseController::class, 'loaders'])->name('loaders');
    Route::get('/game-versions', [BrowseController::class, 'gameVersions'])->name('game-versions');
    Route::get('/platforms', [BrowseController::class, 'platforms'])->name('platforms');
});

// Up to 10 CurseForge calls each with the panel's key: its own, lower limit.
Route::middleware([EnsureHasServerAccess::class, 'throttle:30,1,addonbrowser-files'])
    ->get('/files', [BrowseController::class, 'files'])
    ->name('files');
