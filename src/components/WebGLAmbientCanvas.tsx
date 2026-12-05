import React, { useEffect, useRef } from 'react';
import { copyAmbientPalette, sampleAmbientPalette } from '../utils/colorExtractor';

interface WebGLAmbientCanvasProps {
  active?: boolean;
  isPlaying?: boolean;
  intensity?: 'main' | 'fullscreen';
  isLightTheme?: boolean;
}

const VERTEX_SHADER = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER = `#version 300 es
precision mediump float;
in vec2 v_uv;
out vec4 outColor;

uniform float u_time;
uniform float u_mode;    // 0.0 = main canvas (upper atmospheric drift over #060608), 1.0 = fullscreen lyrics
uniform float u_isLight; // 0.0 = dark, 1.0 = light
uniform vec3 u_c0;
uniform vec3 u_c1;
uniform vec3 u_c2;
uniform vec3 u_c3;

void main() {
  // v_uv.y: 1.0 is TOP of window, 0.0 is BOTTOM of window
  vec2 uv = v_uv;

  if (u_mode < 0.5) {
    // MAIN VIEW: Pure #060608 base with 4 drifting, breathing organic artwork blobs
    // smoothly confined to the upper/top-corner atmosphere (opacity 0.16..0.21)
    float t = u_time * 0.24;

    vec2 b0 = vec2(0.14 + 0.13 * sin(t * 0.85), 0.92 + 0.09 * cos(t * 0.65));
    vec2 b1 = vec2(0.46 + 0.18 * cos(t * 0.62 + 1.1), 0.96 + 0.08 * sin(t * 0.78));
    vec2 b2 = vec2(0.82 + 0.12 * sin(t * 0.71 + 2.4), 0.88 + 0.10 * cos(t * 0.55));
    vec2 b3 = vec2(0.28 + 0.16 * cos(t * 0.52 + 3.2), 0.74 + 0.11 * sin(t * 0.68));

    vec2 aspect = vec2(1.45, 1.0);
    float d0 = length((uv - b0) * aspect);
    float d1 = length((uv - b1) * aspect);
    float d2 = length((uv - b2) * aspect);
    float d3 = length((uv - b3) * aspect);

    float g0 = exp(-d0 * d0 * 4.2) * (0.92 + 0.08 * sin(t * 1.3));
    float g1 = exp(-d1 * d1 * 4.8) * (0.90 + 0.10 * cos(t * 1.1));
    float g2 = exp(-d2 * d2 * 5.2) * (0.88 + 0.12 * sin(t * 0.9 + 1.5));
    float g3 = exp(-d3 * d3 * 5.6) * 0.72;

    vec3 glow = u_c0 * g0 + u_c1 * g1 + u_c2 * g2 + u_c3 * g3;
    float weightSum = max(0.001, g0 + g1 + g2 + g3);
    vec3 avgTint = glow / weightSum;

    // Confine smoothly to upper atmosphere so canvas settles into pure #060608 obsidian below
    float verticalMask = smoothstep(0.24, 0.96, uv.y);
    float totalField = clamp((g0 + g1 * 0.82 + g2 * 0.68 + g3 * 0.55) * verticalMask, 0.0, 1.0);

    if (u_isLight > 0.5) {
      vec3 lightBase = vec3(1.0, 1.0, 1.0);
      vec3 softTint = mix(vec3(0.95, 0.95, 0.97), avgTint * 1.15, 0.45);
      vec3 col = mix(lightBase, softTint, totalField * 0.16);
      outColor = vec4(col, 1.0);
    } else {
      // Exact #060608 = (6/255, 6/255, 8/255) = (0.02353, 0.02353, 0.03137)
      vec3 darkBase = vec3(0.02353, 0.02353, 0.03137);
      vec3 col = mix(darkBase, avgTint * 0.95, totalField * 0.21);
      outColor = vec4(col, 1.0);
    }
    return;
  }

  // FULLSCREEN LYRICS PLAYER: Full-bleed living fluid mesh
  float tf = u_time * 0.18;
  uv += 0.075 * vec2(sin(uv.y * 5. + tf), cos(uv.x * 5. - tf));
  vec2 p0 = vec2(0.24 + 0.19 * sin(tf * 0.9), 0.72 + 0.16 * cos(tf * 0.7));
  vec2 p1 = vec2(0.76 + 0.17 * cos(tf * 0.8), 0.66 + 0.18 * sin(tf * 0.6));
  vec2 p2 = vec2(0.48 + 0.21 * sin(tf * 0.55 + 1.4), 0.42 + 0.17 * cos(tf * 0.85));
  vec2 p3 = vec2(0.28 + 0.16 * cos(tf * 0.65 + 2.2), 0.24 + 0.15 * sin(tf * 0.75));

  float w0 = 1.0 / (0.13 + dot(uv - p0, uv - p0) * 2.3);
  float w1 = 1.0 / (0.13 + dot(uv - p1, uv - p1) * 2.3);
  float w2 = 1.0 / (0.15 + dot(uv - p2, uv - p2) * 2.1);
  float w3 = 1.0 / (0.14 + dot(uv - p3, uv - p3) * 2.4);

  vec3 mesh = (u_c0 * w0 + u_c1 * w1 + u_c2 * w2 + u_c3 * w3) / (w0 + w1 + w2 + w3);
  vec3 fsBase = vec3(0.02353, 0.02353, 0.03137);
  outColor = vec4(mix(fsBase, mesh * 0.84, 0.68), 1.0);
}
`;

