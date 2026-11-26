import http from "http";
import crypto from "crypto";
import { getGeminiApiKey } from "./gemini-voice.js";

const WS_MAGIC = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

// Minimal, zero-dependency RFC 6455 WebSocket frame encoder/decoder
function encodeWsFrame(payloadBuf, opcode = 0x1) {
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payloadBuf]);
}

function decodeWsFrames(buffer) {
  const frames = [];
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const b0 = buffer[offset];
    const b1 = buffer[offset + 1];
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let payloadLen = b1 & 0x7f;
    let headerLen = 2;

    if (payloadLen === 126) {
      if (offset + 4 > buffer.length) break;
      payloadLen = buffer.readUInt16BE(offset + 2);
      headerLen = 4;
    } else if (payloadLen === 127) {
      if (offset + 10 > buffer.length) break;
      payloadLen = Number(buffer.readBigUInt64BE(offset + 2));
      headerLen = 10;
    }

    const maskLen = masked ? 4 : 0;
    const frameLen = headerLen + maskLen + payloadLen;
    if (offset + frameLen > buffer.length) break;

    let payload = buffer.subarray(offset + headerLen + maskLen, offset + frameLen);
    if (masked) {
      const mask = buffer.subarray(offset + headerLen, offset + headerLen + 4);
      const unmasked = Buffer.alloc(payloadLen);
      for (let i = 0; i < payloadLen; i++) {
        unmasked[i] = payload[i] ^ mask[i & 3];
      }
      payload = unmasked;
    }

    frames.push({ opcode, payload });
    offset += frameLen;
  }
  return { frames, remaining: buffer.subarray(offset) };
}

// Ultra-compact JSON Schema summarizer (~75-85% token reduction vs raw JSON Schema)
function compactSchema(schema) {
  if (!schema || typeof schema !== "object") return "";
  const props = schema.properties;
  if (!props || typeof props !== "object") return "";
  const req = new Set(Array.isArray(schema.required) ? schema.required : []);
  const entries = Object.entries(props).slice(0, 8).map(([k, v]) => {
    let t = v?.type || "any";
    if (Array.isArray(v?.enum)) {
      t = v.enum.slice(0, 8).map(x => JSON.stringify(x)).join("|");
    } else if (t === "integer" || t === "number") {
      const bounds = [v.minimum, v.maximum].some(Number.isFinite)
        ? `[${v.minimum ?? ""}..${v.maximum ?? ""}]` : "";
      t = `num${bounds}`;
    } else if (t === "string") {
      t = "str";
    } else if (t === "boolean") {
      t = "bool";
    }
    return `${k}${req.has(k) ? "*" : ""}:${t}`;
  });
  return entries.length ? `{${entries.join(",")}}` : "";
}

function compactActionLine(action) {
  const desc = String(action.description || "").replace(/\s+/g, " ").trim().slice(0, 72);
  const sch = compactSchema(action.schema);
  return `${action.name}${sch}${desc ? `:${desc}` : ""}`;
}

/**
 * Official VedalAI/neuro-game-sdk Compatible WebSocket Server
 * Default endpoint: ws://127.0.0.1:8000
 *
 * Implements:
 *   Game -> Server: startup, context, actions/register, actions/unregister, actions/force, action/result
 *   Server -> Game: action, actions/reregister_all
 *
 * Token-saving design:
 *   1. Deduplicated 5-line context ring buffer (0 tokens spent on context spam)
 *   2. Zero-token auto-execution when actions/force has only 1 parameterless action
 *   3. Ultra-compact 1-line schema compression (~80% fewer input tokens)
 *   4. Single combined Gemini Flash-Lite JSON call (action + optional short commentary)
 *   5. Configurable rate limit + force-only economy mode + live token usage counter
 */
export class NeuroSdkServer {
  constructor({ port = 8000, host = "127.0.0.1" } = {}) {
    this.port = Number(process.env.NEURO_SDK_PORT || port) || 8000;
    this.host = host;
    this.httpServer = null;
    this.clients = new Set();
    this.running = false;
    this.lastError = "";

    // Game state per Neuro SDK spec
    this.gameName = "";
    this.actions = new Map(); // name -> { name, description, schema }
    this.contextRing = [];    // last 5 unique context strings
    this.pendingAction = null; // { id, name, resolve, timer }
    this.decisionInFlight = false;

    // Economy / Token-saving controls
    this.forceOnlyMode = true; // default: only call Gemini on actions/force (saves massive tokens!)
    this.minCooldownMs = 4500;
    this.lastLlmCallAt = 0;
    this.tokenUsage = {
      calls: 0,
      promptTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      lastCallTokens: 0,
      savedZeroTokenActions: 0
    };

    // Event feed for browser UI (commentary & action logs)
    this.eventSeq = 0;
    this.events = []; // { seq, type, text, actionName, gameName, at }
  }

