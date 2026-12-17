const COLOR_GLSL = `
vec3 hslToRgb(float hDeg, float s, float l) {
  float h = fract(hDeg / 360.0);
  vec3 rgb = clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
  return l + s * (rgb - 0.5) * (1.0 - abs(2.0 * l - 1.0));
}
vec3 maybeBoost(vec3 rgb, float compact) {
  if (compact < 0.5) return rgb;
  float lum = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
  return clamp((vec3(lum) + (rgb - vec3(lum)) * 1.38) * 1.18, 0.0, 1.0);
}
`;

export const HALO_VERT = `#version 300 es
precision highp float;
uniform float u_hue;
uniform float u_compact;
uniform float u_t;
uniform float u_amp;
flat out vec3 v_h0c0;
flat out vec3 v_h0c1;
flat out vec3 v_h0c2;
flat out vec3 v_h1c0;
flat out vec3 v_h1c1;
flat out vec3 v_h1c2;
flat out vec2 v_h1Center;
flat out vec2 v_haloAlphas;
${COLOR_GLSL}
void main() {
  vec2 pos = vec2((gl_VertexID == 1) ? 3.0 : -1.0, (gl_VertexID == 2) ? 3.0 : -1.0);
  gl_Position = vec4(pos, 0.0, 1.0);
  v_h0c0 = maybeBoost(hslToRgb(u_hue, 1.0, 0.71), u_compact);
  v_h0c1 = maybeBoost(hslToRgb(u_hue, 0.98, 0.65), u_compact);
  v_h0c2 = maybeBoost(hslToRgb(u_hue, 1.0, 0.58), u_compact);
  float h1 = u_hue + 20.0;
  v_h1c0 = maybeBoost(hslToRgb(h1, 1.0, 0.71), u_compact);
  v_h1c1 = maybeBoost(hslToRgb(h1, 0.98, 0.65), u_compact);
  v_h1c2 = maybeBoost(hslToRgb(h1, 1.0, 0.58), u_compact);
  v_h1Center = vec2(38.0 * cos(0.92 * u_t), 28.0 * sin(1.05 * u_t));
  float boost = (u_compact > 0.5) ? 1.55 : 1.0;
  v_haloAlphas = vec2(min(0.68, (0.165 + 0.095 * u_amp) * boost), min(0.55, 0.155 * boost));
}
`;

export const HALO_FRAG = `#version 300 es
precision highp float;
uniform vec2 u_res;
uniform float u_scale;
flat in vec3 v_h0c0;
flat in vec3 v_h0c1;
flat in vec3 v_h0c2;
flat in vec3 v_h1c0;
flat in vec3 v_h1c1;
flat in vec3 v_h1c2;
flat in vec2 v_h1Center;
flat in vec2 v_haloAlphas;
out vec4 fragColor;

vec4 evalHalo(vec2 p, vec2 center, vec2 radii, float alpha, vec3 c0, vec3 c1, vec3 c2) {
  float d = length((p - center) / radii);
  if (d >= 1.0) return vec4(0.0);
  float t = 1.0 - d;
  float falloff = t * t * (1.6 - 0.6 * t);
  vec3 rgb = (d < 0.5) ? mix(c0, c1, d * 2.0) : mix(c1, c2, (d - 0.5) * 2.0);
  float a = alpha * falloff;
  return vec4(rgb * a, a);
}

void main() {
  vec2 uv = gl_FragCoord.xy / u_res;
  vec2 p = vec2((uv.x * 2.0 - 1.0) * 200.0, (1.0 - uv.y * 2.0) * 160.0) / max(u_scale, 0.001);
  vec4 h0 = evalHalo(p, vec2(0.0, 1.0), vec2(156.0, 152.0), v_haloAlphas.x, v_h0c0, v_h0c1, v_h0c2);
  vec4 h1 = evalHalo(p, v_h1Center, vec2(102.0, 86.0), v_haloAlphas.y, v_h1c0, v_h1c1, v_h1c2);
  fragColor = min(h0 + h1, vec4(1.0));
}
`;

