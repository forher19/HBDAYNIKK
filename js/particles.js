(function (global) {
  "use strict";

  const ParticleSystem = {};

  /**
   * Choose a responsive particle count between 8,000 and 15,000 based on
   * device capabilities (Android / iPhone / Desktop).
   */
  ParticleSystem.getOptimalParticleCount = function getOptimalParticleCount() {
    const isTouch =
      "ontouchstart" in window ||
      (navigator.maxTouchPoints && navigator.maxTouchPoints > 0);
    const cores = navigator.hardwareConcurrency || 4;
    const minDim = Math.min(window.innerWidth, window.innerHeight);
    const maxDim = Math.max(window.innerWidth, window.innerHeight);

    if (isTouch && maxDim < 920) {
      // Phones (iPhone / Android)
      return cores >= 6 && minDim >= 390 ? 9200 : 8200;
    }
    if (isTouch || cores <= 4) {
      // Tablets / lower-core laptops
      return 11200;
    }
    if (cores >= 8 && maxDim >= 1200) {
      // High-performance desktop
      return 14200;
    }
    return 12600;
  };

  /**
   * Generate evenly distributed points on a 3D sphere using the Fibonacci lattice,
   * paired with romantic pink, purple, white, and subtle lavender drone colors.
   */
  function generateFibonacciSphere(count, radius) {
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const releaseOrder = new Float32Array(count);

    const goldenAngle = Math.PI * (3 - Math.sqrt(5));

    const palette = [
      new THREE.Color(0xff5fa2), // Vivid romantic pink
      new THREE.Color(0xff8ec7), // Soft rose pink
      new THREE.Color(0x9b5de5), // Deep luminous purple
      new THREE.Color(0xd8b4fe), // Subtle lavender
      new THREE.Color(0xfff5fa), // Warm starlight white
      new THREE.Color(0xc084fc), // Orchid violet
    ];

    const tempColor = new THREE.Color();

    for (let i = 0; i < count; i++) {
      const t = count > 1 ? i / (count - 1) : 0.5;
      const y = 1 - t * 2; // +1 at north pole to -1 at south pole
      const rAtY = Math.sqrt(Math.max(0, 1 - y * y));
      const theta = goldenAngle * i;

      const x = Math.cos(theta) * rAtY;
      const z = Math.sin(theta) * rAtY;

      const p3 = i * 3;
      positions[p3] = x * radius;
      positions[p3 + 1] = y * radius;
      positions[p3 + 2] = z * radius;

      // Blend palette smoothly across spherical waves for an ethereal nebula look
      const wave =
        0.5 +
        0.5 *
          Math.sin(y * 3.8 + Math.cos(theta * 2.0) * 1.1 + z * 1.6);
      const band = (wave * (palette.length - 1) + Math.random() * 0.65) % palette.length;
      const idxA = Math.floor(band);
      const idxB = (idxA + 1) % palette.length;
      const frac = band - idxA;

      tempColor.copy(palette[idxA]).lerp(palette[idxB], frac);

      // Subtle starlight white sparkle on ~15% of drones
      if ((i * 17) % 13 === 0) {
        tempColor.lerp(palette[4], 0.58);
      }

      colors[p3] = tempColor.r;
      colors[p3 + 1] = tempColor.g;
      colors[p3 + 2] = tempColor.b;

      // Top-to-bottom + subtle spiral release order so the sphere unwinds poetically
      const spiralFactor = 0.5 + 0.5 * Math.sin(theta * 0.5);
      releaseOrder[i] = Math.min(
        1,
        Math.max(0, t * 0.72 + spiralFactor * 0.16 + Math.random() * 0.12)
      );
    }

    return { positions, colors, releaseOrder };
  }

  /**
   * Build the complete Three.js BufferGeometry, custom ShaderMaterial, and
   * per-particle identity buffers for sphere -> portrait -> "Nikku ❤️".
   */
  ParticleSystem.create = function create(portraitData, textData, totalCount, sphereRadius) {
    const radius = sphereRadius || 2.05;
    const sphere = generateFibonacciSphere(totalCount, radius);

    // Count split must match what was sampled in portraitData & textData
    const portraitCount = portraitData.sizes.length;
    const textCount = textData.sizes.length;

    // Allocate persistent per-particle identity buffers
    const positions = new Float32Array(totalCount * 3);
    const colors = new Float32Array(totalCount * 3);
    const sizes = new Float32Array(totalCount);
    const phases = new Float32Array(totalCount);
    const glows = new Float32Array(totalCount);

    const spherePos = sphere.positions;
    const sphereCol = sphere.colors;
    const targetPos = new Float32Array(totalCount * 3);
    const targetCol = new Float32Array(totalCount * 3);
    const targetSizes = new Float32Array(totalCount);
    const isText = new Uint8Array(totalCount);
    const releaseOrder = new Float32Array(totalCount);
    const arcSeeds = new Float32Array(totalCount * 3);

    // Physics offsets & velocities for pointer repulsion and scatter/reform
    const offsetPos = new Float32Array(totalCount * 3);
    const velocity = new Float32Array(totalCount * 3);

    // Interleave text particles evenly across the Fibonacci sphere so no hole forms
    // while the portrait peels away first.
    const textIndices = new Set();
    for (let k = 0; k < textCount; k++) {
      const mapped = Math.min(
        totalCount - 1,
        Math.floor(((k + 0.5) * totalCount) / textCount)
      );
      let idx = mapped;
      while (textIndices.has(idx)) {
        idx = (idx + 1) % totalCount;
      }
      textIndices.add(idx);
    }

    // Shuffle portrait target assignment slightly within spatial strata or map smoothly
    // by vertical height so top-of-sphere drones naturally sweep cleanly to upper portrait!
    const portraitOrder = new Array(portraitCount);
    for (let i = 0; i < portraitCount; i++) portraitOrder[i] = i;
    // Sort portrait targets top-to-bottom (with mild jitter) for graceful waterfall choreography
    portraitOrder.sort((a, b) => {
      const ya = portraitData.positions[a * 3 + 1] + (Math.random() - 0.5) * 0.45;
      const yb = portraitData.positions[b * 3 + 1] + (Math.random() - 0.5) * 0.45;
      return yb - ya;
    });

    const textOrder = new Array(textCount);
    for (let i = 0; i < textCount; i++) textOrder[i] = i;
    // Left-to-right sweep for "Nikku ❤️"
    textOrder.sort((a, b) => {
      const xa = textData.positions[a * 3] + (Math.random() - 0.5) * 0.25;
      const xb = textData.positions[b * 3] + (Math.random() - 0.5) * 0.25;
      return xa - xb;
    });

    let pCursor = 0;
    let tCursor = 0;

    for (let i = 0; i < totalCount; i++) {
      const i3 = i * 3;

      // Initial pose = sphere
      positions[i3] = spherePos[i3];
      positions[i3 + 1] = spherePos[i3 + 1];
      positions[i3 + 2] = spherePos[i3 + 2];

      colors[i3] = sphereCol[i3];
      colors[i3 + 1] = sphereCol[i3 + 1];
      colors[i3 + 2] = sphereCol[i3 + 2];

      phases[i] = Math.random() * Math.PI * 2;
      glows[i] = 1.0;

      // Unique 3D arc swirl vector per drone
      arcSeeds[i3] = (Math.random() - 0.5) * 2.0;
      arcSeeds[i3 + 1] = (Math.random() - 0.5) * 2.0;
      arcSeeds[i3 + 2] = (Math.random() - 0.5) * 2.0;

      if (textIndices.has(i) && tCursor < textCount) {
        const ti = textOrder[tCursor++];
        const ti3 = ti * 3;
        isText[i] = 1;
        targetPos[i3] = textData.positions[ti3];
        targetPos[i3 + 1] = textData.positions[ti3 + 1];
        targetPos[i3 + 2] = textData.positions[ti3 + 2];

        targetCol[i3] = textData.colors[ti3];
        targetCol[i3 + 1] = textData.colors[ti3 + 1];
        targetCol[i3 + 2] = textData.colors[ti3 + 2];

        targetSizes[i] = textData.sizes[ti];
        releaseOrder[i] = tCursor / Math.max(1, textCount);
      } else {
        const pi = portraitOrder[Math.min(pCursor++, portraitCount - 1)];
        const pi3 = pi * 3;
        isText[i] = 0;
        targetPos[i3] = portraitData.positions[pi3];
        targetPos[i3 + 1] = portraitData.positions[pi3 + 1];
        targetPos[i3 + 2] = portraitData.positions[pi3 + 2];

        targetCol[i3] = portraitData.colors[pi3];
        targetCol[i3 + 1] = portraitData.colors[pi3 + 1];
        targetCol[i3 + 2] = portraitData.colors[pi3 + 2];

        targetSizes[i] = portraitData.sizes[pi];
        releaseOrder[i] = sphere.releaseOrder[i];
      }

      sizes[i] = 1.05 + Math.random() * 0.35;
    }

    const geometry = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(positions, 3);
    const colAttr = new THREE.BufferAttribute(colors, 3);
    const sizeAttr = new THREE.BufferAttribute(sizes, 1);
    const phaseAttr = new THREE.BufferAttribute(phases, 1);
    const glowAttr = new THREE.BufferAttribute(glows, 1);

    posAttr.setUsage(THREE.DynamicDrawUsage);
    colAttr.setUsage(THREE.DynamicDrawUsage);
    sizeAttr.setUsage(THREE.DynamicDrawUsage);
    glowAttr.setUsage(THREE.DynamicDrawUsage);

    geometry.setAttribute("position", posAttr);
    geometry.setAttribute("aColor", colAttr);
    geometry.setAttribute("aSize", sizeAttr);
    geometry.setAttribute("aPhase", phaseAttr);
    geometry.setAttribute("aGlow", glowAttr);

    const uniforms = {
      uTime: { value: 0 },
      uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) },
      uViewportHeight: { value: window.innerHeight },
      uBaseCamZ: { value: 7.4 },
      uBasePointScale: { value: 14.5 },
      uPortraitBlend: { value: 0.0 },
    };

    const vertexShader = /* glsl */ `
      attribute float aSize;
      attribute float aPhase;
      attribute float aGlow;
      attribute vec3 aColor;

      uniform float uTime;
      uniform float uPixelRatio;
      uniform float uViewportHeight;
      uniform float uBaseCamZ;
      uniform float uBasePointScale;
      uniform float uPortraitBlend;

      varying vec3 vColor;
      varying float vGlow;
      varying float vTwinkle;

      void main() {
        vColor = aColor;
        vGlow = aGlow;

        float twinkle = 0.88 + 0.12 * sin(uTime * 2.6 + aPhase);
        vTwinkle = mix(0.84 + 0.16 * sin(uTime * 3.1 + aPhase), twinkle, uPortraitBlend);

        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        float dist = max(1.2, -mvPosition.z);

        float vpScale = clamp(uViewportHeight / 860.0, 0.62, 1.38);
        float perspective = uBaseCamZ / dist;

        float ptSize = aSize * uBasePointScale * vpScale * perspective * uPixelRatio;
        ptSize *= mix(0.96, 1.0, uPortraitBlend);
        ptSize *= (0.95 + 0.07 * sin(uTime * 2.2 + aPhase));

        gl_PointSize = clamp(ptSize, 2.5 * uPixelRatio, 26.0 * uPixelRatio);
        gl_Position = projectionMatrix * mvPosition;
      }
    `;

    const fragmentShader = /* glsl */ `
      uniform float uPortraitBlend;

      varying vec3 vColor;
      varying float vGlow;
      varying float vTwinkle;

      void main() {
        vec2 uv = gl_PointCoord - vec2(0.5);
        float dist2 = dot(uv, uv);
        if (dist2 > 0.25) discard;

        float radialMask = smoothstep(0.25, 0.13, dist2);
        float core = exp(-dist2 * 22.0);
        float halo = 0.46 * exp(-dist2 * 5.4);

        // Alpha gives crisp individual drone separation with soft luminous glow
        float alpha = clamp((core * 0.96 + halo * 0.50) * radialMask * vTwinkle, 0.0, 1.0);

        // Sphere phase: vibrant glowing pink/purple/white/lavender LED drones
        vec3 sphereRgb = vColor * (1.12 + 0.35 * core) * vGlow + vec3(core * 0.28);

        // Portrait phase: bright crisp drone pinpoints separated slightly across night sky
        vec3 portraitRgb = vColor * (0.88 + 0.38 * core) * vGlow;

        vec3 finalColor = mix(sphereRgb, portraitRgb, uPortraitBlend);

        gl_FragColor = vec4(finalColor, alpha);
      }
    `;

    const material = new THREE.ShaderMaterial({
      uniforms,
      vertexShader,
      fragmentShader,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.NormalBlending,
    });

    const points = new THREE.Points(geometry, material);
    points.frustumCulled = false;

    return {
      points,
      geometry,
      material,
      uniforms,
      totalCount,
      portraitCount,
      textCount,
      sphereRadius: radius,
      buffers: {
        positions,
        colors,
        sizes,
        phases,
        glows,
        spherePos,
        sphereCol,
        targetPos,
        targetCol,
        targetSizes,
        isText,
        releaseOrder,
        arcSeeds,
        offsetPos,
        velocity,
      },
      attributes: {
        posAttr,
        colAttr,
        sizeAttr,
        glowAttr,
      },
    };
  };

  global.ParticleSystem = ParticleSystem;
})(window);
