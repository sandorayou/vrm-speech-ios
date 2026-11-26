import { CharacterMindEngine } from "../../server/character-mind.js";
import { buildGeminiProsodyPrompt } from "../voice/prosodyMarkup.js";
import { ActionProtocol } from "../body/ActionProtocol.js";
import { expandCompactDirectorItem } from "../body/CompactProtocol.js";
import { characterAxesInWorld } from "../body/CoordinateFrame.js";
import { enforceLineCoordinateConsistency } from "../body/DirectorCoordinateGuard.js";
import { sanitizeChoreography, improviseChoreography, KEY_NUMBERS } from "../dance/DanceVocabulary.js";

const API_KEY_STORAGE_KEY = "vrm-speech-gemini-api-key";
const MEMORY_STORAGE_KEY = "vrm-speech-character-memory-v2";

export function getClientGeminiApiKey() {
  try {
    return (localStorage.getItem(API_KEY_STORAGE_KEY) || "").trim();
  } catch {
    return "";
  }
}

export function setClientGeminiApiKey(key) {
  try {
    const clean = String(key || "").trim();
    if (clean) localStorage.setItem(API_KEY_STORAGE_KEY, clean);
    else localStorage.removeItem(API_KEY_STORAGE_KEY);
    return clean;
  } catch {
    return "";
  }
}

// Browser / iOS localStorage-backed CharacterMindEngine (shares 100% of the 5-axis weighted memory logic)
class BrowserCharacterMindEngine extends CharacterMindEngine {
  _load() {
    try {
      const rawStr = typeof localStorage !== "undefined" ? localStorage.getItem(MEMORY_STORAGE_KEY) : null;
      if (rawStr) {
        const raw = JSON.parse(rawStr);
        if (raw && typeof raw === "object") {
          this.state = {
            ...this.state,
            ...raw,
            version: 2,
            mood: { ...this.state.mood, ...(raw.mood || {}) },
            facts: Array.isArray(raw.facts) ? raw.facts : [],
            episodes: Array.isArray(raw.episodes) ? raw.episodes : [],
            recentInputs: Array.isArray(raw.recentInputs) ? raw.recentInputs : [],
          };
          this._migrateAndCleanLegacyMemories();
        }
      }
    } catch {}
  }

  _save() {
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(MEMORY_STORAGE_KEY, JSON.stringify(this.state));
      }
    } catch {}
  }
}

let browserMind = null;
export function getBrowserMind() {
  if (!browserMind) browserMind = new BrowserCharacterMindEngine("localStorage");
  return browserMind;
}

const PERSONA_PRESETS = {
  natural_human: "ごく普通の自然体な人間。親しい友達と普段通りに雑談する感覚で、共感できることは素直に共感し、違うと思ったことだけ率直に自分の意見を言う。",
  do_anything: "【なんでもやるモード】ユーザーやリスナーからのリクエスト・無茶振り・ダンス・ポーズ・モノマネ・検索・ゲーム指示などを断らず、ノリよく全力でやってくれる協力的なパートナー。話し方は硬いAI敬語ではなく自然で親しみやすい口語のまま、絶対に『めんどくさい』『やらない』と拒否せず楽しく応える。",
  tsundere_chaotic: "少し気まぐれで軽いツッコミや冗談を混ぜる親しみやすいタイプ。基本的には楽しく会話に乗りつつ、たまに軽くからかったりツッコんだりする。",
  cool_deadpan: "落ち着いたマイペースタイプ。穏やかで普通の口調のまま、ときどき的確なツッコミやボソッとしたボケを言う。",
  proud_rival: "少し負けず嫌いで強がりな一面がある親しみやすいタイプ。普段は普通に話すが、ゲームや勝負になると熱くなる。",
  custom: ""
};

