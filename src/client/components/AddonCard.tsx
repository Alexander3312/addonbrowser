import { Badge, Card, NamedIcon } from '@pterodactyl/sdk';
import type { Addon, InstalledModFile } from '../types';
import { formatCount } from '../normalize';

interface Props {
    addon: Addon;
    onSelect: (addon: Addon) => void;
    /** Files of the mods folder that belong to this mod. */
    installed: InstalledModFile[];
}

export default function AddonCard({ addon, onSelect, installed }: Props) {
    // Every file of the mod is disabled (`.disabled`): the mod is on the server but off.
    const allDisabled = installed.length > 0 && installed.every((file) => file.disabled);

    return (
        // The whole card is clickable through its title button, stretched over it: the list keeps
        // its items, and the button keeps a text-only content. The ring is drawn by the list item,
        // around the card, so the card's own look stays the theme's (its corners follow the
        // classic Card radius: a theme with rounder cards gets a slightly squarer ring).
        <li className={'ab:rounded-sm ab:transition-shadow ab:hover:ring-1 ab:hover:ring-primary ab:focus-within:ring-2 ab:focus-within:ring-ring/50'}>
            <Card className={'ab:relative ab:flex ab:h-full ab:flex-col ab:gap-3 ab:p-5'}>
                <div className={'ab:flex ab:items-start ab:gap-4'}>
                    {addon.iconUrl ? (
                        <img src={addon.iconUrl} alt={''} loading={'lazy'} className={'ab:size-16 ab:shrink-0 ab:rounded-md ab:object-cover'} />
                    ) : (
                        <div className={'ab:size-16 ab:shrink-0 ab:rounded-md ab:bg-muted'} />
                    )}
                    <div className={'ab:grid ab:min-w-0 ab:flex-1 ab:justify-items-start ab:gap-0.5'}>
                        <button
                            type={'button'}
                            aria-label={`Versions of ${addon.title}`}
                            onClick={() => onSelect(addon)}
                            className={
                                'ab:block ab:max-w-full ab:cursor-pointer ab:truncate ab:text-left ab:text-lg ab:font-semibold ab:text-foreground ab:after:absolute ab:after:inset-0 ab:after:content-[""] ab:focus-visible:outline-none'
                            }
                        >
                            {addon.title}
                        </button>
                        {addon.author && <p className={'ab:max-w-full ab:truncate ab:text-xs ab:text-muted-foreground'}>by {addon.author}</p>}
                        {installed.length > 0 && (
                            <Badge
                                tone={allDisabled ? 'neutral' : 'success'}
                                variant={'soft'}
                                size={'sm'}
                                title={installed.map((file) => file.filename).join('\n')}
                                // Above the stretched button, so that its file list shows on hover.
                                className={'ab:relative ab:z-10 ab:mt-1'}
                            >
                                <span className={'ab:inline-flex ab:items-center ab:gap-1'}>
                                    <NamedIcon name={'check'} size={12} aria-hidden={'true'} />
                                    {allDisabled ? 'Installed (disabled)' : 'Installed'}
                                </span>
                            </Badge>
                        )}
                    </div>
                </div>
                <p className={'ab:line-clamp-2 ab:h-10 ab:overflow-hidden ab:text-sm ab:text-muted-foreground'}>{addon.description}</p>
                {addon.categories.length > 0 && (
                    <p className={'ab:flex ab:flex-wrap ab:gap-1'}>
                        {addon.categories.slice(0, 3).map((category) => (
                            <Badge key={category} tone={'accent'} variant={'soft'} size={'sm'}>
                                {category}
                            </Badge>
                        ))}
                    </p>
                )}
                <p className={'ab:mt-auto ab:flex ab:items-center ab:justify-between ab:gap-3 ab:border-t ab:border-border ab:pt-3 ab:text-xs ab:text-muted-foreground'}>
                    <span className={'ab:inline-flex ab:items-center ab:gap-1'}>
                        <NamedIcon name={'download'} size={14} aria-hidden={'true'} />
                        {formatCount(addon.downloads)} downloads
                    </span>
                    {addon.updatedAt && (
                        <span className={'ab:inline-flex ab:items-center ab:gap-1'}>
                            <NamedIcon name={'clock'} size={14} aria-hidden={'true'} />
                            <span className={'ab:sr-only'}>updated </span>
                            {new Date(addon.updatedAt).toLocaleDateString()}
                        </span>
                    )}
                </p>
            </Card>
        </li>
    );
}
