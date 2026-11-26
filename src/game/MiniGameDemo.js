/**
 * Built-in playable Neuro-sama-style Game Bridge Demo ("NEON DODGER").
 * Runs inside the character's 3D floating tablet, pushes real-time Game State JSON
 * to POST /api/game/state, and executes AI actions ([act:left|right|dash|taunt])!
 */
export class MiniGameDemo {
  constructor({ onTriggerAiCommentary, onStateText } = {}) {
    this.onTriggerAiCommentary = onTriggerAiCommentary;
    this.onStateText = onStateText;
    this.running = false;
    this.canvas = document.createElement("canvas");
    this.canvas.width = 300;
    this.canvas.height = 175;
    this.canvas.style.width = "100%";
    this.canvas.style.display = "block";
    this.ctx = this.canvas.getContext("2d");

    this.lane = 1; // 0=left, 1=center, 2=right
    this.hp = 3;
    this.score = 0;
    this.obstacles = [];
    this.stars = [];
    this.lastFrameAt = 0;
    this.spawnTimer = 0;
    this.syncTimer = 0;
    this.commentaryCooldown = 0;
    this.lastActionSeq = 0;
    this.rafId = null;
    this.pendingEvents = [];
    this.flashTimer = 0;
    this.dashTimer = 0;
  }

  start() {
    if (this.running) return this.canvas;
    this.running = true;
    this.lane = 1;
    this.hp = 3;
    this.score = 0;
    this.obstacles = [];
    this.stars = [];
    this.pendingEvents = ["ゲーム開始！"];
    this.spawnTimer = 0.6;
    this.syncTimer = 0;
    this.commentaryCooldown = 1.5;
    this.lastFrameAt = performance.now();
    this._loop(this.lastFrameAt);
    return this.canvas;
  }

  stop() {
    this.running = false;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    void fetch("/api/game/clear", { method: "POST" }).catch(() => {});
  }

  executeAction(actionName) {
    const a = String(actionName || "").toLowerCase();
    if (a === "left" && this.lane > 0) this.lane--;
    else if (a === "right" && this.lane < 2) this.lane++;
    else if (a === "center") this.lane = 1;
    else if (a === "dash" || a === "dodge") {
      this.dashTimer = 0.7;
      // Dodge away from nearest obstacle in current lane
      const danger = this.obstacles.find(o => o.lane === this.lane && o.y > 40);
      if (danger) this.lane = this.lane === 1 ? (Math.random() < 0.5 ? 0 : 2) : 1;
    } else if (a === "restart" && this.hp <= 0) {
      this.hp = 3;
      this.score = 0;
      this.obstacles = [];
      this.pendingEvents.push("リトライ開始！");
    }
  }