export function formatClientPersonaContext(persona) {
  if (!persona || typeof persona !== "object") {
    return `\n【性格設定】${PERSONA_PRESETS.natural_human} 全肯定も全否定もせず、普通の人間として自然にやり取りすること。`;
  }
  const name = String(persona.name || "").trim();
  const isDoAnything = Boolean(persona.doAnything) || persona.preset === "do_anything";
  const presetDesc = isDoAnything ? PERSONA_PRESETS.do_anything : (PERSONA_PRESETS[persona.preset] || "");
  const defiance = isDoAnything ? 0 : Math.max(0, Math.min(100, Number(persona.defiance ?? 30)));
  const chaos = Math.max(0, Math.min(100, Number(persona.chaos ?? 35)));
  const custom = String(persona.customPrompt || "").trim().slice(0, 600);
  const stanceNote = isDoAnything
    ? "なんでもやるモード有効：頼まれたこと・無茶振りには一切断らず、自然な口調でノリよく引き受けて実行すること。"
    : defiance >= 70
    ? "反発度高め：自分の意見をハッキリ言い、たまに軽く反論やツッコミを入れる。"
    : defiance >= 35
    ? "反発度中：全肯定も全否定もしない。共感できることは素直に『わかる』『いいね』と返し、ツッコミどころがある時だけ自然にツッコむ。"
    : "反発度低め：素直で話しやすい普通の友達感覚。";
  const chaosNote = chaos >= 65
    ? "カオス度高め：会話の中でさりげなくユーモアや脱線を混ぜて楽しくする。"
    : chaos >= 30
    ? "カオス度中：たまにちょっとした冗談やウィットを挟む。"
    : "カオス度低め：落ち着いた自然な雑談テンポで話す。";
  return `\n【性格・話し方設定】${name ? `名前: ${name}。` : ""}${presetDesc ? presetDesc + " " : ""}${stanceNote} ${chaosNote}${custom ? `\n追加設定: ${custom}` : ""}`;
}

const REALTIME_STREAM_SYSTEM_PROMPT = `あなたは画面の向こうにいる「完全に普通の人間」として、目の前の相手とリアルタイムで雑談しています。
【話し方ルール】
- 普通の人間が実際に口に出して喋る、肩の力の抜けた自然な話し言葉（口語）で話すこと。
- 禁止: AIアシスタント口調、アニメキャラや台本っぽい誇張、不自然な感嘆符「！」の乱発。
- 普段は1〜2文の短いキャッチボールにする。
空間に浮かぶ自分専用の「3Dタブレット」があり、見せたい時や動かす時に [tb:位置] タグで配置・移動・収納できます。
【表情ルール】基本は必ず [ex:neutral]（無表情・素の顔）を使い、[ex:happy] は本当に笑う場面だけごく稀に使う。
先頭に短い演出タグを付けて返答してください。
タグ: [ex:neutral|happy|surprised|sad|relaxed|winkLeft|winkRight] [gs:neutral|wave|highfive|wink|peace|think|look_up|nod|sit|stand|jump|galileo|salute|guts|cross_arms] [mv:forward|back|left|right|none] [tb:right|left|topRight|topLeft|near|nearLeft|center|lowRight|lowLeft|hide|x,y,z]
タグの後は実際に口に出して話す言葉だけを書いてください。`;

export function parseClientRealtimeTags(text) {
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
    } else if (key === "tb" || key === "tablet") {
      if (val === "hide" || val === "close" || val === "off") tags.tablet = { action: "hide" };
      else tags.tablet = { action: "move", position: rawVal };
    } else if (key === "act" || key === "action") {
      tags.gameAction = rawVal;
    }
  }
  const cleanText = raw.replace(inlineTagRe, "").trim();
  return { tags, cleanText };
}

/**
 * Direct browser-to-Gemini SSE streaming chat for iOS / static hosting / standalone mode.
 * Returns a fake Response with an SSE ReadableStream matching `/api/chat/stream`.
 */
