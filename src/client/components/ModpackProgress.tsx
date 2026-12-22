import { Alert, Button, ProgressBar, useExtensionJobProgress } from '@pterodactyl/sdk';

interface Props {
    id: string;
    onDismiss: () => void;
}

const ALERTS = { running: 'info', completed: 'success', failed: 'danger' } as const;
const TONES = { running: 'accent', completed: 'success', failed: 'danger' } as const;
const TITLES = { running: 'Installing the modpack', completed: 'Modpack installed', failed: 'Modpack install failed' } as const;

/** A user job: the panel refuses every server route, a server job's progress included, while the server installs. */
export default function ModpackProgress({ id, onDismiss }: Props) {
    const progress = useExtensionJobProgress(id);

    // Expired (kept an hour after its last update) or not this user's: nothing left to show.
    if (progress.isError || !progress.data) return null;

    const { status, percent, message } = progress.data;

    return (
        <Alert type={ALERTS[status]} title={TITLES[status]}>
            <div className={'ab:grid ab:gap-2'}>
                <p>{message}</p>
                <ProgressBar value={Math.round(percent)} tone={TONES[status]} label={'Modpack install'} />
                {status === 'running' && (
                    <p className={'ab:text-xs'}>While the server reinstalls, the panel shows its installer screen. Come back to this page once it's done.</p>
                )}
                <div>
                    <Button size={'xsmall'} isSecondary onClick={onDismiss}>
                        Dismiss
                    </Button>
                </div>
            </div>
        </Alert>
    );
}
