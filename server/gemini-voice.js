import fs from "fs";
import path from "path";
import crypto from "crypto";
import { buildGeminiProsodyPrompt } from "../src/voice/prosodyMarkup.js";

export const GEMINI_VOICES = [
  { id: "Aoede", label: "Aoede (明るく表現力豊か・女性)" },
  { id: "Kore", label: "Kore (落ち着いた芯のある・女性)" },
  { id: "Leda", label: "Leda (柔らかく親しみやすい・女性)" },
  { id: "Zephyr", label: "Zephyr (軽やかで元気・女性)" },
  { id: "Sulafat", label: "Sulafat (温かく優しい・女性)" },
  { id: "Callirrhoe", label: "Callirrhoe (のびやかで自然・女性)" },
  { id: "Vindemiatrix", label: "Vindemiatrix (知的で穏やか・女性)" },
  { id: "Puck", label: "Puck (明るく軽快・中性/男性)" },
  { id: "Charon", label: "Charon (落ち着いた低め・男性)" },
  { id: "Fenrir", label: "Fenrir (力強い・男性)" },
  { id: "Umbriel", label: "Umbriel (ゆったり丁寧・男性)" }
];

const DEFAULT_TTS_MODEL = "gemini-2.5-flash-preview-tts";
const DEFAULT_LIVE_MODELS = [
  "gemini-2.5-flash-native-audio-preview-12-2025",
  "gemini-2.5-flash-native-audio-preview-09-2025",
  "gemini-2.0-flash-exp"
];

let envCacheLoaded = false;
let fileEnvMap = {};

function loadDotEnv(cwd = process.cwd()) {
  if (envCacheLoaded) return fileEnvMap;
  envCacheLoaded = true;
  const envPath = path.join(cwd, ".env");
  if (!fs.existsSync(envPath)) return fileEnvMap;
  try {
    const raw = fs.readFileSync(envPath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      fileEnvMap[key] = val;
    }
  } catch {
    // ignore unreadable .env
  }
  return fileEnvMap;
}

export function reloadDotEnv(cwd = process.cwd()) {
  envCacheLoaded = false;
  fileEnvMap = {};
  return loadDotEnv(cwd);
}

export function getEnvSetting(key, fallback = "") {
  const fromProcess = process.env[key];
  if (fromProcess && String(fromProcess).trim()) return String(fromProcess).trim();
  const map = loadDotEnv();
  if (map[key] && String(map[key]).trim()) return String(map[key]).trim();
  return fallback;
}

export function getGeminiApiKey() {
  return getEnvSetting("GEMINI_API_KEY") || getEnvSetting("GOOGLE_API_KEY") || "";
}

export function getGeminiVoiceConfig(cwd = process.cwd()) {
  reloadDotEnv(cwd);
  const apiKey = getGeminiApiKey();
  const ttsModel = getEnvSetting("GEMINI_TTS_MODEL", DEFAULT_TTS_MODEL);
  const liveModel = getEnvSetting("GEMINI_LIVE_MODEL", DEFAULT_LIVE_MODELS[0]);
  const cacheDir = path.join(cwd, "data", "tts-cache");
  let cacheCount = 0;
  try {
    if (fs.existsSync(cacheDir)) {
      cacheCount = fs.readdirSync(cacheDir).filter(f => f.endsWith(".wav")).length;
    }
  } catch {}
  return {
    hasGeminiApiKey: Boolean(apiKey),
    ttsModel,
    liveModel,
    voices: GEMINI_VOICES,
    cacheCount
  };
}

// Wrap raw Linear16 PCM (24kHz, mono, 16-bit LE) in a standard WAV container
export function pcm16ToWavBuffer(pcmBuffer, sampleRate = 24000, numChannels = 1, bitsPerSample = 16) {
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataSize = pcmBuffer.length;
  const header = Buffer.alloc(44);

  header.write("RIFF", 0, 4, "ascii");
  header.writeUInt32LE(36 + dataSize, 4);
  header.write("WAVE", 8, 4, "ascii");
  header.write("fmt ", 12, 4, "ascii");
  header.writeUInt32LE(16, 16); // PCM fmt chunk size
  header.writeUInt16LE(1, 20); // AudioFormat = 1 (PCM)
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36, 4, "ascii");
  header.writeUInt32LE(dataSize, 40);

  return Buffer.concat([header, pcmBuffer]);
}

function parseSampleRateFromMime(mimeType, fallback = 24000) {
  const m = String(mimeType || "").match(/rate=(\d+)/i);
  if (m) {
    const rate = Number(m[1]);
    if (Number.isFinite(rate) && rate >= 8000 && rate <= 96000) return rate;
  }
  return fallback;
}