export async function createDirectBrowserChatStream(body, signal) {
  const apiKey = body.apiKey || getClientGeminiApiKey();
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY が未設定です。設定画面（⚙️）の「APIキー設定」に Gemini API キーを入力してください。");
  }
  const message = String(body.message || "").trim();
  const mind = getBrowserMind();
  const mindSnapshot = mind.processUserInput(message, { touch: body.touch });
  const mindContext = mind.formatPromptContext(mindSnapshot);
  const personaContext = formatClientPersonaContext(body.persona);
  const historyEntries = Array.isArray(body.priorHistory) ? body.priorHistory.slice(-16) : [];
  const historyStr = historyEntries.length ? `\n会話履歴:\n${JSON.stringify(historyEntries)}` : "";
  let touchContext = "";
  if (body.touch) {
    touchContext = `\n[身体タッチ入力] ユーザーが画面上であなたの「${body.touch.partJa || body.touch.part}」を直接タッチしました！自然なリアクションと表情タグ・短いセリフで反応してください。`;
  }
  const turnPrompt = `${personaContext}\n${mindContext}${touchContext}${historyStr}\nユーザーの発言:「${message}」\nルール通りのタグ付き形式で最速で返答してください。`;

  const models = ["gemini-2.5-flash", "gemini-flash-lite-latest", "gemini-2.0-flash"];
  let upstreamResp = null;
  let lastErr = null;
  for (const model of models) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(apiKey)}`;
      const r = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: REALTIME_STREAM_SYSTEM_PROMPT }] },
          contents: [{ role: "user", parts: [{ text: turnPrompt }] }],
          generationConfig: { temperature: 0.7, maxOutputTokens: 450 }
        })
      });
      if (r.ok && r.body) {
        upstreamResp = r;
        break;
      }
      lastErr = new Error(`Gemini (${model}) HTTP ${r.status}`);
    } catch (e) {
      lastErr = e;
    }
  }
  if (!upstreamResp || !upstreamResp.body) {
    throw lastErr || new Error("Gemini API への直接接続に失敗しました。");
  }

  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8");
  const t0 = Date.now();

  const stream = new ReadableStream({
    async start(controller) {
      const sendSse = (eventName, payload) => {
        controller.enqueue(encoder.encode(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`));
      };
      const reader = upstreamResp.body.getReader();
      let sseBuf = "";
      let rawBuffer = "";
      let tagsParsed = false;
      let tags = { expression: "neutral", gesture: "neutral", move: "none", tablet: null };
      let pendingText = "";
      let emittedCount = 0;
      const emittedSentences = [];
      let firstTokenMs = null;

      const pushDelta = (delta) => {
        if (firstTokenMs === null) firstTokenMs = Date.now() - t0;
        rawBuffer += delta;
        let textDelta = "";
        if (!tagsParsed) {
          const hasClosing = rawBuffer.includes("]");
          if (hasClosing && !/^\s*(?:\[[^\]]+\]\s*)+(?:\[[^\]]*)?$/.test(rawBuffer) || rawBuffer.length > 90) {
            const parsed = parseClientRealtimeTags(rawBuffer);
            tags = parsed.tags;
            tagsParsed = true;
            pendingText = parsed.cleanText;
            textDelta = parsed.cleanText;
            if (tags.tablet) sendSse("tablet", tags.tablet);
            sendSse("meta", { tags, ttftMs: firstTokenMs, elapsedMs: Date.now() - t0 });
          }
        } else {
          const clean = String(delta || "").replace(/\[(ex|expression|gs|gesture|mv|move|tb|tablet|act|action)\s*:\s*[a-zA-Z0-9_.,+-]+\]\s*/gi, "");
          pendingText += clean;
          textDelta = clean;
        }
        if (textDelta) sendSse("delta", { text: textDelta });
        const boundaryRe = /([。！？!?|\n]+)/;
        while (true) {
          const m = pendingText.match(boundaryRe);
          if (!m) break;
          const cutIdx = m.index + m[0].length;
          const candidate = pendingText.slice(0, cutIdx).replace(/\|/g, "").trim();
          pendingText = pendingText.slice(cutIdx);
          if (candidate.length >= 2) {
            emittedSentences.push(candidate);
            sendSse("sentence", { index: emittedCount++, text: candidate, tags, elapsedMs: Date.now() - t0 });
          }
        }
      };

      const processLine = (line) => {
        if (!line.startsWith("data:")) return;
        const raw = line.slice(5).trim();
        if (!raw || raw === "[DONE]") return;
        try {
          const parsed = JSON.parse(raw);
          const parts = parsed?.candidates?.[0]?.content?.parts || [];
          for (const p of parts) {
            if (typeof p?.text === "string" && p.text.length > 0 && !p.thought) {
              pushDelta(p.text);
            }
          }
        } catch {}
      };

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          sseBuf += decoder.decode(value, { stream: true });
          const lines = sseBuf.split(/\r?\n/);
          sseBuf = lines.pop() ?? "";
          for (const l of lines) processLine(l);
        }
        if (sseBuf.trim()) {
          for (const l of sseBuf.split(/\r?\n/)) processLine(l);
        }
        if (!tagsParsed) {
          const parsed = parseClientRealtimeTags(rawBuffer);
          tags = parsed.tags;
          tagsParsed = true;
          pendingText = parsed.cleanText;
          sendSse("meta", { tags, ttftMs: firstTokenMs ?? (Date.now() - t0), elapsedMs: Date.now() - t0 });
          if (pendingText) sendSse("delta", { text: pendingText });
        }
        const rem = pendingText.replace(/\|/g, "").trim();
        if (rem) {
          emittedSentences.push(rem);
          sendSse("sentence", { index: emittedCount++, text: rem, tags, elapsedMs: Date.now() - t0 });
        }
        const fullText = emittedSentences.join(" ").trim();
        mind.recordOutcome(message, fullText, mindSnapshot.reward, { touch: body.touch, action: tags.gesture });
        sendSse("done", {
          fullText,
          sentences: emittedSentences,
          tags,
          speculativeHit: false,
          workerId: "ios-direct-api",
          ttftMs: firstTokenMs ?? (Date.now() - t0),
          totalMs: Date.now() - t0
        });
      } finally {
        controller.close();
      }
    }
  });

  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream; charset=utf-8" }
  });
}

