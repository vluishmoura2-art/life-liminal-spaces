// Fita VHS dos anos 90: erro de base de tempo, banda de tracking, ruído de troca de cabeça,
// sangramento de croma (YIQ), aberração cromática nas bordas, scanlines, grão, dropouts e estática.
uniform float uTime;
uniform float uStatic;   // 0..1 estática extra (Smilers, dano, transições)
uniform float uTracking; // 0..1 erro de tracking (início da fita, sustos)
uniform float uChroma;   // aberração cromática base
uniform vec2 uRes;
uniform float uHeat;     // 0..1 calor: ar ondulando na frente da lente

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

vec3 rgb2yiq(vec3 c) {
  return vec3(
    dot(c, vec3(0.299, 0.587, 0.114)),
    dot(c, vec3(0.596, -0.274, -0.322)),
    dot(c, vec3(0.211, -0.523, 0.312))
  );
}

vec3 yiq2rgb(vec3 c) {
  return vec3(
    c.x + 0.956 * c.y + 0.621 * c.z,
    c.x - 0.272 * c.y - 0.647 * c.z,
    c.x - 1.106 * c.y + 1.703 * c.z
  );
}

void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  float t = uTime;
  vec2 p = uv;
  float line = floor(p.y * uRes.y * 0.5);

  // Erro de base de tempo: cada linha treme um pouco na horizontal
  float jitter = (hash(vec2(line, floor(t * 30.0))) - 0.5) * 0.0009;
  jitter += sin(p.y * 11.0 + t * 1.3) * 0.0005 + sin(p.y * 95.0 + t * 7.0) * 0.0002;

  // Banda de tracking descendo devagar pela tela
  float bandY = 1.0 - fract(t * 0.045);
  float band = smoothstep(0.04, 0.0, abs(p.y - bandY));
  jitter += band * (hash(vec2(line, t)) - 0.3) * (0.003 + uTracking * 0.035);

  // Ruído de troca de cabeça nos últimos pixels de baixo
  float head = smoothstep(0.03, 0.0, p.y);
  jitter += head * (0.015 + 0.02 * sin(t * 37.0 + p.y * 300.0));

  // Estática extra rasga linhas inteiras
  float tear = step(0.7, hash(vec2(line * 0.37, floor(t * 24.0))));
  jitter += (hash(vec2(line * 1.7, t * 61.0)) - 0.5) * uStatic * (0.012 + tear * 0.05);
  jitter += uTracking * sin(p.y * 40.0 + t * 20.0) * 0.006;
  p.x += jitter;

  // Distorção térmica: ondas subindo, mais fortes na metade de baixo (ar quente perto do chão/canos)
  float heatMask = uHeat * (0.45 + 0.55 * smoothstep(1.0, 0.2, p.y));
  p.x += (sin(p.y * 58.0 - t * 5.5) * 0.0016 + sin(p.y * 21.0 + t * 2.7) * 0.0011) * heatMask;
  p.y += sin(p.x * 37.0 + t * 3.9) * 0.0012 * heatMask;

  // Aberração cromática crescendo para as bordas
  vec2 dir = p - 0.5;
  float r2 = dot(dir, dir);
  vec2 ca = dir * (uChroma + r2 * uChroma * 7.0);

  vec3 col;
  col.r = texture2D(inputBuffer, p + ca + vec2(0.0011, 0.0)).r;
  col.g = texture2D(inputBuffer, p).g;
  col.b = texture2D(inputBuffer, p - ca - vec2(0.0007, 0.0)).b;

  // Croma do VHS tem ~1/3 da resolução do luma: borra só a cor, deslocada para a direita
  // 3 amostras espaçadas (antes 5) — a primeira também serve para o realce de luma
  vec3 s1 = texture2D(inputBuffer, p - vec2(0.0024, 0.0)).rgb;
  vec3 s2 = texture2D(inputBuffer, p - vec2(0.0050, 0.0)).rgb;
  vec3 s3 = texture2D(inputBuffer, p - vec2(0.0078, 0.0)).rgb;
  vec3 smear = (s1 + s2 + s3) * (1.0 / 3.0);
  vec3 yiq = rgb2yiq(col);
  vec3 yiqSmear = rgb2yiq(smear);
  yiq.yz = mix(yiq.yz, yiqSmear.yz, 0.65) * 0.9; // menos saturação
  yiq.yz += (vec2(hash(vec2(line, t)), hash(vec2(t, line))) - 0.5) * 0.012; // ruído de croma
  // Sharpening típico de VCR: halo claro nas bordas de luma
  float yl = rgb2yiq(s1).x;
  yiq.x += (yiq.x - yl) * 0.35;
  col = yiq2rgb(yiq);

  // Preto do VHS nunca é preto: nível de preto levantado e esverdeado/azulado
  col = col * 0.93 + vec3(0.018, 0.024, 0.03);

  // Scanlines e leve oscilação de brilho
  float sl = 0.5 + 0.5 * sin(uv.y * uRes.y * 3.14159);
  col *= mix(1.0, 0.84 + 0.16 * sl, 0.55);
  col *= 0.985 + 0.015 * sin(t * 9.0);

  // Grão de fita
  float g = hash(uv * uRes + fract(t * 13.0) * 100.0) - 0.5;
  col += g * 0.06;

  // Dropouts: riscos brancos curtos e raros
  float drop = step(0.9975 - uStatic * 0.01, hash(vec2(line, floor(t * 15.0))));
  float dropX = hash(vec2(line, floor(t * 15.0) + 3.0));
  col += drop * smoothstep(0.08, 0.0, abs(uv.x - dropX)) * 0.8;

  // Estática (neve) e faixa de ruído embaixo
  float snow = hash(uv * uRes * 0.5 + t * 100.0);
  col = mix(col, vec3(snow), clamp(uStatic * 0.45, 0.0, 0.85));
  col = mix(col, vec3(snow * 0.8), head * 0.7);

  // Calor puxa a imagem para o âmbar
  col = mix(col, col * vec3(1.07, 1.0, 0.9), uHeat * 0.6);

  // Vinheta da lente
  col *= 1.0 - r2 * 0.95;

  outputColor = vec4(max(col, 0.0), inputColor.a);
}