  _loop(now) {
    if (!this.running) return;
    this.rafId = requestAnimationFrame((t) => this._loop(t));
    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastFrameAt) / 1000));
    this.lastFrameAt = now;

    this._update(dt);
    this._draw();
  }

  _update(dt) {
    if (this.flashTimer > 0) this.flashTimer -= dt;
    if (this.dashTimer > 0) this.dashTimer -= dt;
    if (this.commentaryCooldown > 0) this.commentaryCooldown -= dt;

    if (this.hp > 0) {
      this.score += dt * 10;
      this.spawnTimer -= dt;
      if (this.spawnTimer <= 0) {
        this.spawnTimer = 1.15 + Math.random() * 0.55;
        const obsLane = Math.floor(Math.random() * 3);
        this.obstacles.push({ lane: obsLane, y: -18, speed: 68 + Math.min(55, this.score * 0.15) });
        if (Math.random() < 0.45) {
          const starLane = (obsLane + 1 + Math.floor(Math.random() * 2)) % 3;
          this.stars.push({ lane: starLane, y: -16, speed: 62 });
        }
      }

      for (let i = this.obstacles.length - 1; i >= 0; i--) {
        const o = this.obstacles[i];
        o.y += o.speed * dt;
        if (o.y > 130 && o.y < 156 && o.lane === this.lane) {
          if (this.dashTimer <= 0) {
            this.hp = Math.max(0, this.hp - 1);
            this.flashTimer = 0.35;
            this.pendingEvents.push(this.hp === 0 ? "ゲームオーバー！被弾して倒れた！" : `障害物に被弾！残りHP:${this.hp}`);
          } else {
            this.score += 25;
            this.pendingEvents.push("ギリギリ回避成功！");
          }
          this.obstacles.splice(i, 1);
        } else if (o.y > 190) {
          this.obstacles.splice(i, 1);
        }
      }

      for (let i = this.stars.length - 1; i >= 0; i--) {
        const s = this.stars[i];
        s.y += s.speed * dt;
        if (s.y > 130 && s.y < 158 && s.lane === this.lane) {
          this.score += 50;
          this.pendingEvents.push("コイン獲得！+50pt");
          this.stars.splice(i, 1);
        } else if (s.y > 190) {
          this.stars.splice(i, 1);
        }
      }
    }

    // Push live Game State JSON to /api/game/state every 0.65s
    this.syncTimer -= dt;
    if (this.syncTimer <= 0) {
      this.syncTimer = 0.65;
      void this._syncBridge();
    }
  }

  async _syncBridge() {
    const laneNames = ["左", "中央", "右"];
    const nearest = this.obstacles
      .filter(o => o.y < 150)
      .sort((a, b) => b.y - a.y)[0];
    const dangerInLane = Boolean(nearest && nearest.lane === this.lane && nearest.y > 35);
    const events = this.pendingEvents.splice(0, 4);
    const state = {
      phase: this.hp > 0 ? "playing" : "gameover",
      hp: this.hp,
      maxHp: 3,
      score: Math.floor(this.score),
      playerLane: laneNames[this.lane],
      nearestObstacle: nearest ? `${laneNames[nearest.lane]}レーン(距離:${Math.max(0, Math.round(140 - nearest.y))})` : "なし",
      dangerInMyLane: dangerInLane
    };
    const availableActions = this.hp > 0
      ? ["left", "right", "dash", "center"]
      : ["restart"];

    this.onStateText?.(`🎮 NEON DODGER | HP:${this.hp}/3 | Score:${state.score} | 位置:${state.playerLane}`);

    try {
      const resp = await fetch("/api/game/state", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          game: "NEON DODGER",
          state,
          availableActions,
          events,
          sinceActionSeq: this.lastActionSeq
        })
      });
      const data = await resp.json();
      if (Array.isArray(data.actions)) {
        for (const act of data.actions) {
          this.lastActionSeq = Math.max(this.lastActionSeq, act.seq || 0);
          this.executeAction(act.action);
        }
      }
      // Trigger live AI play + commentary on key events or danger
      const importantEvent = events.some(e => /被弾|ゲームオーバー|獲得|開始/.test(e));
      if ((importantEvent || dangerInLane) && this.commentaryCooldown <= 0) {
        this.commentaryCooldown = importantEvent ? 4.2 : 5.0;
        const cue = this.hp <= 0
          ? "ゲームオーバーになったよ！悔しがったり言い訳しつつ [act:restart] でリトライするか決めて！"
          : dangerInLane
          ? `目の前（${state.playerLane}レーン）に障害物が迫ってる！避ける操作 [act:left] か [act:right] か [act:dash] を選んで実況して！`
          : `ゲーム状況更新（${events.join("・")}、スコア${state.score}）。実況しながら次の操作を [act:...] で出して！`;
        this.onTriggerAiCommentary?.(cue, state);
      }
    } catch {}
  }

  _draw() {
    const ctx = this.ctx;
    const w = this.canvas.width, h = this.canvas.height;
    ctx.fillStyle = this.flashTimer > 0 ? "#4a1220" : "#070c16";
    ctx.fillRect(0, 0, w, h);

    // 3 lanes
    const laneW = w / 3;
    ctx.strokeStyle = "rgba(123, 240, 204, 0.16)";
    ctx.lineWidth = 1;
    for (let i = 1; i < 3; i++) {
      ctx.beginPath();
      ctx.moveTo(i * laneW, 0);
      ctx.lineTo(i * laneW, h);
      ctx.stroke();
    }

    // Stars (coins)
    for (const s of this.stars) {
      const cx = (s.lane + 0.5) * laneW;
      ctx.fillStyle = "#ffdf6b";
      ctx.beginPath();
      ctx.arc(cx, s.y, 7, 0, Math.PI * 2);
      ctx.fill();
    }

    // Obstacles
    for (const o of this.obstacles) {
      const cx = (o.lane + 0.5) * laneW;
      ctx.fillStyle = "#ff5c77";
      ctx.fillRect(cx - 20, o.y - 10, 40, 20);
      ctx.strokeStyle = "#ffc2cc";
      ctx.strokeRect(cx - 20, o.y - 10, 40, 20);
    }

    // Player ship
    const px = (this.lane + 0.5) * laneW;
    ctx.fillStyle = this.dashTimer > 0 ? "#ffffff" : "#7bf0cc";
    ctx.beginPath();
    ctx.moveTo(px, 132);
    ctx.lineTo(px - 15, 156);
    ctx.lineTo(px + 15, 156);
    ctx.closePath();
    ctx.fill();

    // HUD overlay
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    ctx.fillRect(0, 0, w, 24);
    ctx.fillStyle = "#e8f6ff";
    ctx.font = "bold 11px system-ui";
    ctx.fillText(`HP: ${"♥".repeat(this.hp)}${"♡".repeat(3 - this.hp)}`, 8, 16);
    ctx.fillText(`SCORE: ${Math.floor(this.score)}`, w - 92, 16);

    if (this.hp <= 0) {
      ctx.fillStyle = "rgba(5, 8, 15, 0.75)";
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = "#ff7b8e";
      ctx.font = "bold 18px system-ui";
      ctx.fillText("GAME OVER", w / 2 - 54, h / 2);
    }
  }
}
