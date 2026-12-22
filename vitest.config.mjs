import { defineConfig } from 'vitest/config';
import { pterodactylTestAliases, pterodactylTestSetup, pterodactylTestDirectory } from '@pterodactyl/sdk/vitest';

// Node 25+ ships its own localStorage global, which hides jsdom's and is
// undefined without --localstorage-file.
const nodeMajor = Number(process.versions.node.split('.')[0]);

export default defineConfig({
    server: { fs: { allow: [process.cwd(), pterodactylTestDirectory] } },
    resolve: { alias: pterodactylTestAliases() },
    test: {
        environment: 'jsdom',
        // Only the extension's specs: the CI checks the panel out inside this folder.
        include: ['src/client/**/*.spec.{ts,tsx}'],
        setupFiles: [pterodactylTestSetup],
        execArgv: nodeMajor >= 25 ? ['--no-experimental-webstorage'] : [],
    },
});
