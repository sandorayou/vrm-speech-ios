import * as THREE from "three";

const BONE_TOUCH_MAP = [
  { bone: "head", part: "head", labelJa: "頭・顔" },
  { bone: "neck", part: "neck", labelJa: "首元" },
  { bone: "upperChest", part: "chest", labelJa: "胸元" },
  { bone: "chest", part: "chest", labelJa: "胸元" },
  { bone: "spine", part: "belly", labelJa: "お腹" },
  { bone: "hips", part: "hips", labelJa: "腰" },
  { bone: "rightShoulder", part: "rightShoulder", labelJa: "右肩" },
  { bone: "leftShoulder", part: "leftShoulder", labelJa: "左肩" },
  { bone: "rightUpperArm", part: "rightArm", labelJa: "右腕" },
  { bone: "leftUpperArm", part: "leftArm", labelJa: "左腕" },
  { bone: "rightLowerArm", part: "rightArm", labelJa: "右前腕" },
  { bone: "leftLowerArm", part: "leftArm", labelJa: "左前腕" },
  { bone: "rightHand", part: "rightHand", labelJa: "右手" },
  { bone: "leftHand", part: "leftHand", labelJa: "左手" },
  { bone: "rightUpperLeg", part: "rightLeg", labelJa: "右太もも" },
  { bone: "leftUpperLeg", part: "leftLeg", labelJa: "左太もも" },
  { bone: "rightLowerLeg", part: "rightLeg", labelJa: "右脚" },
  { bone: "leftLowerLeg", part: "leftLeg", labelJa: "左脚" },
  { bone: "rightFoot", part: "rightFoot", labelJa: "右足" },
  { bone: "leftFoot", part: "leftFoot", labelJa: "左足" }
];

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function spawnTouchRipple(clientX, clientY, labelText) {
  const layer = document.getElementById("touchRippleLayer");
  if (!layer) return;

  const ripple = document.createElement("div");
  ripple.className = "touch-ripple";
  ripple.style.left = `${clientX}px`;
  ripple.style.top = `${clientY}px`;
  layer.appendChild(ripple);

  if (labelText) {
    const badge = document.createElement("div");
    badge.className = "touch-badge";
    badge.style.left = `${clientX}px`;
    badge.style.top = `${clientY}px`;
    badge.textContent = `✨ ${labelText}`;
    layer.appendChild(badge);
    setTimeout(() => badge.remove(), 1450);
  }
  setTimeout(() => ripple.remove(), 800);
}

export function detectTouchedBodyPart(hitPointWorld, avatar, avatarRig) {
  const bonePos = new THREE.Vector3();
  let best = { part: "body", partJa: "体", dist: Infinity };

  for (const entry of BONE_TOUCH_MAP) {
    const node = avatar?.humanoid?.getNormalizedBoneNode(entry.bone)
      || avatar?.humanoid?.getRawBoneNode?.(entry.bone);
    if (!node) continue;
    node.getWorldPosition(bonePos);
    const dist = bonePos.distanceTo(hitPointWorld);
    if (dist < best.dist) {
      best = { part: entry.part, partJa: entry.labelJa, dist, bonePos: bonePos.clone() };
    }
  }

  // Refine head into top-of-head vs cheek/face based on vertical offset
  if (best.part === "head" && best.bonePos) {
    const dy = hitPointWorld.y - best.bonePos.y;
    if (dy > 0.08) {
      best.part = "headTop";
      best.partJa = "頭（なでなで）";
    } else {
      best.part = "face";
      best.partJa = "頬・顔";
    }
  }

  // Compute rootLocal coordinates
  const rootPos = avatar?.scene?.position || new THREE.Vector3();
  const rootYaw = avatar?.scene?.rotation?.y || 0;
  const rel = hitPointWorld.clone().sub(rootPos);
  const cos = Math.cos(-rootYaw);
  const sin = Math.sin(-rootYaw);
  const localX = rel.x * cos - rel.z * sin;
  const localZ = rel.x * sin + rel.z * cos;
  const rootLocalPoint = [
    Number(localX.toFixed(3)),
    Number(rel.y.toFixed(3)),
    Number(localZ.toFixed(3))
  ];
  const worldPoint = [
    Number(hitPointWorld.x.toFixed(3)),
    Number(hitPointWorld.y.toFixed(3)),
    Number(hitPointWorld.z.toFixed(3))
  ];
  // In this VRM convention, -Z in rootLocal is front (facing camera)
  const isFront = localZ <= 0.04;

  return {
    part: best.part,
    partJa: best.partJa,
    worldPoint,
    rootLocalPoint,
    isFront,
    side: localX > 0.04 ? "right" : localX < -0.04 ? "left" : "center"
  };
}