function compileShader(gl: WebGL2RenderingContext, type: number, src: string) {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

export const WebGLAmbientCanvas: React.FC<WebGLAmbientCanvasProps> = React.memo(
  ({ active = true, intensity = 'main', isLightTheme = false, isPlaying = false }) => {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const playingRef = useRef(isPlaying);
    const lightRef = useRef(isLightTheme);
    playingRef.current = isPlaying;
    lightRef.current = isLightTheme;

    useEffect(() => {
      if (!active) return;
      const canvas = canvasRef.current;
      if (!canvas) return;

      const gl = canvas.getContext('webgl2', {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        powerPreference: 'low-power',
      });
      if (!gl) return;

      const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
      const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
      if (!vs || !fs) return;

      const prog = gl.createProgram();
      if (!prog) return;
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;

      const quad = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, quad);
      gl.bufferData(
        gl.ARRAY_BUFFER,
        new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
        gl.STATIC_DRAW
      );

      const posLoc = gl.getAttribLocation(prog, 'a_pos');
      const uTime = gl.getUniformLocation(prog, 'u_time');
      const uMode = gl.getUniformLocation(prog, 'u_mode');
      const uIsLight = gl.getUniformLocation(prog, 'u_isLight');
      const uColors = [
        gl.getUniformLocation(prog, 'u_c0'),
        gl.getUniformLocation(prog, 'u_c1'),
        gl.getUniformLocation(prog, 'u_c2'),
        gl.getUniformLocation(prog, 'u_c3'),
      ];

      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.useProgram(prog);
      gl.enableVertexAttribArray(posLoc);
      gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

      let raf = 0;
      let prevNow = performance.now();
      let clock = 0;
      let velocity = playingRef.current ? 1 : 0.1;
      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
      const palette = copyAmbientPalette();
      const modeVal = intensity === 'fullscreen' ? 1 : 0;

      const render = (now: number) => {
        const dt = Math.min(0.1, Math.max(0, (now - prevNow) / 1000));
        prevNow = now;
        const desired = playingRef.current ? 1 : 0.1;
        velocity += (desired - velocity) * (1 - Math.exp(-dt * 2.6));
        if (!reducedMotion.matches) clock += dt * velocity;
        sampleAmbientPalette(now, palette);
        for (let i = 0; i < palette.length; i++) gl.uniform3fv(uColors[i], palette[i]);
        gl.uniform1f(uTime, clock);
        gl.uniform1f(uMode, modeVal);
        gl.uniform1f(uIsLight, lightRef.current ? 1.0 : 0.0);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
        raf = requestAnimationFrame(render);
      };

      raf = requestAnimationFrame(render);

      return () => {
        cancelAnimationFrame(raf);
        gl.deleteBuffer(quad);
        gl.deleteProgram(prog);
        gl.deleteShader(vs);
        gl.deleteShader(fs);
      };
    }, [active, intensity]);

    return (
      <canvas
        ref={canvasRef}
        width={128}
        height={72}
        className="w-full h-full block object-cover pointer-events-none"
      />
    );
  }
);
