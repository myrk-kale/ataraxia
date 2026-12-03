import type { Pose } from "./mood";

const VERTEX = `#version 300 es
in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;

/**
 * The companion's body, drawn by ray marching a signed distance field: a drop of liquid with a
 * puddle under it and two droplets that slide around it, all joined by a smooth union so they melt
 * into each other. It is lit like a wet, translucent thing (a soft light from above, a window
 * reflected in it, a pale rim where it turns away, a deeper colour in its shadow), and the face
 * is painted on its front, so it squashes, leans and wobbles with the body.
 */
const FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 uRes;
uniform float uTime;
uniform vec3 uColor;
uniform float uTint;
uniform vec2 uScale;
uniform float uLift;
uniform float uTilt;
uniform float uWob;
uniform vec2 uLook;
uniform float uEye;
uniform float uHappy;
uniform float uBrow;
uniform float uMouth;
uniform float uOpen;
uniform float uBlush;
uniform float uDizzy;
uniform float uLove;
out vec4 outColor;

const float R = 0.6;
const vec3 INK = vec3(0.075, 0.085, 0.15);

float smin(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.0) / k;
  return min(a, b) - h * h * k * 0.25;
}

// Where the body is: the point moved into the body's own frame, which is squashed and leaned.
vec3 local(vec3 p) {
  vec3 q = p - vec3(0.0, -0.1 + uLift, 0.0);
  float c = cos(uTilt);
  float s = sin(uTilt);
  q.xy = mat2(c, -s, s, c) * q.xy;
  return q / vec3(uScale.x, uScale.y, uScale.x);
}

float map(vec3 p) {
  vec3 q = local(p);
  float t = uTime;
  float wob = uWob * 0.04 * sin(q.x * 5.0 + t * 1.7) * sin(q.y * 4.0 - t * 1.3 + q.z * 3.0);
  float body = length(q) - R + wob;
  vec3 a = vec3(0.5 * cos(t * 0.8), -0.5 + 0.06 * sin(t * 1.1), 0.12);
  vec3 b = vec3(-0.46 * cos(t * 0.6 + 1.0), -0.49 + 0.05 * sin(t * 1.3 + 1.0), 0.1);
  float drops = min(length(q - a) - 0.15, length(q - b) - 0.12);
  float puddle = (length((q - vec3(0.0, -0.62, 0.0)) * vec3(0.9, 3.0, 0.9)) - 0.6) / 3.0;
  float d = smin(body, drops, 0.2);
  d = smin(d, puddle, 0.22);
  return d * min(uScale.x, uScale.y);
}

vec3 normalAt(vec3 p) {
  const vec2 k = vec2(1.0, -1.0);
  const float e = 0.004;
  return normalize(
    k.xyy * map(p + k.xyy * e) + k.yyx * map(p + k.yyx * e) + k.yxy * map(p + k.yxy * e) + k.xxx * map(p + k.xxx * e));
}

float fill(float d, float aa) { return 1.0 - smoothstep(-aa, aa, d); }

float heart(vec2 p) {
  p.x = abs(p.x);
  if (p.y + p.x > 1.0) return length(p - vec2(0.25, 0.75)) - 0.35355;
  vec2 u = p - vec2(0.0, 1.0);
  vec2 v = p - 0.5 * max(p.x + p.y, 0.0);
  return sqrt(min(dot(u, u), dot(v, v))) * sign(p.x - p.y);
}

void main() {
  vec2 uv = (gl_FragCoord.xy / uRes - 0.5) * 2.4;
  float px = 2.4 / uRes.y;
  vec3 ro = vec3(uv, 2.5);
  vec3 rd = vec3(0.0, 0.0, -1.0);
  float t = 0.0;
  float near = 1e3;
  vec3 pAt = ro;
  bool hit = false;
  for (int i = 0; i < 56; i++) {
    vec3 p = ro + rd * t;
    float d = map(p);
    if (d < near) { near = d; pAt = p; }
    if (d < 0.0008) { hit = true; pAt = p; break; }
    t += d;
    if (t > 4.0) break;
  }

  // No body here: the soft shadow it casts on whatever is underneath, or nothing.
  float shade = 0.0;
  {
    vec2 s = (uv - vec2(0.0, -1.02)) / vec2(0.62 * (1.0 - min(uLift, 0.5) * 0.5), 0.1);
    shade = (1.0 - smoothstep(0.0, 1.0, length(s))) * 0.3 * (1.0 - min(uLift * 1.2, 0.6));
  }
  float edge = hit ? 1.0 : clamp(1.0 - near / px, 0.0, 1.0);
  if (edge <= 0.0) {
    outColor = vec4(0.0, 0.0, 0.0, shade);
    return;
  }

  vec3 n = normalAt(pAt);
  vec3 V = vec3(0.0, 0.0, 1.0);
  vec3 L = normalize(vec3(-0.5, 0.7, 0.6));
  vec3 base = uColor;
  vec3 amber = vec3(0.98, 0.68, 0.2);
  float wrap = dot(n, L) * 0.5 + 0.5;
  vec3 col = mix(base * 0.5, base * 1.1, smoothstep(0.05, 0.95, wrap));
  col += base * 0.22 * pow(max(n.z, 0.0), 3.0);
  // Light that comes up through the liquid from below.
  col += base * 0.16 * smoothstep(0.1, -0.9, n.y);
  float fres = pow(1.0 - clamp(n.z, 0.0, 1.0), 2.4);
  vec3 r = reflect(-V, n);
  vec3 sky = mix(vec3(0.26, 0.3, 0.4), vec3(0.95, 0.97, 1.0), clamp(r.y * 0.5 + 0.5, 0.0, 1.0));
  col = mix(col, mix(base, sky, 0.7), fres * 0.5);
  // Something waits for the person: the edge of the liquid glows amber, and a warmth rises in it.
  col = mix(col, amber, clamp(fres * uTint * 1.9, 0.0, 0.85));
  col += amber * uTint * 0.18 * smoothstep(0.1, -0.9, n.y);

  // The face, painted on the front of the body.
  vec3 q = local(pAt);
  float front = smoothstep(0.1, 0.5, n.z) * smoothstep(0.0, 0.15, q.z);
  vec2 f = q.xy / R - uLook * vec2(0.13, 0.09);
  float aa = 1.6 * px / R;
  float ink = 0.0;
  float heartMask = 0.0;
  float shine = 0.0;
  for (int side = 0; side < 2; side++) {
    float sgn = side == 0 ? -1.0 : 1.0;
    vec2 e = f - vec2(sgn * 0.31, 0.11);
    vec2 g = e - uLook * vec2(0.03, 0.025);
    float open = max(uEye, 0.04);
    float disc = fill(length(g / vec2(0.09, 0.135 * open)) - 1.0, aa / 0.11);
    float inner = -sgn * g.x;
    float limit = 0.07 + 0.6 * inner * uBrow;
    disc *= mix(1.0, 1.0 - smoothstep(-0.008, 0.008, g.y - limit), abs(uBrow));
    float arc = fill(max(abs(length(g - vec2(0.0, -0.05)) - 0.115) - 0.026, -g.y - 0.025), aa);
    float spiralR = length(g) / 0.14;
    float spiral = fill(spiralR - 1.0, aa / 0.14) * smoothstep(0.35, 0.55, fract(spiralR * 2.4 - atan(g.y, g.x) / 6.2832 - uTime * 0.9));
    float eye = mix(mix(disc, arc, uHappy), spiral, uDizzy);
    eye *= 1.0 - uLove;
    ink = max(ink, eye);
    shine = max(shine, fill(length(g - vec2(0.03, 0.045)) - 0.032, aa) * disc * (1.0 - uHappy) * (1.0 - uDizzy));
    vec2 h = e / 0.17 + vec2(0.0, 0.5);
    heartMask = max(heartMask, fill(heart(h) * 0.17, aa) * uLove);
  }
  vec2 m = f - vec2(0.0, -0.15);
  float w = 0.15;
  float curve = 0.07 * uMouth * (pow(m.x / w, 2.0) - 0.55);
  float smile = fill(max(abs(m.y - curve) - 0.019, abs(m.x) - w), aa);
  float openMouth = fill(length(m / vec2(0.045 + 0.05 * uOpen, 0.02 + 0.075 * uOpen)) - 1.0, aa / 0.06);
  float opened = smoothstep(0.05, 0.35, uOpen);
  ink = max(ink, mix(smile, openMouth, opened));
  float tongue = openMouth * smoothstep(-0.005, -0.03, m.y) * opened;
  float blush = 0.0;
  for (int side = 0; side < 2; side++) {
    float sgn = side == 0 ? -1.0 : 1.0;
    blush = max(blush, 1.0 - smoothstep(0.4, 1.0, length((f - vec2(sgn * 0.45, -0.05)) / vec2(0.11, 0.065))));
  }
  col = mix(col, vec3(1.0, 0.45, 0.55), blush * uBlush * 0.45 * front);
  col = mix(col, INK, ink * front);
  col = mix(col, vec3(0.93, 0.45, 0.52), tongue * front);
  col = mix(col, vec3(0.96, 0.3, 0.45), heartMask * front);
  col = mix(col, vec3(1.0), shine * front);

  // What a wet surface shows on top of everything: a point of light, and a window.
  vec3 H = normalize(L + V);
  float spec = pow(max(dot(n, H), 0.0), 70.0);
  float win = smoothstep(0.5, 0.0, length((n.xy - vec2(-0.4, 0.5)) * vec2(1.0, 1.7)));
  col += vec3(1.0) * (spec * 0.9 + win * 0.5) * (1.0 - 0.6 * max(ink, heartMask) * front);

  outColor = vec4(col * edge, edge);
}`;

