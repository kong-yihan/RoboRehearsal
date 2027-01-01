import * as THREE from 'three';

// Keep the line weight in screen pixels as the camera moves. The surface
// follows the slope of the simulation plane and writes no depth of its own.
export function createStudioGrid() {
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { showBase: { value: false } },
    vertexShader: `
      varying vec2 cell;
      varying vec2 world;
      void main() {
        cell = position.xz;
        world = cell * length(modelMatrix[0].xyz);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      varying vec2 cell;
      varying vec2 world;
      uniform bool showBase;

      float grid(vec2 p) {
        vec2 pixel = max(fwidth(p), vec2(0.00001));
        vec2 d = abs(fract(p + 0.5) - 0.5) / pixel;
        vec2 line = (1.0 - smoothstep(0.0, 1.0, d)) * (1.0 - smoothstep(0.15, 0.6, pixel));
        return max(line.x, line.y);
      }

      void main() {
        float fade = 1.0 - smoothstep(4.0, 24.0, length(cell));
        float fine = grid(cell);
        float major = grid(cell / 5.0);
        float alpha = (0.18 * fine + 0.12 * major) * fade;
        vec3 color = mix(vec3(82.0, 102.0, 107.0), vec3(120.0, 142.0, 114.0), major) / 255.0;
        if (showBase) {
          float r = length(world);
          float px = max(fwidth(r), 0.0001);
          float ao = 0.62 * (1.0 - smoothstep(0.338, 0.49, r));
          color = mix(color, vec3(0.01, 0.025, 0.028), smoothstep(0.0, 0.3, ao));
          alpha = max(alpha, ao);
          // Graduations around the fixed pedestal, at five degree intervals.
          float a = atan(world.y, world.x) * 11.459156;
          float tick = abs(fract(a + 0.5) - 0.5);
          float reach = abs(fract(a / 6.0 + 0.5) - 0.5) < 0.06 ? 0.035 : 0.016;
          float marks = (1.0 - smoothstep(0.0, px * 30.0, tick))
                      * smoothstep(0.451 - reach - px, 0.451 - reach, r)
                      * (1.0 - smoothstep(0.451, 0.451 + px, r));
          float ring = 1.0 - smoothstep(0.0, 1.15 * px, abs(r - 0.465));
          float dial = max(0.42 * ring, 0.76 * marks) * (1.0 - smoothstep(0.009, 0.025, px));
          if (dial > alpha) {
            color = vec3(213.0, 249.0, 144.0) / 255.0;
            alpha = dial;
          }
        }
        gl_FragColor = vec4(color, alpha);
      }`,
  });
  const geometry = new THREE.PlaneGeometry(48, 48).rotateX(-Math.PI / 2);
  return new THREE.Mesh(geometry, material);
}
