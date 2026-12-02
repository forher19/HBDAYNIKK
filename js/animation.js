(function (global) {
  "use strict";

  function clamp(v, min, max) {
    return v < min ? min : v > max ? max : v;
  }

  function smoothstep(edge0, edge1, x) {
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
  }

  // Quintic ease-in-out for ultra-smooth drone acceleration and soft landing
  function easeInOutQuint(t) {
    return t < 0.5
      ? 16 * t * t * t * t * t
      : 1 - Math.pow(-2 * t + 2, 5) / 2;
  }

  function easeOutCubic(t) {
    return 1 - Math.pow(1 - t, 3);
  }

  class AnimationDirector {
    constructor(particleSystem, interaction) {
      this.system = particleSystem;
      this.interaction = interaction;

      const n = particleSystem.totalCount;
      this.released = new Uint8Array(n);
      this.releaseStartPos = new Float32Array(n * 3);
      this.releaseControlPos = new Float32Array(n * 3);

      // Text particles have an intermediate stardust swirl waypoint before forming "Happy Birthday Nikku ❤️"
      this.textStage = new Uint8Array(n);
      this.textConvergeStartPos = new Float32Array(n * 3);

      this.elapsed = 0;
      this.angleY = 0;
      this.angleX = 0;
      this.controlsRevealed = false;
      this.onRevealUI = null;
    }

    /**
     * Reset animation back to t = 0 (3D sphere phase) for Replay.
     */
    replay() {
      this.elapsed = 0;
      this.angleY = 0;
      this.angleX = 0;
      this.released.fill(0);
      this.textStage.fill(0);
      this.controlsRevealed = false;
      this.system.uniforms.uPortraitBlend.value = 0;
      this.interaction.resetOffsets(this.system);
    }

    /**
     * Compute instantaneous sphere angular velocity based on timeline:
     * 0..3s: slow majestic spin
     * 3..4.6s: accelerating spin-up
     * 4.6s+: gradual deceleration as sphere dissolves
     */
    _getSpinSpeed(t) {
      if (t < 3.0) {
        return 0.30;
      }
      if (t < 4.6) {
        const k = smoothstep(3.0, 4.6, t);
        return 0.30 + k * k * 2.15;
      }
      const decay = 1.0 - smoothstep(4.6, 8.8, t);
      return 0.35 + 2.10 * decay;
    }

    update(dt) {
      const clampedDt = Math.min(dt, 0.05);
      this.elapsed += clampedDt;
      const t = this.elapsed;

      const sys = this.system;
      const {
        positions,
        colors,
        sizes,
        glows,
        spherePos,
        sphereCol,
        targetPos,
        targetCol,
        targetSizes,
        isText,
        releaseOrder,
        arcSeeds,
        phases,
        offsetPos,
      } = sys.buffers;

      const n = sys.totalCount;

      // Advance sphere rotation
      const spinY = this._getSpinSpeed(t);
      const spinX = spinY * 0.24;
      this.angleY += spinY * clampedDt;
      this.angleX += spinX * clampedDt;

      const cosY = Math.cos(this.angleY);
      const sinY = Math.sin(this.angleY);
      const cosX = Math.cos(this.angleX);
      const sinX = Math.sin(this.angleX);

      // Update shader uniforms
      sys.uniforms.uTime.value = t;
      const portraitBlend = smoothstep(5.4, 10.3, t);
      sys.uniforms.uPortraitBlend.value = portraitBlend;

      // Subtle sphere breathing during initial 4.6s
      const spinCharge = smoothstep(3.0, 4.6, t) * (1.0 - smoothstep(4.6, 6.2, t));
      const spherePulse = 1.0 + 0.014 * Math.sin(t * 2.0) + spinCharge * 0.055;

      // Apply pointer & scatter forces once portrait begins taking shape
      const interactionStrength = smoothstep(6.8, 10.0, t);
      this.interaction.applyForces(sys, clampedDt, t, interactionStrength > 0.15);

      // Reveal subtle controls once portrait & "Happy Birthday Nikku ❤️" finish forming
      if (!this.controlsRevealed && t >= 12.2) {
        this.controlsRevealed = true;
        if (typeof this.onRevealUI === "function") {
          this.onRevealUI();
        }
      }

      for (let i = 0; i < n; i++) {
        const i3 = i * 3;
        const ph = phases[i];

        // Rotate base sphere position
        const sx0 = spherePos[i3] * spherePulse;
        const sy0 = spherePos[i3 + 1] * spherePulse;
        const sz0 = spherePos[i3 + 2] * spherePulse;

        // Rotate around X then Y
        const sy1 = sy0 * cosX - sz0 * sinX;
        const sz1 = sy0 * sinX + sz0 * cosX;
        const rx = sx0 * cosY + sz1 * sinY;
        const ry = sy1;
        const rz = -sx0 * sinY + sz1 * cosY;

        let px = rx;
        let py = ry;
        let pz = rz;
        let cr = sphereCol[i3];
        let cg = sphereCol[i3 + 1];
        let cb = sphereCol[i3 + 2];
        let pSize = 1.08 + 0.22 * Math.sin(ph);
        let pGlow = 1.0 + spinCharge * 0.35;

        if (isText[i] === 0) {
          // ---- PORTRAIT PARTICLE CHOREOGRAPHY ----
          const tRelease = 4.45 + releaseOrder[i] * 2.45;
          const flightDuration = 3.25;

          if (t > tRelease) {
            if (this.released[i] === 0) {
              this.released[i] = 1;
              this.releaseStartPos[i3] = rx;
              this.releaseStartPos[i3 + 1] = ry;
              this.releaseStartPos[i3 + 2] = rz;

              const tx = targetPos[i3];
              const ty = targetPos[i3 + 1];
              const tz = targetPos[i3 + 2];

              const midX = (rx + tx) * 0.5 + rz * 0.55 + arcSeeds[i3] * 0.75;
              const midY = (ry + ty) * 0.5 + arcSeeds[i3 + 1] * 0.65 + 0.35;
              const midZ = (rz + tz) * 0.5 - rx * 0.45 + arcSeeds[i3 + 2] * 0.85;

              this.releaseControlPos[i3] = midX;
              this.releaseControlPos[i3 + 1] = midY;
              this.releaseControlPos[i3 + 2] = midZ;
            }

            const rawU = clamp((t - tRelease) / flightDuration, 0, 1);
            const u = easeInOutQuint(rawU);
            const invU = 1.0 - u;

            const sx = this.releaseStartPos[i3];
            const sy = this.releaseStartPos[i3 + 1];
            const sz = this.releaseStartPos[i3 + 2];
            const cx = this.releaseControlPos[i3];
            const cy = this.releaseControlPos[i3 + 1];
            const cz = this.releaseControlPos[i3 + 2];
            const tx = targetPos[i3];
            const ty = targetPos[i3 + 1];
            const tz = targetPos[i3 + 2];

            px = invU * invU * sx + 2 * invU * u * cx + u * u * tx;
            py = invU * invU * sy + 2 * invU * u * cy + u * u * ty;
            pz = invU * invU * sz + 2 * invU * u * cz + u * u * tz;

            if (rawU >= 0.999) {
              const floatAmp = 0.011;
              px += Math.sin(t * 1.15 + ph) * floatAmp;
              py += Math.cos(t * 0.95 + ph * 1.3) * floatAmp;
              pz += Math.sin(t * 0.85 + ph * 0.7) * (floatAmp * 1.4);
            }

            const colorU = smoothstep(0.15, 0.92, rawU);
            const flightBoost = Math.sin(rawU * Math.PI) * 0.24;
            cr = sphereCol[i3] * (1 - colorU) + targetCol[i3] * colorU + flightBoost * 0.25;
            cg = sphereCol[i3 + 1] * (1 - colorU) + targetCol[i3 + 1] * colorU + flightBoost * 0.18;
            cb = sphereCol[i3 + 2] * (1 - colorU) + targetCol[i3 + 2] * colorU + flightBoost * 0.28;

            pSize = pSize * (1 - colorU) + targetSizes[i] * colorU;
            pGlow = 1.0 + flightBoost * 0.9 + (rawU >= 1 ? 0.06 * Math.sin(t * 2.4 + ph) : 0);
          }
        } else {
          // ---- "Happy Birthday Nikku ❤️" PARTICLE TEXT CHOREOGRAPHY ----
          const tDriftStart = 5.6 + releaseOrder[i] * 1.5;
          const tTextStart = 9.55 + releaseOrder[i] * 1.15;
          const textFlightDur = 2.15;

          if (t > tDriftStart && t <= tTextStart) {
            if (this.released[i] === 0) {
              this.released[i] = 1;
              this.releaseStartPos[i3] = rx;
              this.releaseStartPos[i3 + 1] = ry;
              this.releaseStartPos[i3 + 2] = rz;
            }

            const driftU = easeOutCubic(clamp((t - tDriftStart) / 2.6, 0, 1));
            const ribbonX =
              targetPos[i3] * 1.15 + Math.sin(t * 1.4 + ph) * 0.45;
            const ribbonY =
              targetPos[i3 + 1] - 0.35 + Math.cos(t * 1.2 + ph) * 0.22;
            const ribbonZ =
              0.45 + Math.sin(t * 1.6 + ph * 1.5) * 0.45;

            px = this.releaseStartPos[i3] * (1 - driftU) + ribbonX * driftU;
            py = this.releaseStartPos[i3 + 1] * (1 - driftU) + ribbonY * driftU;
            pz = this.releaseStartPos[i3 + 2] * (1 - driftU) + ribbonZ * driftU;

            pGlow = 1.15 + 0.2 * Math.sin(t * 3.0 + ph);
          } else if (t > tTextStart) {
            if (this.textStage[i] === 0) {
              this.textStage[i] = 1;
              const driftU = easeOutCubic(clamp((tTextStart - tDriftStart) / 2.6, 0, 1));
              const ribbonX =
                targetPos[i3] * 1.15 + Math.sin(tTextStart * 1.4 + ph) * 0.45;
              const ribbonY =
                targetPos[i3 + 1] - 0.35 + Math.cos(tTextStart * 1.2 + ph) * 0.22;
              const ribbonZ =
                0.45 + Math.sin(tTextStart * 1.6 + ph * 1.5) * 0.45;

              const sx =
                this.released[i] === 1
                  ? this.releaseStartPos[i3] * (1 - driftU) + ribbonX * driftU
                  : rx;
              const sy =
                this.released[i] === 1
                  ? this.releaseStartPos[i3 + 1] * (1 - driftU) + ribbonY * driftU
                  : ry;
              const sz =
                this.released[i] === 1
                  ? this.releaseStartPos[i3 + 2] * (1 - driftU) + ribbonZ * driftU
                  : rz;

              this.textConvergeStartPos[i3] = sx;
              this.textConvergeStartPos[i3 + 1] = sy;
              this.textConvergeStartPos[i3 + 2] = sz;
            }

            const rawU = clamp((t - tTextStart) / textFlightDur, 0, 1);
            const u = easeInOutQuint(rawU);

            const sx = this.textConvergeStartPos[i3];
            const sy = this.textConvergeStartPos[i3 + 1];
            const sz = this.textConvergeStartPos[i3 + 2];
            const tx = targetPos[i3];
            const ty = targetPos[i3 + 1];
            const tz = targetPos[i3 + 2];

            const arc = Math.sin(u * Math.PI) * 0.35;
            px = sx + (tx - sx) * u + arcSeeds[i3] * arc * 0.4;
            py = sy + (ty - sy) * u + arc * 0.25;
            pz = sz + (tz - sz) * u + arc * 0.45;

            if (rawU >= 0.999) {
              px += Math.sin(t * 1.35 + ph) * 0.008;
              py += Math.cos(t * 1.15 + ph * 1.2) * 0.008;
              pz += Math.sin(t * 1.0 + ph) * 0.012;
            }

            const colorU = smoothstep(0.1, 0.9, rawU);
            const sparkle = Math.sin(rawU * Math.PI) * 0.22;
            cr = sphereCol[i3] * (1 - colorU) + targetCol[i3] * colorU + sparkle * 0.2;
            cg = sphereCol[i3 + 1] * (1 - colorU) + targetCol[i3 + 1] * colorU + sparkle * 0.14;
            cb = sphereCol[i3 + 2] * (1 - colorU) + targetCol[i3 + 2] * colorU + sparkle * 0.22;

            pSize = pSize * (1 - colorU) + targetSizes[i] * colorU;
            pGlow = 1.42 + sparkle + 0.14 * Math.sin(t * 2.6 + ph);
          }
        }

        // Apply interactive pointer repulsion / scatter offsets
        positions[i3] = px + offsetPos[i3];
        positions[i3 + 1] = py + offsetPos[i3 + 1];
        positions[i3 + 2] = pz + offsetPos[i3 + 2];

        colors[i3] = clamp(cr, 0, 1.25);
        colors[i3 + 1] = clamp(cg, 0, 1.25);
        colors[i3 + 2] = clamp(cb, 0, 1.25);

        sizes[i] = pSize;
        glows[i] = pGlow;
      }

      sys.attributes.posAttr.needsUpdate = true;
      sys.attributes.colAttr.needsUpdate = true;
      sys.attributes.sizeAttr.needsUpdate = true;
      sys.attributes.glowAttr.needsUpdate = true;
    }
  }

  global.AnimationDirector = AnimationDirector;
})(window);
