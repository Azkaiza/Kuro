// Reúne el ejecutable ya compilado en una carpeta portátil.
// La presencia de `kuro-data` junto a kuro.exe activa el modo portátil;
// si ya existe, no se toca (guarda la configuración del usuario).

import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = join(dirname(fileURLToPath(import.meta.url)), '..');
const target = join(app, '..', 'kuro-portable');

mkdirSync(join(target, 'kuro-data'), { recursive: true });
copyFileSync(join(app, 'src-tauri', 'target', 'release', 'kuro.exe'), join(target, 'kuro.exe'));
writeFileSync(
  join(target, 'LEEME.txt'),
  `Kuro portátil

Ejecuta kuro.exe. La configuración, la sesión y la caché se guardan en kuro-data,
junto al programa: se puede copiar la carpeta entera a otro sitio.

Requiere Windows 10 u 11 con WebView2 (viene incluido en Windows 11).
La clave de IA en la nube, si se usa, queda en el Administrador de credenciales
de Windows de cada equipo, no en esta carpeta.

Git, servidores de lenguaje y depuradores no van incluidos: Kuro usa los que
ya estén instalados y no descarga nada.
`,
);
console.log(`Portable en ${target}`);
