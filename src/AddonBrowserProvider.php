<?php

namespace AddonBrowser;

use AddonBrowser\Console\LegacyImportCommand;
use AddonBrowser\Jobs\WatchModpackInstallJob;
use AddonBrowser\Support\EggSwitchBridge;
use AddonBrowser\Support\ExtensionInfo;
use AddonBrowser\Support\ModpackTracking;
use Illuminate\Support\Facades\Bus;
use Pterodactyl\Events\Server\OperationCompleted;
use Pterodactyl\Extensions\ExtensionProvider;
use Pterodactyl\Services\Extensions\ExtensionSettingDefinition;
use Pterodactyl\Services\Extensions\ExtensionSettingsDefinition;

class AddonBrowserProvider extends ExtensionProvider
{
    public function register(): void
    {
        $this->app->instance(ExtensionInfo::class, new ExtensionInfo($this->extension->version));
    }

    public function boot(): void
    {
        // routes/client.php, server.php and admin.php are mounted when they exist.
        $this->registerApiRoutes();
        $this->registerCommands([LegacyImportCommand::class]);

        // End of a modpack reinstall: capture without waiting for the watch's next run.
        $this->listenToServerOperations(function (OperationCompleted $event): void {
            if ($event->operation !== 'reinstall' || ($tracked = ModpackTracking::get($event->serverUuid)) === null) {
                return;
            }
            // Either order with eggswitch's own listener; any other reinstall is ignored.
            [$state] = EggSwitchBridge::requestState($tracked['pending_id']);
            if (! in_array($state, [EggSwitchBridge::STATE_INSTALLING, EggSwitchBridge::STATE_DONE], true)) {
                return;
            }
            if (! $event->successful) {
                ModpackTracking::progress($tracked['progress_id'], 99, 'The modpack install script failed. Check the server console.', 'failed');

                return;
            }
            Bus::dispatch(new WatchModpackInstallJob($tracked['pending_id'], $event->serverUuid, $tracked['platform'], $tracked['requested_at'], $tracked['progress_id'], true));
        });

        // No setting is exposed to the frontend: two of them are secrets.
        $this->registerSettings(new ExtensionSettingsDefinition($this->settings(), [
            ExtensionSettingDefinition::make('curseforge_api_key', 'curseforge_api_key', null, ['nullable', 'string', 'max:512'])
                ->label('CurseForge API key')
                ->help('API key from the CurseForge for Studios console. Without it, CurseForge is unavailable and only Modrinth is offered.')
                ->field('password')
                ->secret(),
            ExtensionSettingDefinition::make('modrinth_api_key', 'modrinth_api_key', null, ['nullable', 'string', 'regex:/^[A-Za-z0-9_\-.]{8,512}$/'])
                ->label('Modrinth API token')
                ->help('Optional personal token. It only identifies this panel\'s traffic and does not raise the rate limit; give it no write scope.')
                ->field('password')
                ->secret(),
            ExtensionSettingDefinition::make('modpack_egg_minecraft_modrinth', 'modpack_egg_minecraft_modrinth', null, ['nullable', 'integer', 'min:1', 'max:4294967295'])
                ->label('Minecraft modpack egg (Modrinth)')
                ->help('Id of the egg that installs Modrinth modpacks (mrpack-install). Empty: Modrinth modpacks are off. Needs the Egg Switch extension, with this egg in its "for other extensions" list.')
                ->field('number'),
            ExtensionSettingDefinition::make('modpack_egg_minecraft_curseforge', 'modpack_egg_minecraft_curseforge', null, ['nullable', 'integer', 'min:1', 'max:4294967295'])
                ->label('Minecraft modpack egg (CurseForge)')
                ->help('Id of the egg that installs CurseForge modpacks (PROJECT_ID / VERSION_ID variables). Empty: CurseForge modpacks are off. Same Egg Switch requirement.')
                ->field('number'),
            ExtensionSettingDefinition::make('log_level', 'log_level', 'error', ['required', 'in:debug,info,warning,error,none'])
                ->label('Log level')
                ->help('Verbosity of the "[AddonBrowser]" entries in the panel log. "debug" also logs raw API responses: use it for troubleshooting only.')
                ->field('select', [
                    ['value' => 'debug', 'label' => 'Debug'],
                    ['value' => 'info', 'label' => 'Info'],
                    ['value' => 'warning', 'label' => 'Warning'],
                    ['value' => 'error', 'label' => 'Error (default)'],
                    ['value' => 'none', 'label' => 'None'],
                ]),
        ]));
    }
}
