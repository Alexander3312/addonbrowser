<?php

use AddonBrowser\Http\Controllers\ModpackController;
use AddonBrowser\Http\Controllers\ServerAddonController;
use Illuminate\Support\Facades\Route;

// Final URLs: /api/client/servers/{server}/extensions/addonbrowser/<path>. The
// stack lets the owner, root admins and every subuser through, and refuses a
// suspended or installing server; every action then checks `file.create`
// (modpack routes: owner or root admin, as eggswitch requires).
// The third throttle parameter is an explicit key prefix: without it, Laravel
// shares one counter per user across every throttle:N,M group.
Route::middleware('throttle:60,1,addonbrowser-server-read')->group(function () {
    Route::get('/resolve-game', [ServerAddonController::class, 'resolveGame'])->name('resolve-game');
    Route::get('/server-environment', [ServerAddonController::class, 'serverEnvironment'])->name('server-environment');
    Route::get('/modpack-install-available', [ModpackController::class, 'availability'])->name('modpack-install-available');
});

// "Installed" badges: lists the mods folder through Wings. Its own counter, as
// the tab calls it on open, after each download and repeatedly while a
// hash-based verification runs.
Route::middleware('throttle:30,1,addonbrowser-installed')
    ->get('/installed', [ServerAddonController::class, 'installed'])
    ->name('installed');

// download() writes a file to the node's disk through the daemon: stricter limit.
Route::post('/download', [ServerAddonController::class, 'download'])
    ->middleware('throttle:20,1,addonbrowser-download')
    ->name('download');

// A full reinstall through eggswitch: a handful per hour.
Route::post('/install-modpack', [ModpackController::class, 'install'])
    ->middleware('throttle:5,60,addonbrowser-install-modpack')
    ->name('install-modpack');
