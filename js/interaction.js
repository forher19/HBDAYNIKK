(function (global) {
  "use strict";

  class InteractionController {
    constructor(canvas, camera) {
      this.canvas = canvas;
      this.camera = camera;

      this.pointerNDC = new THREE.Vector2(999, 999);
      this.worldPointer = new THREE.Vector3(0, 0, 0);
      this.prevWorldPointer = new THREE.Vector3(0, 0, 0);
      this.pointerVel = new THREE.Vector3(0, 0, 0);

      this.isPointerInside = false;
      this.isPointerDown = false;
      this.hasMovedOnce = false;

      // Subtle camera parallax state
      this.parallaxTarget = { x: 0, y: 0 };
      this.parallaxCurrent = { x: 0, y: 0 };

      // Scatter / Reform toggle
      this.isScattered = false;
      this.onScatterStateChange = null;

      this._raycaster = new THREE.Raycaster();
      this._plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), -0.05);
      this._hit = new THREE.Vector3();

      this._bindEvents();
    }

    _updatePointerFromEvent(e) {
      const rect = this.canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      const ny = -((e.clientY - rect.top) / rect.height) * 2 + 1;

      this.pointerNDC.set(nx, ny);
      this.parallaxTarget.x = nx;
      this.parallaxTarget.y = ny;

      this._raycaster.setFromCamera(this.pointerNDC, this.camera);
      if (this._raycaster.ray.intersectPlane(this._plane, this._hit)) {
        if (!this.hasMovedOnce) {
          this.prevWorldPointer.copy(this._hit);
          this.hasMovedOnce = true;
        } else {
          this.prevWorldPointer.copy(this.worldPointer);
        }
        this.worldPointer.copy(this._hit);

        const vx = this.worldPointer.x - this.prevWorldPointer.x;
        const vy = this.worldPointer.y - this.prevWorldPointer.y;
        this.pointerVel.set(
          Math.max(-0.5, Math.min(0.5, vx)),
          Math.max(-0.5, Math.min(0.5, vy)),
          0
        );
      }
    }

    _bindEvents() {
      this._onPointerMove = (e) => {
        this.isPointerInside = true;
        this._updatePointerFromEvent(e);
      };

      this._onPointerDown = (e) => {
        this.isPointerInside = true;
        this.isPointerDown = true;
        this.hasMovedOnce = false;
        this._updatePointerFromEvent(e);
      };

      this._onPointerUp = () => {
        this.isPointerDown = false;
      };

      this._onPointerLeave = () => {
        this.isPointerInside = false;
        this.isPointerDown = false;
        this.parallaxTarget.x = 0;
        this.parallaxTarget.y = 0;
      };

      this.canvas.addEventListener("pointermove", this._onPointerMove, { passive: true });
      this.canvas.addEventListener("pointerdown", this._onPointerDown, { passive: true });
      window.addEventListener("pointerup", this._onPointerUp, { passive: true });
      window.addEventListener("pointercancel", this._onPointerUp, { passive: true });
      this.canvas.addEventListener("pointerleave", this._onPointerLeave, { passive: true });
    }

    /**
     * Trigger an explosive 3D scatter or reform back to Nikki's portrait.
     */
    toggleScatter(system) {
      if (!system) return false;
      this.isScattered = !this.isScattered;

      if (this.isScattered) {
        const { offsetPos, velocity, positions } = system.buffers;
        const n = system.totalCount;

        for (let i = 0; i < n; i++) {
          const i3 = i * 3;
          const px = positions[i3];
          const py = positions[i3 + 1] - 0.15;
          const pz = positions[i3 + 2];

          const len = Math.sqrt(px * px + py * py + pz * pz) || 0.001;
          const speed = 1.8 + Math.random() * 2.8;

          // Outward burst + romantic upward swirl
          velocity[i3] += (px / len) * speed + (-py / len) * 1.1 + (Math.random() - 0.5) * 1.2;
          velocity[i3 + 1] += (py / len) * speed + (px / len) * 0.9 + (Math.random() - 0.5) * 1.2;
          velocity[i3 + 2] += (pz / len) * speed * 0.8 + (Math.random() - 0.5) * 2.2;

          // Tiny initial kick so frame 0 responds immediately
          offsetPos[i3] += velocity[i3] * 0.012;
          offsetPos[i3 + 1] += velocity[i3 + 1] * 0.012;
          offsetPos[i3 + 2] += velocity[i3 + 2] * 0.012;
        }
      }

      if (typeof this.onScatterStateChange === "function") {
        this.onScatterStateChange(this.isScattered);
      }
      return this.isScattered;
    }

    setScattered(state, system) {
      if (this.isScattered !== state) {
        this.toggleScatter(system);
      }
    }

    resetOffsets(system) {
      if (!system) return;
      system.buffers.offsetPos.fill(0);
      system.buffers.velocity.fill(0);
      if (this.isScattered) {
        this.isScattered = false;
        if (typeof this.onScatterStateChange === "function") {
          this.onScatterStateChange(false);
        }
      }
    }

    /**
     * Update subtle camera depth & parallax each frame.
     */
    updateCamera(time, baseCamZ, dt) {
      const lerpFactor = 1 - Math.exp(-3.4 * dt);
      this.parallaxCurrent.x += (this.parallaxTarget.x - this.parallaxCurrent.x) * lerpFactor;
      this.parallaxCurrent.y += (this.parallaxTarget.y - this.parallaxCurrent.y) * lerpFactor;

      // Gentle autonomous breathing orbit + pointer parallax
      const autoX = Math.sin(time * 0.32) * 0.24;
      const autoY = Math.cos(time * 0.24) * 0.14;
      const autoZ = Math.sin(time * 0.21) * 0.22;

      this.camera.position.x = autoX + this.parallaxCurrent.x * 0.52;
      this.camera.position.y = autoY + this.parallaxCurrent.y * 0.36;
      this.camera.position.z = baseCamZ + autoZ;
      this.camera.lookAt(0, 0.04, 0);
    }

    /**
     * Apply pointer repulsion, scatter swirl, and damped spring return to `offsetPos`.
     */
    applyForces(system, dt, time, interactionEnabled) {
      const { offsetPos, velocity, positions, phases } = system.buffers;
      const n = system.totalCount;

      const clampedDt = Math.min(dt, 0.045);
      const pointerActive =
        interactionEnabled && (this.isPointerInside || this.isPointerDown);
      const repelRadius = this.isPointerDown ? 1.05 : 0.78;
      const repelRadiusSq = repelRadius * repelRadius;
      const repelStrength = this.isPointerDown ? 16.5 : 10.5;

      const wx = this.worldPointer.x;
      const wy = this.worldPointer.y;
      const pvx = this.pointerVel.x * 18.0;
      const pvy = this.pointerVel.y * 18.0;

      // Decay pointer velocity smoothly
      this.pointerVel.multiplyScalar(0.84);

      if (this.isScattered) {
        // Free-floating stardust swirl mode
        const swirlDamping = Math.exp(-1.45 * clampedDt);
        const softBound = 0.55 * clampedDt;

        for (let i = 0; i < n; i++) {
          const i3 = i * 3;
          let ox = offsetPos[i3];
          let oy = offsetPos[i3 + 1];
          let oz = offsetPos[i3 + 2];

          let vx = velocity[i3];
          let vy = velocity[i3 + 1];
          let vz = velocity[i3 + 2];

          // Gentle cosmic vortex curl while scattered
          const ph = phases[i];
          vx += (-oy * 0.24 + Math.sin(time * 0.9 + ph) * 0.45) * clampedDt;
          vy += (ox * 0.24 + Math.cos(time * 0.8 + ph) * 0.45) * clampedDt;
          vz += Math.sin(time * 0.7 + ph * 1.3) * 0.42 * clampedDt;

          // Keep scattered nebula softly within view
          vx -= ox * softBound;
          vy -= oy * softBound;
          vz -= oz * softBound;

          if (pointerActive) {
            const dx = positions[i3] - wx;
            const dy = positions[i3 + 1] - wy;
            const d2 = dx * dx + dy * dy;
            if (d2 < repelRadiusSq && d2 > 1e-5) {
              const d = Math.sqrt(d2);
              const f = (1 - d / repelRadius) * repelStrength * clampedDt;
              vx += (dx / d) * f + pvx * 0.04;
              vy += (dy / d) * f + pvy * 0.04;
              vz += f * 0.55;
            }
          }

          vx *= swirlDamping;
          vy *= swirlDamping;
          vz *= swirlDamping;

          ox += vx * clampedDt;
          oy += vy * clampedDt;
          oz += vz * clampedDt;

          offsetPos[i3] = ox;
          offsetPos[i3 + 1] = oy;
          offsetPos[i3 + 2] = oz;

          velocity[i3] = vx;
          velocity[i3 + 1] = vy;
          velocity[i3 + 2] = vz;
        }
        return;
      }

      // Normal / Portrait mode: spring-damper return + pointer repulsion
      const springK = 22.0;
      const damping = Math.exp(-6.2 * clampedDt);

      for (let i = 0; i < n; i++) {
        const i3 = i * 3;
        let ox = offsetPos[i3];
        let oy = offsetPos[i3 + 1];
        let oz = offsetPos[i3 + 2];

        let vx = velocity[i3];
        let vy = velocity[i3 + 1];
        let vz = velocity[i3 + 2];

        if (pointerActive) {
          const dx = positions[i3] - wx;
          const dy = positions[i3 + 1] - wy;
          const d2 = dx * dx + dy * dy;

          if (d2 < repelRadiusSq && d2 > 1e-6) {
            const d = Math.sqrt(d2);
            const falloff = 1.0 - d / repelRadius;
            const force = falloff * falloff * repelStrength * clampedDt;

            vx += (dx / d) * force + pvx * falloff * 0.22;
            vy += (dy / d) * force + pvy * falloff * 0.22;
            // Push forward/backward in Z for rich 3D tactile depth
            vz += (Math.sin(phases[i]) * 0.65 + 0.55) * force * 0.7;
          }
        }

        // Skip spring math if particle is already settled
        if (
          Math.abs(ox) > 1e-4 ||
          Math.abs(oy) > 1e-4 ||
          Math.abs(oz) > 1e-4 ||
          Math.abs(vx) > 1e-4 ||
          Math.abs(vy) > 1e-4 ||
          Math.abs(vz) > 1e-4
        ) {
          vx += -ox * springK * clampedDt;
          vy += -oy * springK * clampedDt;
          vz += -oz * springK * clampedDt;

          vx *= damping;
          vy *= damping;
          vz *= damping;

          ox += vx * clampedDt;
          oy += vy * clampedDt;
          oz += vz * clampedDt;

          if (
            Math.abs(ox) < 2e-4 &&
            Math.abs(oy) < 2e-4 &&
            Math.abs(oz) < 2e-4 &&
            Math.abs(vx) < 2e-4 &&
            Math.abs(vy) < 2e-4 &&
            Math.abs(vz) < 2e-4
          ) {
            ox = oy = oz = vx = vy = vz = 0;
          }

          offsetPos[i3] = ox;
          offsetPos[i3 + 1] = oy;
          offsetPos[i3 + 2] = oz;
          velocity[i3] = vx;
          velocity[i3 + 1] = vy;
          velocity[i3 + 2] = vz;
        }
      }
    }

    dispose() {
      this.canvas.removeEventListener("pointermove", this._onPointerMove);
      this.canvas.removeEventListener("pointerdown", this._onPointerDown);
      window.removeEventListener("pointerup", this._onPointerUp);
      window.removeEventListener("pointercancel", this._onPointerUp);
      this.canvas.removeEventListener("pointerleave", this._onPointerLeave);
    }
  }

  global.InteractionController = InteractionController;
})(window);
