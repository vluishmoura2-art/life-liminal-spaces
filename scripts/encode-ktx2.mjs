// Converte assets-src/textures/<material>/<mapa>.jpg → public/assets/textures/<material>/<mapa>.ktx2
// Uso: npm run textures
import { encodeToKTX2 } from 'ktx2-encoder';
import sharp from 'sharp';
import { mkdir, readdir, readFile, writeFile, stat } from 'node:fs/promises';
import { join, parse } from 'node:path';

const SRC = 'assets-src/textures';
const OUT = 'public/assets/textures';

const imageDecoder = async (buffer) => {
  const { data, info } = await sharp(buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8Array(data), width: info.width, height: info.height };
};

/** Perfis por tipo de mapa. */
const PROFILES = {
  // Albedo: ETC1S (bem compacto), com curva sRGB
  color: { isUASTC: false, isSetKTX2SRGBTransferFunc: true, qualityLevel: 200, compressionLevel: 2 },
  // Normal: UASTC preserva as direções; zstd compensa o tamanho
  normal: {
    isUASTC: true,
    isNormalMap: true,
    isSetKTX2SRGBTransferFunc: false,
    needSupercompression: true,
    uastcLDRQualityLevel: 2,
  },
  // Dados lineares em escala de cinza
  roughness: { isUASTC: false, isSetKTX2SRGBTransferFunc: false, qualityLevel: 160, compressionLevel: 2 },
  ao: { isUASTC: false, isSetKTX2SRGBTransferFunc: false, qualityLevel: 128, compressionLevel: 2 },
};

let totalIn = 0;
let totalOut = 0;
for (const material of await readdir(SRC)) {
  const dir = join(SRC, material);
  if (!(await stat(dir)).isDirectory()) continue;
  await mkdir(join(OUT, material), { recursive: true });
  for (const file of await readdir(dir)) {
    const { name, ext } = parse(file);
    const profile = PROFILES[name];
    if (!profile || !/\.(jpe?g|png)$/i.test(ext)) continue;
    const input = await readFile(join(dir, file));
    const ktx2 = await encodeToKTX2(new Uint8Array(input), {
      ...profile,
      generateMipmap: true,
      isYFlip: true, // KTX2 não aceita flipY em runtime; vira na codificação para casar com as UVs do three
      enableDebug: false,
      imageDecoder,
    });
    await writeFile(join(OUT, material, `${name}.ktx2`), ktx2);
    totalIn += input.length;
    totalOut += ktx2.length;
    console.log(`${material}/${name}: ${(input.length / 1e6).toFixed(2)} MB → ${(ktx2.length / 1e6).toFixed(2)} MB`);
  }
}
console.log(`total: ${(totalIn / 1e6).toFixed(1)} MB → ${(totalOut / 1e6).toFixed(1)} MB`);
