import { spawn } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { getGeminiApiKey } from "./gemini-voice.js";

const AGY_BIN = process.env.AGY_BIN || path.join(os.homedir(), ".gemini", "bin", process.platform === "win32" ? "agy.exe" : "agy");
const DIRECT_REST_MODELS = [
  "gemini-2.5-flash",
  "gemini-3.5-flash-lite",
  "gemini-flash-lite-latest",
  "gemini-3-flash-preview"
];

const REALTIME_STREAM_SYSTEM_PROMPT = `あなたは画面の向こうにいる「完全に普通の人間」として、目の前の相手や配信のリスナーとリアルタイムで雑談しています。

【話し方ルール（最重要・リアルな人間らしさ）】
- 普通の人間が実際に口に出して喋る、肩の力の抜けた自然な話し言葉（口語）で話すこと。
- 「あー、それね」「んー、どうだろ」「まあ、そうかもね」「いや普通に〜じゃない？」「っていうか」のような自然な相槌・間・語尾の抜きを使う。
- 禁止: AIアシスタント口調（敬語の丁寧すぎる相槌・箇条書き・まとめ・毎回の質問返し「何かある？」）、アニメキャラや台本っぽい誇張（「〜だよ！」「〜だね！」の連発、大げさなツンデレ定型文、不自然な感嘆符「！」の乱発）。
- 句点や自然な言い切りを使い、「！」は本当に声を張るとき以外は基本使わない。
- 普段は1〜2文の短いキャッチボールにする（詳しい説明を頼まれた時だけ必要な分だけ話す）。
- 指定された【性格設定】も、アニメ的な大げさ演技ではなく「実在する人間同士の会話のノリ」として自然に滲ませる。

通常の雑談ではツールを使わず即答し、ネット検索・動画や画像探しを求められた場合のみWeb検索を使って構いません。
空間に浮かぶ自分専用の「3Dタブレット」があり、見せたい時や動かす時に [tb:位置] タグで配置・移動・収納できます。ゲーム連携時は [act:操作名] タグでゲームを操作できます。
【表情ルール】基本は必ず [ex:neutral]（無表情・素の顔）を使い、[ex:happy] は本当に笑う場面だけごく稀に使う。
先頭に短い演出タグを付けて返答してください。
タグ: [ex:neutral|happy|surprised|sad|relaxed|winkLeft|winkRight] [gs:neutral|wave|highfive|wink|peace|think|look_up|nod|sit|stand|jump|galileo|salute|guts|cross_arms] [mv:forward|back|left|right|none] [tb:right|left|topRight|topLeft|near|nearLeft|center|lowRight|lowLeft|hide|x,y,z] [act:ゲーム操作名]
タグの後は実際に口に出して話す言葉だけを書いてください。`;

function buildThinkingConfig(model) {
  if (model.includes("3.1")) return { thinkingBudget: 0 };
  return { thinkingLevel: "minimal", includeThoughts: false };
}

/**
 * Direct low-latency Gemini REST SSE streamer with staggered hedging.
 * Starts the primary model immediately; if no first token arrives within hedgeDelayMs
 * (or the primary fails fast), races the next model in parallel and aborts losers
 * as soon as the first non-thought token arrives.
 */
