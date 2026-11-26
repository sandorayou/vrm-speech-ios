/**
 * Neuro-sama-style Game Bridge:
 * Any external game / mod / Python OCR script / built-in mini-game pushes live
 * Game State JSON to POST /api/game/state, and polls GET /api/game/action to
 * receive actions decided by the AI VTuber.
 */
export class GameBridge {
  constructor() {
    this.active = false;
    this.gameName = "";
    this.state = null;
    this.availableActions = [];
    this.recentEvents = [];
    this.updatedAt = 0;
    this.actionQueue = [];
    this.actionSeq = 0;
  }

  updateState(payload = {}) {
    if (!payload || typeof payload !== "object") return this.getSnapshot();
    this.active = payload.active !== false;
    this.gameName = String(payload.game || payload.gameName || this.gameName || "Unknown Game").slice(0, 60);
    this.state = payload.state && typeof payload.state === "object"
      ? payload.state
      : {
          phase: payload.phase || "playing",
          score: payload.score,
          hp: payload.hp,
          maxHp: payload.maxHp,
          level: payload.level,
          summary: payload.summary || ""
        };
    if (Array.isArray(payload.availableActions)) {
      this.availableActions = payload.availableActions
        .map(a => String(a || "").trim())
        .filter(Boolean)
        .slice(0, 16);
    }
    if (Array.isArray(payload.events)) {
      for (const ev of payload.events) {
        const s = String(ev || "").trim();
        if (s) {
          this.recentEvents.push({ text: s.slice(0, 140), at: Date.now() });
          if (this.recentEvents.length > 12) this.recentEvents.shift();
        }
      }
    } else if (typeof payload.event === "string" && payload.event.trim()) {
      this.recentEvents.push({ text: payload.event.trim().slice(0, 140), at: Date.now() });
      if (this.recentEvents.length > 12) this.recentEvents.shift();
    }
    this.updatedAt = Date.now();
    return this.getSnapshot();
  }

  enqueueAction(actionName, params = {}, reason = "") {
    const clean = String(actionName || "").trim();
    if (!clean) return null;
    const item = {
      seq: ++this.actionSeq,
      action: clean.slice(0, 48),
      params: params && typeof params === "object" ? params : {},
      reason: String(reason || "").slice(0, 120),
      createdAt: Date.now()
    };
    this.actionQueue.push(item);
    if (this.actionQueue.length > 24) this.actionQueue.shift();
    return item;
  }

  consumeActions(sinceSeq = 0) {
    return {
      latestSeq: this.actionSeq,
      actions: this.actionQueue.filter(a => a.seq > sinceSeq)
    };
  }

  clear() {
    this.active = false;
    this.gameName = "";
    this.state = null;
    this.availableActions = [];
    this.recentEvents = [];
    this.actionQueue = [];
    this.updatedAt = 0;
  }

  getSnapshot() {
    const stale = this.updatedAt > 0 && (Date.now() - this.updatedAt > 30000);
    return {
      active: this.active && !stale,
      gameName: this.gameName,
      state: this.state,
      availableActions: this.availableActions,
      recentEvents: this.recentEvents.slice(-5),
      updatedAt: this.updatedAt,
      latestActionSeq: this.actionSeq
    };
  }

  formatPromptContext() {
    const snap = this.getSnapshot();
    if (!snap.active || !snap.state) return "";
    const eventsStr = snap.recentEvents.length
      ? `直近イベント: ${snap.recentEvents.map(e => e.text).join(" / ")}`
      : "";
    const actionsStr = snap.availableActions.length
      ? `実行可能なゲーム操作([act:操作名]で指定可能): ${snap.availableActions.join(", ")}`
      : "";
    return `\n[ゲーム配信ブリッジ接続中: ${snap.gameName}] 現在状態: ${JSON.stringify(snap.state)} ${eventsStr} ${actionsStr}
ゲーム状況を見て実況リアクションし、操作したいときは [act:操作名] タグを先頭に付けてゲームを操作してください。`;
  }
}