function getCachePath(cacheKey, cwd = process.cwd()) {
  const dir = path.join(cwd, "data", "tts-cache");
  fs.mkdirSync(dir, { recursive: true });
  const hash = crypto.createHash("sha256").update(cacheKey).digest("hex").slice(0, 24);
  return path.join(dir, `${hash}.wav`);
}

function readCachedWav(cacheKey, cwd = process.cwd()) {
  try {
    const file = getCachePath(cacheKey, cwd);
    if (fs.existsSync(file)) {
      const buf = fs.readFileSync(file);
      if (buf.length > 44) return buf;
    }
  } catch {}
  return null;
}

function writeCachedWav(cacheKey, wavBuffer, cwd = process.cwd()) {
  try {
    const file = getCachePath(cacheKey, cwd);
    fs.writeFileSync(file, wavBuffer);
  } catch {}
}

export function normalizeGeminiVoice(voiceName) {
  const clean = String(voiceName || "Aoede").trim();
  const found = GEMINI_VOICES.find(v => v.id.toLowerCase() === clean.toLowerCase());
  return found ? found.id : "Aoede";
}

// 1. Gemini TTS (REST API: gemini-2.5-flash-preview-tts)
export async function synthesizeGeminiTTS(rawText, options = {}) {
  const apiKey = options.apiKey || getGeminiApiKey();
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY が未設定です（.env に設定してください）");
  }

  const voiceName = normalizeGeminiVoice(options.geminiVoice);
  const model = options.model || getEnvSetting("GEMINI_TTS_MODEL", DEFAULT_TTS_MODEL);
  const styleHint = options.styleHint || "";
  const useCache = options.useCache !== false;
  const cwd = options.cwd || process.cwd();

  const cacheKey = `gemini-tts|${model}|${voiceName}|${styleHint}|${rawText}`;
  if (useCache) {
    const cached = readCachedWav(cacheKey, cwd);
    if (cached) {
      return { wavBuffer: cached, provider: `gemini-tts:${voiceName}`, cached: true, model };
    }
  }

  const { promptText } = buildGeminiProsodyPrompt(rawText, { styleHint });
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const reqBody = {
    contents: [{ parts: [{ text: promptText }] }],
    generationConfig: {
      responseModalities: ["AUDIO"],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: { voiceName }
        }
      }
    }
  };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs || 25000);
  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(reqBody),
      signal: controller.signal
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => "");
      if (resp.status === 429) {
        throw new Error(`Gemini TTS 無料枠の上限(429)に達しました`);
      }
      throw new Error(`Gemini TTS HTTP ${resp.status}: ${errText.slice(0, 180)}`);
    }

    const json = await resp.json();
    const parts = json?.candidates?.[0]?.content?.parts ?? [];
    const audioPart = parts.find(p => p?.inlineData?.data);
    if (!audioPart) {
      throw new Error("Gemini TTS から音声データが返却されませんでした");
    }

    const rawBytes = Buffer.from(audioPart.inlineData.data, "base64");
    const mime = String(audioPart.inlineData.mimeType || "audio/L16;rate=24000");
    let wavBuffer;
    if (mime.includes("wav")) {
      wavBuffer = rawBytes;
    } else {
      const sampleRate = parseSampleRateFromMime(mime, 24000);
      wavBuffer = pcm16ToWavBuffer(rawBytes, sampleRate, 1, 16);
    }

    if (useCache && wavBuffer.length > 44) {
      writeCachedWav(cacheKey, wavBuffer, cwd);
    }
    return { wavBuffer, provider: `gemini-tts:${voiceName}`, cached: false, model };
  } finally {
    clearTimeout(timeout);
  }
}