export function createMediaPanelController() {
  const panel = document.getElementById("mediaPanel");
  const bodyEl = document.getElementById("mediaPanelBody");
  const toggleBtn = document.getElementById("mediaPanelToggleBtn");
  const closeBtn = document.getElementById("mediaPanelCloseBtn");
  const badgeEl = document.getElementById("mediaBadge");
  const tabsEl = document.getElementById("mediaTabs");
  const searchInput = document.getElementById("mediaSearchInput");
  const searchBtn = document.getElementById("mediaSearchBtn");
  const lightbox = document.getElementById("imageLightbox");
  const lightboxImg = document.getElementById("imageLightboxImg");
  const lightboxCap = document.getElementById("imageLightboxCap");
  const lightboxClose = document.getElementById("imageLightboxClose");

  let currentData = { query: "", summary: "", items: [] };
  let activeTab = "all";
  let activeYoutubeId = null;

  const setOpen = (open) => {
    if (!panel) return;
    panel.classList.toggle("open", open);
    toggleBtn?.classList.toggle("active", open);
  };

  const openLightbox = (url, caption) => {
    if (!lightbox || !lightboxImg) return;
    lightboxImg.src = url;
    if (lightboxCap) lightboxCap.textContent = caption || "";
    lightbox.classList.add("open");
  };
  const closeLightbox = () => lightbox?.classList.remove("open");
  lightboxClose?.addEventListener("click", closeLightbox);
  lightbox?.addEventListener("click", (e) => {
    if (e.target === lightbox) closeLightbox();
  });

  const render = () => {
    if (!bodyEl) return;
    const items = Array.isArray(currentData.items) ? currentData.items : [];
    const ytItems = items.filter(i => i.type === "youtube");
    const imgItems = items.filter(i => i.type === "image");
    const webItems = items.filter(i => i.type === "web");

    if (badgeEl) {
      badgeEl.textContent = String(items.length);
      badgeEl.style.display = items.length > 0 ? "inline-flex" : "none";
    }

    if (!items.length && !currentData.summary) {
      bodyEl.innerHTML = `<p class="hint" style="text-align:center; padding:24px 8px;">「YouTubeで猫の動画見せて」「富士山の画像見せて」「今日のニュース調べて」と話しかけるか、上の検索バーから検索できます。</p>`;
      return;
    }

    const parts = [];
    if (currentData.summary && (activeTab === "all" || activeTab === "web")) {
      parts.push(`<div class="media-summary">${escapeHtml(currentData.summary)}</div>`);
    }

    if (ytItems.length && (activeTab === "all" || activeTab === "youtube")) {
      const selectedYt = ytItems.find(v => v.videoId === activeYoutubeId) || ytItems[0];
      activeYoutubeId = selectedYt.videoId;
      parts.push(`
        <div class="yt-player-wrap">
          <iframe src="${escapeHtml(selectedYt.embedUrl)}" title="${escapeHtml(selectedYt.title)}" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe>
        </div>
        <div class="yt-list">
          ${ytItems.map(v => `
            <button type="button" class="yt-card ${v.videoId === selectedYt.videoId ? "active" : ""}" data-yt-id="${escapeHtml(v.videoId)}">
              <img src="${escapeHtml(v.thumbnail)}" alt="" loading="lazy">
              <div class="yt-card-info">
                <div class="yt-card-title">${escapeHtml(v.title)}</div>
                <div class="yt-card-meta">${escapeHtml([v.channel, v.duration, v.views].filter(Boolean).join(" · "))}</div>
              </div>
            </button>
          `).join("")}
        </div>
      `);
    }

    if (imgItems.length && (activeTab === "all" || activeTab === "image")) {
      parts.push(`
        <div class="img-grid">
          ${imgItems.map(img => `
            <div class="img-card" data-img-url="${escapeHtml(img.url)}" data-img-cap="${escapeHtml(img.title)}">
              <img src="${escapeHtml(img.thumbUrl || img.url)}" alt="${escapeHtml(img.title)}" loading="lazy">
              <div class="img-card-cap">${escapeHtml(img.title)}</div>
            </div>
          `).join("")}
        </div>
      `);
    }

    if (webItems.length && (activeTab === "all" || activeTab === "web")) {
      parts.push(webItems.map(w => `
        <a class="web-card" href="${escapeHtml(w.url)}" target="_blank" rel="noopener noreferrer">
          <div class="web-card-title">${escapeHtml(w.title)}</div>
          ${w.domain ? `<div class="web-card-domain">${escapeHtml(w.domain)}</div>` : ""}
          ${w.snippet ? `<div class="web-card-snippet">${escapeHtml(w.snippet)}</div>` : ""}
        </a>
      `).join(""));
    }

    if (!parts.length) {
      parts.push(`<p class="hint" style="text-align:center; padding:18px 8px;">このタブに該当する結果はありません。</p>`);
    }

    bodyEl.innerHTML = parts.join("");

    bodyEl.querySelectorAll("[data-yt-id]").forEach(btn => {
      btn.addEventListener("click", () => {
        activeYoutubeId = btn.getAttribute("data-yt-id");
        render();
      });
    });
    bodyEl.querySelectorAll("[data-img-url]").forEach(card => {
      card.addEventListener("click", () => {
        openLightbox(card.getAttribute("data-img-url"), card.getAttribute("data-img-cap"));
      });
    });
  };

  const showMedia = (mediaPayload, { autoOpen = true } = {}) => {
    if (!mediaPayload) return;
    currentData = {
      query: mediaPayload.query || "",
      summary: mediaPayload.summary || "",
      items: Array.isArray(mediaPayload.items) ? mediaPayload.items : []
    };
    if (searchInput && currentData.query) searchInput.value = currentData.query;
    activeYoutubeId = null;
    activeTab = "all";
    tabsEl?.querySelectorAll("button").forEach(b => b.classList.toggle("active", b.dataset.tab === "all"));
    render();
    if (autoOpen && (currentData.items.length > 0 || currentData.summary)) {
      setOpen(true);
    }
  };

  const runDirectSearch = async () => {
    const q = (searchInput?.value || "").trim();
    if (!q) return;
    if (bodyEl) bodyEl.innerHTML = `<p class="hint" style="text-align:center; padding:24px;">🔍 「${escapeHtml(q)}」を検索中…</p>`;
    setOpen(true);
    try {
      const resp = await fetch("/api/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: q, types: ["youtube", "image", "web"] })
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
      showMedia(data, { autoOpen: true });
    } catch (err) {
      if (bodyEl) bodyEl.innerHTML = `<p class="hint" style="color:#ff9aa5; padding:16px;">検索に失敗しました: ${escapeHtml(err.message)}</p>`;
    }
  };

  toggleBtn?.addEventListener("click", () => setOpen(!panel?.classList.contains("open")));
  closeBtn?.addEventListener("click", () => setOpen(false));
  searchBtn?.addEventListener("click", () => void runDirectSearch());
  searchInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void runDirectSearch();
    }
  });
  tabsEl?.querySelectorAll("button").forEach(btn => {
    btn.addEventListener("click", () => {
      activeTab = btn.dataset.tab || "all";
      tabsEl.querySelectorAll("button").forEach(b => b.classList.toggle("active", b === btn));
      render();
    });
  });

  return { showMedia, setOpen, render };
}

