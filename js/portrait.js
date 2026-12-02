(function (global) {
  "use strict";

  const PortraitSampler = {};

  function clamp(v, min, max) {
    return v < min ? min : v > max ? max : v;
  }

  function smoothstep(edge0, edge1, x) {
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
  }

  function loadImageElement(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        if ((img.naturalWidth || img.width) > 0) {
          resolve(img);
        } else {
          reject(new Error("Loaded image has zero dimensions: " + src));
        }
      };
      img.onerror = () => reject(new Error("Could not load image: " + src));
      img.src = src;
    });
  }

  /**
   * Load an image reliably from a URL or relative path.
   * Uses fetch -> Blob URL on HTTP(S) to bypass stale 304 cache/decode issues,
   * falling back to standard <img> loading when needed.
   */
  PortraitSampler.loadImage = async function loadImage(src) {
    if (window.location.protocol === "http:" || window.location.protocol === "https:") {
      try {
        const res = await fetch(src, { cache: "no-cache" });
        if (!res.ok) {
          throw new Error("HTTP " + res.status + " fetching " + src);
        }
        const blob = await res.blob();
        const objUrl = URL.createObjectURL(blob);
        try {
          const img = await loadImageElement(objUrl);
          return img;
        } finally {
          URL.revokeObjectURL(objUrl);
        }
      } catch (_fetchErr) {
        return loadImageElement(src);
      }
    }
    return loadImageElement(src);
  };

  /**
   * Wait briefly for web fonts so the particle text uses our serif font if ready.
   */
  PortraitSampler.waitForFonts = function waitForFonts(timeoutMs) {
    if (!document.fonts || !document.fonts.ready) {
      return Promise.resolve();
    }
    return Promise.race([
      document.fonts.ready,
      new Promise((resolve) => setTimeout(resolve, timeoutMs || 250)),
    ]);
  };

  /**
   * Sample Nikki's photograph into `count` 3D particle targets using
   * Sobel edge-importance + serpentine error-diffusion sampling so eyes, hair,
   * and smile remain sharp without additive whiteout clumping.
   */
  PortraitSampler.samplePortrait = function samplePortrait(img, count, options) {
    const opts = options || {};
    const maxWorldW = opts.maxWidth || 3.65;
    const maxWorldH = opts.maxHeight || 3.75;
    const centerY = opts.centerY !== undefined ? opts.centerY : 0.48;

    const srcW = img.naturalWidth || img.width;
    const srcH = img.naturalHeight || img.height;
    const aspect = clamp(srcW / Math.max(1, srcH), 0.55, 1.55);

    let worldW;
    let worldH;
    if (aspect >= maxWorldW / maxWorldH) {
      worldW = maxWorldW;
      worldH = maxWorldW / aspect;
    } else {
      worldH = maxWorldH;
      worldW = maxWorldH * aspect;
    }

    // Offscreen sampling canvas (~340px max dimension)
    const maxSampleDim = 340;
    const sampleW = aspect >= 1 ? maxSampleDim : Math.max(140, Math.round(maxSampleDim * aspect));
    const sampleH = aspect >= 1 ? Math.max(140, Math.round(maxSampleDim / aspect)) : maxSampleDim;

    const canvas = document.createElement("canvas");
    canvas.width = sampleW;
    canvas.height = sampleH;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });

    // Center-crop ("cover") slightly only if image aspect was extreme beyond clamp
    const rawAspect = srcW / Math.max(1, srcH);
    let sx = 0;
    let sy = 0;
    let sw = srcW;
    let sh = srcH;
    if (rawAspect > aspect * 1.02) {
      sw = Math.round(srcH * aspect);
      sx = Math.round((srcW - sw) * 0.5);
    } else if (rawAspect < aspect * 0.98) {
      sh = Math.round(srcW / aspect);
      sy = Math.round((srcH - sh) * 0.25); // bias slightly toward top for faces
    }

    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sampleW, sampleH);

    // Throws SecurityError if tainted on file://
    const imgData = ctx.getImageData(0, 0, sampleW, sampleH);
    const data = imgData.data;
    const totalPixels = sampleW * sampleH;

    const lum = new Float32Array(totalPixels);
    let lumSum = 0;
    for (let i = 0; i < totalPixels; i++) {
      const p = i * 4;
      const r = data[p] / 255;
      const g = data[p + 1] / 255;
      const b = data[p + 2] / 255;
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      lum[i] = l;
      lumSum += l;
    }
    const meanLum = lumSum / Math.max(1, totalPixels);
    const exposureBoost = meanLum < 0.24 ? clamp(0.28 / Math.max(0.08, meanLum), 1.0, 1.55) : 1.0;

    // Sobel edge magnitude + sampling weight
    const edges = new Float32Array(totalPixels);
    const weights = new Float32Array(totalPixels);
    let totalWeight = 0;

    for (let y = 0; y < sampleH; y++) {
      const ny = (y / (sampleH - 1)) * 2 - 1;
      const yPrev = y > 0 ? y - 1 : 0;
      const yNext = y < sampleH - 1 ? y + 1 : sampleH - 1;

      for (let x = 0; x < sampleW; x++) {
        const nx = (x / (sampleW - 1)) * 2 - 1;
        const xPrev = x > 0 ? x - 1 : 0;
        const xNext = x < sampleW - 1 ? x + 1 : sampleW - 1;

        const tl = lum[yPrev * sampleW + xPrev];
        const tc = lum[yPrev * sampleW + x];
        const tr = lum[yPrev * sampleW + xNext];
        const ml = lum[y * sampleW + xPrev];
        const mr = lum[y * sampleW + xNext];
        const bl = lum[yNext * sampleW + xPrev];
        const bc = lum[yNext * sampleW + x];
        const br = lum[yNext * sampleW + xNext];

        const gx = -tl - 2 * ml - bl + tr + 2 * mr + br;
        const gy = -tl - 2 * tc - tr + bl + 2 * bc + br;
        const edge = Math.min(1, Math.sqrt(gx * gx + gy * gy) * 0.72);

        const idx = y * sampleW + x;
        edges[idx] = edge;

        // Gentle elliptical vignette so her full face, smile & hair stay bright while outer corners fade into black sky
        const borderDist = Math.max(Math.abs(nx), Math.abs(ny));
        const ovalDist = Math.sqrt(nx * nx * 0.85 + (ny - 0.03) * (ny - 0.03) * 0.72);
        const vignette =
          (1.0 - smoothstep(0.88, 1.0, borderDist)) *
          (1.0 - smoothstep(0.84, 1.18, ovalDist));

        const l = lum[idx];
        let w;
        if (l < 0.025 && edge < 0.03) {
          w = 0.02 * vignette;
        } else {
          // Balanced weighting so smooth cheeks, forehead & chin stay dense while edges stay crisp
          w = (0.62 + 0.45 * Math.pow(l, 0.65) + 0.68 * Math.min(edge * 2.0, 1.0)) * vignette;
        }
        weights[idx] = w;
        totalWeight += w;
      }
    }

    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const sizes = new Float32Array(count);

    const scale = count / Math.max(1e-5, totalWeight);
    let acc = 0.5;
    let emitted = 0;

    // Helper to record one sampled pixel into typed arrays
    function emitParticle(px, py, idx) {
      if (emitted >= count) return;

      const jx = px + (Math.random() - 0.5) * 0.85;
      const jy = py + (Math.random() - 0.5) * 0.85;

      const u = clamp(jx / (sampleW - 1), 0, 1);
      const v = clamp(jy / (sampleH - 1), 0, 1);

      const wx = (u - 0.5) * worldW;
      const wy = (0.5 - v) * worldH + centerY;

      const l = lum[idx];
      const e = edges[idx];
      const nx = (u - 0.5) * 2;
      const ny = (v - 0.5) * 2;
      const centerCurve = Math.max(0, 1.0 - (nx * nx + ny * ny) * 0.55);

      // Subtle 3D relief depth for parallax and camera depth
      const wz = (l - 0.45) * 0.46 + e * 0.14 + centerCurve * 0.24 + (Math.random() - 0.5) * 0.055;

      const p3 = emitted * 3;
      positions[p3] = wx;
      positions[p3 + 1] = wy;
      positions[p3 + 2] = wz;

      // Read color & preserve rich photographic shading without blowing out under additive glow
      const p4 = idx * 4;
      let r = clamp((data[p4] / 255) * exposureBoost, 0, 1);
      let g = clamp((data[p4 + 1] / 255) * exposureBoost, 0, 1);
      let b = clamp((data[p4 + 2] / 255) * exposureBoost, 0, 1);

      // Subtle saturation preservation & gamma tuning
      const avg = (r + g + b) / 3;
      const sat = 1.12;
      r = clamp(avg + (r - avg) * sat, 0, 1);
      g = clamp(avg + (g - avg) * sat, 0, 1);
      b = clamp(avg + (b - avg) * sat, 0, 1);

      // Faithful natural gamma for NormalBlending drone mosaic
      r = Math.pow(r, 0.94);
      g = Math.pow(g, 0.94);
      b = Math.pow(b, 0.94);

      // Gentle lift for dark hair & shadows so strands stay visible against black sky
      if (l > 0.03 && l < 0.25) {
        const lift = 0.08 + l * 0.28;
        r = Math.max(r, lift * 1.04);
        g = Math.max(g, lift * 0.86);
        b = Math.max(b, lift * 0.94);
      }

      // Soft outer elliptical feather brightness attenuation
      const borderDist = Math.max(Math.abs(nx), Math.abs(ny));
      const ovalDist = Math.sqrt(nx * nx * 0.85 + (ny - 0.03) * (ny - 0.03) * 0.72);
      const edgeFade =
        (1.0 - smoothstep(0.88, 1.0, borderDist)) *
        (1.0 - smoothstep(0.84, 1.18, ovalDist));
      const brightness = (0.94 + 0.14 * e) * edgeFade;

      colors[p3] = r * brightness;
      colors[p3 + 1] = g * brightness;
      colors[p3 + 2] = b * brightness;

      // Crisp drone dots across both edges and smooth skin
      sizes[emitted] = e > 0.2 ? 0.92 + Math.random() * 0.20 : 1.04 + Math.random() * 0.24;
      emitted++;
    }

    // Serpentine weighted error-diffusion pass -> uniform, zero-clump distribution
    for (let y = 0; y < sampleH && emitted < count; y++) {
      const leftToRight = (y & 1) === 0;
      for (let step = 0; step < sampleW && emitted < count; step++) {
        const x = leftToRight ? step : sampleW - 1 - step;
        const idx = y * sampleW + x;
        acc += weights[idx] * scale;
        while (acc >= 1.0 && emitted < count) {
          emitParticle(x, y, idx);
          acc -= 1.0;
        }
      }
    }

    // Top up any rounding remainder from high-detail pixels
    let safety = 0;
    while (emitted < count && safety < count * 8) {
      safety++;
      const x = Math.floor(Math.random() * sampleW);
      const y = Math.floor(Math.random() * sampleH);
      const idx = y * sampleW + x;
      if (weights[idx] > 0.25 || safety > count * 4) {
        emitParticle(x, y, idx);
      }
    }

    return {
      positions,
      colors,
      sizes,
      worldWidth: worldW,
      worldHeight: worldH,
      centerY,
    };
  };

  /**
   * Draw a symmetrical romantic vector heart onto a 2D canvas context.
   */
  function drawVectorHeart(ctx, cx, cy, size) {
    ctx.save();
    ctx.translate(cx, cy);
    const s = size / 32;
    ctx.scale(s, s);

    ctx.beginPath();
    ctx.moveTo(0, 10);
    ctx.bezierCurveTo(-18, -4, -22, -22, -9, -24);
    ctx.bezierCurveTo(-2, -25, 0, -18, 0, -14);
    ctx.bezierCurveTo(0, -18, 2, -25, 9, -24);
    ctx.bezierCurveTo(22, -22, 18, -4, 0, 10);
    ctx.closePath();

    const grad = ctx.createLinearGradient(-16, -24, 16, 12);
    grad.addColorStop(0, "#e10028");
    grad.addColorStop(0.5, "#ff173d");
    grad.addColorStop(1, "#ff4d6d");
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.restore();
  }

  /**
   * Sample "Happy Birthday / Nikku ❤️" into `count` 3D particle coordinates beneath the portrait.
   */
  PortraitSampler.sampleText = function sampleText(count, options) {
    const opts = options || {};
    const targetWidth = opts.targetWidth || 3.25;
    const centerY = opts.centerY !== undefined ? opts.centerY : -1.92;

    const canvasW = 900;
    const canvasH = 260;
    const canvas = document.createElement("canvas");
    canvas.width = canvasW;
    canvas.height = canvasH;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });

    ctx.clearRect(0, 0, canvasW, canvasH);
    ctx.textBaseline = "middle";

    // Line 1: "Happy Birthday"
    const line1 = "Happy Birthday";
    ctx.font = '600 66px "Cormorant Garamond", Georgia, "Times New Roman", serif';
    ctx.textAlign = "center";
    const line1Y = 70;
    const line1Grad = ctx.createLinearGradient(160, line1Y - 30, 740, line1Y + 30);
    line1Grad.addColorStop(0, "#ffe8f4");
    line1Grad.addColorStop(0.5, "#ffffff");
    line1Grad.addColorStop(1, "#e6ccff");
    ctx.fillStyle = line1Grad;
    ctx.fillText(line1, canvasW * 0.5, line1Y);

    // Line 2: "Nikku" + red heart
    ctx.font = 'italic 600 104px "Cormorant Garamond", Georgia, "Times New Roman", serif';
    ctx.textAlign = "left";
    const line2 = "Nikku";
    const metrics = ctx.measureText(line2);
    const textW = metrics.width;
    const heartSize = 68;
    const gap = 26;
    const totalW = textW + gap + heartSize;
    const startX = (canvasW - totalW) * 0.5;
    const line2Y = 178;

    const line2Grad = ctx.createLinearGradient(startX, line2Y - 40, startX + textW, line2Y + 40);
    line2Grad.addColorStop(0, "#ffffff");
    line2Grad.addColorStop(0.5, "#ffd4ea");
    line2Grad.addColorStop(1, "#e5b8ff");

    ctx.fillStyle = line2Grad;
    ctx.fillText(line2, startX, line2Y);

    // Crisp vivid red vector heart
    const heartCx = startX + textW + gap + heartSize * 0.46;
    const heartCy = line2Y + 8;
    drawVectorHeart(ctx, heartCx, heartCy, heartSize);

    const imgData = ctx.getImageData(0, 0, canvasW, canvasH);
    const data = imgData.data;

    // Compute bounds of non-empty pixels so the rendered wordmark scales cleanly
    let minX = canvasW;
    let maxX = 0;
    let minY = canvasH;
    let maxY = 0;
    let totalAlpha = 0;

    const alphas = new Float32Array(canvasW * canvasH);
    for (let y = 0; y < canvasH; y++) {
      for (let x = 0; x < canvasW; x++) {
        const idx = y * canvasW + x;
        const a = data[idx * 4 + 3] / 255;
        if (a > 0.14) {
          alphas[idx] = a;
          totalAlpha += a;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    const spanW = Math.max(1, maxX - minX);
    const spanH = Math.max(1, maxY - minY);
    const worldW = targetWidth;
    const worldH = worldW * (spanH / spanW);

    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const sizes = new Float32Array(count);

    const scale = count / Math.max(1e-5, totalAlpha);
    let acc = 0.5;
    let emitted = 0;

    function emitTextParticle(px, py, idx) {
      if (emitted >= count) return;
      const jx = px + (Math.random() - 0.5) * 0.7;
      const jy = py + (Math.random() - 0.5) * 0.7;

      const u = (jx - minX) / spanW;
      const v = (jy - minY) / spanH;

      const p3 = emitted * 3;
      positions[p3] = (u - 0.5) * worldW;
      positions[p3 + 1] = (0.5 - v) * worldH + centerY;
      positions[p3 + 2] = 0.24 + (Math.random() - 0.5) * 0.08;

      const p4 = idx * 4;
      colors[p3] = Math.min(1, (data[p4] / 255) * 1.05);
      colors[p3 + 1] = Math.min(1, (data[p4 + 1] / 255) * 1.05);
      colors[p3 + 2] = Math.min(1, (data[p4 + 2] / 255) * 1.05);

      sizes[emitted] = 0.78 + Math.random() * 0.22;
      emitted++;
    }

    for (let y = minY; y <= maxY && emitted < count; y++) {
      const leftToRight = (y & 1) === 0;
      for (let step = 0; step <= maxX - minX && emitted < count; step++) {
        const x = leftToRight ? minX + step : maxX - step;
        const idx = y * canvasW + x;
        const a = alphas[idx];
        if (a > 0) {
          acc += a * scale;
          while (acc >= 1.0 && emitted < count) {
            emitTextParticle(x, y, idx);
            acc -= 1.0;
          }
        }
      }
    }

    let safety = 0;
    while (emitted < count && safety < count * 10) {
      safety++;
      const x = minX + Math.floor(Math.random() * spanW);
      const y = minY + Math.floor(Math.random() * spanH);
      const idx = y * canvasW + x;
      if (alphas[idx] > 0.25) {
        emitTextParticle(x, y, idx);
      }
    }

    return {
      positions,
      colors,
      sizes,
      worldWidth: worldW,
      worldHeight: worldH,
      centerY,
    };
  };

  global.PortraitSampler = PortraitSampler;
})(window);
