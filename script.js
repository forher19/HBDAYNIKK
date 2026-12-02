(function () {
  "use strict";

  const NIKKI_PHOTO_PATH = "assets/nikku.jpg";
  const MUSIC_START_SECONDS = 206; // 3 min 26 sec

  const canvas = document.getElementById("scene-canvas");
  const loadingOverlay = document.getElementById("loading-overlay");
  const errorOverlay = document.getElementById("error-overlay");
  const errorMessage = document.getElementById("error-message");
  const birthdayHeader = document.getElementById("birthday-header");
  const controlsBar = document.getElementById("controls-bar");
  const btnReplay = document.getElementById("btn-replay");
  const btnScatter = document.getElementById("btn-scatter");
  const btnScatterLabel = document.getElementById("btn-scatter-label");
  const btnNote = document.getElementById("btn-note");
  const noteModal = document.getElementById("note-modal");
  const btnCloseNote = document.getElementById("btn-close-note");
  const interactionHint = document.getElementById("interaction-hint");
  const bgMusic = document.getElementById("bg-music");
  const musicPrompt = document.getElementById("music-prompt");

  // Three.js core setup
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x000000);

  const camera = new THREE.PerspectiveCamera(
    45,
    window.innerWidth / Math.max(1, window.innerHeight),
    0.1,
    100
  );

  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: false,
    alpha: false,
    depth: false,
    stencil: false,
    powerPreference: "high-performance",
  });
  renderer.setClearColor(0x000000, 1);

  const interaction = new InteractionController(canvas, camera);

  let particleSystem = null;
  let director = null;
  let baseCamZ = 8.4;
  let rafId = null;
  let lastTime = 0;
  let hintTimer = null;
  let musicFadeRaf = null;
  let unlockListenersAttached = false;

  function fadeMusicTo(targetVolume, durationMs) {
    if (!bgMusic) return;
    if (musicFadeRaf) {
      cancelAnimationFrame(musicFadeRaf);
    }
    const startVol = bgMusic.volume;
    const startTime = performance.now();

    function step(now) {
      const t = Math.min(1, (now - startTime) / Math.max(1, durationMs));
      bgMusic.volume = startVol + (targetVolume - startVol) * t;
      if (t < 1) {
        musicFadeRaf = requestAnimationFrame(step);
      } else {
        musicFadeRaf = null;
      }
    }
    musicFadeRaf = requestAnimationFrame(step);
  }

  function seekMusicToStart() {
    if (!bgMusic || bgMusic.readyState < 1) return;
    const target = Math.min(
      MUSIC_START_SECONDS,
      Math.max(0, (bgMusic.duration || MUSIC_START_SECONDS + 1) - 1)
    );
    if (Math.abs(bgMusic.currentTime - target) > 0.4) {
      bgMusic.currentTime = target;
    }
  }

  function detachUnlockListeners() {
    if (!unlockListenersAttached) return;
    unlockListenersAttached = false;
    window.removeEventListener("pointerdown", handleFirstInteraction, true);
    window.removeEventListener("touchstart", handleFirstInteraction, true);
    window.removeEventListener("keydown", handleFirstInteraction, true);
  }

  function handleFirstInteraction() {
    detachUnlockListeners();
    startMusic(true);
  }

  function attachUnlockListeners() {
    if (unlockListenersAttached) return;
    unlockListenersAttached = true;
    window.addEventListener("pointerdown", handleFirstInteraction, true);
    window.addEventListener("touchstart", handleFirstInteraction, true);
    window.addEventListener("keydown", handleFirstInteraction, true);
  }

  function startMusic(forceFromStart) {
    if (!bgMusic) return;
    if (forceFromStart || bgMusic.currentTime < MUSIC_START_SECONDS - 0.5) {
      seekMusicToStart();
    }
    bgMusic.volume = 0;
    const playPromise = bgMusic.play();
    if (playPromise && typeof playPromise.then === "function") {
      playPromise
        .then(() => {
          seekMusicToStart();
          musicPrompt.classList.add("hidden");
          detachUnlockListeners();
          fadeMusicTo(0.85, 1200);
        })
        .catch(() => {
          musicPrompt.classList.remove("hidden");
          attachUnlockListeners();
        });
    } else {
      musicPrompt.classList.add("hidden");
      fadeMusicTo(0.85, 1200);
    }
  }

  if (bgMusic) {
    bgMusic.addEventListener("loadedmetadata", () => {
      if (bgMusic.paused || bgMusic.currentTime < MUSIC_START_SECONDS - 0.5) {
        seekMusicToStart();
      }
    });

    bgMusic.addEventListener("ended", () => {
      bgMusic.currentTime = MUSIC_START_SECONDS;
      bgMusic.play().catch(() => {});
    });
  }

  function updateViewportLayout() {
    const width = window.innerWidth;
    const height = Math.max(1, window.innerHeight);
    const aspect = width / height;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    renderer.setPixelRatio(dpr);
    renderer.setSize(width, height, false);

    camera.aspect = aspect;
    camera.updateProjectionMatrix();

    const fovRad = THREE.MathUtils.degToRad(camera.fov);
    const tanHalfFov = Math.tan(fovRad * 0.5);

    const boxW = 4.85;
    const boxH = 6.50;

    const distForH = (boxH * 0.5) / tanHalfFov;
    const distForW = (boxW * 0.5) / (tanHalfFov * Math.max(0.35, aspect));
    baseCamZ = Math.max(distForH, distForW) * 1.15;

    if (particleSystem) {
      particleSystem.uniforms.uPixelRatio.value = dpr;
      particleSystem.uniforms.uViewportHeight.value = height;
      particleSystem.uniforms.uBaseCamZ.value = baseCamZ;
    }
  }

  function updateScatterButtonUI(isScattered) {
    if (isScattered) {
      btnScatter.classList.add("control-pill--active");
      btnScatterLabel.textContent = "Reform";
    } else {
      btnScatter.classList.remove("control-pill--active");
      btnScatterLabel.textContent = "Scatter";
    }
  }

  interaction.onScatterStateChange = updateScatterButtonUI;

  async function initializeWithImage(img) {
    await PortraitSampler.waitForFonts(250);

    const totalCount = ParticleSystem.getOptimalParticleCount();
    const textCount = Math.round(totalCount * 0.215);
    const portraitCount = totalCount - textCount;

    const portraitData = PortraitSampler.samplePortrait(img, portraitCount, {
      maxWidth: 3.75,
      maxHeight: 3.75,
      centerY: 0.46,
    });

    const textY =
      portraitData.centerY - portraitData.worldHeight * 0.5 - 0.65;
    const textWidth = Math.max(
      2.8,
      Math.min(3.75, portraitData.worldWidth * 1.04)
    );

    const textData = PortraitSampler.sampleText(textCount, {
      targetWidth: textWidth,
      centerY: textY,
    });

    particleSystem = ParticleSystem.create(
      portraitData,
      textData,
      totalCount,
      2.22
    );

    particleSystem.uniforms.uBasePointScale.value =
      9.6 * Math.sqrt(12000 / totalCount);

    scene.add(particleSystem.points);
    updateViewportLayout();

    director = new AnimationDirector(particleSystem, interaction);
    director.onRevealUI = () => {
      birthdayHeader.classList.remove("hidden");
      controlsBar.classList.remove("hidden");
      musicPrompt.classList.add("above-controls");
      interactionHint.classList.remove("hidden");
      clearTimeout(hintTimer);
      hintTimer = setTimeout(() => {
        interactionHint.classList.add("hidden");
      }, 6500);
    };

    loadingOverlay.classList.add("hidden");
    lastTime = performance.now();

    if (!rafId) {
      rafId = requestAnimationFrame(animate);
    }
  }

  function animate(now) {
    rafId = requestAnimationFrame(animate);
    const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) * 0.001));
    lastTime = now;

    if (director && particleSystem) {
      director.update(dt);
      interaction.updateCamera(director.elapsed, baseCamZ, dt);
    }

    renderer.render(scene, camera);
  }

  function showLoadError(reason, detail) {
    loadingOverlay.classList.add("hidden");
    if (reason === "security") {
      errorMessage.innerHTML =
        "Your browser blocked reading pixel data from <code>assets/nikku.jpg</code> over <code>file://</code>. Please open <code>http://localhost:3000</code> in your browser.";
    } else if (reason === "init") {
      errorMessage.textContent =
        "Could not initialize the 3D scene" + (detail ? ": " + detail : ".");
    } else {
      errorMessage.innerHTML =
        "Unable to load <code>assets/nikku.jpg</code>. Please make sure the local server is running at <code>http://localhost:3000</code> and reload.";
    }
    errorOverlay.classList.remove("hidden");
  }

  async function boot() {
    updateViewportLayout();
    startMusic(true);

    try {
      const img = await PortraitSampler.loadImage(NIKKI_PHOTO_PATH);
      try {
        await initializeWithImage(img);
      } catch (err) {
        if (err && err.name === "SecurityError") {
          showLoadError("security");
        } else {
          console.error(err);
          showLoadError("init", err && err.message ? err.message : String(err));
        }
      }
    } catch (loadErr) {
      console.error(loadErr);
      showLoadError("error", loadErr && loadErr.message ? loadErr.message : "");
    }
  }

  musicPrompt.addEventListener("click", () => {
    startMusic(true);
  });

  btnReplay.addEventListener("click", () => {
    if (!director) return;
    birthdayHeader.classList.add("hidden");
    controlsBar.classList.add("hidden");
    interactionHint.classList.add("hidden");
    noteModal.classList.add("hidden");
    director.replay();
    startMusic(true);
  });

  btnScatter.addEventListener("click", () => {
    if (!particleSystem) return;
    interaction.toggleScatter(particleSystem);
  });

  btnNote.addEventListener("click", () => {
    noteModal.classList.remove("hidden");
  });

  btnCloseNote.addEventListener("click", () => {
    noteModal.classList.add("hidden");
  });

  noteModal.addEventListener("click", (e) => {
    if (e.target === noteModal) {
      noteModal.classList.add("hidden");
    }
  });

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      noteModal.classList.add("hidden");
    }
  });

  window.addEventListener("resize", updateViewportLayout, { passive: true });
  window.addEventListener("orientationchange", () => {
    setTimeout(updateViewportLayout, 120);
  });

  canvas.addEventListener(
    "webglcontextlost",
    (e) => {
      e.preventDefault();
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    },
    false
  );

  canvas.addEventListener(
    "webglcontextrestored",
    () => {
      lastTime = performance.now();
      if (!rafId) {
        rafId = requestAnimationFrame(animate);
      }
    },
    false
  );

  boot();
})();