export type Avatar = {
  resize: (cssPixels: number) => void;
  draw: (pose: Pose, time: number, color: string) => void;
  dispose: () => void;
};

/** `#rrggbb` as 0..1 channels; a grey when it is not one. */
export function channels(hex: string): [number, number, number] {
  const found = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  return found ? [parseInt(found[1]!, 16) / 255, parseInt(found[2]!, 16) / 255, parseInt(found[3]!, 16) / 255] : [0.5, 0.5, 0.5];
}

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    console.warn("pet avatar: shader did not compile", gl.getShaderInfoLog(shader));
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

/** The body on a canvas, or `null` where WebGL 2 is not there. */
export function createAvatar(canvas: HTMLCanvasElement): Avatar | null {
  const gl = canvas.getContext("webgl2", { premultipliedAlpha: true, alpha: true, antialias: false });
  if (!gl) return null;
  const vertex = compile(gl, gl.VERTEX_SHADER, VERTEX);
  const fragment = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT);
  const program = gl.createProgram();
  if (!vertex || !fragment || !program) return null;
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.warn("pet avatar: program did not link", gl.getProgramInfoLog(program));
    return null;
  }
  gl.useProgram(program);
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const position = gl.getAttribLocation(program, "aPos");
  gl.enableVertexAttribArray(position);
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
  const at = (name: string) => gl.getUniformLocation(program, name);
  const u = {
    res: at("uRes"),
    time: at("uTime"),
    color: at("uColor"),
    tint: at("uTint"),
    scale: at("uScale"),
    lift: at("uLift"),
    tilt: at("uTilt"),
    wob: at("uWob"),
    look: at("uLook"),
    eye: at("uEye"),
    happy: at("uHappy"),
    brow: at("uBrow"),
    mouth: at("uMouth"),
    open: at("uOpen"),
    blush: at("uBlush"),
    dizzy: at("uDizzy"),
    love: at("uLove"),
  };
  let size = 1;
  return {
    resize(cssPixels) {
      size = Math.max(1, cssPixels);
      const scale = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(size * scale);
      canvas.height = Math.round(size * scale);
      gl.viewport(0, 0, canvas.width, canvas.height);
    },
    draw(pose, time, color) {
      const { face } = pose;
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform2f(u.res, canvas.width, canvas.height);
      gl.uniform1f(u.time, time);
      gl.uniform3f(u.color, ...channels(color));
      gl.uniform1f(u.tint, face.tint);
      gl.uniform2f(u.scale, pose.sx, pose.sy);
      gl.uniform1f(u.lift, pose.lift);
      gl.uniform1f(u.tilt, pose.tilt);
      gl.uniform1f(u.wob, face.wobble);
      gl.uniform2f(u.look, pose.look.x, pose.look.y);
      gl.uniform1f(u.eye, face.eyeOpen * pose.blink);
      gl.uniform1f(u.happy, face.happy);
      gl.uniform1f(u.brow, face.brow);
      gl.uniform1f(u.mouth, face.mouth);
      gl.uniform1f(u.open, face.mouthOpen);
      gl.uniform1f(u.blush, face.blush);
      gl.uniform1f(u.dizzy, face.dizzy);
      gl.uniform1f(u.love, face.love);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },
    dispose() {
      gl.deleteProgram(program);
      gl.deleteBuffer(buffer);
    },
  };
}
