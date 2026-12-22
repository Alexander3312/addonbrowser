import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, Button, Checkbox, Dialog, Input, Label, Select, Spinner, toast, useCurrentServerRequired, useExtensionAction } from '@pterodactyl/sdk';
import { errorMessage, getModpackAvailability, installModpack, queryKeys } from '../api';
import { capGameVersions } from '../normalize';
import type { Addon, AddonFile } from '../types';

interface Props {
    addon: Addon;
    file: AddonFile;
    onCancel: () => void;
    onInstalled: (progressId: string | null) => void;
}

/** Nothing is sent before the exact name of the server is typed; eggswitch checks it again. */
export default function ModpackConfirmDialog({ addon, file, onCancel, onInstalled }: Props) {
    const server = useCurrentServerRequired();
    const identifier = server.attributes.identifier;
    const serverName = server.attributes.name;
    const queryClient = useQueryClient();
    const gameVersions = capGameVersions(file.rawGameVersions);

    const [typed, setTyped] = useState('');
    const [backup, setBackup] = useState(true);
    const [image, setImage] = useState<string | null>(null);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);

    // Asked again with this version's game versions: the recommended Java image depends on them.
    const availability = useQuery({
        queryKey: [...queryKeys.all(identifier), 'modpack-availability', addon.platform, gameVersions],
        queryFn: () => getModpackAvailability(identifier, addon.platform, gameVersions),
    });
    const data = availability.data;
    const hasSlot = Boolean(data) && data!.backup_limit > 0 && data!.backup_used < data!.backup_limit;
    const withBackup = hasSlot && backup;
    const images = data?.docker_images ?? [];
    const dockerImage = image ?? (images.some((option) => option.id === data?.recommended_image) ? data!.recommended_image : images[0]?.id ?? null);
    const matches = typed.trim() === serverName.trim();
    const label = file.name && file.name !== addon.title ? `${addon.title} (${file.name})` : `${addon.title} ${file.versionNumber}`;

    const install = useExtensionAction('install-modpack', async () => {
        if (!matches || pending || !data?.available) return;

        setPending(true);
        setError(null);
        try {
            const result = await installModpack(identifier, {
                platform: addon.platform,
                projectId: addon.id,
                versionNumber: file.versionNumber,
                confirm_server_name: typed.trim(),
                with_backup: withBackup,
                dockerImage,
                gameVersions,
            });
            toast.success(`Installing ${addon.title}.`);
            // The install in progress is now this one: an earlier one (dismissed or not) must not come back.
            void queryClient.invalidateQueries({ queryKey: [...queryKeys.all(identifier), 'modpack-availability'] });
            onInstalled(result.progress_id);
        } catch (cause) {
            const message = errorMessage(cause);
            setError(message);
            toast.error(message);
            setPending(false);
        }
    });

    let body;
    if (availability.isLoading) {
        body = <Spinner centered />;
    } else if (availability.isError) {
        body = <Alert type={'danger'}>{errorMessage(availability.error)}</Alert>;
    } else if (!data?.available) {
        body = <Alert type={'warning'}>Modpacks can't be installed on this server from this source.</Alert>;
    } else {
        body = (
            <>
                <Alert type={'danger'}>
                    <strong>All the files of this server will be deleted</strong> and replaced by {label}. Once the deletion has begun, it cannot be undone.
                    {withBackup ? ' A safety backup is made first.' : ' No backup is made.'}
                </Alert>
                <div className={'ab:flex ab:items-start ab:gap-2'}>
                    <Checkbox id={'ab-modpack-backup'} checked={withBackup} disabled={!hasSlot || pending} onChange={setBackup} />
                    <Label htmlFor={'ab-modpack-backup'}>
                        Make a backup before reinstalling
                        {!hasSlot && (
                            <span className={'ab:block ab:text-xs ab:text-muted-foreground'}>
                                {data.backup_limit === 0
                                    ? 'This server has no backup slot.'
                                    : `Every backup slot is used (${data.backup_used} of ${data.backup_limit}): delete a backup to make one.`}
                            </span>
                        )}
                    </Label>
                </div>
                {images.length > 0 && (
                    <div className={'ab:grid ab:gap-1'}>
                        <Label htmlFor={'ab-modpack-image'}>Java version</Label>
                        <Select
                            id={'ab-modpack-image'}
                            value={dockerImage ?? ''}
                            options={images.map((option) => ({ value: option.id, label: option.label }))}
                            onChange={(value) => setImage(String(value))}
                        />
                        <p className={'ab:text-xs ab:text-muted-foreground'}>
                            Pre-selected from this version's Minecraft version. It can be changed later from the server's Startup page.
                        </p>
                    </div>
                )}
                <div className={'ab:grid ab:gap-1'}>
                    <Label htmlFor={'ab-modpack-confirm'}>
                        Type the server name <strong className={'ab:normal-case'}>{serverName}</strong> to confirm
                    </Label>
                    <Input id={'ab-modpack-confirm'} autoComplete={'off'} value={typed} disabled={pending} onChange={(event) => setTyped(event.target.value)} />
                </div>
                {error && <Alert type={'danger'}>{error}</Alert>}
            </>
        );
    }

    return (
        <Dialog open onClose={pending ? () => undefined : onCancel} title={`Install ${addon.title}?`} description={'The server is reinstalled with this modpack.'}>
            <div className={'ab:grid ab:gap-3'}>
                {body}
                <Dialog.Footer>
                    <Button isSecondary disabled={pending} onClick={onCancel}>
                        Cancel
                    </Button>
                    <Button color={'red'} disabled={!matches || !data?.available} isLoading={pending} onClick={() => install()}>
                        Reinstall with this modpack
                    </Button>
                </Dialog.Footer>
            </div>
        </Dialog>
    );
}