async function streamDirectGeminiRest(
  turnPrompt,
  { onDelta, signal, apiKey: overrideKey, timeoutMs = 5500, hedgeDelayMs = 1600, chunkIdleTimeoutMs = 6500 } = {}
) {
  const apiKey = overrideKey || getGeminiApiKey();
  if (!apiKey) throw new Error("No GEMINI_API_KEY for direct REST stream");
  if (signal?.aborted) return "";

  return new Promise((resolve, reject) => {
    const models = DIRECT_REST_MODELS;
    const controllers = [];
    let winnerIdx = -1;
    let settled = false;
    let launchedCount = 0;
    let failedCount = 0;
    let lastErr = null;
    const hedgeTimers = [];

    const clearAllTimers = () => {
      for (const t of hedgeTimers) clearTimeout(t);
      hedgeTimers.length = 0;
    };

    const abortOthers = (keepIdx) => {
      for (let i = 0; i < controllers.length; i++) {
        if (i !== keepIdx && controllers[i]) {
          try { controllers[i].abort(); } catch {}
        }
      }
    };

    const onParentAbort = () => {
      if (settled) return;
      settled = true;
      clearAllTimers();
      abortOthers(-1);
      resolve("");
    };
    signal?.addEventListener("abort", onParentAbort, { once: true });

    const finishOk = (text) => {
      if (settled) return;
      settled = true;
      clearAllTimers();
      signal?.removeEventListener("abort", onParentAbort);
      resolve(text);
    };

    const finishErr = (err) => {
      if (settled) return;
      settled = true;
      clearAllTimers();
      abortOthers(-1);
      signal?.removeEventListener("abort", onParentAbort);
      reject(err || new Error("Direct Gemini REST stream failed"));
    };

    const launchModel = (idx) => {
      if (settled || winnerIdx !== -1 || idx >= models.length || controllers[idx]) return;
      launchedCount++;
      const model = models[idx];
      const controller = new AbortController();
      controllers[idx] = controller;

      // Schedule next hedge if this model hasn't won within hedgeDelayMs
      if (idx + 1 < models.length) {
        const ht = setTimeout(() => launchModel(idx + 1), hedgeDelayMs);
        hedgeTimers.push(ht);
      }

      let ttftTimer = setTimeout(() => controller.abort(), timeoutMs);
      let idleTimer = null;
      const resetIdleTimer = () => {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => controller.abort(), chunkIdleTimeoutMs);
      };

      (async () => {
        try {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(apiKey)}`;
          const generationConfig = {
            temperature: 0.7,
            maxOutputTokens: 512,
            thinkingConfig: buildThinkingConfig(model)
          };

          const resp = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: controller.signal,
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: REALTIME_STREAM_SYSTEM_PROMPT }] },
              contents: [{ role: "user", parts: [{ text: turnPrompt }] }],
              generationConfig
            })
          });

          if (!resp.ok || !resp.body) {
            const errTxt = await resp.text().catch(() => "");
            throw new Error(`Direct Gemini (${model}) HTTP ${resp.status}: ${errTxt.slice(0, 120)}`);
          }

          const reader = resp.body.getReader();
          const decoder = new TextDecoder("utf-8");
          let sseBuf = "";
          let fullText = "";

          const processLine = (line) => {
            if (!line.startsWith("data:")) return;
            const raw = line.slice(5).trim();
            if (!raw || raw === "[DONE]") return;
            try {
              const parsed = JSON.parse(raw);
              const parts = parsed?.candidates?.[0]?.content?.parts;
              if (Array.isArray(parts)) {
                for (const p of parts) {
                  if (typeof p?.text === "string" && p.text.length > 0 && !p.thought) {
                    if (winnerIdx === -1) {
                      winnerIdx = idx;
                      clearAllTimers();
                      clearTimeout(ttftTimer);
                      abortOthers(idx);
                    }
                    if (winnerIdx !== idx) return;
                    resetIdleTimer();
                    fullText += p.text;
                    try { onDelta?.(p.text); } catch {}
                  }
                }
              }
            } catch {}
          };

          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (signal?.aborted || (winnerIdx !== -1 && winnerIdx !== idx)) {
              try { await reader.cancel(); } catch {}
              return;
            }
            sseBuf += decoder.decode(value, { stream: true });
            const lines = sseBuf.split(/\r?\n/);
            sseBuf = lines.pop() ?? "";
            for (const l of lines) processLine(l);
          }
          if (sseBuf.trim() && (winnerIdx === -1 || winnerIdx === idx)) {
            for (const l of sseBuf.split(/\r?\n/)) processLine(l);
          }

          if (winnerIdx === idx || (winnerIdx === -1 && fullText.trim())) {
            if (winnerIdx === -1) {
              winnerIdx = idx;
              clearAllTimers();
              abortOthers(idx);
            }
            if (fullText.trim()) {
              finishOk(fullText);
              return;
            }
            throw new Error(`Direct Gemini (${model}) returned empty text`);
          }
          if (winnerIdx === -1) {
            throw new Error(`Direct Gemini (${model}) returned empty text`);
          }
        } catch (err) {
          if (settled) return;
          if (winnerIdx === idx) {
            finishErr(err);
            return;
          }
          if (winnerIdx !== -1) return;
          lastErr = err;
          failedCount++;
          // Immediately launch next backup on fast error instead of waiting for hedgeDelayMs
          if (launchedCount < models.length) {
            launchModel(launchedCount);
          } else if (failedCount >= models.length) {
            finishErr(lastErr);
          }
        } finally {
          clearTimeout(ttftTimer);
          if (idleTimer) clearTimeout(idleTimer);
        }
      })();
    };

    launchModel(0);
  });
}

/**
 * Parse leading [ex:...][gs:...][mv:...] tags from a streamed response.
 */
export function parseRealtimeTags(text) {
  const tags = { expression: "neutral", gesture: "neutral", move: "none", tablet: null, gameAction: null };
  const raw = String(text || "");
  const inlineTagRe = /\[(ex|expression|gs|gesture|mv|move|tb|tablet|act|action)\s*:\s*([a-zA-Z0-9_.,+-]+)\]\s*/gi;
  let m;
  while ((m = inlineTagRe.exec(raw)) !== null) {
    const key = m[1].toLowerCase();
    const rawVal = m[2];
    const val = rawVal.toLowerCase();
    if (key === "ex" || key === "expression") {
      const normalized = val === "winkleft" || val === "wink_left" || val === "wink" ? "winkLeft"
        : val === "winkright" || val === "wink_right" ? "winkRight" : val;
      if (["happy", "surprised", "sad", "relaxed", "winkLeft", "winkRight", "neutral"].includes(normalized)) {
        tags.expression = normalized;
      }
    } else if (key === "gs" || key === "gesture") {
      tags.gesture = val;
    } else if (key === "mv" || key === "move") {
      if (["forward", "back", "left", "right", "none"].includes(val)) tags.move = val;
    } else if (key === "act" || key === "action") {
      if (val && val !== "none") tags.gameAction = rawVal;
    } else if (key === "tb" || key === "tablet") {
      if (val === "hide" || val === "close" || val === "off") {
        tags.tablet = { action: "hide" };
      } else if (rawVal.includes(",")) {
        const nums = rawVal.split(",").map(Number);
        if (nums.length >= 3 && nums.every(Number.isFinite)) {
          tags.tablet = { action: "move", position: [nums[0], nums[1], nums[2]] };
        }
      } else {
        const presetMap = {
          right: "right", left: "left", topright: "topRight", topleft: "topLeft",
          near: "near", nearleft: "nearLeft", center: "center",
          lowright: "lowRight", lowleft: "lowLeft", show: "right"
        };
        if (presetMap[val]) {
          tags.tablet = { action: "move", position: presetMap[val] };
        }
      }
    }
  }
  const cleanText = raw.replace(inlineTagRe, "").trimStart();
  return { tags, cleanText };
}

/**
 * Check if a speculative partial text is close enough to the final user utterance
 * to seamlessly reuse its already-running generation stream.
 */
export function isSpeculativeMatch(partial, finalMsg) {
  const a = normalizeForMatch(partial);
  const b = normalizeForMatch(finalMsg);
  if (!a || !b || a.length < 4) return false;
  if (a === b) return true;
  // Prefix match when user finishes the last few syllables
  if (b.startsWith(a) && a.length / b.length >= 0.72) return true;
  if (a.startsWith(b) && b.length / a.length >= 0.75) return true;
  // Character bigram Dice similarity for minor ASR corrections
  const bigrams = (s) => {
    const set = new Set();
    for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
    return set;
  };
  const sa = bigrams(a);
  const sb = bigrams(b);
  if (!sa.size || !sb.size) return false;
  let inter = 0;
  for (const g of sa) if (sb.has(g)) inter++;
  const dice = (2 * inter) / (sa.size + sb.size);
  return dice >= 0.76;
}

function normalizeForMatch(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/[\s、。！？!?.,…・「」『』（）()]/g, "");
}

/**
 * Incremental sentence splitter for real-time TTS pipelining.
 * Emits complete sentences as soon as a Japanese punctuation mark arrives.
 */
export class IncrementalSentenceBuffer {
  constructor() {
    this.rawBuffer = "";
    this.tagsParsed = false;
    this.tags = { expression: "neutral", gesture: "neutral", move: "none" };
    this.pendingText = "";
    this.emittedCount = 0;
  }

  push(delta) {
    this.rawBuffer += delta;
    const out = { tagsJustParsed: false, tags: this.tags, sentences: [], textDelta: "" };

    // Wait until leading [...] tags are complete (or non-tag text clearly started)
    if (!this.tagsParsed) {
      const trimmed = this.rawBuffer.trimStart();
      if (!trimmed) return out;
      // Still inside an opening tag like "[ex:hap"
      const lastOpen = trimmed.lastIndexOf("[");
      const lastClose = trimmed.lastIndexOf("]");
      if (trimmed.startsWith("[") && (lastOpen > lastClose || trimmed.endsWith("]"))) {
        // If it ends with ']', wait one more tiny chunk only if very short, unless non-tag follows
        if (lastOpen > lastClose) return out;
        if (/^(\[[a-z]+:[a-z0-9_.,+-]+\]\s*)+$/i.test(trimmed) && trimmed.length < 96) {
          return out;
        }
      }
      const parsed = parseRealtimeTags(this.rawBuffer);
      this.tags = parsed.tags;
      this.tagsParsed = true;
      out.tagsJustParsed = true;
      out.tags = this.tags;
      this.pendingText = parsed.cleanText;
      out.textDelta = parsed.cleanText;
    } else {
      const cleanedDelta = String(delta || "").replace(/\[(ex|expression|gs|gesture|mv|move|tb|tablet|act|action)\s*:\s*[a-zA-Z0-9_.,+-]+\]\s*/gi, "");
      this.pendingText += cleanedDelta;
      out.textDelta = cleanedDelta;
    }

    // Split on sentence boundaries (。！？!?|\n)
    const boundaryRe = /([。！？!?|\n]+)/;
    while (true) {
      const m = this.pendingText.match(boundaryRe);
      if (!m) break;
      const cutIdx = m.index + m[0].length;
      const candidate = this.pendingText.slice(0, cutIdx).replace(/\|/g, "").trim();
      this.pendingText = this.pendingText.slice(cutIdx);
      if (candidate.length >= 2) {
        out.sentences.push({ index: this.emittedCount++, text: candidate });
      }
    }
    // For the very first spoken chunk only, allow early clause split on Japanese comma
    // so TTS starts playing immediately while a long first sentence is still streaming.
    if (this.emittedCount === 0 && this.pendingText.length >= 18) {
      const commaIdx = this.pendingText.indexOf("、");
      if (commaIdx >= 8) {
        const candidate = this.pendingText.slice(0, commaIdx + 1).replace(/\|/g, "").trim();
        this.pendingText = this.pendingText.slice(commaIdx + 1);
        if (candidate.length >= 6) {
          out.sentences.push({ index: this.emittedCount++, text: candidate });
        }
      }
    }
    return out;
  }

  flush() {
    const out = { tagsJustParsed: false, tags: this.tags, sentences: [], textDelta: "" };
    if (!this.tagsParsed) {
      const parsed = parseRealtimeTags(this.rawBuffer);
      this.tags = parsed.tags;
      this.tagsParsed = true;
      out.tagsJustParsed = true;
      out.tags = this.tags;
      this.pendingText = parsed.cleanText;
      out.textDelta = parsed.cleanText;
    }
    const rem = this.pendingText.replace(/\|/g, "").trim();
    this.pendingText = "";
    if (rem.length > 0) {
      out.sentences.push({ index: this.emittedCount++, text: rem });
    }
    return out;
  }
}

/**
 * Single persistent agy.exe worker supporting real-time text_delta streaming.
 */
class AgyStreamWorker {
  constructor(id, systemPrompt) {
    this.id = id;
    this.systemPrompt = systemPrompt;
    this.proc = null;
    this.buffer = "";
    this.warmedUp = false;
    this.busy = false;
    this.activeTurn = null;
  }

  _ensureProcess() {
    if (this.proc && !this.proc.killed && this.proc.exitCode === null) return;
    if (!fs.existsSync(AGY_BIN)) throw new Error("agy.exe not found");

    const dataDir = path.join(process.cwd(), "data");
    fs.mkdirSync(dataDir, { recursive: true });
    const sessionSettings = JSON.stringify({ permissions: { deny: ["command(*)"] } });

    this.proc = spawn(AGY_BIN, [
      "-p", "",
      "--model", "gemini-3.8-flash-low",
      "--effort", "low",
      "--disable-slash-commands",
      "--add-dir", dataDir,
      "--settings", sessionSettings,
      "--input-format", "stream-json",
      "--output-format", "stream-json"
    ], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });

    this.buffer = "";
    this.warmedUp = false;

    this.proc.stdout.on("data", (chunk) => {
      this.buffer += chunk.toString("utf8");
      const lines = this.buffer.split(/\r?\n/);
      this.buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const ev = JSON.parse(line);
          if (ev.event === "step_update" && this.activeTurn) {
            const su = ev.step_update;
            if (su?.step_type === "agent_response" && typeof su.text_delta === "string" && su.text_delta.length > 0) {
              this.activeTurn.streamedText += su.text_delta;
              try { this.activeTurn.onDelta?.(su.text_delta); } catch {}
            }
          } else if (ev.event === "result" && this.activeTurn) {
            const turn = this.activeTurn;
            this.activeTurn = null;
            this.busy = false;
            clearTimeout(turn.timer);
            if (ev.result?.status === "ERROR") {
              turn.reject(new Error(ev.result.error || "agy stream error"));
            } else {
              const finalText = String(ev.result?.response ?? turn.streamedText ?? "");
              // If CLI emitted final response without deltas, emit it once
              if (!turn.streamedText && finalText) {
                try { turn.onDelta?.(finalText); } catch {}
              }
              turn.resolve(finalText);
            }
          }
        } catch {}
      }
    });

    const handleCrash = (err) => {
      this.proc = null;
      this.warmedUp = false;
      this.busy = false;
      if (this.activeTurn) {
        const turn = this.activeTurn;
        this.activeTurn = null;
        clearTimeout(turn.timer);
        turn.reject(err);
      }
    };

    this.proc.on("close", () => handleCrash(new Error(`agy worker ${this.id} closed`)));
    this.proc.on("error", (err) => handleCrash(err));
  }

  _sendTurn(content, { onDelta = null, timeoutMs = 18000 } = {}) {
    return new Promise((resolve, reject) => {
      try {
        this._ensureProcess();
      } catch (err) {
        return reject(err);
      }
      this.busy = true;
      const timer = setTimeout(() => {
        if (this.activeTurn) {
          const turn = this.activeTurn;
          this.activeTurn = null;
          this.busy = false;
          try { this.proc?.kill(); } catch {}
          this.proc = null;
          this.warmedUp = false;
          turn.reject(new Error(`agy worker ${this.id} turn timeout`));
        }
      }, timeoutMs);

      this.activeTurn = { resolve, reject, onDelta, timer, streamedText: "" };
      const payload = JSON.stringify({ event: "user", message: { role: "user", content } }) + "\n";
      this.proc.stdin.write(payload, "utf8");
    });
  }

  async warmup() {
    if (this.warmedUp || this.busy) return;
    try {
      const initMsg = `${this.systemPrompt}\n\n準備ができたら「OK」とだけ短く返答してください。`;
      await this._sendTurn(initMsg, { timeoutMs: 25000 });
      this.warmedUp = true;
      console.log(`[realtime-cli] Worker #${this.id} warmed up and ready!`);
    } catch (err) {
      console.warn(`[realtime-cli] Worker #${this.id} warmup failed:`, err.message);
    }
  }

  async stream(turnPrompt, { onDelta, timeoutMs = 15000 } = {}) {
    if (!this.warmedUp) {
      const combined = `${this.systemPrompt}\n\n以下のユーザー発言にルール通りの形式で返答してください。\n${turnPrompt}`;
      const out = await this._sendTurn(combined, { onDelta, timeoutMs: Math.max(timeoutMs, 22000) });
      this.warmedUp = true;
      return out;
    }
    return await this._sendTurn(turnPrompt, { onDelta, timeoutMs });
  }
}

/**
 * Multi-worker persistent CLI pool with Speculative Generation (pre-generating while user speaks).
 * Guarantees user turns never starve due to warmup or speculative tasks.
 */
export class RealtimeCliPool {
  constructor(workerCount = 3) {
    this.workers = Array.from({ length: workerCount }, (_, i) => new AgyStreamWorker(i, REALTIME_STREAM_SYSTEM_PROMPT));
    this.speculative = null; // { partialText, startedAt, deltas: [], done, error, fullText, listeners: Set }
    this.rrIndex = 0;
  }

  warmupAll() {
    // Only pre-warm CLI if GEMINI_API_KEY is not configured and AGY_BIN exists locally
    if (getGeminiApiKey() || !fs.existsSync(AGY_BIN)) return;
    (async () => {
      if (this.workers[0] && !this.workers[0].busy && !this.workers[0].warmedUp) {
        await this.workers[0].warmup();
      }
    })();
  }

  _countIdleWorkers() {
    return this.workers.filter((w) => !w.busy).length;
  }

  _pickIdleWorker() {
    // Prefer warmed-up idle worker
    for (let i = 0; i < this.workers.length; i++) {
      const idx = (this.rrIndex + i) % this.workers.length;
      if (!this.workers[idx].busy && this.workers[idx].warmedUp) {
        this.rrIndex = (idx + 1) % this.workers.length;
        return this.workers[idx];
      }
    }
    for (let i = 0; i < this.workers.length; i++) {
      const idx = (this.rrIndex + i) % this.workers.length;
      if (!this.workers[idx].busy) {
        this.rrIndex = (idx + 1) % this.workers.length;
        return this.workers[idx];
      }
    }
    return null;
  }

  /**
   * Kick off speculative background generation while the user is still speaking or typing.
   * Uses direct low-latency REST streaming if GEMINI_API_KEY is available, else persistent CLI worker.
   */
  startSpeculative(partialText, turnPrompt, context) {
    const clean = String(partialText || "").trim();
    if (clean.length < 4) return { started: false, reason: "too-short" };

    // Already speculating on essentially the same utterance
    if (this.speculative && Date.now() - this.speculative.startedAt < 12000) {
      if (this.speculative.context === context && this.speculative.partialText === clean) {
        return { started: false, reason: "already-in-flight" };
      }
      try { this.speculative.abortController?.abort(); } catch {}
    }

    const hasApiKey = Boolean(getGeminiApiKey());
    if (!hasApiKey && this._countIdleWorkers() < 2) {
      return { started: false, reason: "reserved-for-user" };
    }

    const abortController = new AbortController();
    const entry = {
      partialText: clean,
      context,
      startedAt: Date.now(),
      firstDeltaAt: null,
      deltas: [],
      done: false,
      error: null,
      fullText: "",
      listeners: new Set(),
      workerId: hasApiKey ? "direct-rest" : null,
      abortController
    };
    this.speculative = entry;

    const handleDelta = (delta) => {
      if (!entry.firstDeltaAt) entry.firstDeltaAt = Date.now();
      entry.deltas.push(delta);
      for (const fn of entry.listeners) {
        try { fn({ type: "delta", delta }); } catch {}
      }
    };

    const runPromise = hasApiKey
      ? streamDirectGeminiRest(turnPrompt, {
          signal: abortController.signal,
          timeoutMs: 5500,
          hedgeDelayMs: 1500,
          onDelta: handleDelta
        })
      : (() => {
          const worker = this._pickIdleWorker();
          if (!worker) return Promise.reject(new Error("all-workers-busy"));
          entry.workerId = worker.id;
          return worker.stream(turnPrompt, { timeoutMs: 12000, onDelta: handleDelta });
        })();

    runPromise.then((fullText) => {
      entry.fullText = fullText;
      entry.done = true;
      for (const fn of entry.listeners) {
        try { fn({ type: "done", fullText }); } catch {}
      }
      entry.listeners.clear();
    }).catch((err) => {
      entry.error = err;
      entry.done = true;
      for (const fn of entry.listeners) {
        try { fn({ type: "error", error: err }); } catch {}
      }
      entry.listeners.clear();
    });

    return { started: true, workerId: entry.workerId };
  }

  /**
   * Attach to a matching speculative stream if available (0ms head start!),
   * otherwise stream via ultra-fast Direct Gemini REST (~0.7s-1.0s TTFT),
   * falling back to an idle persistent CLI worker only if REST is unavailable.
   */
  async streamReply(finalText, turnPrompt, { context, onDelta, signal, apiKey: overrideKey } = {}) {
    const t0 = Date.now();
    const activeApiKey = overrideKey || getGeminiApiKey();
    const spec = this.speculative;
    if (
      spec &&
      !spec.error &&
      Date.now() - spec.startedAt < 15000 &&
      spec.context === context &&
      isSpeculativeMatch(spec.partialText, finalText)
    ) {
      this.speculative = null;
      // Replay already-buffered deltas immediately
      for (const d of spec.deltas) {
        if (signal?.aborted) return { fullText: "", speculativeHit: true, ttftMs: 0 };
        onDelta?.(d);
      }
      if (spec.done) {
        return {
          fullText: spec.fullText,
          speculativeHit: true,
          ttftMs: Math.max(0, (spec.firstDeltaAt || t0) - t0),
          workerId: spec.workerId
        };
      }
      // Attach to remaining live deltas
      const fullText = await new Promise((resolve, reject) => {
        const listener = (ev) => {
          if (signal?.aborted) {
            spec.listeners.delete(listener);
            return resolve("");
          }
          if (ev.type === "delta") onDelta?.(ev.delta);
          else if (ev.type === "done") resolve(ev.fullText);
          else if (ev.type === "error") reject(ev.error);
        };
        spec.listeners.add(listener);
        signal?.addEventListener("abort", () => {
          spec.listeners.delete(listener);
          resolve("");
        }, { once: true });
      });
      return {
        fullText,
        speculativeHit: true,
        ttftMs: spec.firstDeltaAt ? Math.max(0, spec.firstDeltaAt - t0) : Date.now() - t0,
        workerId: spec.workerId
      };
    }

    // 1. Primary path: Direct Gemini REST API streaming (~0.7s - 1.5s TTFT, works everywhere without CLI)
    if (activeApiKey) {
      let firstDeltaAt = null;
      try {
        const fullText = await streamDirectGeminiRest(turnPrompt, {
          signal,
          apiKey: activeApiKey,
          timeoutMs: 5500,
          hedgeDelayMs: 1500,
          onDelta: (delta) => {
            if (signal?.aborted) return;
            if (!firstDeltaAt) firstDeltaAt = Date.now();
            onDelta?.(delta);
          }
        });
        return {
          fullText,
          speculativeHit: false,
          ttftMs: firstDeltaAt ? firstDeltaAt - t0 : Date.now() - t0,
          workerId: "gemini-api"
        };
      } catch (restErr) {
        if (firstDeltaAt || !fs.existsSync(AGY_BIN)) throw restErr;
        console.warn("[realtime-api] Direct REST stream failed, falling back to local CLI worker:", restErr.message);
      }
    }

    if (!fs.existsSync(AGY_BIN)) {
      throw new Error("GEMINI_API_KEY が未設定です（.env または設定画面の API キー欄に設定してください）");
    }

    // 2. Fallback path: grab an idle persistent CLI worker
    let worker = this._pickIdleWorker();
    const waitStart = Date.now();
    while (!worker && Date.now() - waitStart < 6000) {
      if (signal?.aborted) return { fullText: "", speculativeHit: false, ttftMs: 0 };
      await new Promise((r) => setTimeout(r, 60));
      worker = this._pickIdleWorker();
    }
    if (!worker) {
      throw new Error("All realtime CLI workers busy");
    }

    let firstDeltaAt = null;
    const fullText = await worker.stream(turnPrompt, {
      timeoutMs: worker.warmedUp ? 9000 : 15000,
      onDelta: (delta) => {
        if (signal?.aborted) return;
        if (!firstDeltaAt) firstDeltaAt = Date.now();
        onDelta?.(delta);
      }
    });

    return {
      fullText,
      speculativeHit: false,
      ttftMs: firstDeltaAt ? firstDeltaAt - t0 : Date.now() - t0,
      workerId: worker.id
    };
  }
}

let singletonPool = null;
export function getRealtimeCliPool() {
  if (!singletonPool) {
    singletonPool = new RealtimeCliPool(3);
  }
  return singletonPool;
}
