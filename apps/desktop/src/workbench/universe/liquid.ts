import type { Frame } from "./cosmos";

const MAX_BALLS = 64;
const MAX_NECKS = 24;
const MAX_LINES = 28;

const VERTEX = `#version 300 es
in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;

/**
 * Every ball is a field that falls off with the square of the distance; where fields add up past
 * one, there is liquid. That is why two drops that come close join, and a droplet that leaves
 * pulls a neck behind it. The surface is lit from its own gradient: a soft body, no outline.
 */
const FRAGMENT = `#version 300 es
precision highp float;
#define MAXB ${MAX_BALLS}
#define MAXT ${MAX_NECKS}
#define MAXL ${MAX_LINES}
uniform vec2 uRes;
uniform float uDark;
uniform int uN;
uniform int uT;
uniform int uL;
uniform float uSig;
uniform vec4 uB[MAXB];
uniform vec3 uBC[MAXB];
uniform vec4 uS[MAXT];
uniform float uSW[MAXT];
uniform vec3 uSC[MAXT];
uniform vec4 uL4[MAXL];
uniform float uLW[MAXL];
uniform vec3 uLC[MAXL];
out vec4 outColor;

void main() {
  vec2 p = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  float f = 0.0;
  vec2 g = vec2(0.0);
  vec3 c = vec3(0.0);
  for (int i = 0; i < MAXB; i++) {
    if (i >= uN) break;
    vec2 d = p - uB[i].xy;
    // Bounded at the middle, so the body is smooth; it is one at the radius.
    float r2 = 1.96 * uB[i].z * uB[i].z;
    float q = dot(d, d) + 0.5 * r2;
    float w = r2 / q;
    f += w;
    g += -2.0 * w * d / q;
    c += uBC[i] * w;
  }
  for (int i = 0; i < MAXT; i++) {
    if (i >= uT) break;
    vec2 a = uS[i].xy;
    vec2 ba = uS[i].zw - a;
    vec2 pa = p - a;
    float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1.0), 0.0, 1.0);
    vec2 d = pa - ba * h;
    float r = 5.0 * uSW[i];
    float r2 = 1.96 * r * r;
    float q = dot(d, d) + 0.5 * r2 + 0.25;
    float w = r2 / q;
    f += w;
    g += -2.0 * w * d / q;
    c += uSC[i] * w;
  }
  // The thin lines between agents that talk: drawn over the liquid, never part of it.
  float la = 0.0;
  vec3 lc = vec3(0.0);
  for (int i = 0; i < MAXL; i++) {
    if (i >= uL) break;
    vec2 a = uL4[i].xy;
    vec2 ba = uL4[i].zw - a;
    vec2 pa = p - a;
    float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1.0), 0.0, 1.0);
    vec2 d = pa - ba * h;
    float k = uLW[i] * exp(-dot(d, d) / (2.0 * uSig * uSig));
    la += k;
    lc += uLC[i] * k;
  }
  vec3 base = c / max(f, 1e-4);
  float aa = max(fwidth(f), 0.02);
  float inside = smoothstep(1.0 - aa, 1.0 + aa, f);
  vec3 n = normalize(vec3(-g * 16.0, 1.0));
  vec3 l = normalize(vec3(-0.45, -0.6, 0.65));
  float diff = clamp(dot(n, l), 0.0, 1.0);
  float spec = pow(clamp(dot(reflect(-l, n), vec3(0.0, 0.0, 1.0)), 0.0, 1.0), 24.0);
  float depth = smoothstep(1.0, 2.6, f);
  vec3 body = base * (0.82 + 0.3 * diff + 0.1 * depth) + spec * mix(0.12, 0.16, uDark);
  float halo = smoothstep(0.45, 1.0, f) * (1.0 - inside) * mix(0.1, 0.16, uDark);
  float alpha = max(inside, halo);
  vec3 color = mix(base, body, inside);
  float line = min(la, 1.0) * 0.32 * (1.0 - inside);
  vec3 lineColor = lc / max(la, 1e-4);
  outColor = vec4(color * alpha + lineColor * line * (1.0 - alpha), alpha + line * (1.0 - alpha));
}`;

export type Palette = { slots: [number, number, number][]; dark: boolean };

export type Liquid = {
  resize: (width: number, height: number) => void;
  draw: (frame: Frame, palette: Palette) => void;
  dispose: () => void;
};

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) {
    return null;
  }
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    console.warn("workbench liquid: shader did not compile", gl.getShaderInfoLog(shader));
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

/** The liquid on a canvas, or `null` where WebGL 2 is not there: the labels carry the screen alone. */
export function createLiquid(canvas: HTMLCanvasElement): Liquid | null {
  const gl = canvas.getContext("webgl2", { premultipliedAlpha: true, alpha: true, antialias: false });
  if (!gl) {
    return null;
  }
  const vertex = compile(gl, gl.VERTEX_SHADER, VERTEX);
  const fragment = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT);
  const program = gl.createProgram();
  if (!vertex || !fragment || !program) {
    return null;
  }
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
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
  const uRes = at("uRes");
  const uDark = at("uDark");
  const uN = at("uN");
  const uT = at("uT");
  const uB = at("uB[0]");
  const uBC = at("uBC[0]");
  const uS = at("uS[0]");
  const uSW = at("uSW[0]");
  const uSC = at("uSC[0]");
  const uL = at("uL");
  const uSig = at("uSig");
  const uL4 = at("uL4[0]");
  const uLW = at("uLW[0]");
  const uLC = at("uLC[0]");
  const balls = new Float32Array(MAX_BALLS * 4);
  const ballColors = new Float32Array(MAX_BALLS * 3);
  const segments = new Float32Array(MAX_NECKS * 4);
  const weights = new Float32Array(MAX_NECKS);
  const segmentColors = new Float32Array(MAX_NECKS * 3);
  const lines4 = new Float32Array(MAX_LINES * 4);
  const lineWeights = new Float32Array(MAX_LINES);
  const lineColors = new Float32Array(MAX_LINES * 3);
  // The liquid is drawn at a fraction of the pixels: it is soft, and the screen stays light.
  const scale = Math.min(window.devicePixelRatio || 1, 2) * 0.7;
  let width = 1;
  let height = 1;

  return {
    resize(w, h) {
      width = Math.max(1, w);
      height = Math.max(1, h);
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      gl.viewport(0, 0, canvas.width, canvas.height);
    },
    draw(frame, palette) {
      const color = (slot: number) => palette.slots[slot] ?? palette.slots[1];
      const pick = frame.balls.slice(0, MAX_BALLS);
      pick.forEach((ball, index) => {
        balls.set([ball.x * scale, ball.y * scale, ball.r * scale, 0], index * 4);
        ballColors.set(color(ball.slot), index * 3);
      });
      const necks = frame.threads.filter((thread) => thread.neck).slice(0, MAX_NECKS);
      necks.forEach((neck, index) => {
        segments.set([neck.x1 * scale, neck.y1 * scale, neck.x2 * scale, neck.y2 * scale], index * 4);
        weights[index] = neck.w * scale;
        segmentColors.set(color(neck.slot), index * 3);
      });
      const lines = frame.threads.filter((thread) => !thread.neck).slice(0, MAX_LINES);
      lines.forEach((line, index) => {
        lines4.set([line.x1 * scale, line.y1 * scale, line.x2 * scale, line.y2 * scale], index * 4);
        lineWeights[index] = line.w;
        lineColors.set(color(line.slot), index * 3);
      });
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform2f(uRes, width * scale, height * scale);
      gl.uniform1f(uDark, palette.dark ? 1 : 0);
      gl.uniform1i(uN, pick.length);
      gl.uniform1i(uT, necks.length);
      gl.uniform1i(uL, lines.length);
      gl.uniform1f(uSig, 1.1 * scale);
      gl.uniform4fv(uL4, lines4);
      gl.uniform1fv(uLW, lineWeights);
      gl.uniform3fv(uLC, lineColors);
      gl.uniform4fv(uB, balls);
      gl.uniform3fv(uBC, ballColors);
      gl.uniform4fv(uS, segments);
      gl.uniform1fv(uSW, weights);
      gl.uniform3fv(uSC, segmentColors);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },
    dispose() {
      gl.deleteProgram(program);
      gl.deleteBuffer(buffer);
    },
  };
}