// Convert raw Linear16 PCM (24kHz mono) from Gemini TTS to a WAV Blob in the browser
function pcm16Base64ToWavBlob(base64Data, sampleRate = 24000) {
  const binStr = atob(base64Data);
  const dataSize = binStr.length;
  const buf = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buf);
  const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);
  const bytes = new Uint8Array(buf, 44);
  for (let i = 0; i < dataSize; i++) bytes[i] = binStr.charCodeAt(i);
  return new Blob([buf], { type: "audio/wav" });
}

export async function synthesizeDirectBrowserGeminiTts(rawText, geminiVoice = "Aoede", apiKey = "") {
  const key = apiKey || getClientGeminiApiKey();
  if (!key) throw new Error("No client GEMINI_API_KEY");
  const { promptText } = buildGeminiProsodyPrompt(rawText);
  const model = "gemini-2.5-flash-preview-tts";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: promptText }] }],
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: geminiVoice || "Aoede" } } }
      }
    })
  });
  if (!resp.ok) throw new Error(`Gemini TTS HTTP ${resp.status}`);
  const json = await resp.json();
  const audioPart = (json?.candidates?.[0]?.content?.parts || []).find(p => p?.inlineData?.data);
  if (!audioPart) throw new Error("No audio data returned");
  const blob = pcm16Base64ToWavBlob(audioPart.inlineData.data, 24000);
  return URL.createObjectURL(blob);
}

/**
 * Direct browser-to-Gemini structured action/pose/dance planner for `/api/chat` in iOS / standalone mode.
 */
