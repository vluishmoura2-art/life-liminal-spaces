// Copia o transcoder Basis (usado pelo KTX2Loader) para public/basis/
import { cp, mkdir } from 'node:fs/promises';

const from = 'node_modules/three/examples/jsm/libs/basis/';
await mkdir('public/basis', { recursive: true });
for (const f of ['basis_transcoder.js', 'basis_transcoder.wasm']) await cp(from + f, `public/basis/${f}`);
console.log('basis transcoder → public/basis/');
