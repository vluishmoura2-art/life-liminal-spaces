// Gera o ícone do jogo (build/icon.png 512×512 e electron/icon.png) a partir de um SVG:
// corredor amarelo dos Backrooms em perspectiva, com o "REC" de filmadora. Uso: node scripts/make-icon.mjs
import sharp from 'sharp';
import { mkdirSync } from 'node:fs';

const S = 512;
const stripes = Array.from({ length: 26 }, (_, i) => `<rect x="${i * 20}" y="0" width="6" height="${S}" fill="#b89a2e" opacity="0.35"/>`).join('');
const svg = `
<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}" viewBox="0 0 ${S} ${S}">
  <defs>
    <radialGradient id="glow" cx="50%" cy="46%" r="55%">
      <stop offset="0" stop-color="#fff6c8"/>
      <stop offset="0.35" stop-color="#e8cf63"/>
      <stop offset="1" stop-color="#3a300c"/>
    </radialGradient>
    <linearGradient id="floor" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#8a7630"/>
      <stop offset="1" stop-color="#3b3010"/>
    </linearGradient>
    <clipPath id="round"><rect width="${S}" height="${S}" rx="96"/></clipPath>
  </defs>
  <g clip-path="url(#round)">
    <rect width="${S}" height="${S}" fill="#d9bf55"/>
    ${stripes}
    <!-- corredor em perspectiva -->
    <polygon points="0,0 ${S},0 340,170 172,170" fill="#efe3b0"/>
    <polygon points="0,${S} ${S},${S} 340,330 172,330" fill="url(#floor)"/>
    <polygon points="0,0 172,170 172,330 0,${S}" fill="#c9ad45"/>
    <polygon points="${S},0 340,170 340,330 ${S},${S}" fill="#b99c38"/>
    <rect x="172" y="170" width="168" height="160" fill="url(#glow)"/>
    <!-- fluorescentes no teto -->
    <rect x="216" y="46" width="80" height="16" fill="#fffbe6"/>
    <rect x="236" y="128" width="40" height="8" fill="#fffbe6"/>
    <!-- vulto no fim do corredor -->
    <rect x="248" y="232" width="16" height="74" rx="7" fill="#1a1406" opacity="0.85"/>
    <circle cx="256" cy="224" r="10" fill="#1a1406" opacity="0.85"/>
    <!-- vinheta + scanlines -->
    <rect width="${S}" height="${S}" fill="none" stroke="#000" stroke-opacity="0.55" stroke-width="70"/>
    ${Array.from({ length: 64 }, (_, i) => `<rect x="0" y="${i * 8}" width="${S}" height="2" fill="#000" opacity="0.10"/>`).join('')}
    <!-- REC -->
    <circle cx="70" cy="74" r="20" fill="#e0201a"/>
    <text x="102" y="90" font-family="Arial, Helvetica, sans-serif" font-weight="bold" font-size="46" fill="#ffffff">REC</text>
  </g>
</svg>`;

mkdirSync('build', { recursive: true });
const png = await sharp(Buffer.from(svg)).png().toBuffer();
await sharp(png).resize(512, 512).toFile('build/icon.png');
await sharp(png).resize(256, 256).toFile('electron/icon.png');
console.log('ícone gerado: build/icon.png, electron/icon.png');
