import * as THREE from "three";

// Named presets in character rootLocal space (camera at -Z faces avatar, so -X = screen right, +X = screen left)
const TABLET_PRESETS = {
  right:       { pos: [-0.66, 1.34, -0.35], scale: 1.0 },
  left:        { pos: [ 0.66, 1.34, -0.35], scale: 1.0 },
  topRight:    { pos: [-0.68, 1.58, -0.30], scale: 0.94 },
  topLeft:     { pos: [ 0.68, 1.58, -0.30], scale: 0.94 },
  near:        { pos: [-0.46, 1.34, -0.78], scale: 1.12 },
  nearLeft:    { pos: [ 0.46, 1.34, -0.78], scale: 1.12 },
  center:      { pos: [ 0.00, 1.46, -0.68], scale: 1.04 },
  lowRight:    { pos: [-0.62, 0.98, -0.42], scale: 0.94 },
  lowLeft:     { pos: [ 0.62, 0.98, -0.42], scale: 0.94 }
};

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export class CharacterTablet {
  constructor(element) {
    this.el = element;
    this.screenEl = element?.querySelector("#tabletScreen") || null;
    this.titleEl = element?.querySelector("#tabletTitle") || null;
    this.posTagEl = element?.querySelector("#tabletPosTag") || null;

    this.visible = false;
    this.currentPreset = "right";
    this.targetLocal = new THREE.Vector3(0.62, 1.32, -0.35);
    this.currentLocal = new THREE.Vector3(0.62, 1.32, -0.35);
    this.targetScale = 1.0;
    this.currentScale = 0.85;
    this.targetTiltY = -10;
    this.currentTiltY = -10;

    this.worldPosition = new THREE.Vector3(0.62, 1.32, -0.35);
    this.content = null; // { type: 'youtube'|'image'|'web', title, items, summary, activeIndex }
    this._projScratch = new THREE.Vector3();
    this._relScratch = new THREE.Vector3();
  }

  resolvePosition(spec) {
    if (Array.isArray(spec) && spec.length >= 3) {
      const x = THREE.MathUtils.clamp(Number(spec[0]) || 0, -1.4, 1.4);
      const y = THREE.MathUtils.clamp(Number(spec[1]) || 1.3, 0.55, 2.05);
      const z = THREE.MathUtils.clamp(Number(spec[2]) || -0.4, -1.2, 0.4);
      const tiltY = THREE.MathUtils.clamp(-x * 16, -18, 18);
      return { pos: [x, y, z], scale: z < -0.65 ? 1.12 : 1.0, tiltY, preset: "custom" };
    }
    const key = String(spec || "").trim();
    if (TABLET_PRESETS[key]) {
      return { ...TABLET_PRESETS[key], preset: key };
    }
    return { ...TABLET_PRESETS.right, preset: "right" };
  }

  applyCommand(cmd = {}) {
    if (!cmd || typeof cmd !== "object") return;
    const action = String(cmd.action || "").toLowerCase();

    if (action === "hide" || action === "close" || cmd.visible === false) {
      this.hide();
      return;
    }

    if (cmd.position || cmd.preset) {
      const resolved = this.resolvePosition(cmd.position || cmd.preset);
      this.targetLocal.set(...resolved.pos);
      this.targetScale = Number.isFinite(Number(cmd.scale))
        ? THREE.MathUtils.clamp(Number(cmd.scale), 0.7, 1.35)
        : resolved.scale;
      this.targetTiltY = resolved.tiltY;
      this.currentPreset = resolved.preset;
    } else if (Number.isFinite(Number(cmd.scale))) {
      this.targetScale = THREE.MathUtils.clamp(Number(cmd.scale), 0.7, 1.35);
    }

    if (cmd.media) {
      this.setContent(cmd.media);
    }

    if (action === "show" || action === "move" || cmd.visible === true || cmd.media) {
      if (!this.visible) {
        // Start slightly nearer the character so it floats out organically
        this.currentLocal.copy(this.targetLocal).multiplyScalar(0.65);
        this.currentLocal.y = this.targetLocal.y - 0.12;
        this.currentScale = 0.72;
      }
      this.visible = true;
      this.el?.classList.add("visible");
      this._updatePosLabel();
    }
  }

  showMedia(mediaPayload, positionSpec = null) {
    if (!mediaPayload) return;
    const items = Array.isArray(mediaPayload.items) ? mediaPayload.items : [];
    if (!items.length && !mediaPayload.summary) return;

    this.setContent(mediaPayload);
    if (positionSpec) {
      this.applyCommand({ action: "show", position: positionSpec });
    } else {
      // If not already visible, default to character's right side
      this.applyCommand({ action: "show", position: this.visible ? undefined : "right" });
    }
  }

  showGameCanvas(canvasEl, title = "🎮 GAME LIVE") {
    if (!this.screenEl || !canvasEl) return;
    this.content = { type: "game", query: title };
    if (this.titleEl) this.titleEl.textContent = title;
    this.screenEl.innerHTML = "";
    this.screenEl.appendChild(canvasEl);
    this.applyCommand({ action: "show", position: this.visible ? undefined : "right" });
  }

  hide() {
    this.visible = false;
    this.el?.classList.remove("visible");
    // Stop YouTube iframe audio when character puts tablet away
    if (this.screenEl && this.content?.type === "youtube") {
      const iframe = this.screenEl.querySelector("iframe");
      if (iframe) iframe.src = "about:blank";
    }
  }

  setContent(mediaPayload) {
    const items = Array.isArray(mediaPayload.items) ? mediaPayload.items : [];
    const ytItems = items.filter(i => i.type === "youtube");
    const imgItems = items.filter(i => i.type === "image");
    const webItems = items.filter(i => i.type === "web");

    let type = "web";
    if (ytItems.length) type = "youtube";
    else if (imgItems.length) type = "image";

    this.content = {
      type,
      query: mediaPayload.query || "",
      summary: mediaPayload.summary || "",
      ytItems,
      imgItems,
      webItems,
      activeYtIdx: 0,
      activeImgIdx: 0
    };
    this._renderScreen();
  }

  _updatePosLabel() {
    if (!this.posTagEl) return;
    const p = this.targetLocal;
    this.posTagEl.textContent = `[${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}]`;
  }

  _renderScreen() {
    if (!this.screenEl || !this.content) return;
    const c = this.content;

    if (c.type === "youtube" && c.ytItems.length) {
      const vid = c.ytItems[c.activeYtIdx] || c.ytItems[0];
      if (this.titleEl) this.titleEl.textContent = `▶ ${vid.title || "YouTube"}`;
      this.screenEl.innerHTML = `
        <div class="tablet-yt-frame">
          <iframe src="${escapeHtml(vid.embedUrl)}" title="${escapeHtml(vid.title)}" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe>
        </div>
        <div class="tablet-caption-bar">
          <div class="tablet-caption-title">${escapeHtml(vid.title)}</div>
          <div class="tablet-caption-sub">${escapeHtml([vid.channel, vid.duration, vid.views].filter(Boolean).join(" · "))}</div>
        </div>
      `;
      return;
    }

    if (c.type === "image" && c.imgItems.length) {
      const primary = c.imgItems[c.activeImgIdx] || c.imgItems[0];
      const others = c.imgItems.slice(0, 4);
      if (this.titleEl) this.titleEl.textContent = `🖼 ${c.query || primary.title || "画像"}`;
      this.screenEl.innerHTML = `
        <div class="tablet-photo-main">
          <img src="${escapeHtml(primary.thumbUrl || primary.url)}" alt="${escapeHtml(primary.title)}">
          <div class="tablet-photo-label">${escapeHtml(primary.title)}</div>
        </div>
        ${others.length > 1 ? `
          <div class="tablet-photo-strip">
            ${others.map((im, idx) => `
              <img src="${escapeHtml(im.thumbUrl || im.url)}" alt="${escapeHtml(im.title)}" class="${idx === c.activeImgIdx ? "active" : ""}" data-img-idx="${idx}">
            `).join("")}
          </div>
        ` : ""}
      `;
      this.screenEl.querySelectorAll("[data-img-idx]").forEach(el => {
        el.addEventListener("click", () => {
          c.activeImgIdx = Number(el.getAttribute("data-img-idx")) || 0;
          this._renderScreen();
        });
      });
      return;
    }

    // Web search result card
    if (this.titleEl) this.titleEl.textContent = `🌐 ${c.query || "Web検索"}`;
    const topLinks = c.webItems.slice(0, 3);
    this.screenEl.innerHTML = `
      <div class="tablet-web-view">
        ${c.summary ? `<div class="tablet-web-summary">${escapeHtml(c.summary)}</div>` : ""}
        ${topLinks.map(w => `
          <a class="tablet-web-item" href="${escapeHtml(w.url)}" target="_blank" rel="noopener noreferrer">
            <div class="tablet-web-title">${escapeHtml(w.title)}</div>
            ${w.domain ? `<div class="tablet-web-domain">${escapeHtml(w.domain)}</div>` : ""}
            ${w.snippet ? `<div class="tablet-web-snippet">${escapeHtml(w.snippet)}</div>` : ""}
          </a>
        `).join("")}
      </div>
    `;
  }

  getStateSummary() {
    return {
      visible: this.visible,
      preset: this.currentPreset,
      positionRootLocal: [
        Number(this.currentLocal.x.toFixed(2)),
        Number(this.currentLocal.y.toFixed(2)),
        Number(this.currentLocal.z.toFixed(2))
      ],
      positionWorld: [
        Number(this.worldPosition.x.toFixed(2)),
        Number(this.worldPosition.y.toFixed(2)),
        Number(this.worldPosition.z.toFixed(2))
      ],
      contentType: this.content?.type || null,
      title: this.content?.query || null
    };
  }

  update(dt, avatar, camera, viewportEl, nowMs = performance.now()) {
    if (!this.el || !camera || !viewportEl) return;

    // Smooth critically-damped glide toward targetLocal
    const k = 1 - Math.exp(-7.5 * Math.max(0.001, dt));
    this.currentLocal.lerp(this.targetLocal, k);
    this.currentScale += (this.targetScale - this.currentScale) * k;
    this.currentTiltY += (this.targetTiltY - this.currentTiltY) * k;

    // Convert character rootLocal -> world position
    const rootPos = avatar?.scene?.position || new THREE.Vector3();
    const rootYaw = avatar?.scene?.rotation?.y || 0;
    const cos = Math.cos(rootYaw);
    const sin = Math.sin(rootYaw);
    const bobY = Math.sin(nowMs * 0.0022) * 0.012; // subtle levitation float
    const wx = rootPos.x + (this.currentLocal.x * cos + this.currentLocal.z * sin);
    const wy = rootPos.y + this.currentLocal.y + bobY;
    const wz = rootPos.z + (-this.currentLocal.x * sin + this.currentLocal.z * cos);
    this.worldPosition.set(wx, wy, wz);

    if (!this.visible) return;

    // Project 3D world position to 2D screen coordinates
    this._projScratch.copy(this.worldPosition).project(camera);
    const w = viewportEl.clientWidth || window.innerWidth;
    const h = viewportEl.clientHeight || window.innerHeight;
    let sx = (this._projScratch.x * 0.5 + 0.5) * w;
    let sy = (-this._projScratch.y * 0.5 + 0.5) * h;

    // Perspective distance scale factor — apply to real CSS width (not transform scale/rotateY)
    // so cross-origin YouTube iframes stay pixel-aligned inside the tablet bezel in Chromium
    const camDist = camera.position.distanceTo(this.worldPosition);
    const distScale = THREE.MathUtils.clamp(2.25 / Math.max(0.9, camDist), 0.78, 1.18);
    const finalScale = this.currentScale * distScale;
    const tabletW = Math.round(300 * finalScale);
    const tabletH = Math.round(235 * finalScale);

    // Clamp cleanly inside viewport so it never clips off top bar or bottom chat dock
    sx = THREE.MathUtils.clamp(sx, tabletW * 0.5 + 14, w - tabletW * 0.5 - 14);
    sy = THREE.MathUtils.clamp(sy, tabletH * 0.5 + 60, h - tabletH * 0.5 - 150);

    this.el.style.width = `${tabletW}px`;
    this.el.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -50%)`;
  }
}