  _pushUiEvent(type, payload = {}) {
    const ev = { seq: ++this.eventSeq, type, gameName: this.gameName, at: Date.now(), ...payload };
    this.events.push(ev);
    if (this.events.length > 40) this.events.shift();
    return ev;
  }

  getStatus(sinceSeq = 0) {
    return {
      running: this.running,
      wsUrl: `ws://${this.host}:${this.port}`,
      port: this.port,
      connectedClients: this.clients.size,
      gameName: this.gameName,
      registeredActions: [...this.actions.keys()],
      recentContext: this.contextRing.slice(-3),
      forceOnlyMode: this.forceOnlyMode,
      minCooldownMs: this.minCooldownMs,
      tokenUsage: { ...this.tokenUsage },
      lastError: this.lastError,
      latestSeq: this.eventSeq,
      events: this.events.filter(e => e.seq > sinceSeq)
    };
  }

  setConfig({ forceOnlyMode, minCooldownMs } = {}) {
    if (typeof forceOnlyMode === "boolean") this.forceOnlyMode = forceOnlyMode;
    if (Number.isFinite(Number(minCooldownMs))) {
      this.minCooldownMs = Math.max(1500, Math.min(30000, Number(minCooldownMs)));
    }
    return this.getStatus(this.eventSeq);
  }