// 2. Gemini Live API (WebSocket BidiGenerateContent)
async function synthesizeGeminiLiveOnce(rawText, model, voiceName, apiKey, styleHint, timeoutMs) {
  if (typeof WebSocket !== "function") {
    throw new Error("このNode環境ではグローバルWebSocketが利用できません");
  }

  const { systemInstruction, promptText } = buildGeminiProsodyPrompt(rawText, { styleHint });
  const wsUrl = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(apiKey)}`;

  return new Promise((resolve, reject) => {
    const pcmChunks = [];
    let sampleRate = 24000;
    let settled = false;
    let setupSent = false;
    let promptSent = false;
    let ws;

    const finish = (err, wav) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws?.close(); } catch {}
      if (err) reject(err);
      else resolve(wav);
    };

    const timer = setTimeout(() => {
      if (pcmChunks.length > 0) {
        finish(null, pcm16ToWavBuffer(Buffer.concat(pcmChunks), sampleRate, 1, 16));
      } else {
        finish(new Error(`Gemini Live API timeout (${model})`));
      }
    }, timeoutMs);

    try {
      ws = new WebSocket(wsUrl);
    } catch (err) {
      finish(err);
      return;
    }

    ws.addEventListener("open", () => {
      if (setupSent) return;
      setupSent = true;
      const setupPayload = {
        setup: {
          model: model.startsWith("models/") ? model : `models/${model}`,
          generationConfig: {
            responseModalities: ["AUDIO"],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName }
              }
            }
          },
          systemInstruction: {
            parts: [{ text: systemInstruction }]
          }
        }
      };
      ws.send(JSON.stringify(setupPayload));
    });

    ws.addEventListener("message", async ev => {
      try {
        let textData = "";
        if (typeof ev.data === "string") {
          textData = ev.data;
        } else if (ev.data instanceof Blob) {
          textData = await ev.data.text();
        } else if (ev.data instanceof ArrayBuffer) {
          textData = Buffer.from(ev.data).toString("utf8");
        } else {
          textData = String(ev.data ?? "");
        }
        const msg = JSON.parse(textData);

        if (msg.setupComplete && !promptSent) {
          promptSent = true;
          const turnPayload = {
            clientContent: {
              turns: [{
                role: "user",
                parts: [{ text: promptText }]
              }],
              turnComplete: true
            }
          };
          ws.send(JSON.stringify(turnPayload));
          return;
        }

        const parts = msg?.serverContent?.modelTurn?.parts;
        if (Array.isArray(parts)) {
          for (const part of parts) {
            if (part?.inlineData?.data) {
              const mime = String(part.inlineData.mimeType || "");
              sampleRate = parseSampleRateFromMime(mime, sampleRate);
              pcmChunks.push(Buffer.from(part.inlineData.data, "base64"));
            }
          }
        }

        if (msg?.serverContent?.turnComplete) {
          if (pcmChunks.length > 0) {
            const wav = pcm16ToWavBuffer(Buffer.concat(pcmChunks), sampleRate, 1, 16);
            finish(null, wav);
          } else {
            finish(new Error(`Gemini Live API (${model}) から音声チャンクが返りませんでした`));
          }
        }
      } catch (err) {
        finish(err);
      }
    });

    ws.addEventListener("error", () => {
      finish(new Error(`Gemini Live API WebSocket 接続エラー (${model})`));
    });

    ws.addEventListener("close", ev => {
      if (settled) return;
      if (pcmChunks.length > 0) {
        finish(null, pcm16ToWavBuffer(Buffer.concat(pcmChunks), sampleRate, 1, 16));
      } else {
        const reason = ev?.reason ? `: ${ev.reason}` : "";
        finish(new Error(`Gemini Live API 切断 (code=${ev?.code ?? 0}${reason})`));
      }
    });
  });
}

export async function synthesizeGeminiLive(rawText, options = {}) {
  const apiKey = options.apiKey || getGeminiApiKey();
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY が未設定です（.env に設定してください）");
  }

  const voiceName = normalizeGeminiVoice(options.geminiVoice);
  const preferredModel = options.model || getEnvSetting("GEMINI_LIVE_MODEL", "");
  const candidateModels = [
    ...(preferredModel ? [preferredModel] : []),
    ...DEFAULT_LIVE_MODELS
  ].filter((m, idx, arr) => m && arr.indexOf(m) === idx);

  const styleHint = options.styleHint || "";
  const useCache = options.useCache !== false;
  const cwd = options.cwd || process.cwd();
  const primaryModel = candidateModels[0];

  const cacheKey = `gemini-live|${primaryModel}|${voiceName}|${styleHint}|${rawText}`;
  if (useCache) {
    const cached = readCachedWav(cacheKey, cwd);
    if (cached) {
      return { wavBuffer: cached, provider: `gemini-live:${voiceName}`, cached: true, model: primaryModel };
    }
  }

  let lastErr = null;
  for (const model of candidateModels) {
    try {
      const wavBuffer = await synthesizeGeminiLiveOnce(
        rawText,
        model,
        voiceName,
        apiKey,
        styleHint,
        options.timeoutMs || 22000
      );
      if (useCache && wavBuffer.length > 44) {
        writeCachedWav(cacheKey, wavBuffer, cwd);
      }
      return { wavBuffer, provider: `gemini-live:${voiceName}`, cached: false, model };
    } catch (err) {
      lastErr = err;
      // Stop retrying on auth / rate limit errors
      if (/429|quota|API_KEY|PERMISSION_DENIED/i.test(String(err.message))) break;
    }
  }

  throw lastErr || new Error("Gemini Live API 音声合成に失敗しました");
}