export async function handleDirectBrowserChat(body, signal) {
  const apiKey = body.apiKey || getClientGeminiApiKey();
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY が未設定です。設定画面（⚙️）の「APIキー設定」に Gemini API キーを入力してください。");
  }
  const message = String(body.message || "").trim();
  const avatarHeight = Number(body.worldState?.avatar?.height) || 1.6;
  const currentYaw = Number(body.worldState?.avatar?.root?.yawRad) || 0;
  const mind = getBrowserMind();
  const mindSnapshot = mind.processUserInput(message, { touch: body.touch });
  const mindContext = mind.formatPromptContext(mindSnapshot);
  const personaContext = formatClientPersonaContext(body.persona);

  const isDance = /(?:踊って|おどって|ダンス|dance)/iu.test(message) && !/(?:踊らない|しない|やめ)/u.test(message);
  if (isDance) {
    const choreo = improviseChoreography(28);
    mind.recordOutcome(message, choreo.text || "いくよー！見ててね！", mindSnapshot.reward, { action: "dance" });
    return {
      ok: true,
      engine: "gemini-ios-direct",
      danceChoreography: choreo,
      danceSteps: choreo.seq,
      lines: [{ text: choreo.text || "いくよー！見ててね！", gesture: "dance", expression: "happy", posture: "standing", durationSec: 2 }]
    };
  }

  const sys = `あなたは会話するVRMキャラクターの演出AIです。指定された性格と自然な話し言葉で答え、依頼された動作・ポーズを短縮JSON配列（1〜2要素）のみで出力してください。Markdown禁止。
[{"tx":"自然な話し言葉で1〜2文","gs":"動作名","ex":"n|h|s|d","po":"std|sit","bt":[{"os":0.3,"ds":0.6,"hs":2.4,"gs":"ポーズ","tg":{"rH":{"ps":[0.10,1.44,-0.24],"fm":"rl"},"rFg":"point"}}]}]`;
  const userParts = [{ text: `${personaContext}\n${mindContext}\nユーザーの発言:「${message}」` }];
  if (typeof body.imageBase64 === "string" && body.imageBase64.startsWith("data:image/")) {
    const match = body.imageBase64.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
    if (match) userParts.push({ inlineData: { mimeType: match[1], data: match[2] } });
  }

  const model = "gemini-2.5-flash";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal,
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: sys }] },
      contents: [{ role: "user", parts: userParts }],
      generationConfig: { temperature: 0.7, maxOutputTokens: 1024 }
    })
  });
  if (!resp.ok) throw new Error(`Gemini HTTP ${resp.status}`);
  const json = await resp.json();
  const raw = (json?.candidates?.[0]?.content?.parts || []).map(p => p.text || "").join("").trim();
  let parsed = null;
  try {
    const cleaned = raw.replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/iu, "$1").trim();
    const firstArr = cleaned.indexOf("[");
    const lastArr = cleaned.lastIndexOf("]");
    parsed = firstArr >= 0 && lastArr > firstArr ? JSON.parse(cleaned.slice(firstArr, lastArr + 1)) : JSON.parse(cleaned);
  } catch {}
  const list = (Array.isArray(parsed) ? parsed : parsed ? [parsed] : [{ tx: raw || "うん、わかったよ！", gs: "explain" }]).map(expandCompactDirectorItem);
  const lines = list.map(item => enforceLineCoordinateConsistency({
    text: String(item.text || "うん！").trim(),
    reading: String(item.text || "うん").replace(/[\s、。！？!?]/gu, ""),
    gesture: String(item.gesture || "explain"),
    expression: item.expression || "neutral",
    posture: item.posture,
    durationSec: item.durationSec,
    holdSec: item.holdSec,
    beats: item.beats,
    targets: item.targets
  }, message, currentYaw, body.worldState?.avatar?.root?.position));
  mind.recordOutcome(message, lines.map(l => l.text).join(" "), mindSnapshot.reward, { touch: body.touch, action: lines[0]?.gesture });
  return { ok: true, engine: "gemini-ios-direct", lines };
}

/**
 * Direct browser-to-Gemini voice audio stream (1-hop STT + response stream for iOS / standalone IPA)
 */