  start() {
    if (this.running) return Promise.resolve(this.getStatus(this.eventSeq));
    return new Promise((resolve) => {
      const server = http.createServer((_req, res) => {
        res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("VRM AI Studio - VedalAI neuro-game-sdk WebSocket Server\n");
      });

      server.on("upgrade", (req, socket) => {
        const key = req.headers["sec-websocket-key"];
        if (!key) {
          socket.destroy();
          return;
        }
        const accept = crypto.createHash("sha1").update(key + WS_MAGIC).digest("base64");
        socket.write(
          "HTTP/1.1 101 Switching Protocols\r\n" +
          "Upgrade: websocket\r\n" +
          "Connection: Upgrade\r\n" +
          `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
        );

        const client = { socket, buffer: Buffer.alloc(0) };
        this.clients.add(client);
        this._pushUiEvent("client_connected", { text: `ゲームクライアントが接続しました (${this.clients.size}台)` });

        socket.on("data", (chunk) => {
          client.buffer = Buffer.concat([client.buffer, chunk]);
          const { frames, remaining } = decodeWsFrames(client.buffer);
          client.buffer = remaining;
          for (const frame of frames) {
            if (frame.opcode === 0x8) {
              try { socket.end(encodeWsFrame(Buffer.alloc(0), 0x8)); } catch {}
              this.clients.delete(client);
            } else if (frame.opcode === 0x9) {
              try { socket.write(encodeWsFrame(frame.payload, 0xA)); } catch {}
            } else if (frame.opcode === 0x1) {
              const text = frame.payload.toString("utf8");
              void this._handleMessage(client, text);
            }
          }
        });

        socket.on("close", () => {
          this.clients.delete(client);
          this._pushUiEvent("client_disconnected", { text: "ゲームクライアントが切断されました" });
        });
        socket.on("error", () => {
          this.clients.delete(client);
        });
      });

      server.on("error", (err) => {
        this.lastError = err.message;
        this.running = false;
        resolve(this.getStatus(this.eventSeq));
      });

      server.listen(this.port, this.host, () => {
        this.httpServer = server;
        this.running = true;
        this.lastError = "";
        console.log(`[neuro-sdk] WebSocket server listening on ws://${this.host}:${this.port}`);
        resolve(this.getStatus(this.eventSeq));
      });
    });
  }

  stop() {
    for (const c of this.clients) {
      try { c.socket.destroy(); } catch {}
    }
    this.clients.clear();
    if (this.httpServer) {
      try { this.httpServer.close(); } catch {}
      this.httpServer = null;
    }
    this.running = false;
  }

  _sendJson(client, obj) {
    const buf = Buffer.from(JSON.stringify(obj), "utf8");
    const frame = encodeWsFrame(buf, 0x1);
    if (client) {
      try { client.socket.write(frame); } catch {}
    } else {
      for (const c of this.clients) {
        try { c.socket.write(frame); } catch {}
      }
    }
  }

  _pushContext(message) {
    const clean = String(message || "").replace(/\s+/g, " ").trim().slice(0, 140);
    if (!clean) return false;
    if (this.contextRing[this.contextRing.length - 1] === clean) return false; // dedupe spam
    this.contextRing.push(clean);
    if (this.contextRing.length > 5) this.contextRing.shift();
    return true;
  }

  async _handleMessage(client, rawText) {
    let msg;
    try {
      msg = JSON.parse(rawText);
    } catch {
      return;
    }
    const cmd = String(msg.command || "");
    const game = String(msg.game || this.gameName || "Game").slice(0, 60);
    const data = msg.data && typeof msg.data === "object" ? msg.data : {};

    if (cmd === "startup") {
      this.gameName = game;
      this.actions.clear();
      this.contextRing = [];
      this._pushUiEvent("startup", { text: `Neuro SDK 接続: ${game}` });
      return;
    }

    if (cmd === "context") {
      if (game) this.gameName = game;
      const changed = this._pushContext(data.message);
      const silent = Boolean(data.silent);
      if (changed && !silent && !this.forceOnlyMode && this.actions.size > 0) {
        // Optional autonomous tick in non-force-only mode (strictly rate-limited)
        if (Date.now() - this.lastLlmCallAt >= this.minCooldownMs && !this.decisionInFlight) {
          void this._decideAndDispatch(client, {
            actionNames: [...this.actions.keys()],
            query: "今の状況に合う行動があれば1つ選んで短く実況して。",
            stateText: "",
            ephemeral: false,
            forced: false
          });
        }
      }
      return;
    }

    if (cmd === "actions/register") {
      if (game) this.gameName = game;
      const list = Array.isArray(data.actions) ? data.actions : [];
      for (const a of list) {
        if (!a?.name) continue;
        this.actions.set(String(a.name), {
          name: String(a.name),
          description: String(a.description || ""),
          schema: a.schema || null
        });
      }
      this._pushUiEvent("actions_registered", {
        text: `行動登録 (${this.actions.size}個): ${[...this.actions.keys()].slice(0, 6).join(", ")}`
      });
      return;
    }

    if (cmd === "actions/unregister") {
      const names = Array.isArray(data.action_names) ? data.action_names : [];
      for (const n of names) this.actions.delete(String(n));
      return;
    }

    if (cmd === "actions/force") {
      if (game) this.gameName = game;
      const allowedNames = Array.isArray(data.action_names) && data.action_names.length
        ? data.action_names.map(String).filter(n => this.actions.has(n))
        : [...this.actions.keys()];
      if (!allowedNames.length) return;
      await this._decideAndDispatch(client, {
        actionNames: allowedNames,
        query: String(data.query || ""),
        stateText: String(data.state || ""),
        ephemeral: Boolean(data.ephemeral_context),
        forced: true
      });
      return;
    }

    if (cmd === "action/result") {
      const id = String(data.id || "");
      const ok = Boolean(data.success);
      const resMsg = String(data.message || "").trim();
      if (resMsg) this._pushContext(`[結果:${ok ? "成功" : "失敗"}] ${resMsg}`);
      if (this.pendingAction && this.pendingAction.id === id) {
        clearTimeout(this.pendingAction.timer);
        const resolve = this.pendingAction.resolve;
        this.pendingAction = null;
        resolve({ success: ok, message: resMsg });
      }
      return;
    }
  }

  async _decideAndDispatch(client, { actionNames, query, stateText, ephemeral, forced }) {
    if (this.decisionInFlight) return;
    this.decisionInFlight = true;
    try {
      const candidates = actionNames.map(n => this.actions.get(n)).filter(Boolean);
      if (!candidates.length) return;

      // Token-saving Shortcut #1: If only 1 action with no schema params is forced, execute with 0 LLM tokens!
      if (forced && candidates.length === 1 && !compactSchema(candidates[0].schema)) {
        this.tokenUsage.savedZeroTokenActions++;
        const only = candidates[0];
        this._dispatchAction(client, only.name, undefined, `${only.name} を即実行 (0トークン節約)`);
        return;
      }

      // Rate-limit guard for non-forced calls
      if (!forced && Date.now() - this.lastLlmCallAt < this.minCooldownMs) return;

      const decision = await this._askGeminiCompact(candidates, query, stateText, ephemeral);
      if (!decision?.a || !this.actions.has(decision.a)) {
        if (forced) {
          // Safe fallback: pick first allowed action so game never hangs on actions/force
          this._dispatchAction(client, candidates[0].name, undefined, decision?.s || "");
        }
        return;
      }

      const argsJson = decision.d && typeof decision.d === "object" && Object.keys(decision.d).length
        ? JSON.stringify(decision.d)
        : undefined;
      const result = await this._dispatchAction(client, decision.a, argsJson, decision.s || "");

      // Single retry on forced failure (official spec requires action/force to eventually succeed)
      if (forced && result && result.success === false && candidates.length > 1) {
        const retry = await this._askGeminiCompact(
          candidates,
          `${query}\n前回エラー(${decision.a}): ${result.message || "invalid"}。別の有効な手を選んで。`,
          stateText,
          true
        );
        const chosen = (retry?.a && this.actions.has(retry.a)) ? retry.a : candidates.find(c => c.name !== decision.a)?.name || candidates[0].name;
        const retryArgs = retry?.d && typeof retry.d === "object" && Object.keys(retry.d).length ? JSON.stringify(retry.d) : undefined;
        await this._dispatchAction(client, chosen, retryArgs, retry?.s || "");
      }
    } finally {
      this.decisionInFlight = false;
    }
  }

  _dispatchAction(client, actionName, argsJsonString, commentaryText = "") {
    const id = `act_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const payload = {
      command: "action",
      data: {
        id,
        name: actionName,
        ...(argsJsonString !== undefined ? { data: argsJsonString } : {})
      }
    };
    this._sendJson(client, payload);
    this._pushUiEvent("action_sent", {
      actionName,
      args: argsJsonString || "",
      text: commentaryText || `🎮 ${actionName}`
    });

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.pendingAction?.id === id) this.pendingAction = null;
        resolve({ success: false, message: "timeout" });
      }, 15000);
      this.pendingAction = { id, name: actionName, resolve, timer };
    });
  }

  async _askGeminiCompact(candidates, query, stateText, ephemeral) {
    const apiKey = getGeminiApiKey();
    if (!apiKey) return null;
    this.lastLlmCallAt = Date.now();

    const actionList = candidates.map(compactActionLine).join("\n");
    const ctxLines = this.contextRing.slice(-3).join(" | ");
    const stateTrim = String(stateText || "").replace(/\s+/g, " ").trim().slice(0, 260);
    const queryTrim = String(query || "").replace(/\s+/g, " ").trim().slice(0, 140);

    // Ultra-compact prompt (~90-180 input tokens total!)
    const prompt = [
      `Game:${this.gameName}`,
      ctxLines ? `Ctx:${ctxLines}` : "",
      stateTrim ? `State:${stateTrim}` : "",
      queryTrim ? `Q:${queryTrim}` : "",
      `Acts:\n${actionList}`,
      `JSONのみで返答: {"a":"行動名","d":{必要時のみ引数},"s":"配信者っぽい一言(15字以内・不要なら空)"}`
    ].filter(Boolean).join("\n");

    const models = ["gemini-flash-lite-latest", "gemini-3-flash-preview"];
    for (const model of models) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 7000);
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
        const resp = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: "個性的なAI VTuberとして最短JSONでゲーム行動を選ぶ。前置き禁止。" }] },
            contents: [{ role: "user", parts: [{ text: prompt }] }],
            generationConfig: {
              temperature: 0.4,
              maxOutputTokens: 110,
              responseMimeType: "application/json"
            }
          })
        });
        if (!resp.ok) continue;
        const json = await resp.json();
        const usage = json?.usageMetadata;
        if (usage) {
          const pt = Number(usage.promptTokenCount) || 0;
          const ot = Number(usage.candidatesTokenCount) || 0;
          const tt = Number(usage.totalTokenCount) || (pt + ot);
          this.tokenUsage.calls++;
          this.tokenUsage.promptTokens += pt;
          this.tokenUsage.outputTokens += ot;
          this.tokenUsage.totalTokens += tt;
          this.tokenUsage.lastCallTokens = tt;
        }
        const parts = json?.candidates?.[0]?.content?.parts || [];
        const raw = parts.filter(p => typeof p?.text === "string" && !p.thought).map(p => p.text).join("").trim();
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") return parsed;
      } catch {
        // try next model
      } finally {
        clearTimeout(timer);
      }
    }
    return null;
  }
}
