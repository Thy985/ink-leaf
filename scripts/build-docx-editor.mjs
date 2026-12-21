import { build } from 'vite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
await build({ configFile: path.join(root, 'docx-editor/vite.config.mjs') });
console.log('Built desktop DOCX editor assets.');
