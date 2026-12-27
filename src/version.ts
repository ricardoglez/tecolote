import { createRequire } from 'node:module';

const requireFromHere = createRequire(import.meta.url);
const { version } = requireFromHere('../package.json') as { version: string };

/** Versión del paquete: única fuente para `serverInfo` y las URLs versionadas de `assets/`. */
export const PACKAGE_VERSION: string = version;