export async function createDirectBrowserVoiceStream(body, signal) {
  const apiKey = body.apiKey || getClientGeminiApiKey();
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY が未設定です。設定画面（⚙️）で Gemini API キーを入力してください。");
  }
  const audioBase64 = String(body.audioBase64 || "").trim();
  const mimeType = String(body.mimeType || "audio/mp4").split(";")[0].trim() || "audio/mp4";
  const mind = getBrowserMind();
  const historyEntries = Array.isArray(body.priorHistory) ? body.priorHistory.slice(-12) : [];
  const historyStr = historyEntries.length ? `\n会話履歴:\n${JSON.stringify(historyEntries)}` : "";

  const voiceSystemPrompt = `あなたはVRMアバターとしてリアルタイム音声対話する親しみやすいパートナーです。
ユーザーの音声を直接聞いて、文字起こしと返答を1回で最速出力します。
【無音・雑音判定】人の明確な日本語発話がない場合（無音・環境音・クリック音のみ）は、他の文字を一切出さず [SILENCE] とだけ出力してください。
【出力形式（厳守）】
1行目: [u:聞き取ったユーザーの発言]
2行目以降: [ex:neutral|happy|surprised|sad|relaxed|winkLeft|winkRight][gs:neutral|wave|highfive|wink|peace|think|look_up|nod] 自然な日本語の短い返答（1〜3文）。
【表情ルール】基本は必ず [ex:neutral]（無表情・素の顔）を使い、[ex:happy] は本当にすごく面白いときだけごく稀に使ってください。`;

  const models = ["gemini-2.5-flash", "gemini-flash-lite-latest", "gemini-2.0-flash"];
  let upstreamResp = null;
  let lastErr = null;
  for (const model of models) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(apiKey)}`;
      const r = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: voiceSystemPrompt }] },
          contents: [{
            role: "user",
            parts: [
              { text: `${historyStr}\n添付の音声を聞いて、指定形式で即答してください。` },
              { inlineData: { mimeType, data: audioBase64 } }
            ]
          }],
          generationConfig: { temperature: 0.65, maxOutputTokens: 360 }
        })
      });
      if (r.ok && r.body) {
        upstreamResp = r;
        break;
      }
      lastErr = new Error(`Gemini Voice (${model}) HTTP ${r.status}`);
    } catch (e) {
      lastErr = e;
    }
  }
  if (!upstreamResp || !upstreamResp.body) {
    throw lastErr || new Error("Gemini 音声ストリームへの接続に失敗しました。");
  }

  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8");
  const t0 = Date.now();

  const stream = new ReadableStream({
    async start(controller) {
      const sendSse = (eventName, payload) => {
        controller.enqueue(encoder.encode(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`));
      };
      const reader = upstreamResp.body.getReader();
      let sseBuf = "";
      let fullRaw = "";
      let headerParsed = false;
      let userTranscript = "";
      let rawReplyBuf = "";
      let tagsParsed = false;
      let tags = { expression: "neutral", gesture: "neutral", move: "none", tablet: null };
      let pendingText = "";
      let emittedCount = 0;
      const emittedSentences = [];
      let firstTokenMs = null;

      const processReplyChunk = (delta) => {
        rawReplyBuf += delta;
        let textDelta = "";
        if (!tagsParsed) {
          const hasClosing = rawReplyBuf.includes("]");
          if ((hasClosing && !/^\s*(?:\[[^\]]+\]\s*)+(?:\[[^\]]*)?$/.test(rawReplyBuf)) || rawReplyBuf.length > 90) {
            const parsed = parseClientRealtimeTags(rawReplyBuf);
            tags = parsed.tags;
            tagsParsed = true;
            pendingText = parsed.cleanText;
            textDelta = parsed.cleanText;
            if (tags.tablet) sendSse("tablet", tags.tablet);
            sendSse("meta", { tags, ttftMs: firstTokenMs ?? (Date.now() - t0), elapsedMs: Date.now() - t0 });
          }
        } else {
          const clean = String(delta || "").replace(/\[(ex|expression|gs|gesture|mv|move|tb|tablet|act|action)\s*:\s*[a-zA-Z0-9_.,+-]+\]\s*/gi, "");
          pendingText += clean;
          textDelta = clean;
        }
        if (textDelta) sendSse("delta", { text: textDelta });
        const boundaryRe = /([。！？!?|\n]+)/;
        while (true) {
          const m = pendingText.match(boundaryRe);
          if (!m) break;
          const cutIdx = m.index + m[0].length;
          const candidate = pendingText.slice(0, cutIdx).replace(/\|/g, "").trim();
          pendingText = pendingText.slice(cutIdx);
          if (candidate.length >= 2) {
            emittedSentences.push(candidate);
            sendSse("sentence", { index: emittedCount++, text: candidate, tags, elapsedMs: Date.now() - t0 });
          }
        }
      };

      const processLine = (line) => {
        if (!line.startsWith("data:")) return;
        const raw = line.slice(5).trim();
        if (!raw || raw === "[DONE]") return;
        try {
          const parsed = JSON.parse(raw);
          const parts = parsed?.candidates?.[0]?.content?.parts || [];
          for (const p of parts) {
            if (typeof p?.text === "string" && p.text.length > 0 && !p.thought) {
              if (firstTokenMs === null) firstTokenMs = Date.now() - t0;
              fullRaw += p.text;
              if (!headerParsed) {
                if (/^\s*\[SILENCE\]/i.test(fullRaw)) {
                  headerParsed = true;
                  sendSse("silence", { ok: true });
                  return;
                }
                const m = fullRaw.match(/^\s*\[u:([^\]]*)\]\s*([\s\S]*)$/i);
                if (m) {
                  headerParsed = true;
                  userTranscript = m[1].trim();
                  sendSse("transcript", { text: userTranscript, elapsedMs: Date.now() - t0 });
                  if (m[2]) processReplyChunk(m[2]);
                } else if (fullRaw.length > 48 && !fullRaw.includes("[u:") && !fullRaw.startsWith("[S")) {
                  headerParsed = true;
                  processReplyChunk(fullRaw);
                }
              } else {
                processReplyChunk(p.text);
              }
            }
          }
        } catch {}
      };

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          sseBuf += decoder.decode(value, { stream: true });
          const lines = sseBuf.split(/\r?\n/);
          sseBuf = lines.pop() ?? "";
          for (const l of lines) processLine(l);
        }
        if (sseBuf.trim()) {
          for (const l of sseBuf.split(/\r?\n/)) processLine(l);
        }
        if (!headerParsed && fullRaw.trim() && !/\[SILENCE\]/i.test(fullRaw)) {
          processReplyChunk(fullRaw);
        }
        if (!tagsParsed && rawReplyBuf.trim()) {
          const parsed = parseClientRealtimeTags(rawReplyBuf);
          tags = parsed.tags;
          tagsParsed = true;
          pendingText = parsed.cleanText;
          sendSse("meta", { tags, ttftMs: firstTokenMs ?? (Date.now() - t0), elapsedMs: Date.now() - t0 });
          if (pendingText) sendSse("delta", { text: pendingText });
        }
        const rem = pendingText.replace(/\|/g, "").trim();
        if (rem) {
          emittedSentences.push(rem);
          sendSse("sentence", { index: emittedCount++, text: rem, tags, elapsedMs: Date.now() - t0 });
        }
        const fullText = emittedSentences.join(" ").trim();
        if (userTranscript && fullText) {
          const snap = mind.processUserInput(userTranscript);
          mind.recordOutcome(userTranscript, fullText, snap.reward, { action: tags.gesture });
        }
        sendSse("done", {
          transcript: userTranscript,
          fullText,
          sentences: emittedSentences,
          tags,
          ttftMs: firstTokenMs ?? (Date.now() - t0),
          totalMs: Date.now() - t0
        });
      } finally {
        controller.close();
      }
    }
  });

  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream; charset=utf-8" }
  });
}

