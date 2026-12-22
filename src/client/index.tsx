import './styles.css';
import { definePterodactylExtension } from '@pterodactyl/sdk';

export default definePterodactylExtension({
    setup({ screens }) {
        screens.register('addons', () => import('./screens/AddonsScreen'));
        screens.register('overview', () => import('./screens/AdminOverviewScreen'));
    },
});
