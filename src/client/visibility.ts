import type { SdkServer, SdkUser } from '@pterodactyl/sdk';

/**
 * A modpack install wipes the server: reserved for the owner and the root
 * administrators, as eggswitch requires (the backend answers `available: false`
 * to everyone else, this only spares subusers the request).
 */
export const canInstallModpacks = (user: Pick<SdkUser, 'rootAdmin'>, server: Pick<SdkServer, 'attributes'>): boolean =>
    user.rootAdmin === true || server.attributes.server_owner === true;