export function initStudioChrome({ onCameraPreset, onClearChat, onQuickVoiceTest, onVolumeChange, onDropFiles }) {
  // 1. Settings Drawer
  const drawer = document.getElementById("settingsDrawer");
  const backdrop = document.getElementById("settingsBackdrop");
  const openBtn = document.getElementById("settingsOpenBtn");
  const closeBtn = document.getElementById("settingsCloseBtn");
  const setSettingsOpen = (open) => {
    drawer?.classList.toggle("open", open);
    backdrop?.classList.toggle("open", open);
  };
  openBtn?.addEventListener("click", () => setSettingsOpen(true));
  closeBtn?.addEventListener("click", () => setSettingsOpen(false));
  backdrop?.addEventListener("click", () => setSettingsOpen(false));
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      setSettingsOpen(false);
      document.getElementById("imageLightbox")?.classList.remove("open");
    }
  });

  // 2. Chat Log Drawer Toggle & Clear
  const chatCard = document.getElementById("chatLogCard");
  const chatToggle = document.getElementById("chatLogToggleBtn");
  const chatClose = document.getElementById("chatLogCloseBtn");
  const setChatOpen = (open) => {
    chatCard?.classList.toggle("collapsed", !open);
    chatToggle?.classList.toggle("active", open);
  };
  chatToggle?.addEventListener("click", () => setChatOpen(chatCard?.classList.contains("collapsed")));
  chatClose?.addEventListener("click", () => setChatOpen(false));
  document.getElementById("clearChatBtn")?.addEventListener("click", () => onClearChat?.());

  // 3. Camera Presets
  document.querySelectorAll(".cam-presets button").forEach(btn => {
    btn.addEventListener("click", () => {
      const preset = btn.getAttribute("data-cam");
      document.querySelectorAll(".cam-presets button").forEach(b => b.classList.toggle("active", b === btn));
      onCameraPreset?.(preset);
    });
  });

  // 4. Background Theme
  const bgSelect = document.getElementById("bgThemeSelect");
  const viewEl = document.getElementById("view");
  const applyBgTheme = () => {
    if (!viewEl || !bgSelect) return;
    viewEl.classList.remove("theme-midnight", "theme-daylight", "theme-greenscreen", "theme-stream-room");
    const isStreamRoom = bgSelect.value === "stream-room";
    document.body.classList.toggle("stream-theme-active", isStreamRoom);
    if (bgSelect.value !== "studio") {
      viewEl.classList.add(`theme-${bgSelect.value}`);
    }
  };
  bgSelect?.addEventListener("change", applyBgTheme);
  applyBgTheme();

  // 4.5 Broadcast / OBS Clean Mode (toggle via button, 'H' key, or ?obs=1 URL param)
  const broadcastBtn = document.getElementById("broadcastModeBtn");
  const broadcastExitBtn = document.getElementById("broadcastExitHint");
  const setBroadcastMode = (enabled) => {
    document.body.classList.toggle("broadcast-mode", enabled);
    broadcastBtn?.classList.toggle("active", enabled);
  };
  broadcastBtn?.addEventListener("click", () => setBroadcastMode(!document.body.classList.contains("broadcast-mode")));
  broadcastExitBtn?.addEventListener("click", () => setBroadcastMode(false));
  window.addEventListener("keydown", (e) => {
    const tag = (document.activeElement?.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select") return;
    if (e.key === "h" || e.key === "H") {
      setBroadcastMode(!document.body.classList.contains("broadcast-mode"));
    }
  });
  if (new URLSearchParams(window.location.search).get("obs") === "1") {
    setBroadcastMode(true);
  }

  // 5. Volume & Mute
  const volRange = document.getElementById("volumeRange");
  const muteBtn = document.getElementById("muteToggleBtn");
  let isMuted = false;
  const emitVolume = () => {
    const val = isMuted ? 0 : Number(volRange?.value ?? 1);
    onVolumeChange?.(val, isMuted);
  };
  volRange?.addEventListener("input", () => {
    if (isMuted && Number(volRange.value) > 0) {
      isMuted = false;
      if (muteBtn) muteBtn.textContent = "🔊 ミュート: OFF";
    }
    emitVolume();
  });
  muteBtn?.addEventListener("click", () => {
    isMuted = !isMuted;
    muteBtn.textContent = isMuted ? "🔇 ミュート: ON" : "🔊 ミュート: OFF";
    emitVolume();
  });

  // 6. Quick Gemini Voice Test
  document.getElementById("voiceQuickTestBtn")?.addEventListener("click", () => onQuickVoiceTest?.());

  // 7. Drag & Drop VRM/VRMA
  const dropOverlay = document.getElementById("dropOverlay");
  let dragDepth = 0;
  window.addEventListener("dragenter", (e) => {
    if (e.dataTransfer?.types?.includes("Files")) {
      dragDepth++;
      dropOverlay?.classList.add("active");
    }
  });
  window.addEventListener("dragleave", () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropOverlay?.classList.remove("active");
  });
  window.addEventListener("dragover", (e) => {
    if (e.dataTransfer?.types?.includes("Files")) e.preventDefault();
  });
  window.addEventListener("drop", (e) => {
    e.preventDefault();
    dragDepth = 0;
    dropOverlay?.classList.remove("active");
    const files = Array.from(e.dataTransfer?.files || []);
    if (files.length) onDropFiles?.(files);
  });

  return { setSettingsOpen, setChatOpen };
}
