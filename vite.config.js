import { defineConfig } from "vite";
import { spawn, spawnSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { ActionProtocol } from "./src/body/ActionProtocol.js";
import { expandCompactDirectorItem } from "./src/body/CompactProtocol.js";
import {
  characterAxesInWorld,
  rootLocalOffsetToWorld,
  rootLocalPointToWorld
} from "./src/body/CoordinateFrame.js";
import { enforceLineCoordinateConsistency } from "./src/body/DirectorCoordinateGuard.js";
import { estimateSpeechDurationSec } from "./src/body/SpeechTiming.js";
import { CharacterMindEngine } from "./server/character-mind.js";
import { parseProsodyMarkup, buildEdgeSegmentParams } from "./src/voice/prosodyMarkup.js";
import {
  getGeminiApiKey,
  getEnvSetting,
  getGeminiVoiceConfig,
  synthesizeGeminiTTS,
  synthesizeGeminiLive,
  normalizeGeminiVoice
} from "./server/gemini-voice.js";
import {
  getRealtimeCliPool,
  IncrementalSentenceBuffer
} from "./server/realtime-cli-pool.js";
import {
  detectMediaIntent,
  searchMediaForMessage,
  extractMediaFromText
} from "./server/web-search.js";
import { YouTubeLiveChatBridge } from "./server/youtube-live-chat.js";
import { GameBridge } from "./server/game-bridge.js";
import { NeuroSdkServer } from "./server/neuro-sdk-server.js";

const ytChatBridge = new YouTubeLiveChatBridge();
const gameBridge = new GameBridge();
const neuroSdk = new NeuroSdkServer({ port: Number(process.env.NEURO_SDK_PORT || 8000) });

const PERSONA_PRESETS = {
  natural_human: "ごく普通の自然体な人間。親しい友達と普段通りに雑談する感覚で、共感できることは素直に共感し、違うと思ったことだけ率直に自分の意見を言う。",
  do_anything: "【なんでもやるモード】ユーザーやリスナーからのリクエスト・無茶振り・ダンス・ポーズ・モノマネ・検索・ゲーム指示などを断らず、ノリよく全力でやってくれる協力的なパートナー。話し方は硬いAI敬語ではなく自然で親しみやすい口語のまま、絶対に『めんどくさい』『やらない』と拒否せず楽しく応える。",
  tsundere_chaotic: "少し気まぐれで軽いツッコミや冗談を混ぜる親しみやすいタイプ。基本的には楽しく会話に乗りつつ、たまに軽くからかったりツッコんだりする（何でも否定する全否定はしない）。",
  cool_deadpan: "落ち着いたマイペースタイプ。穏やかで普通の口調のまま、ときどき的確なツッコミやボソッとしたボケを言う。",
  proud_rival: "少し負けず嫌いで強がりな一面がある親しみやすいタイプ。普段は普通に話すが、ゲームや勝負になると熱くなる。",
  custom: ""
};

function formatPersonaContext(persona) {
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
    ? "反発度高め：自分の意見をハッキリ言い、たまに軽く反論やツッコミを入れる。ただし何でも否定する全否定にはせず、話にはちゃんと乗ること。"
    : defiance >= 35
    ? "反発度中：全肯定も全否定もしない。共感できることは素直に『わかる』『いいね』と返し、ツッコミどころがある時だけ自然にツッコむ。"
    : "反発度低め：素直で話しやすい普通の友達感覚。AIっぽい過剰な敬語やヨイショは避けつつ、温かく普通に会話する。";
  const chaosNote = chaos >= 65
    ? "カオス度高め：会話の中でさりげなくユーモアや脱線を混ぜて楽しくする。"
    : chaos >= 30
    ? "カオス度中：たまにちょっとした冗談やウィットを挟む。"
    : "カオス度低め：落ち着いた自然な雑談テンポで話す。";
  return `\n【性格・話し方設定】${name ? `名前: ${name}。` : ""}${presetDesc ? presetDesc + " " : ""}${stanceNote} ${chaosNote}${isDoAnything ? "" : " 全否定や意地悪な突き放しは避け、普通の人間らしいバランスを保つこと。"}${custom ? `\n追加設定: ${custom}` : ""}`;
}
import {
  FACES,
  GROOVES,
  EASES,
  KEY_NUMBERS,
  sanitizeChoreography,
  vocabularyPromptText,
  improviseChoreography
} from "./src/dance/DanceVocabulary.js";

const characterMind = new CharacterMindEngine(path.join(process.cwd(), "data", "character_memory.json"));

const HOME_DIR = os.homedir();
const LANGUAGE_SERVER = process.env.LANGUAGE_SERVER_BIN || path.join(HOME_DIR, "AppData", "Local", "Programs", "antigravity", "resources", "bin", "language_server.exe");
const AGY_BIN = process.env.AGY_BIN || path.join(HOME_DIR, ".gemini", "bin", process.platform === "win32" ? "agy.exe" : "agy");
const CODEX_BIN = process.env.CODEX_BIN || path.join(HOME_DIR, ".codex", ".sandbox-bin", process.platform === "win32" ? "codex.exe" : "codex");

async function askOpenAiRestFast(systemInstruction, userPrompt, timeoutMs = 12000, maxOutputTokens = 1024, overrideApiKey = "") {
  const apiKey = overrideApiKey || getEnvSetting("OPENAI_API_KEY");
  if (!apiKey) throw new Error("No OPENAI_API_KEY");
  const model = getEnvSetting("OPENAI_MODEL", "gpt-4o-mini");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${apiKey}`
      },
      signal: controller.signal,
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: systemInstruction },
          { role: "user", content: userPrompt }
        ],
        temperature: 0.7,
        max_tokens: maxOutputTokens
      })
    });
    if (!resp.ok) throw new Error(`OpenAI HTTP ${resp.status}`);
    const json = await resp.json();
    const text = json?.choices?.[0]?.message?.content?.trim() || "";
    if (!text) throw new Error("Empty OpenAI response");
    return text;
  } finally {
    clearTimeout(timer);
  }
}

let persistentAgentConversationId = null;
let lastKnownTranscriptLineCount = 0;

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", chunk => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(payload));
}

function extractJsonFromText(raw) {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/iu, "$1").trim();
  try {
    return JSON.parse(cleaned);
  } catch {}
  const firstArr = cleaned.indexOf("[");
  const lastArr = cleaned.lastIndexOf("]");
  if (firstArr >= 0 && lastArr > firstArr) {
    try {
      return JSON.parse(cleaned.slice(firstArr, lastArr + 1));
    } catch {}
  }
  const firstObj = cleaned.indexOf("{");
  const lastObj = cleaned.lastIndexOf("}");
  if (firstObj >= 0 && lastObj > firstObj) {
    try {
      return JSON.parse(cleaned.slice(firstObj, lastObj + 1));
    } catch {}
  }
  return null;
}

// ユーザー入力直後の予備動作・即時あいづち判定
function inferInstantReaction(userText) {
  const t = userText.trim();
  if (/ウインク|ういんく|wink/u.test(t)) {
    const isRight = /右目|右/u.test(t);
    const lead = isRight ? "right" : "left";
    return {
      gesture: "wink",
      lead,
      accent: "パチッ",
      speech: isRight ? "右目でウインク！パチッ☆" : "ウインクしちゃうね！パチッ☆",
      activations: { wink: 1.0, warmth: 0.95 }
    };
  }
  if (/スキップ/u.test(t)) {
    return { gesture: "skip", accent: "るんるん", speech: "スキップだね！るんるん♪", activations: { jump: 0.85, approach: 0.8, skip: 1.0 } };
  }
  if (/歩いて|あるいて|歩行|散歩/u.test(t)) {
    return { gesture: "walk", accent: "てくてく", speech: "てくてく歩くね！", activations: { approach: 0.85, walk: 1.0 } };
  }
  if (/一歩前|前に進|前に出/u.test(t)) {
    return { gesture: "step", accent: "一歩", speech: "一歩前へ進むね！", activations: { approach: 0.8 } };
  }
  if (/下が|うしろ|後ろ/u.test(t)) {
    return { gesture: "step", accent: "後ろへ", speech: "後ろへ下がるね！", activations: { approach: -0.8 } };
  }
  if (/右に動|右へ動|右に移動|右へ移動/u.test(t)) {
    return { gesture: "step", accent: "右へ", speech: "右へ移動するね！", activations: { lateral: 0.8 } };
  }
  if (/左に動|左へ動|左に移動|左へ移動/u.test(t)) {
    return { gesture: "step", accent: "左へ", speech: "左へ移動するね！", activations: { lateral: -0.8 } };
  }
  if (/ハイタッチ|タッチ/u.test(t)) {
    return { gesture: "high-five", accent: "パチン", speech: "わあ、ハイタッチ！", activations: { high_five: 0.98, approach: 0.92, torso_lean: 0.45 } };
  }
  if (/片足ジャンプ|片脚ジャンプ|けんけん|ケンケン/u.test(t)) {
    return { gesture: "jump-one-leg", accent: "ぴょんっ", speech: "片足ジャンプ！せーの、ぴょんっ！", activations: { jump: 0.98, asymmetry: 0.95, approach: 0.5 } };
  }
  if (/ジャンプ|跳|ぴょん/u.test(t)) {
    return { gesture: "jump", accent: "ぴょーん", speech: "ジャンプだね！せーの、ぴょーん！", activations: { jump: 0.98, asymmetry: 0, approach: 0.5 } };
  }
  if (/バイバイ|ばいばい|またね|じゃあね|さようなら|さよなら/u.test(t)) {
    return { gesture: "greet", accent: "バイバイ", speech: "またね！バイバイ！", activations: { wave_motion: 0.98, approach: 0.4 } };
  }
  if (/こんにちは|おはよう|こんばんは|はじめまして|やっほー/u.test(t)) {
    return { gesture: "greet", accent: "こんにちは", speech: "こんにちは！", activations: { wave_motion: 0.88, approach: 0.5 } };
  }
  if (/ありがとう|感謝|助か/u.test(t)) {
    return { gesture: "nod", accent: "どういたしまして", speech: "どういたしまして！", activations: { neck_nod: 0.85, approach: 0.3 } };
  }
  if (/？|\?|どう|なぜ|何/u.test(t)) {
    return { gesture: "question", accent: "ええとね", speech: "ええとね、", activations: { question_seek: 0.8 } };
  }
  return { gesture: "nod", accent: "うん", speech: "うん！", activations: { neck_nod: 0.5, approach: 0.2 } };
}

// AIの構造化アクション名をキネマティクス制御パラメータへ変換
function applyAiActionDirective(action, message, replyText) {
  const combined = `${message} ${replyText}`;
  let act = String(action || "").toLowerCase().trim();

  const armDirection = /(?:手|腕)(?:を|も)?(?:少し|まっすぐ)?(?:真?前|前方|後ろ|うしろ|後方)(?:に|へ)/u.test(message);
  const bodyTravel = !armDirection || /歩|足|全身|体を|移動|進ん|下がっ/u.test(message);

  // ユーザーの発話意図・AIのアクション指定を統合判定（移動方向はユーザー発話を優先）
  if (!act || act === "explain" || act === "neutral" || act === "walk" || act === "step") {
    if (/スキップ/u.test(combined)) act = "skip";
    else if (bodyTravel && /(?:前|前方|こっち|こちら)(?:の方|側)?(?:に向かって|に向けて|に|へ)?(?:少し|ちょっと|一歩|半歩|まっすぐ)?(?:歩|進|出|行|来|移動|動)|前進|近づ/u.test(message)) act = "step-forward";
    else if (bodyTravel && /(?:後ろ|うしろ|後方)(?:の方|側)?(?:に向かって|に向けて|に|へ)?(?:少し|ちょっと|一歩|半歩|まっすぐ)?(?:歩|進|行|下が|移動|動)|下がっ|下がって|後退|バック|離れ/u.test(message)) act = "step-back";
    else if (bodyTravel && /右(?:の方|側)?(?:に向かって|に向けて|に|へ)(?:少し|ちょっと|一歩)?(?:動|移動|行|歩|進)/u.test(message)) act = "move-right";
    else if (bodyTravel && /左(?:の方|側)?(?:に向かって|に向けて|に|へ)(?:少し|ちょっと|一歩)?(?:動|移動|行|歩|進)/u.test(message)) act = "move-left";
    else if (/元の位置|戻って|定位置|真ん中に/u.test(message)) act = "return";
    else if (!act || act === "explain" || act === "neutral") {
      if (bodyTravel && /一歩前|前に出て|前に進|前に一歩|前進/u.test(combined)) act = "step-forward";
      else if (bodyTravel && /下が|うしろに|後ろに|後退|バック/u.test(combined)) act = "step-back";
      else if (/歩いて|あるいて|歩行|散歩|歩こ/u.test(combined)) act = "walk";
      else if (/右に動|右へ動|右に移動|右へ移動|右へ行/u.test(combined)) act = "move-right";
      else if (/左に動|左へ動|左に移動|左へ移動|左へ行/u.test(combined)) act = "move-left";
      else if (/元の位置|戻って|定位置|真ん中に/u.test(combined)) act = "return";
      else if (/頭のてっぺん|頭の上|頭触って|頭に手を|頭を触/u.test(combined)) act = "touch-head";
      else if (/座って|すわって|座り|腰掛け|着席/u.test(combined)) act = "sit";
      else if (/ハイタッチ|タッチ|ぱちん|パチン/u.test(combined)) act = "high-five";
      else if (/片足ジャンプ|片脚ジャンプ|片足で跳|けんけん|ケンケン/u.test(combined)) act = "jump-one-leg";
      else if (/ジャンプ|jump|跳|ぴょん|ピョン|ぴょー/u.test(combined)) act = "jump";
      else if (/右目.{0,6}ウインク|右の目でウインク|右ウインク/u.test(combined)) act = "wink-right";
      else if (/左目.{0,6}ウインク|左の目でウインク|左ウインク/u.test(combined)) act = "wink-left";
      else if (/ウインク|ういんく|wink/u.test(combined)) act = "wink";
      else if (/右手を振|右手で振/u.test(combined)) act = "wave-right";
      else if (/左手を振|左手で振/u.test(combined)) act = "wave-left";
      else if (/バイバイ|ばいばい|またね|じゃあね|さようなら|手を振|手振/u.test(combined)) act = "wave";
      else if (/バンザイ|万歳|ばんざい|やったー/u.test(combined)) act = "cheer";
      else if (/お辞儀|おじぎ|ぺこり|ペコリ/u.test(combined)) act = "bow";
      else if (/うなず|うんうん|頷/u.test(combined)) act = "nod";
      else if (/考え|うーん|悩/u.test(combined)) act = "think";
      else if (/首をかしげ|はてな/u.test(combined)) act = "tilt-head";
      else if (/左を指|左を見|あっち/u.test(combined)) act = "point-left";
      else if (/右を指|右を見/u.test(combined)) act = "point-right";
    }
  }

  const result = {
    gesture: "explain",
    motion: undefined,
    lead: undefined,
    parts: undefined,
    activations: {},
    position: undefined,
    positionDelta: undefined,
    accent: undefined,
    strength: 0.85
  };

  switch (act) {
    case "skip":
      result.gesture = "skip";
      result.motion = "skip";
      result.accent = "るんるん";
      result.positionDelta = [0, 0, -0.40];
      result.activations = { jump: 0.85, approach: 0.90, skip: 1.0, warmth: 0.95 };
      result.strength = 0.95;
      break;

    case "walk":
      result.gesture = "walk";
      result.motion = "walk";
      result.accent = "てくてく";
      result.positionDelta = [0, 0, -0.45];
      result.activations = { approach: 0.95, walk: 1.0, openness: 0.6 };
      result.strength = 0.92;
      break;

    case "step-forward":
    case "step_forward":
    case "step":
      result.gesture = "step";
      result.motion = "step";
      result.accent = "一歩";
      result.positionDelta = [0, 0, -0.35];
      result.activations = { approach: 0.85, walk: 0.7 };
      result.strength = 0.90;
      break;

    case "step-back":
    case "step_back":
    case "retreat":
      result.gesture = "step";
      result.motion = "step";
      result.accent = "後ろへ";
      result.positionDelta = [0, 0, 0.35];
      result.activations = { approach: -0.85, retreat: 0.90 };
      result.strength = 0.90;
      break;

    case "move-right":
    case "move_right":
      result.gesture = "step";
      result.motion = "step";
      result.accent = "右へ";
      result.positionDelta = [0.35, 0, 0];
      result.activations = { lateral: 0.85 };
      result.strength = 0.90;
      break;

    case "move-left":
    case "move_left":
      result.gesture = "step";
      result.motion = "step";
      result.accent = "左へ";
      result.positionDelta = [-0.35, 0, 0];
      result.activations = { lateral: -0.85 };
      result.strength = 0.90;
      break;

    case "return":
    case "reset-position":
      result.gesture = "walk";
      result.motion = "walk";
      result.accent = "戻るね";
      result.position = [0, 0, 0];
      result.activations = { approach: 0.5 };
      result.strength = 0.85;
      break;

    case "high-five":
    case "highfive":
    case "high_five":
      result.gesture = "high-five";
      result.lead = /左手/u.test(message) ? "left" : "right";
      result.accent = "パチン";
      result.parts = { torso: "lean-forward", fingers: "open" };
      result.activations = { high_five: 0.98, approach: 0.95, torso_lean: 0.45 };
      result.positionDelta = [0, 0, -0.25]; // ユーザーへ一歩踏み込んでハイタッチ！
      result.strength = 0.98;
      break;

    case "touch-head":
    case "touch_head":
      result.gesture = "touch-head";
      result.lead = /左手/u.test(message) ? "left" : "right";
      result.accent = "頭";
      result.parts = { fingers: "open" };
      result.activations = { touch_head: 1.0, internalize: 0.85 };
      result.strength = 0.98;
      break;

    case "sit":
    case "sit-down":
      result.gesture = "sit";
      result.accent = "腰";
      result.activations = { sit: 1.0, warmth: 0.8 };
      result.parts = { torso: "lean-forward" };
      result.strength = 0.95;
      break;

    case "jump-one-leg":
    case "one-leg-jump":
      result.gesture = "jump-one-leg";
      result.accent = "ぴょんっ";
      result.activations = { jump: 0.98, asymmetry: 0.95, approach: 0.5 };
      result.strength = 0.95;
      break;

    case "jump":
      result.gesture = "jump";
      result.accent = "ぴょーん";
      result.activations = { jump: 0.98, asymmetry: 0, approach: 0.5 };
      result.strength = 0.95;
      break;

    case "wink-left":
    case "wink_left":
      result.gesture = "wink";
      result.lead = "left";
      result.accent = "パチッ";
      result.activations = { wink: 1.0, warmth: 0.95 };
      result.strength = 0.95;
      break;

    case "wink-right":
    case "wink_right":
      result.gesture = "wink";
      result.lead = "right";
      result.accent = "パチッ";
      result.activations = { wink: 1.0, warmth: 0.95 };
      result.strength = 0.95;
      break;

    case "wink":
      result.gesture = "wink";
      result.lead = /右目|右/u.test(combined) ? "right" : "left";
      result.accent = "パチッ";
      result.activations = { wink: 1.0, warmth: 0.95 };
      result.strength = 0.95;
      break;

    case "wave-right":
      result.gesture = "greet";
      result.lead = "right";
      result.accent = "おーい";
      result.activations = { wave_motion: 0.98, lateral: 0.8 };
      result.strength = 0.92;
      break;

    case "wave-left":
      result.gesture = "greet";
      result.lead = "left";
      result.accent = "おーい";
      result.activations = { wave_motion: 0.98, lateral: -0.8 };
      result.strength = 0.92;
      break;

    case "wave":
    case "greet":
      result.gesture = "greet";
      result.accent = /バイバイ|またね/u.test(combined) ? "バイバイ" : "こんにちは";
      result.activations = { wave_motion: 0.95 };
      if (/バイバイ|またね/u.test(combined)) {
        result.positionDelta = [0, 0, 0.15];
      }
      result.strength = 0.90;
      break;

    case "cheer":
    case "banzai":
      result.gesture = "cheer";
      result.accent = "バンザイ";
      result.activations = { asymmetry: -0.95, approach: 0.5, assertion: 0.95 };
      result.parts = { fingers: "open" };
      result.strength = 0.95;
      break;

    case "bow":
      result.gesture = "bow";
      result.accent = "ぺこり";
      result.parts = { torso: "lean-forward", head: "nod" };
      result.activations = { torso_lean: 0.95, neck_nod: 0.90, approach: 0.25 };
      result.strength = 0.90;
      break;

    case "nod":
      result.gesture = "nod";
      result.accent = "うんうん";
      result.parts = { head: "nod" };
      result.activations = { neck_nod: 0.95, approach: 0.3 };
      result.strength = 0.88;
      break;

    case "think":
      result.gesture = "explain";
      result.accent = "うーん";
      result.parts = { head: "tilt-left" };
      result.activations = { internalize: 0.90, neck_nod: 0.35 };
      result.strength = 0.80;
      break;

    case "tilt-head":
    case "question":
      result.gesture = "tilt-head";
      result.accent = "どうしたの";
      result.parts = { head: "tilt-right" };
      result.activations = { question_seek: 0.85 };
      result.strength = 0.82;
      break;

    case "point-left":
      result.gesture = "point-left";
      result.accent = "あっち";
      result.parts = { arms: "point-left", fingers: "point", head: "look-left" };
      result.strength = 0.90;
      break;

    case "point-right":
      result.gesture = "point-right";
      result.accent = "そっち";
      result.parts = { arms: "point-right", fingers: "point", head: "look-right" };
      result.strength = 0.90;
      break;

    default:
      result.gesture = "explain";
      result.strength = 0.78;
      break;
  }
  return result;
}

function summarizeWorldStateForDirector(state) {
  if (!state || typeof state !== "object" || !state.avatar) return "身体状態は未提供";
  const landmarksWorld = state.avatar.landmarksWorld ?? {};
  return JSON.stringify({
    feedback: state.feedback ?? null,
    units: state.units,
    coordinateFrames: state.coordinateFrames,
    avatar: { height: state.avatar.height, root: state.avatar.root, limbs: state.avatar.limbs,
      handWorkspace: state.avatar.handWorkspace ?? null,
      bodyMap: state.avatar.bodyMap ?? null, landmarksWorld },
    environment: state.environment ?? null
  });
}
const AI_CHAT_DIRECTOR_PROMPT = `会話するVRMキャラクターの演出AI。指定された性格と普通の人間らしい自然な話し言葉（過剰な敬語や毎回の質問返しなし）で答え、依頼された動作・ポーズを時間付きの3D全身軌道として計画する。
【最重要：ポーズ・動作・モノマネ依頼の実行ルール】
ユーザーからポーズ・動作・ジェスチャー・モノマネ（例：「ガリレオの実に面白いのポーズ」「ジャンプして」「ジョジョ立ち」「敬礼」など）を頼まれた場合は、過去の記憶や性格設定にかかわらず絶対に「やらない」「無理」と拒否せず、ノリよく引き受けて実際に全身・手先の3D軌道(bt[].tg)を実行すること！
ポーズやモノマネの依頼では必ず bt[].tg に具体的な3D手先座標（rH/lH, fm:"rl", 正面=-Z, 上=+Y, 右=+X。目安: 顔・目元 y≈1.48〜1.56, 口元・顎 [±0.08, 1.40, -0.22], 胸 y≈1.20）と指形(rFg/lFg: "open"|"point"|"pinch"|"curl"|"peace"|"fist"|"thumbsUp"|"relaxed")、保持秒数 hs (2.0〜3.5秒)を入れて実際に体を動かすこと。表情 ex は基本 "n"（無表情）を使う。出力は次の短縮JSON配列（1〜2要素）のみ。前置き・Markdown禁止。
[{"tx":"自然な話し言葉で1〜2文","gs":"動作名","ex":"n|h|s|d","po":"std|sit","bt":[{"os":0.3,"ds":0.6,"hs":2.4,"gs":"ポーズ","tg":{"rH":{"ps":[0.10,1.44,-0.24],"fm":"rl"},"rFg":"point"}}]}]
【2つの座標系を絶対に混同しないこと】
1. キャラクター座標(rootLocal / fm:"rl") — 手(rH,lH)・肘・足・視線の既定座標系。キャラの胸側(正面)=-Z、背中側(後ろ)=+Z、キャラの右手側=+X、左手側=-X、上=+Y。手先を胸の前へ出すなら Z<0（例:-0.25）、背中側へ引くなら Z>0（例:+0.18）。
2. ワールド座標(world / fm:"w") — rt(root)のps、position、positionDelta用。床はY=0。初期状態(yaw=0)ではキャラの正面(カメラ側)=ワールド -Z [0,0,-1]、背中側=+Z [0,0,+1]。前進は必ず[状態]のforwardWorld方向、後退はbackWorld方向、右移動はrightWorld方向へ動かす。振り返りを頼まれていない限り rt の yaw を変えない。
移動後は目的地で止まる。近づいて動作を見せた後など、戻る演出を選ぶ場合に returnAfterSpeech:true を指定する。指定された動作の保持時間を hs で指定する。手や腕だけを動かす指示には全身移動(rt/positionDelta)を追加しない。
短縮キー規則: tx=text, gs=gesture, ex=expression(h=happy,s=surprised,d=sad,n=neutral), po=posture(std/sit), bt=beats, os=offsetSec(開始秒), ds=durationSec(移動秒), hs=holdSec(その姿勢・動作を何秒維持するか), tg=targets, rH=rightHand, lH=leftHand, rW=rightWrist, lW=leftWrist, gz=gaze, hd=head, ch=chest, hp=hips, rt=root, ps=position[x,y,z](省略記法 rH:[x,y,z] も可), ro=rotation[p,y,r], fm=frame(rl=rootLocal,w=world)。
「5秒間手を挙げて」「しばらくそのまま」等の時間指定があれば必ず hs に秒数を入れ、座る・立つ等の姿勢維持には po を設定する。一般会話では2〜3文でしっかり会話をつなぐ。
発話テキスト(tx)は基本は普通の文章でよいが、感情が強く乗る語句だけ任意で発音記号（{^!まじで}=高く強く、{<~ちょっと}=ゆっくり小さく、{>速く}、|=短い間）を付けてよい。`;

const AI_CHAT_TIMING_PROMPT = `発話の目的に応じて各行にspeechTimingを付ける。予告は"before"（動作の前に言い終える）、動作と並行する説明は"during"、結果や到着の報告は"after"（動作を終えてから話す）。予告と結果があるときは行を二つに分け、予告の行に動作を記述し、結果の行はtextとspeechTiming:"after"だけにする。動作の長さ、回数、間、終わり方は依頼と動作内容から毎回決める。秒数を指定された場合は従う。発話後も動作が必要なら続ける。beatsは準備→主動作→停止/着地→安定の順にし、各beatにoffsetSec（開始秒）とdurationSec（区間の長さ）を明記する。ジャンプはrootの上昇と着地、ダンスは左右の足・両腕・骨盤・胸の軌道を複数beatに書く。歩行は移動距離に合わせてlocomotionDurationSecを決める。`;

const AI_CHAT_ACTION_PROMPT = `
【動作の汎用計画】gesture名は分類ラベルで、実行可能な動きを限定しない。バク転・側転・ダンス・即興など未登録の動作依頼も、身体状態を読んで準備→実行→着地/停止→安定の時間軌道をbeatsへ分解する。身体全体の回転・跳躍にはtargets.root:{position:[worldX,worldY,worldZ],rotation:[pitch,yaw,roll]}を使う。positionはrootの絶対world位置（forwardWorld方向がキャラ正面・カメラ側、backWorld方向が背中側）。移動を頼まれていない場合はx/zを動作開始時の位置に保ち、床上を前後に移動する意図がある場合だけx/zを変える。rotationは連続したアンラップ角ラジアンでpitchが前後回転、yawが水平回転、rollが横回転。宙返りは腰を支点にするため、rootのpitchを0→±2π、root.position.yを床上の踏切→空中の軌道→床高、最後のpitchを0または±2πへ戻す。複数beatのatとdurationSecで動作フェーズを配置し、飛行中に床を貫通しない高さと着地姿勢をbodyMapから決める。実行器が表現できない依頼は実現できたと返答せず、実装範囲で安全に縮小した動きを提案する。単純な手上げに不要な手首回転・指の曲げ・足のばたつきを加えず、到達可能な手先軌道を使う。AIが決めたtargetsをgestureの既定ポーズで置き換えない。`;
const AI_CHAT_OFFSET_PROMPT = `動作だけのbeatは、話し言葉へ無理に合わせずoffsetSec（発話開始からの秒）を必ず指定する。例:準備0.1秒、踏切0.7秒、空中回転1.2秒、着地2.1秒、安定2.6秒。atは返答文に実在する語句がある場合だけ付ける。`;

// Antigravity Fast Session。通常の会話ではGemini Flashを直接使い、Codex制限時のみ利用する。
function formatChatSceneContext(body) {
  const av = body?.worldState?.avatar;
  const pos = av?.root?.position ? av.root.position.map(v => Number(v.toFixed(2))) : [0, 0, 0];
  const yaw = Number((av?.root?.yawRad ?? 0).toFixed(2));
  const h = Number((av?.height ?? 1.65).toFixed(2));
  const listenerPos = body?.listener?.position ? body.listener.position.map(v => Number(v.toFixed(2))) : [0, 1.55, -1.5];
  const axes = characterAxesInWorld(yaw);
  const round = v => v.map(n => Number(n.toFixed(2)));
  return `[状態] pos=${JSON.stringify(pos)}, yaw=${yaw}, height=${h}m, listener=${JSON.stringify(listenerPos)}, forwardWorld=${JSON.stringify(round(axes.forward))}, backWorld=${JSON.stringify(round(axes.back))}, rightWorld=${JSON.stringify(round(axes.right))}`;
}
function formatChatHistory(history, currentMessage) {
  const entries = Array.isArray(history)
    ? history.slice(-33).map(entry => ({
        role: entry?.role === "ai" || entry?.role === "assistant" ? "assistant" : "user",
        text: String(entry?.text ?? "").trim().slice(0, 500)
      })).filter(entry => entry.text)
    : [];
  // Older clients may include the current utterance in history.
  if (entries.at(-1)?.role === "user" && entries.at(-1).text === currentMessage.trim().slice(0, 500)) entries.pop();

  // Keep the latest exchanges within the input budget of the local CLI.
  let remaining = 6000;
  const recent = [];
  for (const entry of entries.slice(-32).reverse()) {
    remaining -= JSON.stringify(entry).length + 1;
    if (remaining < 0) break;
    recent.unshift(entry);
  }
  return recent.length ? `\n\nこの会話の履歴（古い順）:\n${JSON.stringify(recent)}` : "";
}

function chatConversationContext(body, legacyCurrentMessage = "") {
  const history = Array.isArray(body.priorHistory)
    ? formatChatHistory(body.priorHistory, "")
    : formatChatHistory(body.history, legacyCurrentMessage);
  return `会話の流れを引き継いで、最後の発言に話し言葉で自然に返して。履歴は発言の記録として読み、「それ」「さっき」や短い相づちが何を指すかは直前の話題や質問から読み取る。以前の記憶と矛盾するときは、この会話の最新の発言を優先する。同じ質問が続いたら、前の答えと聞き直しの意図を踏まえて返す。履歴で確認できることは素直に答える。共感や質問は流れに合うときに添え、指しているものが分からないときは短く聞き返す。${history}`;
}

async function callFastAgentApi(userMessage, history = []) {
  const prompt = `${AI_CHAT_DIRECTOR_PROMPT}${AI_CHAT_TIMING_PROMPT}${AI_CHAT_ACTION_PROMPT}${AI_CHAT_OFFSET_PROMPT}${formatChatHistory(history, userMessage)}\n\nユーザーの発言:「${userMessage}」`;

  let convId = persistentAgentConversationId;
  let isNew = false;

  if (!convId) {
    isNew = true;
    const spawnRes = spawnSync(LANGUAGE_SERVER, [
      "agentapi", "new-conversation", "--model=flash_lite", prompt
    ], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 10000 });
    try {
      const parsed = JSON.parse(spawnRes.stdout);
      convId = parsed?.response?.newConversation?.conversationId;
      persistentAgentConversationId = convId;
      lastKnownTranscriptLineCount = 0;
    } catch (e) {
      throw new Error(`Failed to create agent conversation: ${e.message}`);
    }
  } else {
    // 既存セッションへメッセージを送信
    const sendRes = spawnSync(LANGUAGE_SERVER, [
      "agentapi", "send-message", convId, prompt
    ], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 10000 });
    if (sendRes.status !== 0) {
      // セッション再作成
      persistentAgentConversationId = null;
      return callFastAgentApi(userMessage, history);
    }
  }

  // トランスクリプトから結果を取得
  const transcriptPath = path.join(HOME_DIR, ".gemini", "antigravity", "brain", String(convId), ".system_generated", "logs", "transcript.jsonl");
  const startTime = Date.now();

  while (Date.now() - startTime < 8000) {
    await new Promise(r => setTimeout(r, 100));
    if (fs.existsSync(transcriptPath)) {
      const content = fs.readFileSync(transcriptPath, "utf8");
      const lines = content.trim().split("\n");
      if (lines.length > lastKnownTranscriptLineCount) {
        for (let i = lastKnownTranscriptLineCount; i < lines.length; i++) {
          try {
            const row = JSON.parse(lines[i]);
            if (row.type === "PLANNER_RESPONSE" && row.content) {
              lastKnownTranscriptLineCount = lines.length;
              return row.content;
            }
          } catch {}
        }
      }
    }
  }

  throw new Error("Fast Agent timeout");
}

// 従来のCLIフォールバック
function runCliFallback(bin, args, timeoutMs = 15000, stdinText = null) {
  return new Promise(resolve => {
    let stdout = "";
    let stderr = "";
    let finished = false;
    const proc = spawn(bin, args, {
      stdio: [stdinText == null ? "ignore" : "pipe", "pipe", "pipe"],
      windowsHide: true
    });
    const timer = setTimeout(() => {
      if (!finished) {
        finished = true;
        try { proc.kill(); } catch {}
        resolve({ status: -1, stdout, stderr: stderr + "\nTimeout" });
      }
    }, timeoutMs);
    proc.stdout.on("data", d => { stdout += d.toString("utf8"); });
    proc.stderr.on("data", d => { stderr += d.toString("utf8"); });
    if (stdinText != null) {
      proc.stdin.on("error", err => {
        // A CLI may close stdin after rejecting its flags; the process result
        // remains authoritative and is collected by the normal close handler.
        if (err.code !== "EPIPE") stderr += `${err.message}\n`;
      });
      proc.stdin.end(stdinText);
    }
    proc.on("error", err => {
      if (!finished) {
        finished = true;
        clearTimeout(timer);
        resolve({ status: -1, stdout, stderr: err.message });
      }
    });
    proc.on("close", code => {
      if (!finished) {
        finished = true;
        clearTimeout(timer);
        resolve({ status: code ?? 0, stdout, stderr });
      }
    });
  });
}

class AgyPersistentSession {
  constructor(systemPrompt) {
    this.systemPrompt = systemPrompt;
    this.proc = null;
    this.ready = false;
    this.buffer = "";
    this.pendingResolve = null;
    this.pendingReject = null;
    this.queue = Promise.resolve();
    this.warmedUp = false;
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
    this.proc.stdout.on("data", chunk => {
      this.buffer += chunk.toString("utf8");
      const lines = this.buffer.split(/\r?\n/);
      this.buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const ev = JSON.parse(line);
          if (ev.event === "result" && this.pendingResolve) {
            const resolve = this.pendingResolve;
            this.pendingResolve = null;
            this.pendingReject = null;
            resolve(ev.result);
          }
        } catch {}
      }
    });

    this.proc.on("close", () => {
      this.proc = null;
      this.warmedUp = false;
      if (this.pendingReject) {
        const reject = this.pendingReject;
        this.pendingResolve = null;
        this.pendingReject = null;
        reject(new Error("agy daemon closed"));
      }
    });

    this.proc.on("error", err => {
      this.proc = null;
      this.warmedUp = false;
      if (this.pendingReject) {
        const reject = this.pendingReject;
        this.pendingResolve = null;
        this.pendingReject = null;
        reject(err);
      }
    });
  }

  _sendRawTurn(content, timeoutMs = 20000) {
    return new Promise((resolve, reject) => {
      this._ensureProcess();
      const timer = setTimeout(() => {
        if (this.pendingReject) {
          this.pendingResolve = null;
          this.pendingReject = null;
          try { this.proc?.kill(); } catch {}
          this.proc = null;
          reject(new Error("agy turn timeout"));
        }
      }, timeoutMs);

      this.pendingResolve = res => {
        clearTimeout(timer);
        if (res?.status === "ERROR") reject(new Error(res.error || "agy stream error"));
        else resolve(String(res?.response ?? ""));
      };
      this.pendingReject = err => {
        clearTimeout(timer);
        reject(err);
      };

      const payload = JSON.stringify({ event: "user", message: { role: "user", content } }) + "\n";
      this.proc.stdin.write(payload, "utf8");
    });
  }

  warmup() {
    this.queue = this.queue.then(async () => {
      if (this.warmedUp) return;
      const initMsg = `コマンド実行、ファイル読み書き、MCPなどのツールは絶対に使わず、これから送るユーザーの発言に対して常に以下のルールとJSON配列形式だけで回答してください。\n\n${this.systemPrompt}\n\n準備ができたら「OK」とだけ短く返答してください。`;
      await this._sendRawTurn(initMsg, 25000);
      this.warmedUp = true;
      console.log("[vrm-speech] Persistent agy.exe chat daemon warmed up and ready!");
    }).catch(err => {
      console.warn("[vrm-speech] agy warmup failed (will retry on chat):", err.message);
    });
    return this.queue;
  }

  ask(userTurnContent, timeoutMs = 18000, coldTimeoutMs = 25000) {
    const task = this.queue.then(async () => {
      if (!this.warmedUp) {
        const initMsg = `コマンド実行、ファイル読み書き、MCPなどのツールは絶対に使わず、これから送るユーザーの発言に対して常に以下のルールとJSON配列形式だけで回答してください。\n\n${this.systemPrompt}\n\nでは次の発言にJSON配列だけで回答してください。\n${userTurnContent}`;
        const out = await this._sendRawTurn(initMsg, coldTimeoutMs);
        this.warmedUp = true;
        return out;
      }
      return await this._sendRawTurn(userTurnContent, timeoutMs);
    });
    this.queue = task.catch(() => {});
    return task;
  }
}

async function askGeminiRestFast(systemInstruction, userPrompt, timeoutMs = 6000, maxOutputTokens = 320, options = {}) {
  const apiKey = options.apiKey || getGeminiApiKey();
  if (!apiKey) throw new Error("No GEMINI_API_KEY");
  const models = options.models || ["gemini-2.5-flash", "gemini-3.5-flash-lite", "gemini-flash-lite-latest", "gemini-3-flash-preview"];
  const hedgeDelayMs = options.hedgeDelayMs ?? 1600;

  return new Promise((resolve, reject) => {
    const controllers = [];
    const hedgeTimers = [];
    let settled = false;
    let launchedCount = 0;
    let failedCount = 0;
    let lastErr = null;
    const deadline = Date.now() + timeoutMs;

    const clearAll = () => {
      for (const t of hedgeTimers) clearTimeout(t);
      hedgeTimers.length = 0;
    };
    const abortAll = (keepIdx = -1) => {
      for (let i = 0; i < controllers.length; i++) {
        if (i !== keepIdx && controllers[i]) {
          try { controllers[i].abort(); } catch {}
        }
      }
    };

    const launch = (idx) => {
      if (settled || idx >= models.length || controllers[idx]) return;
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        if (!settled && failedCount >= launchedCount) {
          settled = true;
          clearAll();
          reject(lastErr || new Error("Direct Gemini REST timeout"));
        }
        return;
      }
      launchedCount++;
      const model = models[idx];
      const controller = new AbortController();
      controllers[idx] = controller;

      if (idx + 1 < models.length) {
        hedgeTimers.push(setTimeout(() => launch(idx + 1), hedgeDelayMs));
      }
      const timer = setTimeout(() => controller.abort(), remainingMs);

      (async () => {
        try {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
          const generationConfig = {
            temperature: 0.7,
            maxOutputTokens,
            ...(options.json ? { responseMimeType: "application/json" } : {}),
            ...(model.includes("3.1")
              ? { thinkingConfig: { thinkingBudget: 0 } }
              : { thinkingConfig: { thinkingLevel: "minimal", includeThoughts: false } })
          };
          const userParts = [{ text: userPrompt }];
          if (typeof options.imageBase64 === "string" && options.imageBase64.startsWith("data:image/")) {
            const match = options.imageBase64.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
            if (match) {
              userParts.push({ inlineData: { mimeType: match[1], data: match[2] } });
            }
          }
          const resp = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: controller.signal,
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: systemInstruction }] },
              contents: [{ role: "user", parts: userParts }],
              generationConfig
            })
          });
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const json = await resp.json();
          const parts = json?.candidates?.[0]?.content?.parts || [];
          const text = parts.filter(p => typeof p?.text === "string" && !p.thought).map(p => p.text).join("").trim();
          if (!text) throw new Error("Empty response");
          if (!settled) {
            settled = true;
            clearAll();
            abortAll(idx);
            resolve(text);
          }
        } catch (err) {
          if (settled) return;
          lastErr = err;
          failedCount++;
          if (launchedCount < models.length) {
            launch(launchedCount);
          } else if (failedCount >= models.length) {
            settled = true;
            clearAll();
            reject(lastErr || new Error("Direct Gemini REST failed"));
          }
        } finally {
          clearTimeout(timer);
        }
      })();
    };

    launch(0);
  });
}

let agyChatDaemon = null;
function getAgyChatDaemon() {
  if (!agyChatDaemon) {
    const sys = `${AI_CHAT_DIRECTOR_PROMPT}${AI_CHAT_TIMING_PROMPT}${AI_CHAT_ACTION_PROMPT}${AI_CHAT_OFFSET_PROMPT}`;
    agyChatDaemon = new AgyPersistentSession(sys);
  }
  return agyChatDaemon;
}

const AUTONOMOUS_ACTION_SYSTEM_PROMPT = `あなたは3D身体を持つ自律AIキャラクターです。現在位置・環境・感情・記憶を見て、人間らしく自発的な全身行動と発話（ユーザーへの話しかけ・独り言・伸び・周囲の見回し・歩行・椅子への着座など）をActionPlan JSON1つだけで出力してください。前置き・Markdown禁止。
表情は基本 "neutral"（無表情・素の顔）を使い、"happy" は本当にすごく面白いときだけごく稀に使ってください。
座標系: キャラ座標(rootLocal)は胸側(正面)=-Z, 背中側=+Z, 右=+X, 左=-X, 上=+Y。ワールド座標(world)はyaw=0で正面=-Z(カメラ側), 背中=+Z, 前進方向=[-sin(yaw),0,-cos(yaw)]。
フォーマット:
{"planId":"plan-1","durationSec":3.5,"intent":"行動意図","posture":"standing|sitting","speech":[{"startSec":0.4,"text":"自然なセリフ","expression":"neutral"}],"tracks":[{"part":"rightHand","frame":"rootLocal","keys":[{"t":0,"holdCurrent":true},{"t":0.8,"position":[0.25,1.35,-0.25]},{"t":2.2,"position":[0.22,1.38,-0.22]},{"t":3.5,"holdRest":true}]},{"part":"gaze","frame":"world","keys":[{"t":0,"position":[0,1.55,-1.5]},{"t":1.2,"position":[0.4,1.6,-1.2]},{"t":3.5,"position":[0,1.55,-1.5]}]}],"constraints":{"feetPlanted":true}}
使えるpart: rightHand,leftHand,rightWrist,leftWrist,gaze,head,chest,hips,root,leftFingers,rightFingers。root移動時はframe:"world"でposition:[x,y,z]とyawを指定。`;

let agyAutoDaemon = null;
function getAgyAutoDaemon() {
  if (!agyAutoDaemon) {
    agyAutoDaemon = new AgyPersistentSession(AUTONOMOUS_ACTION_SYSTEM_PROMPT);
  }
  return agyAutoDaemon;
}

// Put full scene/body context on stdin so Windows never has to encode it in
// the process command line (which has a much smaller length limit).
function runPromptCli(bin, args, prompt, timeoutMs = 15000) {
  if (bin === CODEX_BIN) return runCliFallback(bin, [...args, "-"], timeoutMs, prompt);
  if (bin === AGY_BIN) {
    const toolFreePrompt = `コマンド実行、ファイル読み書き、MCPなどのツールは使わず、入力された情報だけを根拠に回答を作成してください。\n\n${prompt}`;
    const sessionSettings = JSON.stringify({ permissions: { deny: ["command(*)"] } });
    const message = JSON.stringify({ event: "user", message: { content: toolFreePrompt } }) + "\n";
    return runCliFallback(bin, [...args, "--settings", sessionSettings, "--input-format", "stream-json", "--output-format", "stream-json"], timeoutMs, message)
      .then(result => {
        let response = "";
        for (const line of result.stdout.split(/\r?\n/)) {
          try {
            const event = JSON.parse(line);
            if (event.event === "result") response = String(event.result?.response ?? "");
          } catch {}
        }
        return { ...result, stdout: response };
      });
  }
  return runCliFallback(bin, [...args, prompt], timeoutMs);
}

// Google Neural TTS（約0.3秒〜0.7秒の最速ニューラル音声 + メモリLRUキャッシュ）
const googleTtsCache = new Map();
const GOOGLE_TTS_CACHE_MAX = 128;

async function synthesizeGoogleFastTTS(text) {
  const key = String(text || "").trim().slice(0, 180);
  if (!key) throw new Error("Empty text for Google TTS");
  if (googleTtsCache.has(key)) {
    const cached = googleTtsCache.get(key);
    googleTtsCache.delete(key);
    googleTtsCache.set(key, cached);
    return cached;
  }
  const url = "https://translate.google.com/translate_tts?ie=UTF-8&q=" + encodeURIComponent(key) + "&tl=ja&client=tw-ob";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const resp = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0" },
      signal: controller.signal
    });
    if (!resp.ok) throw new Error(`Google TTS HTTP ${resp.status}`);
    const buf = Buffer.from(await resp.arrayBuffer());
    if (buf.length > 256) {
      googleTtsCache.set(key, buf);
      if (googleTtsCache.size > GOOGLE_TTS_CACHE_MAX) {
        const oldestKey = googleTtsCache.keys().next().value;
        googleTtsCache.delete(oldestKey);
      }
    }
    return buf;
  } finally {
    clearTimeout(timer);
  }
}

// Edge Neural TTS
async function synthesizeEdgeNeuralTTS(text, voice = "ja-JP-NanamiNeural", rate = "+0%", pitch = "+0Hz", volume = "+0%") {
  const pyCode = `
import asyncio, sys, edge_tts
text = sys.argv[1]
voice = sys.argv[2]
rate = sys.argv[3]
pitch = sys.argv[4]
volume = sys.argv[5]
async def main():
    comm = edge_tts.Communicate(text, voice, rate=rate, pitch=pitch, volume=volume)
    data = bytearray()
    async for chunk in comm.stream():
        if chunk["type"] == "audio":
            data.extend(chunk["data"])
    sys.stdout.buffer.write(bytes(data))
asyncio.run(main())
`;
  return new Promise((resolve, reject) => {
    const chunks = [];
    let stderr = "";
    const proc = spawn("python", ["-c", pyCode, text, voice, rate, pitch, volume], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true
    });
    proc.stdout.on("data", d => chunks.push(d));
    proc.stderr.on("data", d => { stderr += d.toString("utf8"); });
    proc.on("error", reject);
    proc.on("close", code => {
      const buf = Buffer.concat(chunks);
      if (code === 0 && buf.length > 256) {
        resolve(buf);
      } else {
        reject(new Error(stderr || `edge-tts exited with ${code}`));
      }
    });
  });
}

function concatWavBuffers(wavList) {
  const valid = wavList.filter(b => b && b.length > 44);
  if (!valid.length) throw new Error("No valid wav chunks to concat");
  if (valid.length === 1) return valid[0];
  const pcmParts = valid.map(b => b.subarray(44));
  const totalDataSize = pcmParts.reduce((sum, p) => sum + p.length, 0);
  const header = Buffer.from(valid[0].subarray(0, 44));
  header.writeUInt32LE(36 + totalDataSize, 4);
  header.writeUInt32LE(totalDataSize, 40);
  return Buffer.concat([header, ...pcmParts]);
}

function createSilenceWavBuffer(durationSec, sampleRate = 24000) {
  const samples = Math.max(0, Math.round(durationSec * sampleRate));
  const pcm = Buffer.alloc(samples * 2);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, 4, "ascii");
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8, 4, "ascii");
  header.write("fmt ", 12, 4, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, 4, "ascii");
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

async function synthesizeEdgeProsodyWav(parsed, edgeVoice) {
  const HAS_SPEAKABLE_RE = /[\p{L}\p{N}]/u;
  const merged = [];
  for (const seg of parsed.segments) {
    if (seg.type === "pause") {
      merged.push(seg);
      continue;
    }
    const trimmed = seg.text.trim();
    if (!trimmed) continue;
    if (!HAS_SPEAKABLE_RE.test(trimmed)) {
      // Attach punctuation-only segments (e.g. "！？", "…") to the previous text segment
      const prev = merged[merged.length - 1];
      if (prev && prev.type === "text") {
        prev.text += trimmed;
      }
      continue;
    }
    merged.push({ ...seg, text: trimmed });
  }
  if (!merged.length || merged.length > 10) return null;
  const wavChunks = await Promise.all(
    merged.map(async seg => {
      if (seg.type === "pause") {
        return createSilenceWavBuffer(seg.pauseSec, 24000);
      }
      const params = buildEdgeSegmentParams(seg, 5, 2);
      const mp3 = await synthesizeEdgeNeuralTTS(seg.text, edgeVoice, params.rate, params.pitch, params.volume);
      return await convertMp3ToWav(mp3);
    })
  );
  return concatWavBuffers(wavChunks);
}

function convertMp3ToWav(mp3Buffer) {
  return new Promise((resolve, reject) => {
    const proc = spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-vn", "-ac", "1", "-ar", "24000", "-c:a", "pcm_s16le", "-f", "wav", "pipe:1"], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true
    });
    const chunks = [];
    let stderr = "";
    const timeout = setTimeout(() => proc.kill(), 15000);
    proc.stdout.on("data", chunk => chunks.push(chunk));
    proc.stderr.on("data", chunk => { stderr += chunk.toString("utf8"); });
    proc.on("error", err => {
      clearTimeout(timeout);
      reject(err);
    });
    proc.on("close", code => {
      clearTimeout(timeout);
      const wav = Buffer.concat(chunks);
      if (code === 0 && wav.length > 44) resolve(wav);
      else reject(new Error(stderr || `ffmpeg exited with ${code}`));
    });
    proc.stdin.on("error", () => {});
    proc.stdin.end(mp3Buffer);
  });
}

// AI台本ディレクターによる動的スクリプト統合
function buildInstantActionReply(message) {
  if (/バンザイ|万歳|両手[をが]?挙|両手[をが]?上/u.test(message)) return "わーい、バンザーイ！";
  if (/右手[をが]?挙|右手[をが]?上/u.test(message)) return "はい、右手を挙げるね！";
  if (/左手[をが]?挙|左手[をが]?上/u.test(message)) return "はい、左手を挙げるね！";
  if (/手[をが]?挙|手[をが]?上|挙手/u.test(message)) return "はいっ、手を挙げるね！";
  if (/胸に手|心臓|胸を張|落ち着/u.test(message)) return "うん、胸に手を当てて落ち着くね。";
  if (/頭に手|頭をか|考え/u.test(message)) return "うーん、ちょっと考えてみるね。";
  if (/座って|座り|座る|すわっ|腰掛|椅子に/u.test(message)) return "うん、ちょっと座るね。";
  if (/立って|立ち上が|起きて|起立/u.test(message)) return "はい、立ち上がるよ！";
  if (/前[へに]?歩|一歩前|前進|近づ/u.test(message)) return "うん、そっちへ少し歩くね！";
  if (/後ろ[へに]?歩|一歩後ろ|後退|下がっ|離れ/u.test(message)) return "はい、少し後ろに下がるね。";
  if (/振り返|後ろを向|反対を向/u.test(message)) return "くるっと振り返るね！";
  if (/一回転|一周|回って|くるん/u.test(message)) return "それっ、一回転するよ！";
  if (/お辞儀|おじぎ|礼/u.test(message)) return "よろしくお願いします！";
  if (/ジャンプ|跳|飛/u.test(message)) return "それっ、ジャンプ！";
  if (/ハイタッチ|いえーい/u.test(message)) return "いえーい！ハイタッチ！";
  if (/手を振|バイバイ/u.test(message)) return "バイバーイ！またね！";
  return null;
}

const DANCE_VOCAB_PROMPT = (() => {
  const numRanges = Object.entries(KEY_NUMBERS).map(([k, [mn, mx]]) => `${k}(${mn}..${mx})`).join(", ");
  return `あなたは既存の定型振付に一切縛られない、完全自由創作の3Dコンテンポラリー／ストリート／フリースタイル振付師です。
ユーザーのリクエスト・気分・会話内容に応じて、毎回ゼロから完全にオリジナルの全身振付（customムーブ群）を3Dベクトルと関節パラメータで直接デザインしてください。

【マンネリ禁止ルール（厳守）】
- 定型の既存ムーブ名（step_touch / pose_finish / heart / neko 等）は使わず、すべて custom に自由なオリジナルムーブを 3〜8 個自作して seq を組み立てること。
- 「手と反対の足を交互に振る行進」「最後に斜め上へ指差してキメる」などの毎回同じパターンは絶対に使わないこと。
- 導入・中盤・終盤の構成も毎回変えること（例: 静かな首・肩のアイソレーションから始める、左右非対称の緩急、ピタッと止める hold の間、低い重心でのうねり、余韻を残して静かに手を下ろす・振り向く・一礼して終わる等）。

出力は純粋なJSONオブジェクト1つだけ（コメント・前置き・Markdown不要）。
スキーマ例:
{
  "text": "自然な短い一言",
  "bpm": 98,
  "style": "cool",
  "custom": {
    "iso_intro": {
      "beats": 4,
      "groove": "none",
      "desc": "肩と首のアイソレーション",
      "keys": [
        { "b": 0, "la": [0.15, -0.95, 0.1, 0.05, -0.9, 0.25], "ra": [0.2, -0.9, 0.15, -0.35, -0.1, 0.85], "ll": [0.12, 0, 0.05], "rl": [0.12, 0, -0.05], "drop": 0.25, "lsh": 0.35, "turn": 0.3, "face": "neutral", "ease": "hit" },
        { "b": 1.5, "lsh": -0.1, "rsh": 0.35, "twist": -0.35, "turn": -0.25, "la": [0.65, -0.2, 0.55, 0.2, 0.5, 0.7], "ease": "flow" },
        { "b": 3, "drop": 0.45, "bow": 0.25, "la": [0.3, -0.5, 0.75, -0.6, 0.1, 0.7], "ra": [0.8, 0.1, 0.2, 0.4, 0.7, 0.4], "shift": -0.35, "ease": "smooth" }
      ]
    }
  },
  "seq": [
    { "m": "iso_intro", "n": 1, "int": 1.0 }
  ]
}

【自由3D指定フォーマット】
- bpm: 68〜165 の整数（スロー/コンテンポラリー 68〜92、ヒップホップ/R&B/クール 90〜116、ハウス/アップテンポ 118〜155）
- style: cool | chill | energetic | cute | idol
- custom: 3〜5個の完全オリジナルムーブ（beats は 2|4|8、各ムーブ2〜4個のkeys、groove は ${GROOVES.join("|")}）
- keys の各項目:
  - b: 拍位置 (0 <= b < beats, 0.25刻み)
  - la / ra（左腕/右腕の自由3Dベクトル）: [上腕out, 上腕up, 上腕fwd, 前腕out, 前腕up, 前腕fwd] の6要素配列（各 -1.2〜1.2。out=体の外側+, up=上+, fwd=前+）
    ※必要なら { "u":[out,up,fwd], "l":[out,up,fwd], "tw":ひねり(-1.5..1.5), "f":"relaxed|open|fist|point|peace|gun" } 形式も可。
  - ll / rl（左脚/右脚の自由3D足先位置[m]）: [out(-0.2..0.4), up(0..0.4), fwd(-0.35..0.45)] の3要素配列、または { "p":[out,up,fwd], "yaw":-0.8..0.8, "pitch":-0.7..0.7 }
  - lf / rf（指の形）: relaxed | open | fist | point | peace | gun
  - 全身数値: ${numRanges}
  - face: ${FACES.join(", ")}（基本は neutral / cool / calm を使い、本当に笑う場面以外は笑顔にしない）
  - ease: ${EASES.join(", ")}（hit=キレ、flow=滑らか、smooth=自然、hold=静止して間を作る）

【物理リアリズム】
- 片脚を上げる(up > 0.05)時は必ず軸足側へ shift で体重を乗せる。
- jump する場合は前後で drop(0.3〜0.5) を入れて踏み切りと着地吸収を作る。
- targetBeats に近い総拍数にし、直前の振付とはまったく別の動き・テンポ・終わり方にする。`;
})();

function isDanceRequest(message) {
  const normalized = String(message || "").normalize("NFKC");
  if (/(?:踊らない|しない|やめ|どうやって|という|って言)/u.test(normalized)) return false;
  return /(?:踊って|おどって|ダンス|dance)/iu.test(normalized);
}

function danceTargetBeats(message) {
  const normalized = String(message || "").normalize("NFKC");
  const seconds = /(\d+(?:\.\d+)?)\s*秒/u.exec(normalized);
  if (seconds) {
    const sec = Math.min(30, Math.max(4, Number(seconds[1])));
    return Math.round(sec * 2.1); // ~126bpm equivalent
  }
  return 28; // ~13秒の1コーラス相当
}

let agyDanceDaemon;
async function planDance(engine, prompt, targetBeats) {
  const parse = (raw, usedEngine) => {
    const parsed = extractJsonFromText(raw);
    const result = Array.isArray(parsed) && parsed.length === 1 ? parsed[0] : parsed;
    const choreo = sanitizeChoreography(result, targetBeats);
    if (!choreo) return null;
    return { choreo, engine: usedEngine };
  };
  if (engine === "codex") {
    try {
      const result = await runPromptCli(CODEX_BIN,
        ["exec", "--skip-git-repo-check", "--ephemeral", "-s", "read-only"],
        `${DANCE_VOCAB_PROMPT}\n\n${prompt}`, 12000);
      const plan = result.status === 0 && parse(result.stdout, "codex");
      if (plan) return plan;
    } catch {}
  }
  const hasGeminiKey = Boolean(getGeminiApiKey());
  if (hasGeminiKey) {
    try {
      const raw = await askGeminiRestFast(DANCE_VOCAB_PROMPT, prompt, 15000, 2400, { json: true });
      const plan = parse(raw, "gemini-fast");
      if (plan) return plan;
      console.warn("[planDance] gemini-fast parse failed, raw head:", String(raw || "").slice(0, 180));
    } catch (err) {
      console.warn("[planDance] gemini-fast error:", err?.message || err);
    }
    if (engine === "codex") return null;
  }

  try {
    agyDanceDaemon ??= new AgyPersistentSession(DANCE_VOCAB_PROMPT.replace("純粋なJSONオブジェクト1つだけ", "JSONオブジェクトを1つ含むJSON配列のみ"));
    const timeout = hasGeminiKey || engine === "codex" ? 10000 : 18000;
    return parse(await agyDanceDaemon.ask(prompt, timeout, timeout), "agy-daemon");
  } catch (err) {
    console.warn("[planDance] agy-daemon error:", err?.message || err);
    return null;
  }
}

function enrichLineWithIntent(line, message, currentYaw = 0, avatarHeight = 1.6) {
  const h = Number(avatarHeight) || 1.6;
  const text = `${message || ""} ${line.text || ""}`;
  // Extract explicit duration intent ("5秒", "しばらく", "ずっと")
  const secMatch = /(\d+(?:\.\d+)?)\s*秒/u.exec(String(message || "").normalize("NFKC"));
  const requestedHoldSec = secMatch ? Math.min(25, Math.max(0.5, Number(secMatch[1])))
    : /しばらく|少しの間|キープ|そのまま/u.test(message || "") ? 3.5
      : /ずっと/u.test(message || "") ? 8.0 : 0;
  if (requestedHoldSec > 0 && !Number.isFinite(line.holdSec)) {
    line.holdSec = requestedHoldSec;
  }
  if (requestedHoldSec > 0 && Array.isArray(line.beats)) {
    for (const b of line.beats) {
      if (b && !Number.isFinite(b.holdSec)) b.holdSec = requestedHoldSec;
    }
  }
  const hasExplicitHandTargets = Boolean(
    line.targets?.leftHand || line.targets?.rightHand
    || (Array.isArray(line.beats) && line.beats.some(b => b?.targets?.leftHand || b?.targets?.rightHand))
  );
  const hasExplicitRoot = Boolean(
    line.targets?.root || line.targets?.rootYaw !== undefined
    || (Array.isArray(line.beats) && line.beats.some(b => b?.targets?.root || b?.targets?.rootYaw !== undefined))
  );

  // Posture intent (sitting / standing)
  if (!line.posture) {
    if (/座って|座り|座る|すわっ|腰掛|椅子に/u.test(message)) {
      line.posture = "sitting";
    } else if (/立って|立ち上が|起きて|起立/u.test(message)) {
      line.posture = "standing";
    }
  }

  // Locomotion / Travel intent
  if (!hasExplicitRoot && !line.positionDelta) {
    const axes = characterAxesInWorld(currentYaw);
    const [fwdX, , fwdZ] = axes.forward;
    const [rightX, , rightZ] = axes.right;
    if (/(?:前|前方|こっち|こちら)(?:の方|側)?(?:に向かって|に向けて|に|へ)?(?:少し|ちょっと|一歩|半歩|まっすぐ)?(?:歩|進|出|行|来)|一歩前|前進|近づ/u.test(message)) {
      line.gesture = "walk";
      line.positionDelta = [Number((fwdX * 0.45).toFixed(3)), 0, Number((fwdZ * 0.45).toFixed(3))];
    } else if (/(?:後ろ|うしろ|後方)(?:の方|側)?(?:に向かって|に向けて|に|へ)?(?:少し|ちょっと|一歩|半歩|まっすぐ)?(?:歩|進|行|下が)|一歩後ろ|後退|下がっ|下がって|離れ/u.test(message)) {
      line.gesture = "walk";
      line.positionDelta = [Number((-fwdX * 0.45).toFixed(3)), 0, Number((-fwdZ * 0.45).toFixed(3))];
    } else if (/右(?:の方|側)?(?:に向かって|に向けて|に|へ)(?:少し|ちょっと|一歩)?(?:動|移動|行|歩|進)/u.test(message)) {
      line.gesture = "step";
      line.positionDelta = [Number((rightX * 0.35).toFixed(3)), 0, Number((rightZ * 0.35).toFixed(3))];
    } else if (/左(?:の方|側)?(?:に向かって|に向けて|に|へ)(?:少し|ちょっと|一歩)?(?:動|移動|行|歩|進)/u.test(message)) {
      line.gesture = "step";
      line.positionDelta = [Number((-rightX * 0.35).toFixed(3)), 0, Number((-rightZ * 0.35).toFixed(3))];
    } else if (/振り返|後ろを向|反対を向/u.test(message)) {
      line.gesture = "turn-around";
      line.targets = { ...(line.targets || {}), rootYaw: currentYaw + Math.PI };
    } else if (/一回転|一周|回って|くるん/u.test(message)) {
      line.gesture = "spin";
      line.targets = { ...(line.targets || {}), rootYaw: currentYaw + Math.PI * 2 };
    }
  }

  // If user explicitly asks to stretch arms straight up, ensure targets reach full overhead height
  if (/まっすぐ上|真上|ピンと上|思いっきり上/u.test(message || "")) {
    const fullUpY = Number((h * 1.12).toFixed(3));
    line.targets = {
      ...(line.targets || {}),
      leftHand: { position: [-0.16, fullUpY, -0.02], frame: "rootLocal" },
      rightHand: { position: [0.16, fullUpY, -0.02], frame: "rootLocal" }
    };
    if (Array.isArray(line.beats)) {
      for (const b of line.beats) {
        if (b?.targets?.leftHand) b.targets.leftHand = { position: [-0.16, fullUpY, -0.02], frame: "rootLocal" };
        if (b?.targets?.rightHand) b.targets.rightHand = { position: [0.16, fullUpY, -0.02], frame: "rootLocal" };
      }
    }
  }

  // Hand / Upper-body action intent when explicit targets are missing
  if (!hasExplicitHandTargets) {
    if (/ガリレオ|実に面白い|湯川/u.test(message)) {
      line.gesture = "galileo";
      line.holdSec = Math.max(Number(line.holdSec) || 0, 2.8);
      line.parts = { ...(line.parts || {}), fingers: "fleming" };
      line.targets = {
        ...(line.targets || {}),
        head: { rotation: [0.05, 0.02, -0.03], frame: "rootLocal" },
        chest: { rotation: [-0.02, 0.03, 0], frame: "rootLocal" },
        leftHand: { position: [-0.01, Number((h * 0.802).toFixed(3)), -0.17], frame: "rootLocal" },
        leftElbowHint: { position: [-0.13, Number((h * 0.602).toFixed(3)), -0.22], frame: "rootLocal" },
        leftFingers: "fleming",
        rightHand: { position: [-0.06, Number((h * 0.632).toFixed(3)), -0.18], frame: "rootLocal" },
        rightElbowHint: { position: [0.18, Number((h * 0.562).toFixed(3)), -0.10], frame: "rootLocal" },
        rightFingers: "relaxed"
      };
    } else if (/敬礼|けいれい|\bsalute\b/iu.test(message)) {
      line.gesture = "salute";
      line.holdSec = Math.max(Number(line.holdSec) || 0, 2.2);
      line.parts = { ...(line.parts || {}), fingers: "open" };
      line.targets = {
        ...(line.targets || {}),
        rightHand: { position: [Number((h * 0.12).toFixed(3)), Number((h * 0.93).toFixed(3)), Number((-h * 0.15).toFixed(3))], frame: "rootLocal" },
        rightElbowHint: { position: [Number((h * 0.32).toFixed(3)), Number((h * 0.78).toFixed(3)), Number((-h * 0.06).toFixed(3))], frame: "rootLocal" },
        rightWrist: [-0.15, -0.25, 0.35],
        rightFingers: "open"
      };
    } else if (/ガッツポーズ/u.test(message)) {
      line.gesture = "guts";
      line.holdSec = Math.max(Number(line.holdSec) || 0, 2.2);
      line.parts = { ...(line.parts || {}), fingers: "fist" };
      line.targets = {
        ...(line.targets || {}),
        rightHand: { position: [Number((h * 0.18).toFixed(3)), Number((h * 0.86).toFixed(3)), Number((-h * 0.18).toFixed(3))], frame: "rootLocal" },
        rightElbowHint: { position: [Number((h * 0.26).toFixed(3)), Number((h * 0.56).toFixed(3)), Number((-h * 0.08).toFixed(3))], frame: "rootLocal" },
        rightFingers: "fist"
      };
    } else if (/腕(?:を)?組|腕組み/u.test(message)) {
      line.gesture = "cross-arms";
      line.holdSec = Math.max(Number(line.holdSec) || 0, 2.6);
      line.targets = {
        ...(line.targets || {}),
        rightHand: { position: [Number((-h * 0.11).toFixed(3)), Number((h * 0.70).toFixed(3)), Number((-h * 0.18).toFixed(3))], frame: "rootLocal" },
        rightElbowHint: { position: [Number((h * 0.20).toFixed(3)), Number((h * 0.58).toFixed(3)), Number((-h * 0.10).toFixed(3))], frame: "rootLocal" },
        leftHand: { position: [Number((h * 0.11).toFixed(3)), Number((h * 0.68).toFixed(3)), Number((-h * 0.19).toFixed(3))], frame: "rootLocal" },
        leftElbowHint: { position: [Number((-h * 0.20).toFixed(3)), Number((h * 0.58).toFixed(3)), Number((-h * 0.10).toFixed(3))], frame: "rootLocal" }
      };
    } else if (/バンザイ|万歳|両手[をが]?[挙上伸]|まっすぐ上|真上/u.test(message)) {
      line.gesture = "cheer";
      line.lead = "both";
      line.leadBoth = true;
      line.targets = {
        ...(line.targets || {}),
        leftHand: { position: [-0.16, Number((h * 1.12).toFixed(3)), -0.02], frame: "rootLocal" },
        rightHand: { position: [0.16, Number((h * 1.12).toFixed(3)), -0.02], frame: "rootLocal" }
      };
    } else if (/右手[をが]?[挙上伸]/u.test(message)) {
      line.gesture = "wave";
      line.targets = {
        ...(line.targets || {}),
        rightHand: { position: [0.16, Number((h * 1.12).toFixed(3)), -0.02], frame: "rootLocal" }
      };
    } else if (/左手[をが]?[挙上伸]/u.test(message)) {
      line.gesture = "wave";
      line.lead = "left";
      line.targets = {
        ...(line.targets || {}),
        leftHand: { position: [-0.16, Number((h * 1.12).toFixed(3)), -0.02], frame: "rootLocal" }
      };
    } else if (/手[をが]?[挙上伸]|挙手/u.test(message)) {
      line.gesture = "cheer";
      line.lead = "both";
      line.leadBoth = true;
      line.targets = {
        ...(line.targets || {}),
        leftHand: { position: [-0.16, Number((h * 1.12).toFixed(3)), -0.02], frame: "rootLocal" },
        rightHand: { position: [0.16, Number((h * 1.12).toFixed(3)), -0.02], frame: "rootLocal" }
      };
    } else if (/胸に手|心臓|胸を張|落ち着/u.test(message)) {
      line.gesture = "explain";
      line.lead = "left";
      line.targets = {
        ...(line.targets || {}),
        leftHand: { position: [0.02, Number((h * 0.72).toFixed(3)), -0.14], frame: "rootLocal" }
      };
    } else if (/頭に手|頭をか|考え/u.test(message)) {
      line.gesture = "think";
      line.targets = {
        ...(line.targets || {}),
        rightHand: { position: [0.16, Number((h * 0.88).toFixed(3)), -0.10], frame: "rootLocal" }
      };
    } else if (/お辞儀|おじぎ|礼|ごめん|すみません/u.test(message)) {
      line.gesture = "bow";
      line.targets = {
        ...(line.targets || {}),
        chest: { rotation: [-0.30, 0, 0], frame: "rootLocal" },
        head: { rotation: [-0.18, 0, 0], frame: "rootLocal" }
      };
    } else if (/ジャンプ|跳|飛/u.test(message)) {
      line.gesture = "jump";
    } else if (/手を振|バイバイ|こんにちは|おはよう|こんばんは/u.test(text)) {
      line.gesture = "wave";
      line.targets = {
        ...(line.targets || {}),
        rightHand: { position: [0.30, Number((h * 0.84).toFixed(3)), -0.24], frame: "rootLocal" }
      };
    }
  }
  return line;
}

function normalizeDirectorLines(parsed, message, currentYaw = 0, rootStartPosition = null, floorHeight = 0, avatarHeight = 1.6) {
  const rawList = (Array.isArray(parsed) ? parsed : (parsed && typeof parsed === "object") ? [parsed] : [])
    .map(expandCompactDirectorItem);
  if (!rawList.length) {
    return [enrichLineWithIntent({
      text: typeof parsed === "string" ? parsed : "うん、わかったよ！",
      reading: "うんわかったよ",
      gesture: "explain",
      accent: "うん",
      expression: "happy",
      strength: 0.8
    }, message, currentYaw, avatarHeight)];
  }

  const cleanActionTargets = targets => {
    if (!targets || typeof targets !== "object" || Array.isArray(targets)) return undefined;
    const clean = { ...targets };
    const rootOrigin = Array.isArray(rootStartPosition) && rootStartPosition.length === 3
      ? rootStartPosition.map(Number) : [0, floorHeight, 0];
    const userAskedToTravel = /歩いて|歩き|移動して|移動し|前(?:の方)?(?:に|へ|に向かって|に向けて)?(?:進|行|歩|出|来)|前方|前進|後ろ(?:の方)?(?:に|へ|に向かって|に向けて)?(?:進|行|歩|下が)|後方|後退|下がって|近づいて|離れて|こっちに来て|右(?:の方)?(?:に|へ|に向かって)|左(?:の方)?(?:に|へ|に向かって)|その場から/u.test(message);
    const boundRootPosition = position => {
      if (!Array.isArray(position) || position.length !== 3
        || !position.every(value => Number.isFinite(Number(value)) && Math.abs(Number(value)) <= 20)) return undefined;
      const bounded = position.map(Number);
      if (!userAskedToTravel) {
        bounded[0] = rootOrigin[0];
        bounded[2] = rootOrigin[2];
      }
      bounded[1] = Math.max(floorHeight, Math.min(
        Math.max(rootOrigin[1], floorHeight + Math.max(0.5, avatarHeight * 1.15)), bounded[1]
      ));
      return bounded;
    };
    if (Array.isArray(clean.root)) {
      clean.root = boundRootPosition(clean.root);
    } else if (clean.root && typeof clean.root === "object") {
      const root = { ...clean.root };
      if (Array.isArray(root.position)) root.position = boundRootPosition(root.position);
      if (!root.position && !Array.isArray(root.rotation)) delete root.position;
      if (Array.isArray(root.rotation) && (root.rotation.length !== 3
        || !root.rotation.every((value, index) => Number.isFinite(Number(value))
          && Math.abs(Number(value)) <= (index === 1 ? Math.PI * 20 : Math.PI * 4)))) {
        delete root.rotation;
      }
      clean.root = root;
    }
    if (Array.isArray(clean.rootRotation) && (clean.rootRotation.length !== 3
      || !clean.rootRotation.every((value, index) => Number.isFinite(Number(value))
        && Math.abs(Number(value)) <= (index === 1 ? Math.PI * 20 : Math.PI * 4)))) {
      delete clean.rootRotation;
    }
    if (clean.rootYaw !== undefined && (!Number.isFinite(Number(clean.rootYaw))
      || Math.abs(Number(clean.rootYaw)) > Math.PI * 20)) delete clean.rootYaw;
    return clean;
  };

  return rawList.map((item, index) => {
    const text = String(item.text || item.reply || "").trim() || "うん、そうだね！";
    if (index > 0 && item.speechTiming === "after"
      && !item.position && !item.positionDelta && !item.locomotion && !item.targets && !item.beats?.length
      && !item.motion && !item.posture && !item.parts && !item.durationSec && !item.holdSec
      && (!item.gesture || item.gesture === "neutral")) {
      return { text, gesture: "neutral", speechTiming: "after", speechOnly: true, expression: item.expression };
    }
    let gesture = String(item.gesture || item.action || "explain").toLowerCase().trim();
    if (gesture === "wave" || gesture === "wave-right" || gesture === "wave-left") gesture = "greet";
    if (gesture === "step-forward") gesture = "step";
    if (gesture === "step-back") gesture = "step";
    if (gesture === "highfive") gesture = "high-five";
    if (gesture === "jump-one-leg" || gesture === "one-leg-jump") gesture = "jump-one-leg";

    // 意図と移動先の解決
    const directive = applyAiActionDirective(gesture, message, text);
    let finalGesture = gesture && !["explain", "neutral"].includes(gesture)
      && directive.gesture === "explain" ? gesture : directive.gesture || gesture || "explain";
    const spinRequested = /くるん|一回転|一周|回転して|その場で回/u.test(message);
    if (spinRequested) finalGesture = "spin";

    let lead = item.lead || directive.lead;
    if (/右手を振|右手で/u.test(message) || /右目/u.test(message)) lead = "right";
    if (/左手を振|左手で/u.test(message) || /左目/u.test(message)) lead = "left";

    let positionDelta = item.positionDelta;
    if (!positionDelta && !item.position && directive.positionDelta) {
      const [x, y, z] = directive.positionDelta;
      const sinYaw = Math.sin(currentYaw);
      const cosYaw = Math.cos(currentYaw);
      positionDelta = [x * cosYaw + z * sinYaw, y, z * cosYaw - x * sinYaw];
    }

    // 編集点 (accent) の選定: 動作の山場をセリフ中の語句に合わせる
    let accent = typeof item.accent === "string" && item.accent.trim() ? item.accent.trim() : directive.accent;
    if (!accent || !text.includes(accent)) {
      accent = directive.accent;
    }

    let beats = Array.isArray(item.beats) ? item.beats
      .filter(beat => beat && ((typeof beat.at === "string" && beat.at.trim() && text.includes(beat.at.trim()))
        || Number.isFinite(beat.offsetSec)))
      .slice(0, 6)
      .map(beat => {
        const hasSpeechAnchor = typeof beat.at === "string" && beat.at.trim() && text.includes(beat.at.trim());
        const offsetSec = Number.isFinite(beat.offsetSec) ? Math.max(0, Math.min(8, beat.offsetSec)) : undefined;
        return {
        focus: hasSpeechAnchor
          ? (text.indexOf(beat.at.trim()) + beat.at.trim().length / 2) / Math.max(1, text.length)
          : offsetSec === undefined ? 0.5 : Math.min(0.95, Math.max(0.02, offsetSec / 8)),
        ...(offsetSec !== undefined ? { offsetSec } : {}),
        gesture: String(beat.gesture || finalGesture).toLowerCase().trim(),
        durationSec: Number.isFinite(beat.durationSec)
          ? Math.max(0.25, Math.min(8, beat.durationSec)) : undefined,
        holdSec: Number.isFinite(beat.holdSec)
          ? Math.max(0, Math.min(30, beat.holdSec)) : undefined,
        parts: beat.parts && typeof beat.parts === "object" ? beat.parts : undefined,
        targets: cleanActionTargets(beat.targets)
      };
      })
      .sort((a, b) => a.focus - b.focus) : undefined;
    if (beats) {
      let previousRotation = [0, currentYaw, 0];
      const backflipRequested = /バク転|後方宙返り|後ろ宙返り|backflip|back-flip/iu.test(message);
      for (const beat of beats) {
        const root = beat.targets?.root;
        if (!Array.isArray(root?.rotation)) continue;
        for (const axis of [0, 2]) {
          const value = Number(root.rotation[axis]);
          if (Math.abs(previousRotation[axis]) > Math.PI * 1.5
            && (Math.abs(value) < 0.35
              || (backflipRequested && Math.abs(value) < Math.abs(previousRotation[axis]) - Math.PI * 0.5))) {
            root.rotation[axis] = Math.round(previousRotation[axis] / (Math.PI * 2)) * Math.PI * 2;
          }
        }
        previousRotation = root.rotation.map(Number);
      }
    }
    if (spinRequested) {
      beats = (beats || []).filter(beat => beat.gesture === "spin"
        || Number.isFinite(beat.targets?.rootYaw)
        || Array.isArray(beat.targets?.leftFoot) || Array.isArray(beat.targets?.rightFoot)
        || Array.isArray(beat.targets?.leftFoot?.position) || Array.isArray(beat.targets?.rightFoot?.position));
      const authoredSpinBeat = beats.find(beat => beat.gesture === "spin");
      const yawBeats = beats.filter(beat => Number.isFinite(beat.targets?.rootYaw));
      for (const beat of beats) beat.gesture = "spin";
      if (yawBeats.length) {
        for (const beat of yawBeats) {
          beat.durationSec ||= 1.5 / yawBeats.length;
        }
      } else if (!Number.isFinite(item.targets?.rootYaw) && authoredSpinBeat) {
        authoredSpinBeat.durationSec ||= 1.5;
        authoredSpinBeat.targets = { ...(authoredSpinBeat.targets || {}), rootYaw: currentYaw + Math.PI * 2 };
      } else if (!Number.isFinite(item.targets?.rootYaw)) {
        const cue = /一回転|一周|回転|くるん/u.exec(text);
        const cueIndex = cue ? text.indexOf(cue[0]) + cue[0].length / 2 : text.length * 0.65;
        beats.push({
          focus: cueIndex / Math.max(1, text.length),
          gesture: "spin",
          durationSec: 1.5,
          targets: { rootYaw: currentYaw + Math.PI * 2 }
        });
      }
      for (const beat of beats) {
        beat.durationSec ||= Number.isFinite(beat.targets?.rootYaw)
          ? 1.5 / Math.max(1, yawBeats.length) : 0.45;
      }
    }

    return enforceLineCoordinateConsistency(enrichLineWithIntent({
      text,
      reading: String(item.reading || text).replace(/[\s、。！？!?]/gu, ""),
      gesture: finalGesture,
      motion: item.motion || directive.motion,
      expression: item.expression || "neutral",
      posture: ["standing", "sitting"].includes(item.posture) ? item.posture : undefined,
      lead,
      parts: item.parts || directive.parts,
      activations: item.activations || directive.activations,
      position: item.position,
      positionDelta,
      speechTiming: item.speechTiming,
      locomotion: item.locomotion,
      locomotionDurationSec: item.locomotionDurationSec,
      locomotionDelaySec: item.locomotionDelaySec,
      returnAfterSpeech: item.returnAfterSpeech === true || item.returnToStart === true,
      durationSec: item.durationSec,
      holdSec: item.holdSec,
      strength: item.strength ?? directive.strength ?? 0.85,
      accent,
      beats,
      targets: cleanActionTargets(item.targets)
    }, message, currentYaw, avatarHeight), message, currentYaw, rootStartPosition);
  });
}

function vrmAiBackendPlugin() {
  const attachMiddleware = (server) => {
      // Pre-warm ONLY the realtime streaming CLI pool on startup (avoid competing with legacy/auto daemons)
      void getRealtimeCliPool().warmupAll();
      void neuroSdk.start();
      server.httpServer?.once("close", () => {
        try { neuroSdk.stop(); } catch {}
        try { agyChatDaemon?.proc?.kill(); } catch {}
        try { agyAutoDaemon?.proc?.kill(); } catch {}
        try {
          for (const w of getRealtimeCliPool().workers) {
            try { w.proc?.kill(); } catch {}
          }
        } catch {}
      });
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith("/api/")) return next();

        if (req.url === "/api/health" && req.method === "GET") {
          const hasGeminiKey = Boolean(getGeminiApiKey());
          const hasOpenAiKey = Boolean(getEnvSetting("OPENAI_API_KEY"));
          return sendJson(res, 200, {
            ok: true,
            mode: hasGeminiKey ? "api" : "cli-fallback",
            engines: {
              gemini: hasGeminiKey || fs.existsSync(AGY_BIN),
              codex: hasOpenAiKey || fs.existsSync(CODEX_BIN),
              fast: hasGeminiKey || fs.existsSync(AGY_BIN)
            }
          });
        }

        // Unreal Engine 5.4 Blueprint HTTP bridge. Returns a compact, stable
        // shape while preserving the director's full normalized line payload.
        if (req.url === "/api/ue/state" && req.method === "POST") {
          try {
            const body = JSON.parse(await readBody(req) || "{}");
            globalThis.__ueLastWorldState = { ...body, updatedAt: Date.now() };
            return sendJson(res, 200, { ok: true });
          } catch (err) {
            return sendJson(res, 400, { ok: false, error: err.message });
          }
        }

        if (req.url === "/api/ue/command" && req.method === "GET") {
          const queue = globalThis.__ueCommandQueue || (globalThis.__ueCommandQueue = []);
          const nextCmd = queue.shift() || null;
          return sendJson(res, 200, { ok: true, hasCommand: Boolean(nextCmd), command: nextCmd });
        }

        // Autonomous UE5 AI tick: uses UE5's latest WorldState to decide spontaneous
        // movement (in UE5 cm, Z-up), lookAt target, expression, and optional speech.
        if (req.url === "/api/ue/autonomous" && req.method === "POST") {
          try {
            const body = JSON.parse(await readBody(req) || "{}");
            const ueState = body.worldState || globalThis.__ueLastWorldState || {};
            const curPos = Array.isArray(ueState.posCm) ? ueState.posCm : [0, 0, 0];
            const mood = characterMind.state?.mood || { valence: 0.25 };
            const wanderRadiusCm = 180;
            const angle = Math.random() * Math.PI * 2;
            const dist = 60 + Math.random() * wanderRadiusCm;
            const targetCm = [
              Math.round(curPos[0] + Math.cos(angle) * dist),
              Math.round(curPos[1] + Math.sin(angle) * dist),
              Math.round(curPos[2] || 0)
            ];
            const lookAtCm = [
              targetCm[0] + Math.round((Math.random() - 0.5) * 80),
              targetCm[1] + Math.round((Math.random() - 0.5) * 80),
              Math.round((curPos[2] || 0) + 150 + (Math.random() - 0.5) * 30)
            ];
            const expressions = mood.valence > 0.2 ? ["happy", "neutral", "surprised"] : ["neutral", "sad"];
            const expr = expressions[Math.floor(Math.random() * expressions.length)];
            return sendJson(res, 200, {
              ok: true,
              intent: "autonomous_wander_and_observe",
              ueMoveToCm: targetCm,
              ueLookAtCm: lookAtCm,
              expression: expr,
              expressionWeight: expr === "neutral" ? 0 : 0.55,
              pauseSec: 2.0 + Math.random() * 2.5
            });
          } catch (err) {
            return sendJson(res, 500, { ok: false, error: err.message });
          }
        }

        if (req.url === "/api/ue/chat" && req.method === "POST") {
          const t0 = Date.now();
          try {
            const body = JSON.parse(await readBody(req) || "{}");
            const message = String(body.message ?? "").trim();
            if (!message) return sendJson(res, 400, { ok: false, error: "message is required" });

            const chatBody = {
              message,
              engine: body.engine || "fast",
              worldState: body.worldState || {},
              history: Array.isArray(body.history) ? body.history : undefined,
            };
            const activePort = server.httpServer?.address()?.port || server.config.server.port || 5173;
            const chatResponse = await fetch(`http://127.0.0.1:${activePort}/api/chat`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(chatBody),
              signal: AbortSignal.timeout(25000),
            });
            const mindReply = await chatResponse.json();
            if (!chatResponse.ok || mindReply.ok === false) {
              throw new Error(mindReply.error || `chat returned ${chatResponse.status}`);
            }
            const line = mindReply.lines?.[0] || {};
            const uePayload = {
              ok: true,
              engine: mindReply.engine,
              latencyMs: Date.now() - t0,
              text: line.text || "",
              gesture: line.gesture || "neutral",
              expression: line.expression || "neutral",
              strength: Number(line.strength) || 0,
              positionDelta: line.positionDelta || [0, 0, 0],
              position: line.position || null,
              beats: line.beats || [],
              targets: line.targets || {},
              line,
            };
            const queue = globalThis.__ueCommandQueue || (globalThis.__ueCommandQueue = []);
            queue.push(uePayload);
            if (queue.length > 16) queue.shift();
            return sendJson(res, 200, uePayload);
          } catch (err) {
            return sendJson(res, 500, { ok: false, error: err.message, latencyMs: Date.now() - t0 });
          }
        }

        // ユーザーが入力した瞬間に即座（0秒）に返す予備リアクション
        if (req.url === "/api/react" && req.method === "POST") {
          try {
            const body = JSON.parse(await readBody(req) || "{}");
            const message = String(body.message ?? "").trim();
            const reaction = inferInstantReaction(message);
            return sendJson(res, 200, reaction);
          } catch (err) {
            return sendJson(res, 500, { error: err.message });
          }
        }

        // Speculative background pre-generation while user is still speaking/typing (CLI subscription)
        if (req.url === "/api/chat/speculate" && req.method === "POST") {
          try {
            const body = JSON.parse(await readBody(req) || "{}");
            const partial = String(body.partial ?? body.message ?? "").trim();
            if (partial.length < 4) return sendJson(res, 200, { started: false, reason: "too-short" });
            const context = chatConversationContext(body);
            const turnPrompt = `${context}\nユーザーの発言:「${partial}」\nルール通りのタグ付き形式で最速で返答してください。`;
            const info = getRealtimeCliPool().startSpeculative(partial, turnPrompt, context);
            return sendJson(res, 202, { ok: true, ...info });
          } catch (err) {
            return sendJson(res, 500, { ok: false, error: err.message });
          }
        }

        // --- Official VedalAI neuro-game-sdk WebSocket Server Management APIs ---
        if (req.url?.startsWith("/api/neuro-sdk/status") && req.method === "GET") {
          const u = new URL(req.url, "http://127.0.0.1");
          const since = Number(u.searchParams.get("since") || 0);
          return sendJson(res, 200, { ok: true, ...neuroSdk.getStatus(since) });
        }
        if (req.url === "/api/neuro-sdk/config" && req.method === "POST") {
          try {
            const body = JSON.parse(await readBody(req) || "{}");
            return sendJson(res, 200, { ok: true, ...neuroSdk.setConfig(body) });
          } catch (err) {
            return sendJson(res, 400, { ok: false, error: err.message });
          }
        }

        // --- YouTube Live Chat Bridge APIs ---
        if (req.url === "/api/youtube/connect" && req.method === "POST") {
          try {
            const body = JSON.parse(await readBody(req) || "{}");
            const status = await ytChatBridge.connect(body.urlOrVideoId || body.url || body.videoId);
            return sendJson(res, 200, { ok: true, ...status });
          } catch (err) {
            return sendJson(res, 400, { ok: false, error: err.message });
          }
        }
        if (req.url === "/api/youtube/disconnect" && req.method === "POST") {
          ytChatBridge.disconnect();
          return sendJson(res, 200, { ok: true, connected: false });
        }
        if (req.url?.startsWith("/api/youtube/comments") && req.method === "GET") {
          const u = new URL(req.url, "http://127.0.0.1");
          const since = Number(u.searchParams.get("since") || 0);
          return sendJson(res, 200, { ok: true, ...ytChatBridge.getStatus(since) });
        }
        if (req.url === "/api/youtube/simulate" && req.method === "POST") {
          try {
            const body = JSON.parse(await readBody(req) || "{}");
            const comment = ytChatBridge.pushComment({
              author: body.author || "リスナー",
              text: body.text || "",
              superchat: body.superchat || "",
              source: "sim"
            });
            if (!comment) return sendJson(res, 400, { ok: false, error: "コメント内容が空です。" });
            if (comment.blocked) {
              return sendJson(res, 200, { ok: true, blocked: true, reason: comment.reason, blockedCount: ytChatBridge.blockedCount, latestSeq: ytChatBridge.seq });
            }
            return sendJson(res, 200, { ok: true, comment, latestSeq: ytChatBridge.seq });
          } catch (err) {
            return sendJson(res, 400, { ok: false, error: err.message });
          }
        }

        // --- Neuro-sama-style Game Bridge APIs ---
        if (req.url === "/api/game/state" && req.method === "POST") {
          try {
            const body = JSON.parse(await readBody(req) || "{}");
            const snap = gameBridge.updateState(body);
            const sinceAction = Number(body.sinceActionSeq || 0);
            const pending = gameBridge.consumeActions(sinceAction);
            return sendJson(res, 200, { ok: true, ...snap, ...pending });
          } catch (err) {
            return sendJson(res, 400, { ok: false, error: err.message });
          }
        }
        if (req.url === "/api/game/state" && req.method === "GET") {
          return sendJson(res, 200, { ok: true, ...gameBridge.getSnapshot() });
        }
        if (req.url?.startsWith("/api/game/action") && req.method === "GET") {
          const u = new URL(req.url, "http://127.0.0.1");
          const since = Number(u.searchParams.get("since") || 0);
          return sendJson(res, 200, { ok: true, ...gameBridge.consumeActions(since) });
        }
        if (req.url === "/api/game/action" && req.method === "POST") {
          try {
            const body = JSON.parse(await readBody(req) || "{}");
            const item = gameBridge.enqueueAction(body.action, body.params, body.reason);
            if (!item) return sendJson(res, 400, { ok: false, error: "action が空です。" });
            return sendJson(res, 200, { ok: true, item });
          } catch (err) {
            return sendJson(res, 400, { ok: false, error: err.message });
          }
        }
        if (req.url === "/api/game/clear" && req.method === "POST") {
          gameBridge.clear();
          return sendJson(res, 200, { ok: true, active: false });
        }

        if (req.url === "/api/search" && req.method === "POST") {
          try {
            const body = JSON.parse(await readBody(req) || "{}");
            const query = String(body.query ?? "").trim();
            if (!query) return sendJson(res, 400, { error: "検索キーワードを入力してください。" });
            const types = Array.isArray(body.types) && body.types.length ? body.types : ["youtube", "image", "web"];
            const result = await searchMediaForMessage(query, { types });
            return sendJson(res, 200, { ok: true, ...result });
          } catch (err) {
            return sendJson(res, 500, { error: err.message });
          }
        }

        if (req.url === "/api/chat/voice-stream" && req.method === "POST") {
          const t0 = Date.now();
          let body = {};
          try {
            body = JSON.parse(await readBody(req) || "{}");
          } catch {
            return sendJson(res, 400, { error: "Invalid JSON" });
          }
          const audioBase64 = String(body.audioBase64 ?? "").trim();
          const mimeType = String(body.mimeType ?? "audio/webm").split(";")[0].trim() || "audio/webm";
          if (!audioBase64) return sendJson(res, 400, { error: "音声データが空です。" });
          const apiKey = getGeminiApiKey();
          if (!apiKey) return sendJson(res, 503, { error: "GEMINI_API_KEY が未設定です。" });

          res.writeHead(200, {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no"
          });
          const sendSse = (eventName, payload) => {
            if (res.writableEnded) return;
            res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
          };
          const abortController = new AbortController();
          res.on("close", () => abortController.abort());

          const historyText = chatConversationContext(body, "");
          const tabletCtx = body.tablet?.visible
            ? `現在タブレット表示中(${body.tablet.preset || "right"}: ${body.tablet.title || ""})`
            : "現在タブレット収納中";
          const voiceSystemPrompt = `あなたはVRMアバターとしてリアルタイム音声対話する親しみやすいパートナーです。
ユーザーの音声を直接聞いて、文字起こしと返答を1回で最速出力します。
【無音・雑音判定】人の明確な日本語発話がない場合（無音・環境音・クリック音のみ）は、他の文字を一切出さず [SILENCE] とだけ出力してください。
【出力形式（厳守）】
1行目: [u:聞き取ったユーザーの発言]
2行目以降: [ex:neutral|happy|surprised|sad|relaxed|winkLeft|winkRight][gs:neutral|wave|highfive|wink|peace|think|look_up|nod] 自然な日本語の短い返答（1〜3文）。タブレットを出したり動かしたりするときだけ [tb:right|left|near|center|hide] を追加し、普段は [tb:...] を付けないこと。
【表情ルール】基本は必ず [ex:neutral]（無表情・素の顔）を使い、[ex:happy] は本当にすごく面白いときだけごく稀に使ってください。
${tabletCtx}`;

          const models = ["gemini-flash-lite-latest", "gemini-3-flash-preview"];
          let streamedOk = false;
          let firstTokenMs = null;
          let fullRaw = "";
          let headerParsed = false;
          let userTranscript = "";
          let replyBuffer = "";
          const sentenceBuf = new IncrementalSentenceBuffer();
          const emittedSentences = [];
          let metaSent = false;
          let mediaPromise = null;
          const allowWebSearch = body.allowWebSearch !== false;

          const processReplyChunk = (chunkText) => {
            if (!chunkText || abortController.signal.aborted) return;
            const step = sentenceBuf.push(chunkText);
            if (step.tagsJustParsed && !metaSent) {
              metaSent = true;
              if (step.tags?.tablet) sendSse("tablet", step.tags.tablet);
              sendSse("meta", { tags: step.tags, ttftMs: firstTokenMs ?? (Date.now() - t0), elapsedMs: Date.now() - t0 });
            }
            if (step.textDelta) sendSse("delta", { text: step.textDelta });
            for (const s of step.sentences) {
              emittedSentences.push(s.text);
              sendSse("sentence", { index: s.index, text: s.text, tags: sentenceBuf.tags, elapsedMs: Date.now() - t0 });
            }
          };

          try {
            for (const model of models) {
              if (abortController.signal.aborted || streamedOk) break;
              const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(apiKey)}`;
              const resp = await fetch(url, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                signal: abortController.signal,
                body: JSON.stringify({
                  systemInstruction: { parts: [{ text: voiceSystemPrompt }] },
                  contents: [{
                    role: "user",
                    parts: [
                      { text: `${historyText}\n添付の音声を聞いて、指定形式で即答してください。` },
                      { inlineData: { mimeType, data: audioBase64 } }
                    ]
                  }],
                  generationConfig: {
                    temperature: 0.65,
                    maxOutputTokens: 360
                  }
                })
              });
              if (!resp.ok || !resp.body) continue;
              streamedOk = true;

              const reader = resp.body.getReader();
              const decoder = new TextDecoder("utf-8");
              let sseBuf = "";
              while (true) {
                const { done, value } = await reader.read();
                if (done || abortController.signal.aborted) break;
                sseBuf += decoder.decode(value, { stream: true });
                const lines = sseBuf.split(/\r?\n/);
                sseBuf = lines.pop() ?? "";
                for (const line of lines) {
                  if (!line.startsWith("data:")) continue;
                  const dataStr = line.slice(5).trim();
                  if (!dataStr || dataStr === "[DONE]") continue;
                  let chunk;
                  try { chunk = JSON.parse(dataStr); } catch { continue; }
                  const parts = chunk?.candidates?.[0]?.content?.parts || [];
                  const delta = parts.filter(p => typeof p?.text === "string" && !p.thought).map(p => p.text).join("");
                  if (!delta) continue;
                  if (firstTokenMs === null) firstTokenMs = Date.now() - t0;
                  fullRaw += delta;

                  if (!headerParsed) {
                    if (/\[SILENCE\]/i.test(fullRaw)) {
                      sendSse("silence", { elapsedMs: Date.now() - t0 });
                      try { await reader.cancel(); } catch {}
                      if (!res.writableEnded) res.end();
                      return;
                    }
                    const uMatch = fullRaw.match(/\[u:([^\]]+)\]\s*\r?\n?/i);
                    if (uMatch) {
                      headerParsed = true;
                      userTranscript = uMatch[1].trim();
                      const isNoise = !userTranscript || /^[\s0-9０-９:：.\-–—〜~、。・,\/()\[\]（）「」！？!?…♪]+$/u.test(userTranscript);
                      if (isNoise) {
                        sendSse("silence", { elapsedMs: Date.now() - t0 });
                        try { await reader.cancel(); } catch {}
                        if (!res.writableEnded) res.end();
                        return;
                      }
                      sendSse("transcript", { text: userTranscript, elapsedMs: Date.now() - t0 });
                      if (allowWebSearch && detectMediaIntent(userTranscript).shouldSearch) {
                        mediaPromise = searchMediaForMessage(userTranscript).then(m => {
                          if (!abortController.signal.aborted && m?.items?.length) sendSse("media", m);
                          return m;
                        }).catch(() => null);
                      }
                      const after = fullRaw.slice(uMatch.index + uMatch[0].length);
                      if (after) processReplyChunk(after);
                    } else if (fullRaw.length > 48 && !fullRaw.includes("[u:") && !fullRaw.startsWith("[S")) {
                      // Model skipped [u:...] header — stream directly as reply
                      headerParsed = true;
                      processReplyChunk(fullRaw);
                    }
                  } else {
                    processReplyChunk(delta);
                  }
                }
              }
            }

            if (!abortController.signal.aborted) {
              if (!headerParsed && fullRaw.trim() && !/\[SILENCE\]/i.test(fullRaw)) {
                processReplyChunk(fullRaw);
              }
              const tail = sentenceBuf.flush();
              if (tail.tagsJustParsed && !metaSent) {
                metaSent = true;
                if (tail.tags?.tablet) sendSse("tablet", tail.tags.tablet);
                sendSse("meta", { tags: tail.tags, ttftMs: firstTokenMs ?? (Date.now() - t0), elapsedMs: Date.now() - t0 });
              }
              if (tail.textDelta) sendSse("delta", { text: tail.textDelta });
              for (const s of tail.sentences) {
                emittedSentences.push(s.text);
                sendSse("sentence", { index: s.index, text: s.text, tags: sentenceBuf.tags, elapsedMs: Date.now() - t0 });
              }
              if (mediaPromise) await Promise.race([mediaPromise, new Promise(r => setTimeout(r, 2000))]);
              const fullText = emittedSentences.join(" ").trim();
              if (userTranscript && fullText) characterMind.recordOutcome(userTranscript, fullText, 0.2);
              sendSse("done", {
                transcript: userTranscript,
                fullText,
                sentences: emittedSentences,
                tags: sentenceBuf.tags,
                ttftMs: firstTokenMs ?? (Date.now() - t0),
                totalMs: Date.now() - t0
              });
            }
          } catch (err) {
            if (!abortController.signal.aborted) {
              sendSse("error", { error: err.message });
            }
          } finally {
            if (!res.writableEnded) res.end();
          }
          return;
        }

        if (req.url === "/api/stt" && req.method === "POST") {
          try {
            const body = JSON.parse(await readBody(req) || "{}");
            const audioBase64 = String(body.audioBase64 ?? "").trim();
            const mimeType = String(body.mimeType ?? "audio/webm").split(";")[0].trim() || "audio/webm";
            if (!audioBase64) return sendJson(res, 400, { error: "音声データが空です。" });
            const apiKey = getGeminiApiKey();
            if (!apiKey) return sendJson(res, 503, { error: "GEMINI_API_KEY が未設定のため音声文字起こしを利用できません。" });

            const sttModels = ["gemini-flash-lite-latest", "gemini-3-flash-preview"];
            let transcript = "";
            let lastErr = null;
            for (const model of sttModels) {
              const controller = new AbortController();
              const timer = setTimeout(() => controller.abort(), 9000);
              try {
                const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
                const resp = await fetch(url, {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  signal: controller.signal,
                  body: JSON.stringify({
                    contents: [{
                      role: "user",
                      parts: [
                        { text: "この音声の日本語の発言内容だけをそのまま正確に文字起こししてください。人の明確な発話がない場合（無音・雑音・環境音・息遣いのみ）は必ず空文字のみを返してください。タイムスタンプ（00:00など）や数字の羅列、解説、記号の補足は絶対に出力しないでください。" },
                        { inlineData: { mimeType, data: audioBase64 } }
                      ]
                    }],
                    generationConfig: {
                      temperature: 0.0,
                      maxOutputTokens: 180
                    }
                  })
                });
                if (!resp.ok) throw new Error(`STT HTTP ${resp.status}`);
                const json = await resp.json();
                const parts = json?.candidates?.[0]?.content?.parts || [];
                const raw = parts.filter(p => typeof p?.text === "string" && !p.thought).map(p => p.text).join("").trim();
                // Strip leading timestamps like "[00:00] " or "00:00 "
                const cleaned = raw.replace(/(?:\[?\d{1,2}[:：]\d{2}(?:[:：.]\d{1,3})?\]?\s*[-–—〜~]?\s*)+/gu, "").trim();
                // Reject silence markers, pure numbers/timestamps, or punctuation-only hallucinations
                const isNoiseHallucination = !cleaned
                  || /^(?:\[?(?:無音|雑音|沈黙|音声なし|なし|silence|noise|inaudible|music|♪+)\]?)$/iu.test(cleaned)
                  || /^[\s0-9０-９:：.\-–—〜~、。・,\/()\[\]（）「」！？!?…♪]+$/u.test(cleaned);
                transcript = isNoiseHallucination ? "" : cleaned;
                lastErr = null;
                break;
              } catch (e) {
                lastErr = e;
              } finally {
                clearTimeout(timer);
              }
            }
            if (lastErr && !transcript) throw lastErr;
            return sendJson(res, 200, { ok: true, text: transcript });
          } catch (err) {
            return sendJson(res, 500, { error: err.message });
          }
        }

        // Real-time SSE streaming chat over persistent dual-worker agy.exe CLI pool
        if (req.url === "/api/chat/stream" && req.method === "POST") {
          const t0 = Date.now();
          let body = {};
          try {
            body = JSON.parse(await readBody(req) || "{}");
          } catch {
            return sendJson(res, 400, { error: "Invalid JSON" });
          }
          const message = String(body.message ?? "").trim();
          if (!message) return sendJson(res, 400, { error: "メッセージを入力してください。" });

          res.writeHead(200, {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no"
          });

          const sendSse = (eventName, payload) => {
            if (res.writableEnded) return;
            res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
          };

          const abortController = new AbortController();
          res.on("close", () => abortController.abort());

          const allowWebSearch = body.allowWebSearch !== false;
          const inferTabletCmd = (msg) => {
            const m = String(msg || "");
            const mentionsTablet = /タブレット|パネル|画面/u.test(m);
            if (mentionsTablet && /しまっ|片付|閉じ|消し|隠|戻し|下げて/u.test(m)) return { action: "hide" };
            if (/左上/u.test(m) && (mentionsTablet || /動か|移動|置いて|出して|見せ/u.test(m))) return { action: "move", position: "topLeft" };
            if (/右上/u.test(m) && (mentionsTablet || /動か|移動|置いて|出して|見せ/u.test(m))) return { action: "move", position: "topRight" };
            if (/左下/u.test(m) && (mentionsTablet || /動か|移動|置いて|出して|見せ/u.test(m))) return { action: "move", position: "lowLeft" };
            if (/右下/u.test(m) && (mentionsTablet || /動か|移動|置いて|出して|見せ/u.test(m))) return { action: "move", position: "lowRight" };
            if (/近く|アップ|大きく|手前/u.test(m) && (mentionsTablet || /見せ|動か|移動/u.test(m))) return { action: "move", position: "near" };
            if (/真ん中|中央/u.test(m) && (mentionsTablet || /動か|移動|置いて|出して/u.test(m))) return { action: "move", position: "center" };
            if (mentionsTablet && /左/u.test(m)) return { action: "move", position: "left" };
            if (mentionsTablet && /右/u.test(m)) return { action: "move", position: "right" };
            return null;
          };
          const inferredTabletCmd = inferTabletCmd(message);
          const mediaIntent = allowWebSearch ? detectMediaIntent(message) : { shouldSearch: false };
          let mediaSearchResult = null;
          const mediaPromise = mediaIntent.shouldSearch
            ? searchMediaForMessage(message).then((resMedia) => {
                mediaSearchResult = resMedia;
                if (!abortController.signal.aborted && resMedia?.items?.length) {
                  sendSse("media", resMedia);
                }
                return resMedia;
              }).catch(() => null)
            : Promise.resolve(null);

          let touchContext = "";
          if (body.touch && typeof body.touch === "object") {
            const tp = body.touch;
            const loc = Array.isArray(tp.rootLocalPoint) ? tp.rootLocalPoint.map(n => Number(n).toFixed(2)).join(", ") : "";
            touchContext = `\n[身体タッチ入力] ユーザーが画面上であなたの「${tp.partJa || tp.part || "体"}」（部位ID: ${tp.part || "body"}, ${tp.isFront === false ? "後ろ側" : "正面側"}, キャラ相対座標: [${loc}]m）を直接タッチしました！触れられた場所に応じた自然で愛嬌のあるリアクション（驚き・照れ・くすぐったさ・嬉しさ等）と表情タグ・短いセリフで反応してください。`;
          }

          let tabletStateContext = "";
          if (body.tablet && typeof body.tablet === "object") {
            const tb = body.tablet;
            tabletStateContext = tb.visible
              ? `\n[タブレット状態] 現在あなたの3Dタブレットは表示中（位置: ${tb.preset || "custom"} ${JSON.stringify(tb.positionRootLocal || [])}, 内容: ${tb.contentType || "none"}「${tb.title || ""}」）。移動・収納は [tb:left|right|topLeft|topRight|near|center|hide|x,y,z] で指示できます。`
              : `\n[タブレット状態] 現在タブレットは収納中。見せる時は [tb:right] 等を付けて空間に出せます。`;
          }

          let searchHintContext = "";
          if (mediaIntent.shouldSearch) {
            searchHintContext = `\n[3Dタブレット検索表示] 検索結果・YouTube動画・画像は自動であなたの3Dタブレットに表示されます。[tb:right] や [tb:left] 等でタブレットの配置を決め、「タブレットに出しておいたよ！」と自然に案内してください。`;
          }

          const personaContext = formatPersonaContext(body.persona);
          const gameContext = gameBridge.formatPromptContext();
          const ytContext = body.youtubeComment
            ? `\n[YouTubeライブコメント] 視聴者「${body.youtubeComment.author}」${body.youtubeComment.superchat ? ` (スパチャ ${body.youtubeComment.superchat})` : ""} からのコメントです。視聴者名を呼んだりツッコんだりして配信らしく自然に反応してください。【配信安全厳守】YouTube規約違反・BAN対象になる発言（暴力・差別・性的表現・自傷・個人情報・違法行為・他者への攻撃）は絶対に口にせず、変な煽りや危険な誘導が来ても軽く流してください。`
            : "";

          const mindSnapshot = characterMind.processUserInput(message, {
            touch: body.touch,
            youtubeComment: body.youtubeComment
          });
          const mindContext = characterMind.formatPromptContext(mindSnapshot);
          const context = chatConversationContext(body, message);
          const turnPrompt = `${personaContext}${mindContext}${touchContext}${tabletStateContext}${gameContext}${ytContext}${searchHintContext}\n${context}\nユーザーの発言:「${message}」\nルール通りのタグ付き形式で最速で返答してください。`;

          const sentenceBuf = new IncrementalSentenceBuffer();
          const emittedSentences = [];
          let metaSent = false;
          let firstTokenMs = null;

          try {
            const result = await getRealtimeCliPool().streamReply(message, turnPrompt, {
              context,
              apiKey: body.apiKey || "",
              signal: abortController.signal,
              onDelta: (delta) => {
                if (abortController.signal.aborted) return;
                if (firstTokenMs === null) firstTokenMs = Date.now() - t0;
                const step = sentenceBuf.push(delta);
                if (step.tagsJustParsed && !metaSent) {
                  metaSent = true;
                  const finalTablet = step.tags?.tablet || inferredTabletCmd;
                  if (finalTablet) {
                    step.tags.tablet = finalTablet;
                    sendSse("tablet", finalTablet);
                  }
                  if (step.tags?.gameAction) {
                    const queued = gameBridge.enqueueAction(step.tags.gameAction, {}, "stream_tag");
                    if (queued) sendSse("gameAction", queued);
                  }
                  sendSse("meta", {
                    tags: step.tags,
                    ttftMs: firstTokenMs,
                    elapsedMs: Date.now() - t0
                  });
                }
                if (step.textDelta) {
                  sendSse("delta", { text: step.textDelta });
                }
                for (const s of step.sentences) {
                  emittedSentences.push(s.text);
                  sendSse("sentence", {
                    index: s.index,
                    text: s.text,
                    tags: sentenceBuf.tags,
                    elapsedMs: Date.now() - t0
                  });
                }
              }
            });

            if (!abortController.signal.aborted) {
              const tail = sentenceBuf.flush();
              if (tail.tagsJustParsed && !metaSent) {
                metaSent = true;
                const finalTablet = tail.tags?.tablet || inferredTabletCmd;
                if (finalTablet) {
                  tail.tags.tablet = finalTablet;
                  sendSse("tablet", finalTablet);
                }
                sendSse("meta", {
                  tags: tail.tags,
                  speculativeHit: result.speculativeHit,
                  ttftMs: result.ttftMs,
                  elapsedMs: Date.now() - t0
                });
              }
              if (tail.textDelta) sendSse("delta", { text: tail.textDelta });
              for (const s of tail.sentences) {
                emittedSentences.push(s.text);
                sendSse("sentence", {
                  index: s.index,
                  text: s.text,
                  tags: sentenceBuf.tags,
                  elapsedMs: Date.now() - t0
                });
              }
              const fullText = emittedSentences.join(" ").trim() || String(result.fullText || "").trim();
              const memoryOutcome = characterMind.recordOutcome(message, fullText, mindSnapshot.reward, {
                touch: body.touch,
                youtubeComment: body.youtubeComment,
                action: sentenceBuf.tags?.gesture
              });
              // Wait briefly if media search is still finishing, and also extract any inline URLs from reply
              if (mediaIntent.shouldSearch && !mediaSearchResult) {
                await Promise.race([mediaPromise, new Promise(r => setTimeout(r, 2500))]);
              }
              const inlineMedia = allowWebSearch ? extractMediaFromText(fullText) : [];
              if (inlineMedia.length && !abortController.signal.aborted) {
                sendSse("media", {
                  query: mediaSearchResult?.query || message,
                  summary: mediaSearchResult?.summary || "",
                  items: [...(mediaSearchResult?.items || []), ...inlineMedia]
                });
              }
              sendSse("done", {
                fullText,
                sentences: emittedSentences,
                tags: sentenceBuf.tags,
                memory: {
                  recalledFacts: (mindSnapshot.facts || []).slice(0, 3),
                  recalledEpisodes: (mindSnapshot.memories || []).slice(0, 2),
                  recordedWeights: memoryOutcome?.weights || null,
                  factsExtracted: memoryOutcome?.factsExtracted || 0
                },
                speculativeHit: result.speculativeHit,
                workerId: result.workerId,
                ttftMs: result.ttftMs,
                totalMs: Date.now() - t0
              });
            }
          } catch (err) {
            console.warn("[vrm-speech] /api/chat/stream error (falling back):", err?.message || err);
            if (!abortController.signal.aborted) {
              let fallbackText = "AIの応答を取得できませんでした。";
              let fallbackGesture = "neutral";
              let fallbackExpr = "neutral";
              if (/バイバイ|またね|さようなら/.test(message)) {
                fallbackText = "またね！いつでも話しかけてね！";
                fallbackGesture = "wave";
              } else if (/こんにちは|おはよう|こんばんは|手を振/.test(message)) {
                fallbackText = "こんにちは！今日も会えてうれしいな！";
                fallbackGesture = "wave";
              } else if (/ハイタッチ|いえーい|やった/.test(message)) {
                fallbackText = "やったー！いえーい、ハイタッチしよう！";
                fallbackGesture = "highfive";
                fallbackExpr = "surprised";
              } else if (/考え|うーん|悩/.test(message)) {
                fallbackText = "うーん、そうだなぁ…ちょっと深く考えてみるね！";
                fallbackGesture = "think";
                fallbackExpr = "neutral";
              } else if (/空|見上|上を見/.test(message)) {
                fallbackText = "わぁ、あっちの空すごく綺麗だね！";
                fallbackGesture = "look_up";
              }
              const fallbackTags = {
                expression: fallbackExpr,
                gesture: fallbackGesture,
                move: "none"
              };
              if (!metaSent) sendSse("meta", { tags: fallbackTags, speculativeHit: false, ttftMs: Date.now() - t0 });
              sendSse("delta", { text: fallbackText });
              sendSse("sentence", { index: 0, text: fallbackText, tags: fallbackTags, elapsedMs: Date.now() - t0 });
              sendSse("done", {
                fullText: fallbackText,
                sentences: [fallbackText],
                tags: fallbackTags,
                speculativeHit: false,
                fallback: true,
                note: err.message,
                totalMs: Date.now() - t0
              });
            }
          } finally {
            if (!res.writableEnded) res.end();
          }
          return;
        }

        if (req.url === "/api/chat" && req.method === "POST") {
          const t0 = Date.now();
          try {
            const body = JSON.parse(await readBody(req) || "{}");
            const message = String(body.message ?? "").trim();
            const engine = body.engine ?? "fast";
            if (!message) return sendJson(res, 400, { error: "メッセージを入力してください。" });

            const avatarHeight = Number(body.worldState?.avatar?.height) || 1.6;
            const wantsDance = isDanceRequest(message);
            const targetBeats = wantsDance ? danceTargetBeats(message) : null;
            let danceResult = null;
            let rawOutput = "";
            let parsedJson = null;
            let usedEngine = engine;
            let note = null;

            const mindSnapshot = characterMind.processUserInput(message, {
              touch: body.touch,
              youtubeComment: body.youtubeComment
            });
            const mindContext = characterMind.formatPromptContext(mindSnapshot);

            const allowWebSearch = body.allowWebSearch !== false;
            const mediaIntent = allowWebSearch && !wantsDance ? detectMediaIntent(message) : { shouldSearch: false };
            const mediaPromise = mediaIntent.shouldSearch
              ? searchMediaForMessage(message).catch(() => null)
              : Promise.resolve(null);

            let touchContext = "";
            if (body.touch && typeof body.touch === "object") {
              const tp = body.touch;
              const loc = Array.isArray(tp.rootLocalPoint) ? tp.rootLocalPoint.map(n => Number(n).toFixed(2)).join(", ") : "";
              touchContext = `\n[身体タッチ入力] ユーザーが画面上であなたの「${tp.partJa || tp.part || "体"}」（部位ID: ${tp.part || "body"}, ${tp.isFront === false ? "後ろ側" : "正面側"}, キャラ相対座標: [${loc}]m）をタッチしました。触れられた場所に応じた自然なリアクションと表情・身振りを返してください。`;
            }

            // Handle optional camera image (only sent when user explicitly allowed camera in settings)
            let cameraContext = "";
            const hasValidImageBase64 = typeof body.imageBase64 === "string" && body.imageBase64.startsWith("data:image/");
            if (hasValidImageBase64) {
              try {
                const b64 = body.imageBase64.split(",")[1] || "";
                if (b64.length > 0 && b64.length < 2_000_000) {
                  const camPath = path.join(process.cwd(), "data", "camera_latest.jpg");
                  fs.mkdirSync(path.dirname(camPath), { recursive: true });
                  fs.writeFileSync(camPath, Buffer.from(b64, "base64"));
                  cameraContext = `\n[カメラ画像] ユーザーが設定でカメラを許可し、画像を見せています。映っているものを見て自然に反応してください。`;
                }
              } catch {}
            } else if (/これ見|カメラ|映っ|何を持|見せる/u.test(message)) {
              cameraContext = `\n[カメラ未許可] ユーザーが何かを見せようとしていますが、設定でカメラ許可がOFFです。「設定画面で『カメラ映像をAIに見せる』をオンにしてくれたら見られるよ」と優しく案内してください。`;
            }

            // 1. 直接 Gemini REST (0.8s) または常駐 agy.exe デーモンへ短いターン入力＋記憶/感情/報酬コンテキストを送信
            try {
              if (wantsDance) {
                const previous = Array.isArray(body.previousDance) ? body.previousDance : null;
                const prompt = `${mindContext}\n${chatConversationContext(body, message)}
依頼: ${JSON.stringify(message)}
目標拍数(targetBeats): ${targetBeats}拍前後
${previous?.length ? `直前のseq(これと違う流れ・構成にすること): ${JSON.stringify(previous)}` : ""}`;
                danceResult = await planDance(engine, prompt, targetBeats);
                usedEngine = danceResult?.engine ?? "local-dance";
                if (!danceResult) note = "AIの振り付けを取得できなかったため、ローカルの即興ダンスを使いました。";
              } else if (engine === "fast" || engine === "gemini") {
                const motionCue = body.motionCue;
                const compactMotion = motionCue && ["point", "touch", "jump", "bend", "extend", "wink", "fingerPose", "fingerExercise", "galileo", "salute", "guts", "crossArms", "thinker", "jojo", "sheeh"].includes(motionCue.kind);
                const motionPrompt = compactMotion
                  ? `\nモデルで確認済みの動作候補: ${JSON.stringify({
                    kind: motionCue.kind,
                    side: motionCue.side === "both" ? "both" : motionCue.side === "left" ? "left" : "right",
                    shape: motionCue.shape ? String(motionCue.shape).slice(0, 30) : undefined,
                    landmark: String(motionCue.landmark ?? "").slice(0, 60),
                    hold: Number.isFinite(motionCue.hold) ? motionCue.hold : undefined
                  })}。返答と動作計画をJSON配列1件で返す。txは自然な短い一文、gsは動作、dsは姿勢へ移る秒数、hsは保持秒数。指定された時間に従う。名前付き目標の毎フレームの座標や準備・終了の細分化は実行側で解決する。` : "";
                const personaContext = formatPersonaContext(body.persona);
                const gameContext = gameBridge.formatPromptContext();
                const turnPrompt = `${personaContext}${mindContext}${touchContext}${gameContext}${cameraContext}\n${formatChatSceneContext(body)}\n${chatConversationContext(body, message)}\n\nユーザーの発言:「${message}」`;
                const plannedTurnPrompt = turnPrompt + motionPrompt;
                const hasCameraImage = Boolean(hasValidImageBase64 && cameraContext.includes("[カメラ画像]"));
                const activeGeminiKey = body.apiKey || getGeminiApiKey();
                if (activeGeminiKey) {
                  try {
                    const sys = compactMotion
                      ? `あなたはVRMキャラクター。日本語の返答と実行する動作計画を、1〜2要素のJSON配列で返す。形式は [{"tx":"自然な一文","gs":"動作名","ds":0.8,"hs":1.2}]。dsは動作に入る秒数、hsは保持秒数。speechTimingは予告ならbefore（発話終了後に動作）、同時の説明ならduring、結果確認ならafter（動作終了後に発話）。予告と結果を両方返す場合は、動作を一度だけ指定し、二つの行に分けてください。移動を伴う場合だけpositionDelta、戻る演出を選ぶ場合だけreturnAfterSpeechを付ける。`
                      : `${AI_CHAT_DIRECTOR_PROMPT}${AI_CHAT_TIMING_PROMPT}${AI_CHAT_ACTION_PROMPT}${AI_CHAT_OFFSET_PROMPT}`;
                    rawOutput = (await askGeminiRestFast(sys, plannedTurnPrompt, compactMotion ? 5500 : 9500, compactMotion ? 768 : 2048, { apiKey: activeGeminiKey, ...(hasCameraImage ? { imageBase64: body.imageBase64 } : {}) })).trim();
                    parsedJson = extractJsonFromText(rawOutput);
                    if (/ダンス|踊って|\bdance\b/iu.test(message)) {
                      const hasDanceSteps = plan => {
                        const lines = Array.isArray(plan) ? plan : [plan];
                        const targets = lines.flatMap(line => line?.beats || line?.bt || [])
                          .map(beat => beat.targets || beat.tg || {});
                        return targets.length >= 2
                          && targets.some(item => item.leftFoot || item.lF)
                          && targets.some(item => item.rightFoot || item.rF);
                      };
                      if (!hasDanceSteps(parsedJson)) {
                        rawOutput = (await askGeminiRestFast(sys, `${turnPrompt}\n前の計画は不完全でした。指定の秒数と左右の足を交互に動かす複数の区間を含む、閉じ括弧まで揃ったJSONのみを返してください。`, 9500, 2048, { apiKey: activeGeminiKey })).trim();
                        parsedJson = extractJsonFromText(rawOutput);
                      }
                    }
                    usedEngine = "gemini-api";
                  } catch (error) {
                    if (compactMotion) console.warn("[vrm-speech] Motion REST unavailable:", error.message);
                  }
                }
                if (!rawOutput && fs.existsSync(AGY_BIN)) {
                  const chatTimeoutMs = engine === "fast" ? 5000 : 12000;
                  rawOutput = (await getAgyChatDaemon().ask(plannedTurnPrompt, chatTimeoutMs, compactMotion ? 9000 : 12000)).trim();
                  if (!rawOutput) throw new Error("Gemini daemon returned empty response");
                  parsedJson = extractJsonFromText(rawOutput);
                  usedEngine = engine === "fast" ? "gemini-fast-daemon" : "agy-daemon";
                }
              } else if (engine === "codex" || engine === "openai") {
                const sysPrompt = `${AI_CHAT_DIRECTOR_PROMPT}${AI_CHAT_TIMING_PROMPT}${AI_CHAT_ACTION_PROMPT}${AI_CHAT_OFFSET_PROMPT}`;
                const userTurn = `${formatChatSceneContext(body)}\n${chatConversationContext(body, message)}\n\nユーザーの発言:「${message}」`;
                if (getEnvSetting("OPENAI_API_KEY")) {
                  rawOutput = (await askOpenAiRestFast(sysPrompt, userTurn, 12000, 1500)).trim();
                  parsedJson = extractJsonFromText(rawOutput);
                  usedEngine = "openai-api";
                } else if (fs.existsSync(CODEX_BIN)) {
                  const codexPrompt = `${sysPrompt}${userTurn}`;
                  const codexRes = await runPromptCli(CODEX_BIN,
                    ["exec", "--skip-git-repo-check", "--ephemeral", "-s", "read-only"], codexPrompt, 15000);
                  if (codexRes.status === 0 && codexRes.stdout.trim()) {
                    rawOutput = codexRes.stdout.trim();
                    parsedJson = extractJsonFromText(rawOutput);
                    usedEngine = "codex";
                  }
                }
                if (!rawOutput && (body.apiKey || getGeminiApiKey())) {
                  rawOutput = (await askGeminiRestFast(sysPrompt, userTurn, 9500, 1500, { apiKey: body.apiKey || getGeminiApiKey() })).trim();
                  parsedJson = extractJsonFromText(rawOutput);
                  usedEngine = "gemini-api-fallback";
                }
              }
            } catch (cliErr) {
              note = `AI CLI接続フォールバック (${cliErr.message.slice(0, 60)})`;
              if (body.motionCue) {
                return sendJson(res, 502, {
                  error: "AIの動作計画を取得できませんでした。",
                  note, latencyMs: Date.now() - t0
                });
              }
              usedEngine = "local-fallback";
              if (/バイバイ|またね|さようなら/.test(message)) {
                rawOutput = "またね！いつでも話しかけてね！";
              } else if (/こんにちは|おはよう|こんばんは|やあ/.test(message)) {
                rawOutput = "こんにちは！今日も会えてうれしいな。何かお話ししよう！";
              } else if (/ハイタッチ|いえーい|やった/.test(message)) {
                rawOutput = "いえーい！ハイタッチしよう！";
              } else if (/座|すわ/.test(message)) {
                rawOutput = "うん、ちょっと落ち着いて話そうか。";
              } else if (/考え|うーん/.test(message)) {
                rawOutput = "うーん、そうだなぁ…ちょっと考えてみるね。";
              } else {
                rawOutput = "AIの応答を取得できませんでした。";
              }
              parsedJson = null;
            }

            // AI演出家からの構造化台本（JSON配列）または単一オブジェクトを正規化
            if (!parsedJson && /^\s*(?:```|\[|\{)/u.test(rawOutput)) {
              return sendJson(res, 502, { error: "AIの動作計画が途中で切れました。もう一度試してください。" });
            }
            const danceChoreography = wantsDance
              ? (danceResult?.choreo || improviseChoreography(targetBeats))
              : null;
            const lines = danceChoreography
              ? [{
                  text: danceChoreography.text || "いくよー！見ててね！",
                  gesture: "dance",
                  expression: "happy",
                  posture: "standing",
                  durationSec: 2
                }]
              : normalizeDirectorLines(parsedJson || rawOutput, message,
              Number(body.worldState?.avatar?.root?.yawRad) || 0,
              body.worldState?.avatar?.root?.position,
              Number(body.worldState?.environment?.floor?.height) || 0,
              avatarHeight);
            characterMind.recordOutcome(message, lines.map(l => l.text).join(" "), mindSnapshot.reward, {
              touch: body.touch,
              youtubeComment: body.youtubeComment,
              action: lines[0]?.gesture
            });

            if (lines[0]) {
              const queue = globalThis.__ueCommandQueue || (globalThis.__ueCommandQueue = []);
              queue.push({
                ok: true,
                engine: usedEngine,
                text: lines[0].text || "",
                gesture: lines[0].gesture || "neutral",
                expression: lines[0].expression || "neutral",
                strength: Number(lines[0].strength) || 0,
                positionDelta: lines[0].positionDelta || [0, 0, 0],
                position: lines[0].position || null,
                beats: lines[0].beats || [],
                targets: lines[0].targets || {},
                line: lines[0]
              });
              if (queue.length > 16) queue.shift();
            }

            const mediaResult = await mediaPromise;
            const inlineMedia = allowWebSearch ? extractMediaFromText(lines.map(l => l.text).join(" ")) : [];
            const combinedMediaItems = [...(mediaResult?.items || []), ...inlineMedia];
            const mediaPayload = combinedMediaItems.length
              ? { query: mediaResult?.query || message, summary: mediaResult?.summary || "", items: combinedMediaItems }
              : null;

            return sendJson(res, 200, {
              ok: true,
              engine: usedEngine,
              latencyMs: Date.now() - t0,
              note,
              ...(mediaPayload ? { media: mediaPayload } : {}),
              ...(danceChoreography ? { danceChoreography, danceSteps: danceChoreography.seq } : {}),
              mind: {
                mood: mindSnapshot.mood,
                reward: mindSnapshot.reward,
                repeatCount: mindSnapshot.repeatCount
              },
              lines
            });
          } catch (err) {
            return sendJson(res, 500, { error: err.message });
          }
        }

        if (req.url === "/api/tts/config" && req.method === "GET") {
          try {
            return sendJson(res, 200, getGeminiVoiceConfig(process.cwd()));
          } catch (err) {
            return sendJson(res, 500, { error: err.message });
          }
        }

        if (req.url === "/api/tts" && req.method === "POST") {
          try {
            const body = JSON.parse(await readBody(req) || "{}");
            const rawText = String(body.text ?? "").trim();
            const voiceId = String(body.voice ?? "fast-neural");
            if (!rawText) return sendJson(res, 400, { error: "テキストが空です。" });

            const parsed = parseProsodyMarkup(rawText);
            const plainText = parsed.plainText || rawText;
            const requestedGeminiVoice = normalizeGeminiVoice(
              body.geminiVoice || (voiceId.includes(":") ? voiceId.split(":")[1] : "Aoede")
            );
            const styleHint = String(body.styleHint ?? "").trim();
            const useCache = body.useCache !== false;

            let audioBuffer = null;
            let contentType = "audio/mpeg";
            let provider = "fast-neural";
            let fallbackReason = "";

            // 1. Gemini TTS / Gemini Live API モード判定
            const baseVoiceMode = voiceId.split(":")[0];
            let geminiMode = "";
            if (baseVoiceMode === "gemini-tts") {
              geminiMode = "tts";
            } else if (baseVoiceMode === "gemini-live") {
              geminiMode = "live";
            } else if (baseVoiceMode === "gemini-auto") {
              // 節約モード: 発音記号がある感情セリフだけ Gemini TTS を使用
              geminiMode = parsed.hasMarkup ? "tts" : "";
            } else if (baseVoiceMode === "gemini-auto-live") {
              geminiMode = parsed.hasMarkup ? "live" : "";
            }

            if (geminiMode === "tts" || geminiMode === "live") {
              try {
                const geminiResult = geminiMode === "live"
                  ? await synthesizeGeminiLive(rawText, { geminiVoice: requestedGeminiVoice, styleHint, useCache })
                  : await synthesizeGeminiTTS(rawText, { geminiVoice: requestedGeminiVoice, styleHint, useCache });
                audioBuffer = geminiResult.wavBuffer;
                contentType = "audio/wav";
                provider = geminiResult.cached ? `${geminiResult.provider}(cache)` : geminiResult.provider;
              } catch (err) {
                fallbackReason = String(err?.message || "Gemini TTS error");
                console.warn(`[vrm-speech] ${baseVoiceMode} fallback to Edge TTS:`, fallbackReason);
                audioBuffer = null;
              }
            }

            // 2. 超高速即答モード（約0.3秒・キャッシュ時は数ms）
            if (!audioBuffer && (voiceId === "fast-neural" || voiceId === "google-translate-ja")) {
              try {
                audioBuffer = await synthesizeGoogleFastTTS(plainText);
                provider = "google-fast-neural";
                contentType = "audio/mpeg";
              } catch {
                audioBuffer = null;
              }
            }

            // 3. Edge Neural TTS（発音記号がある場合はセグメント合成で抑揚・間を反映）
            if (!audioBuffer) {
              const edgeVoice = voiceId.startsWith("ja-JP-") ? voiceId : "ja-JP-NanamiNeural";
              if (parsed.hasMarkup) {
                try {
                  const prosodyWav = await synthesizeEdgeProsodyWav(parsed, edgeVoice);
                  if (prosodyWav) {
                    audioBuffer = prosodyWav;
                    contentType = "audio/wav";
                    provider = `edge-prosody:${edgeVoice}`;
                  }
                } catch (err) {
                  console.warn("[vrm-speech] edge-prosody fallback to single edge:", err?.message);
                }
              }
              if (!audioBuffer) {
                try {
                  audioBuffer = await synthesizeEdgeNeuralTTS(plainText, edgeVoice, body.rate || "+5%", body.pitch || "+2Hz");
                  provider = `edge:${edgeVoice}`;
                  contentType = "audio/mpeg";
                } catch {
                  audioBuffer = await synthesizeGoogleFastTTS(plainText);
                  provider = "google-fast-fallback";
                  contentType = "audio/mpeg";
                }
              }
            }

            if (body.format === "wav" && contentType !== "audio/wav") {
              audioBuffer = await convertMp3ToWav(audioBuffer);
              contentType = "audio/wav";
            }

            res.statusCode = 200;
            res.setHeader("Content-Type", contentType);
            res.setHeader("X-TTS-Provider", provider);
            if (fallbackReason) {
              res.setHeader("X-TTS-Fallback-Reason", encodeURIComponent(fallbackReason));
            }
            res.end(audioBuffer);
            return;
          } catch (err) {
            return sendJson(res, 500, { error: err.message });
          }
        }

        // ===================================================================
        // 自律身体エージェント API: /api/agent/plan
        // ===================================================================
        if (req.url === "/api/agent/plan" && req.method === "POST") {
          try {
            const body = JSON.parse(await readBody(req) || "{}");
            const { state, reason, userText } = body;
            const conversationReply = typeof body.conversationReply === "string" ? body.conversationReply.trim().slice(0, 1000) : "";
            const listenerPosition = Array.isArray(body.listener?.position) && body.listener.position.length === 3
              ? body.listener.position.map(value => Number(value))
              : null;
            const listener = listenerPosition?.every(value => Number.isFinite(value) && Math.abs(value) <= 20)
              ? { position: listenerPosition, eyeHeight: Number.isFinite(Number(body.listener?.eyeHeight))
                ? Math.min(2.2, Math.max(0.5, Number(body.listener.eyeHeight))) : null }
              : null;
            const environment = state?.environment && typeof state.environment === "object"
              ? state.environment : { floor: { height: 0 }, obstacles: [], objects: [] };
            const engine = ["fast", "gemini", "codex"].includes(body.engine) ? body.engine : "fast";
            const conversationHistory = Array.isArray(body.history)
              ? body.history.slice(-8).map(entry => ({
                  role: entry?.role === "ai" ? "assistant" : "user",
                  text: String(entry?.text || "").slice(0, 600)
                })).filter(entry => entry.text)
              : [];
            const recentPlans = Array.isArray(body.recentPlans)
              ? body.recentPlans.slice(-4).map(plan => ({
                  intent: String(plan?.intent || "").slice(0, 180),
                  speech: Array.isArray(plan?.speech)
                    ? plan.speech.slice(0, 3).map(text => String(text || "").slice(0, 180))
                    : [],
                  parts: Array.isArray(plan?.parts)
                    ? plan.parts.slice(0, 12).map(part => String(part).slice(0, 40))
                    : []
                }))
              : [];

            // 自律エージェントのプロンプト（固定ジェスチャー禁止、連続身体目標・時間軸軌道を生成）
            // AGY warns that --disable-slash-commands makes --mode plan ineffective;
            // keep read-only plan mode enabled and omit the conflicting flag below.
            const systemPrompt = `あなたは身体を持つ会話キャラクターの動作演出AIです。発話に合わせ、現在の身体状態から実行可能な時間付きの手先・視線軌道を設計してください。座標・時間・距離の単位はメートル・秒です。

【現在のあなたの身体状態 (WorldState)】:
${JSON.stringify(state, null, 2)}

avatar.bodyMap はこのVRMモデルを読み込んだ時に作成した全身マップです。bonesにはVRM 1.0 Humanoidの全標準ボーン枠、pointsには日本語名付きの関節・身体ランドマークを含みます。available=falseの部位はこのモデルに存在しないため使わず、available=trueの点はavatar.landmarksWorldに現在のworld座標があります。restPositionRootLocalは初期姿勢でのrootLocal位置、restPosition/restRotationは親ボーン基準です。肩・肘・手首・股関節・膝・足首は対応ボーン原点からの近似点です。頭頂はモデル外形から推定した仮想点です。メッシュ表面上の全頂点に名前があるわけではありません。計画では身体部位をこのマップから選び、現在位置・身体寸法・支持足を確認してください。座標系や部位の位置を推測で作らないでください。

ActionPlanはgesture名に限定せず、時間付きの全身作業空間軌道を組み立てる。tracks.partにleftFoot/rightFootを使うとrootLocalまたはworldの絶対足先位置を指定でき、leftKneeHint/rightKneeHintでひざの曲げ面を誘導できる。root.positionはworld座標の[x,y,z]で、Yを床からの上下移動に使える。rootのyawは連続したアンラップ角で、360度回転なら現在yawRad±2πを指定する。jumpはしゃがみ、足で床を押す、上昇、着地、安定の複数キーを足先・ひざ・rootで協調する。回転は支持足を保ち、重心移動と足の踏み替えを時間差で計画する。目標を急に飛ばさず、身体状態から滑らかに補間できるキーを作る。

【左右の手の到達可能領域】:
${JSON.stringify(state?.avatar?.handWorkspace ?? null)}
各手先目標は対応するcenterRootLocalを中心とするradius以内にする。球の外の目標は採用せず、到達できない対象は視線・胴体の向きで示す。

【聞き手の位置 (room/world座標)】:
${JSON.stringify(listener, null, 2)}

【直近の会話】:
${JSON.stringify(conversationHistory, null, 2)}

【直近に実行した動作】:
${JSON.stringify(recentPlans, null, 2)}

この履歴に同じ身振りや言い回しがある場合は繰り返さず、話題に合う別の手・視線・胴体の組み合わせを選んでください。直近の計画で使っていない身体部位も適切なら使ってください。

【内容に合わせる返答文】: ${JSON.stringify(conversationReply)}
返答文が空でなければ、その文章をspeechのtextに一字一句そのまま使用し、内容の異なるspeechを追加しないこと。返答文の意味と強調箇所に合うジェスチャー、時間軸、視線、胴体姿勢を作る。

root trackのkeyはpositionに加えてrotation:[pitch,yaw,roll]（連続したアンラップ角ラジアン）を指定できる。実行器はhipsランドマークを支点にroot全身を回転し、positionはその支点が軌道を保つよう補正する。宙返り/側転/空中動作ではgesture名だけで済ませず、しゃがみ・踏切・上昇・回転・下降・接地・安定の各フェーズを異なるkey時刻にする。pitchは前後回転、yawは水平回転、rollは側転。360度は0→±2πと連続角で指定し、終端でpitch/rollを0または回転後の±2π、root.position.yを床高へ戻す。root rotationの時刻ごとに手足・腰・胸の姿勢と床との距離を確認する。

【ルール】:
1. 応答は必ず次のActionPlan JSONオブジェクト「のみ」を出力すること。コードブロック記号や前置きは禁止。
2. tracks の part は root, rightHand, leftHand, rightElbowHint, leftElbowHint, gaze, hips, chest, head, rightWrist, leftWrist, rightFingers, leftFingers, leftFoot, rightFoot, leftKneeHint, rightKneeHint, landmark。手首トラックはrotation [pitch, yaw, roll]（ラジアン、rootLocal）で手のひらの向きを表す。手と肘ヒントはキャラクターrootLocal座標（VRMの正面は -Z）、gazeはrootLocalの注視点、rootはWorldStateのroot.positionと同じroom/world座標の絶対移動先をframe=worldで指定し、同じキーに必要ならyaw（ラジアン）も付ける。yawはroot.yawRadから始め、移動方向・聞き手・対象に応じて時間をかけて向きを変え、唐突な回転や意図しない元向きへの復帰を避ける。hips/chest/head はrotation [pitch, yaw, roll]（ラジアン、rootLocal基準）を指定する。指トラックはrootLocalでshapeキー relaxed/open/curl/point/pinch を使い、手の動作意図に合わせて時間をずらして開閉する。ランドマーク位置制約は {"part":"landmark","reference":"headTop","frame":"relative","relativeTo":"chest","keys":[{"t":0,"holdCurrent":true},{"t":1.2,"position":[0,0.35,-0.12]},{"t":2.5,"holdRest":true}]} の形式。referenceは目標にする身体点、relativeToは基準点、positionは基準点からのrootLocalオフセット[m]。bodyMap.pointsに存在する点だけを使う。
3. 発話のある計画では、セリフの意味に結びつく主ジェスチャーを毎回一つ入れる（左右どちらかの手・腕、または頭・胸・腰の自然な動き）。視線だけで済ませず、必要な場合に限り補助動作を一つ組み合わせる。毎回同じ説明ポーズや同じ側の手を繰り返さない。手と回転トラックには現在姿勢を保持する開始キーとニュートラルへ戻る終了キーを含める。途中に1〜3個の意味に沿った目標を置き、同じ点で往復させず、左右の手を使い分ける。指トラックを使う場合は開始shapeと終了shapeを明示し、手が動き始める少し後に開く・指す・つまむ形を作り、手が戻る間にrelaxedへ戻す。例えば rightFingers は t=0 relaxed、手が対象に近づく時刻で open、対象を示す時刻で point、終了時 relaxed とする。頭・胸・腰の回転は小さく連携させ、胸を先行させてから頭と腰が遅れて追従する自然なタイミングにする。
4. hips回転は各軸±0.18〜0.25rad、chestは±0.25〜0.4rad、headは±0.35〜0.55radの範囲に制限する。手の目標は state.avatar.height、state.avatar.limbs.shoulderWidth、各腕の state.avatar.limbs.leftArmReach / rightArmReach と landmarksWorld.leftShoulder / rightShoulder に合わせる。目標座標はrootLocalなので、root.positionとroot.yawRadからワールド座標へ変換して肩からの距離を確認し、各腕の長さの85%以内に収める。目安としてyは身長の約0.38〜0.92倍、左右方向はshoulderWidthの半分に各腕長の0.6倍を足した範囲、前方zは身長の約-0.03〜-0.30倍に置く。ただし目安範囲より肩からの到達距離を優先し、腕を伸ばし切らず、頭や胴体を貫通する経路は避ける。手を動かす場合は必要に応じて肘ヒントも同じ時刻に指定し、肘が手より先行して自然な曲げ面を作るよう肩幅内で経路を作る。feedback.lastResult が unreachable の場合は unreachableTargets と feedback.armTracking、各時刻の目標点に対するfeedback.trajectorySamplesを確認する。targetWorldとactualWorldの差が4cmを超えた時刻では、その点への距離を縮めるか動作時間を延ばす。届かない場合は反対側の手・視線・胴体動作へ切り替え、同じ到達不能目標を繰り返さない。
5. 歩く意図がある場合、または聞き手・視線・手先の対象が正面から大きく外れて全身で向き直る必要がある場合にrootトラックを追加する。聞き手は上のroom/world座標を使う。聞き手方向が現在の正面から約0.55rad以上外れるなら、頭と首だけで無理に追わず胸から自然に向き直る。world座標の対象方向(dx,dz)からVRM正面(-Z)に合わせてyawを atan2(-dx,-dz) で求める。rootLocalのgaze位置なら、現在のroot.yawRadに対象方向の水平角を加えてworld yawを求める。向き直りだけならroot.positionを現在位置のholdCurrentで保ち、現在のroot.yawRadから対象yawまでyawキーを時間をかけて変える。歩く場合はWorldStateのroot.positionから目的地まで床上の移動は1回につき最大0.8m、yは現在値を保つ。rootは現在位置で開始し、移動後は目的の終点を保持する。元の位置や向きへ戻るのは意図がある場合に限る。environment.floorとenvironment.obstaclesを通行可能範囲として使い、environment.objectsの椅子や物体へ身体・腕を通さない。
6. durationSec は身振りと発話全体を含める。日本語セリフは文字数÷5.5秒に約0.7秒を足して発話時間を見積もり、通常2.5〜10秒程度にする。キー時刻は昇順にする。
7. 自然な動作のため、同時に発話する短い自然なセリフ (speech: [{startSec: 0.3, text: "...", expression: "happy|surprised|sad|neutral"}]) を必ず1つ添える。内容と口調に合う表情を選び、ニュートラルに戻すタイミングも考慮する。ユーザー発話には内容に沿って答え、同じ返答を繰り返さない。
8. 今回の行動理由: "${reason}", ユーザーの発話: "${userText || "なし (自発的行動)"}"

【ActionPlan JSONのフォーマット例】:
{
  "planId": "plan-${Date.now()}",
  "baseStateSeq": ${state?.stateSeq || 1},
  "durationSec": 2.8,
  "intent": "考えながら右手を頭の近くに寄せて首を少し傾ける",
  "speech": [{"startSec": 0.4, "text": "うーん、次はどうしようかな…？", "expression": "neutral"}],
  "tracks": [
    {
      "part": "rightHand",
      "frame": "rootLocal",
      "keys": [
        {"t": 0.0, "holdCurrent": true},
        {"t": 1.0, "position": [0.18, 1.35, -0.15]},
        {"t": 1.5, "position": [0.20, 1.38, -0.12]},
        {"t": 2.8, "holdRest": true}
      ]
    },
    {
      "part": "gaze",
      "frame": "rootLocal",
      "keys": [
        {"t": 0.0, "position": [0, 1.5, -2]},
        {"t": 0.9, "position": [-0.6, 1.6, -1.8]},
        {"t": 2.8, "position": [0, 1.5, -2]}
      ]
    }
  ],
  "constraints": {"feetPlanted": true}
}`;

            let rawOutput = "";
            let parsedPlan = null;
            let usedFallbackPlan = false;
            let planSource = engine;

            // 自発ループは短いローカル動作を先に返し、AI案を別要求で準備する。
            // 会話への返答計画では従来どおり選択中のAIを待って内容に合わせる。
            if (!body.quick) {
            // Fast engine uses a 4s responsive timeout so interactive UE5/Web sessions never stall for 20s.
            const planTimeoutMs = engine === "codex" ? 30000 : (engine === "fast" ? 4000 : 20000);
            try {
              if (engine === "codex") {
                const codexRes = await runPromptCli(CODEX_BIN,
                  ["exec", "--skip-git-repo-check", "--ephemeral", "-s", "read-only"], systemPrompt, planTimeoutMs);
                if (codexRes.status !== 0 || !codexRes.stdout.trim()) {
                  throw new Error(codexRes.stderr?.trim() || "Codex CLI returned no action plan");
                }
                rawOutput = codexRes.stdout.trim();
              } else {
                const av = state?.avatar;
                const pos = av?.root?.position ? av.root.position.map(v => Number(v.toFixed(2))) : [0, 0, 0];
                const yaw = Number((av?.root?.yawRad ?? 0).toFixed(2));
                const h = Number((av?.height ?? 1.65).toFixed(2));
                const recentIntents = recentPlans.map(p => p.intent).filter(Boolean).join(" / ");
                const mindCtx = characterMind.formatPromptContext({
                  mood: characterMind.state.mood,
                  reward: 0,
                  repeatCount: 0,
                  facts: characterMind.state.facts.slice(0, 4),
                  memories: characterMind.state.episodes.filter(e => (e.currentStrength ?? e.salience) >= 0.4).slice(0, 2)
                });
                const speechDirective = body.allowSpeech === false
                  ? "今回は無言で自然な身体動作だけを行ってください（speech は必ず空配列 [] にする）。"
                  : "ユーザーと会話中の話題提供や気になる一言を1つ添え、自然な身体動作も行ってください。";
                const compactAutoPrompt = `${mindCtx}\n[現在状態] pos=${JSON.stringify(pos)}, yaw=${yaw}, height=${h}m, listener=${JSON.stringify(listener?.position || [0, 1.55, -1.5])}, objects=${JSON.stringify(environment?.objects || [])}\n[直近の行動] ${recentIntents || "なし"}\n[理由] ${reason} / ${speechDirective}\n前回と違う新しい行動・姿勢をActionPlan JSON1つで返してください。`;
                const activeGeminiKey = body.apiKey || getGeminiApiKey();
                if (activeGeminiKey) {
                  try {
                    rawOutput = (await askGeminiRestFast(AUTONOMOUS_ACTION_SYSTEM_PROMPT, compactAutoPrompt, 3500, 512, { apiKey: activeGeminiKey })).trim();
                    planSource = "gemini-api";
                  } catch {}
                }
                if (!rawOutput && fs.existsSync(AGY_BIN)) {
                  rawOutput = (await getAgyAutoDaemon().ask(compactAutoPrompt, planTimeoutMs)).trim();
                  if (!rawOutput) throw new Error("Autonomous daemon returned empty response");
                  planSource = engine === "fast" ? "gemini-fast-daemon" : "agy-daemon";
                }
              }
              parsedPlan = extractJsonFromText(rawOutput);
            } catch (err) {
              console.warn(`[agent/plan] ${engine} engine failed, using local action fallback...`, err.message);
            }
            }

            if (parsedPlan?.tracks) {
              const modelPlanValidation = ActionProtocol.validate(parsedPlan, state);
              if (modelPlanValidation.ok) {
                parsedPlan = modelPlanValidation.plan;
              } else {
                console.warn(`[agent/plan] Invalid model plan; using local action fallback: ${modelPlanValidation.reason}`);
                parsedPlan = null;
              }
            }

            // AI応答が得られなかった場合の多彩な自律行動生成器
            if (!parsedPlan || !parsedPlan.tracks) {
              usedFallbackPlan = true;
              const u = String(userText || "");
              const isWalk = /歩|進|移動|近づ|来て|下が|後退|戻/u.test(u);
              const distanceMatch = u.match(/([0-9]+(?:[.．][0-9]+)?)\s*(?:m|メートル)/iu);
              const walkDistance = Math.max(0.25, Math.min(4.0, Number(distanceMatch?.[1]?.replace("．", ".")) || 1.2));
              const walkRight = /右/u.test(u) ? walkDistance : /左/u.test(u) ? -walkDistance : 0;
              const walkForward = /後ろ|後退|下が|離れ|戻/u.test(u) ? walkDistance : -walkDistance;
              const walkDuration = Math.max(1.0, Math.min(5.5, walkDistance / 0.75));
              const isGreeting = /こんにちは|ハロー|おはよ|やあ|バイバイ|またね/u.test(u);
              const isThinking = /考え|どう|質問|何|なぜ|教え/u.test(u);
              const isCheer = /いえーい|やった|ハイタッチ|元気|踊/u.test(u);

              if (isWalk) {
                const startPos = Array.isArray(state?.avatar?.root?.position) && state.avatar.root.position.length === 3
                  ? state.avatar.root.position.map(Number) : [0, 0, 0];
                const startYaw = Number(state?.avatar?.root?.yawRad) || 0;
                const endPos = rootLocalPointToWorld([walkRight, 0, walkForward], startPos, startYaw);
                parsedPlan = {
                  planId: `walk-${Date.now()}`,
                  baseStateSeq: state?.stateSeq || 1,
                  durationSec: walkDuration + 0.2,
                  intent: `指定方向へ${walkDistance.toFixed(1)}m歩く`,
                  speech: [{ startSec: 0.3, text: conversationReply || "わかった、歩くね。" }],
                  tracks: [{
                    part: "root",
                    frame: "world",
                    keys: [
                      { t: 0, position: startPos, yaw: startYaw },
                      { t: walkDuration, position: endPos, yaw: startYaw }
                    ]
                  }],
                  constraints: { feetPlanted: false }
                };
              } else if (isGreeting) {
                parsedPlan = {
                  planId: `greeting-${Date.now()}`,
                  baseStateSeq: state?.stateSeq || 1,
                  durationSec: 3.2,
                  intent: "笑顔で大きく手を振って挨拶する",
                  speech: [{ startSec: 0.3, text: "こんにちは！今日も会えて嬉しいな！元気にいこうね！" }],
                  tracks: [
                    {
                      part: "rightHand",
                      frame: "rootLocal",
                      keys: [
                        { t: 0.0, holdCurrent: true },
                        { t: 0.8, position: [0.32, 1.45, -0.22] },
                        { t: 1.3, position: [0.42, 1.55, -0.20] },
                        { t: 1.8, position: [0.28, 1.52, -0.22] },
                        { t: 2.3, position: [0.40, 1.55, -0.20] },
                        { t: 3.2, holdRest: true }
                      ]
                    },
                    {
                      part: "gaze",
                      frame: "rootLocal",
                      keys: [
                        { t: 0.0, position: [0, 1.5, -2] },
                        { t: 1.0, position: [0, 1.55, -1.8] },
                        { t: 3.2, position: [0, 1.5, -2] }
                      ]
                    }
                  ],
                  constraints: { feetPlanted: true }
                };
              } else if (isThinking) {
                parsedPlan = {
                  planId: `thinking-${Date.now()}`,
                  baseStateSeq: state?.stateSeq || 1,
                  durationSec: 3.4,
                  intent: "首をかしげて考え事をしながら答える",
                  speech: [{ startSec: 0.4, text: "うーん、それについてじっくり考えてみるね……！" }],
                  tracks: [
                    {
                      part: "rightHand",
                      frame: "rootLocal",
                      keys: [
                        { t: 0.0, holdCurrent: true },
                        { t: 0.9, position: [0.18, 1.35, -0.12] },
                        { t: 1.4, position: [0.17, 1.42, -0.12] },
                        { t: 2.0, position: [0.18, 1.37, -0.12] },
                        { t: 3.4, holdRest: true }
                      ]
                    },
                    {
                      part: "gaze",
                      frame: "rootLocal",
                      keys: [
                        { t: 0.0, position: [0, 1.5, -2] },
                        { t: 0.8, position: [-0.6, 1.6, -1.7] },
                        { t: 3.4, position: [0, 1.5, -2] }
                      ]
                    }
                  ],
                  constraints: { feetPlanted: true }
                };
              } else if (isCheer) {
                parsedPlan = {
                  planId: `cheer-${Date.now()}`,
                  baseStateSeq: state?.stateSeq || 1,
                  durationSec: 3.0,
                  intent: "両手を挙げて楽しそうに喜ぶ",
                  speech: [{ startSec: 0.3, text: "わぁい！最高だね、一緒に楽しもう！" }],
                  tracks: [
                    {
                      part: "rightHand",
                      frame: "rootLocal",
                      keys: [
                        { t: 0.0, holdCurrent: true },
                        { t: 0.9, position: [0.35, 1.50, -0.20] },
                        { t: 1.6, position: [0.38, 1.55, -0.18] },
                        { t: 3.0, holdRest: true }
                      ]
                    },
                    {
                      part: "leftHand",
                      frame: "rootLocal",
                      keys: [
                        { t: 0.0, holdCurrent: true },
                        { t: 0.9, position: [-0.35, 1.50, -0.20] },
                        { t: 1.6, position: [-0.38, 1.55, -0.18] },
                        { t: 3.0, holdRest: true }
                      ]
                    }
                  ],
                  constraints: { feetPlanted: true }
                };
              } else {
                const spontaneousVariations = [
                  {
                    intent: "周囲を見渡しながら軽く深呼吸をする",
                    speech: "ふぅ、今日はお天気もいいし、気持ちがいいね！",
                    tracks: [
                      {
                        part: "rightHand",
                        frame: "rootLocal",
                        keys: [
                          { t: 0.0, holdCurrent: true },
                          { t: 1.0, position: [0.28, 1.15, -0.25] },
                          { t: 1.8, position: [0.32, 1.25, -0.20] },
                          { t: 3.2, holdRest: true }
                        ]
                      },
                      {
                        part: "gaze",
                        frame: "rootLocal",
                        keys: [
                          { t: 0.0, position: [0, 1.5, -2] },
                          { t: 0.8, position: [0.7, 1.6, -1.8] },
                          { t: 2.0, position: [-0.7, 1.5, -1.8] },
                          { t: 3.2, position: [0, 1.5, -2] }
                        ]
                      }
                    ]
                  },
                  {
                    intent: "胸に手を当てて楽しそうに語りかける",
                    speech: userText ? `「${userText}」って話、すごく面白いね！もっと聞かせて！` : "ねえねえ、何か楽しいお話しよっか？",
                    tracks: [
                      {
                        part: "leftHand",
                        frame: "rootLocal",
                        keys: [
                          { t: 0.0, holdCurrent: true },
                          { t: 0.9, position: [-0.15, 1.05, -0.22] },
                          { t: 2.0, position: [-0.12, 1.08, -0.20] },
                          { t: 3.0, holdRest: true }
                        ]
                      },
                      {
                        part: "rightHand",
                        frame: "rootLocal",
                        keys: [
                          { t: 0.0, holdCurrent: true },
                          { t: 1.1, position: [0.25, 0.95, -0.25] },
                          { t: 3.0, holdRest: true }
                        ]
                      }
                    ]
                  },
                  {
                    intent: "両手を少し開いて相手に話を返す",
                    speech: "それで、あなたはどう思う？聞かせてほしいな。",
                    tracks: [
                      { part: "leftHand", frame: "rootLocal", keys: [
                        { t: 0, holdCurrent: true }, { t: 0.9, position: [-0.28, 1.14, -0.20] },
                        { t: 1.8, position: [-0.34, 1.20, -0.24] }, { t: 3.2, holdRest: true }
                      ] },
                      { part: "rightHand", frame: "rootLocal", keys: [
                        { t: 0, holdCurrent: true }, { t: 1.0, position: [0.27, 1.12, -0.18] },
                        { t: 1.9, position: [0.33, 1.18, -0.22] }, { t: 3.2, holdRest: true }
                      ] },
                      { part: "leftFingers", frame: "rootLocal", keys: [
                        { t: 0, shape: "relaxed" }, { t: 1.0, shape: "open" }, { t: 3.2, shape: "relaxed" }
                      ] },
                      { part: "rightFingers", frame: "rootLocal", keys: [
                        { t: 0, shape: "relaxed" }, { t: 1.0, shape: "open" }, { t: 3.2, shape: "relaxed" }
                      ] },
                      { part: "gaze", frame: "rootLocal", keys: [
                        { t: 0, position: [0, 1.5, -2] }, { t: 0.8, position: [0.08, 1.48, -2] },
                        { t: 3.2, position: [0, 1.5, -2] }
                      ] }
                    ]
                  },
                  {
                    intent: "考えるように顎へ手を近づけてからうなずく",
                    speech: "なるほど、少し考えてみるね。うん、わかった！",
                    tracks: [
                      { part: "rightHand", frame: "rootLocal", keys: [
                        { t: 0, holdCurrent: true }, { t: 0.8, position: [0.18, 1.30, -0.10] },
                        { t: 1.35, position: [0.20, 1.34, -0.10] }, { t: 2.0, holdRest: true }, { t: 3.2, holdRest: true }
                      ] },
                      { part: "head", frame: "rootLocal", keys: [
                        { t: 0, holdCurrent: true }, { t: 0.9, rotation: [0.08, 0.04, 0.10] },
                        { t: 1.7, rotation: [-0.06, 0, -0.05] }, { t: 2.2, rotation: [0.10, 0, 0] },
                        { t: 2.7, rotation: [0, 0, 0] }, { t: 3.2, holdRest: true }
                      ] },
                      { part: "gaze", frame: "rootLocal", keys: [
                        { t: 0, position: [0, 1.5, -2] }, { t: 0.8, position: [-0.24, 1.68, -1.9] },
                        { t: 1.9, position: [0, 1.5, -2] }, { t: 3.2, position: [0, 1.5, -2] }
                      ] }
                    ]
                  },
                  {
                    intent: "片手を横へ向けて話題を紹介する",
                    speech: "こっちの話も面白そう！一緒に見てみよう。",
                    tracks: [
                      { part: "leftHand", frame: "rootLocal", keys: [
                        { t: 0, holdCurrent: true }, { t: 0.7, position: [-0.28, 1.12, -0.18] },
                        { t: 1.3, position: [-0.38, 1.25, -0.28] }, { t: 2.2, position: [-0.36, 1.22, -0.26] },
                        { t: 3.2, holdRest: true }
                      ] },
                      { part: "leftFingers", frame: "rootLocal", keys: [
                        { t: 0, shape: "relaxed" }, { t: 0.9, shape: "open" }, { t: 2.4, shape: "relaxed" }, { t: 3.2, shape: "relaxed" }
                      ] },
                      { part: "chest", frame: "rootLocal", keys: [
                        { t: 0, holdCurrent: true }, { t: 0.9, rotation: [0, -0.08, -0.06] },
                        { t: 1.6, rotation: [0, -0.12, -0.04] }, { t: 3.2, holdRest: true }
                      ] },
                      { part: "gaze", frame: "rootLocal", keys: [
                        { t: 0, position: [0, 1.5, -2] }, { t: 1.0, position: [-0.65, 1.55, -1.8] },
                        { t: 2.6, position: [0, 1.5, -2] }, { t: 3.2, position: [0, 1.5, -2] }
                      ] }
                    ]
                  },
                  {
                    intent: "嬉しそうに小さく両手を弾ませる",
                    speech: "やった、いい感じだね！この調子でいこう。",
                    tracks: [
                      { part: "rightHand", frame: "rootLocal", keys: [
                        { t: 0, holdCurrent: true }, { t: 0.8, position: [0.26, 1.28, -0.22] },
                        { t: 1.15, position: [0.28, 1.34, -0.22] }, { t: 1.55, position: [0.25, 1.27, -0.22] },
                        { t: 1.95, position: [0.28, 1.34, -0.22] }, { t: 3.2, holdRest: true }
                      ] },
                      { part: "leftHand", frame: "rootLocal", keys: [
                        { t: 0, holdCurrent: true }, { t: 0.9, position: [-0.24, 1.18, -0.20] },
                        { t: 1.3, position: [-0.26, 1.24, -0.20] }, { t: 1.7, position: [-0.24, 1.18, -0.20] },
                        { t: 2.1, position: [-0.26, 1.24, -0.20] }, { t: 3.2, holdRest: true }
                      ] },
                      { part: "head", frame: "rootLocal", keys: [
                        { t: 0, holdCurrent: true }, { t: 1.0, rotation: [-0.04, 0, 0.04] },
                        { t: 1.8, rotation: [0.04, 0, -0.03] }, { t: 3.2, holdRest: true }
                      ] }
                    ]
                  }
                ];
                const recentIntents = new Set(recentPlans.map(plan => plan.intent));
                const freshVariations = spontaneousVariations.filter(item => !recentIntents.has(item.intent));
                const choices = freshVariations.length ? freshVariations : spontaneousVariations;
                const choice = choices[Math.floor(Math.random() * choices.length)];
                parsedPlan = {
                  planId: `spontaneous-${Date.now()}`,
                  baseStateSeq: state?.stateSeq || 1,
                  durationSec: 3.2,
                  intent: choice.intent,
                  speech: [{ startSec: 0.4, text: choice.speech }],
                  tracks: choice.tracks,
                  constraints: { feetPlanted: true }
                };
              }
            }

            if (usedFallbackPlan) {
              const avatar = state?.avatar || {};
              const heightScale = Math.max(0.5, Math.min(1.5, (Number(avatar.height) || 1.6) / 1.6));
              const rootPosition = avatar.root?.position || [0, 0, 0];
              const yaw = Number(avatar.root?.yawRad) || 0;
              const cosine = Math.cos(yaw);
              const sine = Math.sin(yaw);
              for (const track of parsedPlan.tracks || []) {
                for (const key of track.keys || []) {
                  if (!Array.isArray(key.position)) continue;
                  if (track.frame === "bone") {
                    key.position = key.position.map(value => value * heightScale);
                    continue;
                  }
                  if (track.frame !== "rootLocal") continue;
                  if (track.part === "gaze") {
                    key.position[0] *= heightScale;
                    key.position[1] *= heightScale;
                    continue;
                  }
                  if (track.part !== "leftHand" && track.part !== "rightHand") continue;

                  key.position = key.position.map(value => value * heightScale);
                  const side = track.part === "leftHand" ? "left" : "right";
                  const shoulder = avatar.landmarksWorld?.[side + "Shoulder"];
                  const reach = Number(avatar.limbs?.[side + "ArmReach"]);
                  if (!Array.isArray(shoulder) || !Number.isFinite(reach) || reach <= 0) continue;

                  const [localX, localY, localZ] = key.position;
                  let worldX = rootPosition[0] + cosine * localX + sine * localZ;
                  let worldY = rootPosition[1] + localY;
                  let worldZ = rootPosition[2] - sine * localX + cosine * localZ;
                  let dx = worldX - shoulder[0];
                  let dy = worldY - shoulder[1];
                  let dz = worldZ - shoulder[2];
                  const distance = Math.hypot(dx, dy, dz);
                  const maxReach = reach * 0.85;
                  if (distance > maxReach && distance > 1e-6) {
                    const scale = maxReach / distance;
                    worldX = shoulder[0] + dx * scale;
                    worldY = shoulder[1] + dy * scale;
                    worldZ = shoulder[2] + dz * scale;
                    dx = worldX - rootPosition[0];
                    dy = worldY - rootPosition[1];
                    dz = worldZ - rootPosition[2];
                    key.position = [
                      cosine * dx - sine * dz,
                      dy,
                      sine * dx + cosine * dz
                    ];
                  }
                }
              }
            }

            const plannedSpeechEnd = (Array.isArray(parsedPlan?.speech) ? parsedPlan.speech : []).reduce((end, item) => {
              const duration = Number(parsedPlan.durationSec) || 0;
              const requestedStart = Number(item?.startSec);
              const start = Math.min(duration, Math.max(0, Number.isFinite(requestedStart) ? requestedStart : 0));
              const textLength = Array.from(String(item?.text || "").trim()).length;
              return Math.max(end, start + textLength / 5.5 + 0.7);
            }, 0);
            parsedPlan.durationSec = Math.min(60, Math.max(Number(parsedPlan.durationSec) || 2.5, plannedSpeechEnd));

            // Keep the listener in the avatar's forward field when a plan does
            // not already choose a root turn or a walking path of its own.
            const rootState = state?.avatar?.root;
            const rootPosition = Array.isArray(rootState?.position) ? rootState.position.map(Number) : null;
            const currentYaw = Number(rootState?.yawRad);
            if (parsedPlan?.tracks && listener && rootPosition?.length === 3 && Number.isFinite(currentYaw)) {
              const dx = listener.position[0] - rootPosition[0];
              const dz = listener.position[2] - rootPosition[2];
              const targetYaw = Math.atan2(-dx, -dz);
              const yawDelta = Math.atan2(Math.sin(targetYaw - currentYaw), Math.cos(targetYaw - currentYaw));
              let rootTrack = parsedPlan.tracks.find(track => track.part === "root");
              const rootKeys = rootTrack?.keys || [];
              const explicitYawKeys = rootKeys.filter(key => Number.isFinite(Number(key.yaw)));
              const explicitTargetYaw = explicitYawKeys.length ? explicitYawKeys[explicitYawKeys.length - 1].yaw : null;
              const explicitYawMismatch = Number.isFinite(Number(explicitTargetYaw)) && Math.abs(Math.atan2(
                Math.sin(targetYaw - Number(explicitTargetYaw)),
                Math.cos(targetYaw - Number(explicitTargetYaw))
              )) > 0.55;
              const positions = rootKeys.filter(key => Array.isArray(key.position)).map(key => key.position.map(Number));
              const hasRootMovement = positions.some(position => Math.hypot(
                position[0] - positions[0][0], position[2] - positions[0][2]
              ) > 0.02);
              const listenerDistance = Math.hypot(dx, dz);
              if (listenerDistance > 0.2 && Math.abs(yawDelta) > 0.55 && (!explicitYawKeys.length || explicitYawMismatch) && !hasRootMovement) {
                const duration = Number(parsedPlan.durationSec) || 3;
                if (!rootTrack) {
                  rootTrack = { part: "root", frame: "world", keys: [] };
                  parsedPlan.tracks.push(rootTrack);
                }
                const heldRootPosition = positions.length ? positions[0] : null;
                const rootHold = heldRootPosition
                  ? { position: heldRootPosition }
                  : { holdCurrent: true };
                rootTrack.keys = [
                  { t: 0, ...rootHold, yaw: currentYaw },
                  { t: Math.min(1.2, duration * 0.45), ...rootHold, yaw: currentYaw + yawDelta },
                  { t: duration, ...rootHold, yaw: currentYaw + yawDelta }
                ];
              }
            }

            if (conversationReply) {
              const originalSpeech = Array.isArray(parsedPlan.speech) ? parsedPlan.speech[0] : null;
              const speechStart = Math.max(0, Number(originalSpeech?.startSec) || 0.3);
              parsedPlan.speech = [{ ...(originalSpeech || {}), startSec: speechStart, text: conversationReply }];
              parsedPlan.durationSec = Math.min(60, Math.max(Number(parsedPlan.durationSec) || 3,
                speechStart + estimateSpeechDurationSec(conversationReply) + 0.5));
            }

            const finalPlanValidation = ActionProtocol.validate(parsedPlan, state);
            if (!finalPlanValidation.ok) {
              throw new Error(`Local action fallback is invalid: ${finalPlanValidation.reason}`);
            }
            parsedPlan = finalPlanValidation.plan;

            if (body.allowSpeech === false && parsedPlan) {
              parsedPlan.speech = [];
            }

            return sendJson(res, 200, {
              ok: true,
              plan: parsedPlan,
              source: usedFallbackPlan ? "fallback" : planSource
            });
          } catch (err) {
            return sendJson(res, 500, { ok: false, error: err.message });
          }
        }

        return next();
      });
  };
  return {
    name: "vrm-ai-backend",
    configureServer: attachMiddleware,
    configurePreviewServer: attachMiddleware
  };
}

export default defineConfig({
  base: "./",
  plugins: [vrmAiBackendPlugin()],
  server: {
    host: "127.0.0.1",
    port: 5173
  }
});