export const PARTICLE_VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec3 a_pos;
layout(location = 1) in vec2 a_ab;

uniform float u_t;
uniform float u_amp;
uniform float u_hue;
uniform float u_think;
uniform float u_scale;
uniform float u_compact;
uniform float u_pointSize;
uniform float u_radius;
uniform float u_focusSin;
uniform vec2 u_res;
uniform vec4 u_rot;
uniform vec4 u_wave;

out vec4 v_color;
out float v_radiusPx;
out float v_pointSize;
out float v_softEdge;
${COLOR_GLSL}

void main() {
  float x = a_pos.x;
  float y = a_pos.y;
  float z = a_pos.z;
  float wave = a_ab.x * u_wave.z + a_ab.y * u_wave.y;
  float height = y + 0.072 * sin(x * 4.0 + z * 2.0 + u_wave.x) * (1.0 - y * y);
  float r = u_radius + (7.5 + u_amp * 7.0) * wave + (4.2 + u_amp * 6.5) * sin(y * 8.0 + z * 3.0 - 1.85 * u_t);
  float u = x * u_rot.x + z * u_rot.y;
  float v = z * u_rot.x - x * u_rot.y;
  float depth = height * u_rot.w + v * u_rot.z;
  float py = height * u_rot.z - v * u_rot.w;
  float s = r * (1.0 + 0.16 * depth);
  float crest = sin(height * 10.0 + 3.3 * x - u_t * 1.75);
  float stripeD = (py * 0.7 + u * 0.53 - u_focusSin) * 4.6;
  float stripe = exp(-stripeD * stripeD);
  float light = 0.27 + 0.30 * depth + 0.22 * wave + 0.18 * crest + u_think * 0.52 * stripe + 0.16 * u_amp;
  // Continuous luminance without 12-step quantization so particles glide without popping.
  float idx = clamp(2.0 + light * 9.0, 0.0, 11.0);
  float lv = idx / 11.0;
  float side = u_pointSize * (0.37 + 0.047 * idx + 0.1 * u_wave.w + 0.11 * depth);
  float px = u * s;
  float yy = py * s;

  gl_Position = vec4((px * u_scale) / 200.0, -(yy * u_scale) / 160.0, 0.0, 1.0);
  float pxScale = min(u_res.x / 400.0, u_res.y / 320.0);
  float radiusPx = side * u_scale * pxScale;
  float softEdge = (u_compact > 0.5) ? 1.15 : 0.75;
  float pointSize = max(2.0, (radiusPx + softEdge) * 2.0 + 1.0);
  gl_PointSize = pointSize;

  float hueMix = smoothstep(-0.22, 0.42, py + u * 0.71);
  float hDeg = u_hue + mix(-9.0, 22.0, hueMix);
  vec3 baseRgb = maybeBoost(hslToRgb(hDeg, 0.98, 0.62 + 0.26 * lv), u_compact);
  vec3 rgb = mix(baseRgb, vec3(1.0), lv * lv * ((u_compact > 0.5) ? 0.38 : 0.22));
  float alpha = (0.145 + 0.78 * lv * lv) * ((u_compact > 0.5) ? 1.48 : 1.0);
  v_color = vec4(rgb, min(1.0, alpha));
  v_radiusPx = radiusPx;
  v_pointSize = pointSize;
  v_softEdge = softEdge;
}
`;

export const PARTICLE_FRAG = `#version 300 es
precision highp float;
in vec4 v_color;
in float v_radiusPx;
in float v_pointSize;
in float v_softEdge;
out vec4 fragColor;

void main() {
  vec2 d = (gl_PointCoord - 0.5) * v_pointSize;
  float dist = length(d);
  float core = smoothstep(v_radiusPx + v_softEdge, max(0.0, v_radiusPx - 0.35), dist);
  float energy = min(1.0, (v_radiusPx + 0.25) * 1.15);
  float cov = core * energy;
  if (cov <= 0.002) discard;
  float a = v_color.a * cov;
  fragColor = vec4(v_color.rgb * a, a);
}
`;