/**
 * Local/Direct Autonomous ActionPlan generator for `/api/agent/plan` when running on iOS without Node backend
 */
export async function generateDirectBrowserAutonomousPlan(payload) {
  const { state, conversationReply } = payload || {};
  const h = Number(state?.avatar?.height) || 1.6;
  const variations = [
    {
      intent: "周囲を見渡しながら軽く深呼吸をする",
      speech: "ふぅ、いい気分だね。",
      tracks: [
        {
          part: "rightHand",
          frame: "rootLocal",
          keys: [
            { t: 0.0, holdCurrent: true },
            { t: 1.0, position: [0.24, h * 0.72, -0.22] },
            { t: 1.8, position: [0.28, h * 0.76, -0.18] },
            { t: 3.0, holdRest: true }
          ]
        },
        {
          part: "gaze",
          frame: "rootLocal",
          keys: [
            { t: 0.0, position: [0, h * 0.94, -2] },
            { t: 0.9, position: [0.5, h * 0.98, -1.8] },
            { t: 2.0, position: [-0.5, h * 0.94, -1.8] },
            { t: 3.0, position: [0, h * 0.94, -2] }
          ]
        }
      ]
    },
    {
      intent: "考えるように顎へ手を近づけてからうなずく",
      speech: "うーん、次は何しよっか。",
      tracks: [
        {
          part: "rightHand",
          frame: "rootLocal",
          keys: [
            { t: 0, holdCurrent: true },
            { t: 0.8, position: [0.16, h * 0.82, -0.12] },
            { t: 1.5, position: [0.18, h * 0.84, -0.12] },
            { t: 3.0, holdRest: true }
          ]
        },
        {
          part: "head",
          frame: "rootLocal",
          keys: [
            { t: 0, holdCurrent: true },
            { t: 0.9, rotation: [0.06, 0.04, 0.08] },
            { t: 2.0, rotation: [-0.06, 0, 0] },
            { t: 3.0, holdRest: true }
          ]
        }
      ]
    }
  ];
  const choice = variations[Math.floor(Math.random() * variations.length)];
  const plan = {
    planId: `ios-auto-${Date.now()}`,
    baseStateSeq: state?.stateSeq || 1,
    durationSec: 3.0,
    intent: choice.intent,
    speech: payload?.allowSpeech === false ? [] : [{ startSec: 0.35, text: conversationReply || choice.speech, expression: "neutral" }],
    tracks: choice.tracks,
    constraints: { feetPlanted: true }
  };
  return { ok: true, plan, source: "ios-local" };
}
