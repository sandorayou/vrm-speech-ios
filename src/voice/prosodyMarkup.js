// Inline prosody markup parser & Gemini/Edge direction builder.
// Plain text without markup is spoken naturally as-is.
// Markup syntax:
//   {^text} / {^^text}   : pitch higher (+2 / +4 semitones)
//   {_text} / {__text}   : pitch lower (-2 / -4 semitones)
//   {!text} / {!!text}   : louder / stronger (+3 / +6 dB)
//   {~text} / {~~text}   : softer / whisper (-4 / -8 dB)
//   {>text} / {>>text}   : faster (1.18x / 1.35x)
//   {<text} / {<<text}   : slower (0.82x / 0.65x)
//   | / ||               : short pause (0.18s) / longer pause (0.42s)
// Modifiers can be combined, e.g. {^!まじで}, {<~ちょっと}, {^!>:やったー}

const MODIFIER_RE = /^([!~^_<>]+)(?::|\s+)?([\s\S]+)$/;
const TOKEN_RE = /\{([!~^_<>]+(?::|\s+)?[^}]+)\}|(\|\||\|)/g;

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function parseModifiers(modStr) {
  let pitchSemitones = 0;
  let volumeDb = 0;
  let rateLog = 0;

  for (const ch of modStr) {
    if (ch === "^") pitchSemitones += 2;
    else if (ch === "_") pitchSemitones -= 2;
    else if (ch === "!") volumeDb += 3;
    else if (ch === "~") volumeDb -= 4;
    else if (ch === ">") rateLog += 0.165;
    else if (ch === "<") rateLog -= 0.198;
  }

  pitchSemitones = clamp(pitchSemitones, -8, 8);
  volumeDb = clamp(volumeDb, -12, 9);
  const rateMultiplier = Number(clamp(Math.exp(rateLog), 0.55, 1.6).toFixed(2));

  return { pitchSemitones, volumeDb, rateMultiplier };
}

function describeSegmentCue(seg) {
  const cues = [];
  if (seg.pitchSemitones >= 4) cues.push("かなり高めの声で");
  else if (seg.pitchSemitones > 0) cues.push("少し高めの声で");
  else if (seg.pitchSemitones <= -4) cues.push("かなり低めの声で");
  else if (seg.pitchSemitones < 0) cues.push("少し低めの声で");

  if (seg.volumeDb >= 6) cues.push("はっきり強く大きめに");
  else if (seg.volumeDb > 0) cues.push("やや大きめに強調して");
  else if (seg.volumeDb <= -8) cues.push("ささやくようにとても小さく");
  else if (seg.volumeDb < 0) cues.push("少し小さめ・控えめに");

  if (seg.rateMultiplier >= 1.3) cues.push("かなり早口で");
  else if (seg.rateMultiplier > 1.05) cues.push("少し速めに");
  else if (seg.rateMultiplier <= 0.72) cues.push("かなりゆっくり溜めて");
  else if (seg.rateMultiplier < 0.95) cues.push("少しゆっくりめに");

  return cues.join("、");
}

export function parseProsodyMarkup(rawText) {
  const input = String(rawText ?? "");
  const segments = [];
  const directives = [];
  let plainText = "";
  let hasMarkup = false;
  let lastIndex = 0;

  TOKEN_RE.lastIndex = 0;
  let match;
  while ((match = TOKEN_RE.exec(input)) !== null) {
    if (match.index > lastIndex) {
      const plainChunk = input.slice(lastIndex, match.index);
      const charStart = plainText.length;
      plainText += plainChunk;
      segments.push({
        type: "text",
        text: plainChunk,
        pitchSemitones: 0,
        volumeDb: 0,
        rateMultiplier: 1,
        pauseSec: 0,
        charStart,
        charEnd: plainText.length,
        isModified: false
      });
    }

    if (match[2]) {
      // Pause token: | or ||
      hasMarkup = true;
      const pauseSec = match[2] === "||" ? 0.42 : 0.18;
      const prevContext = plainText.slice(-6).trim();
      segments.push({
        type: "pause",
        text: "",
        pitchSemitones: 0,
        volumeDb: 0,
        rateMultiplier: 1,
        pauseSec,
        charStart: plainText.length,
        charEnd: plainText.length,
        isModified: true
      });
      directives.push(
        prevContext
          ? `「${prevContext}」の直後に${pauseSec >= 0.35 ? "やや長めの間（約0.4秒）" : "短い間（約0.2秒）"}を入れる`
          : `冒頭に${pauseSec >= 0.35 ? "やや長めの間" : "短い間"}を入れる`
      );
    } else if (match[1]) {
      const inner = match[1];
      const modMatch = inner.match(MODIFIER_RE);
      if (modMatch) {
        hasMarkup = true;
        const mods = parseModifiers(modMatch[1]);
        const bodyText = modMatch[2];
        const charStart = plainText.length;
        plainText += bodyText;
        const seg = {
          type: "text",
          text: bodyText,
          pitchSemitones: mods.pitchSemitones,
          volumeDb: mods.volumeDb,
          rateMultiplier: mods.rateMultiplier,
          pauseSec: 0,
          charStart,
          charEnd: plainText.length,
          isModified: true
        };
        segments.push(seg);
        const cue = describeSegmentCue(seg);
        if (cue && bodyText.trim()) {
          directives.push(`「${bodyText}」の部分は${cue}発声する`);
        }
      } else {
        // Fallback if malformed
        const fallbackText = match[0];
        const charStart = plainText.length;
        plainText += fallbackText;
        segments.push({
          type: "text",
          text: fallbackText,
          pitchSemitones: 0,
          volumeDb: 0,
          rateMultiplier: 1,
          pauseSec: 0,
          charStart,
          charEnd: plainText.length,
          isModified: false
        });
      }
    }

    lastIndex = TOKEN_RE.lastIndex;
  }

  if (lastIndex < input.length) {
    const tail = input.slice(lastIndex);
    const charStart = plainText.length;
    plainText += tail;
    segments.push({
      type: "text",
      text: tail,
      pitchSemitones: 0,
      volumeDb: 0,
      rateMultiplier: 1,
      pauseSec: 0,
      charStart,
      charEnd: plainText.length,
      isModified: false
    });
  }

  // Collapse excess whitespace left around pause tokens for clean captions
  const cleanPlainText = plainText.replace(/\s{2,}/g, " ").trim();

  return {
    rawText: input,
    plainText: cleanPlainText,
    hasMarkup,
    segments,
    directives
  };
}

export function stripProsodyMarkup(rawText) {
  return parseProsodyMarkup(rawText).plainText;
}

export function buildGeminiProsodyPrompt(rawText, options = {}) {
  const parsed = parseProsodyMarkup(rawText);
  const styleHint = options.styleHint ? String(options.styleHint).trim() : "";

  if (!parsed.hasMarkup || parsed.directives.length === 0) {
    const naturalBase = "実在する普通の日本人が、目の前の相手と普段通りに雑談している自然な話し方で話してください。アナウンサー調やアニメ声優のような誇張した演技・朗読口調は一切避け、肩の力を抜いた日常会話のトーン・語尾の抜き・自然な間と息遣いで、次の発言だけそのまま発声してください（前置きや説明は絶対に発声しないこと）。";
    const base = styleHint ? `${naturalBase} 雰囲気: ${styleHint}` : naturalBase;
    return {
      parsed,
      systemInstruction: base,
      promptText: `${base}\n\n発言:\n${parsed.plainText}`
    };
  }

  const cueLines = parsed.directives.map((d, i) => `${i + 1}. ${d}`).join("\n");
  const systemInstruction = [
    "実在する普通の日本人が、目の前の相手と普段通りに雑談している自然な話し方で話してください。アニメ声優やアナウンサーのような誇張した朗読口調は避け、リラックスした日常会話の息遣いで話してください。",
    "指定のない箇所は普段通りの自然なトーンで話し、以下の演出指示がある文字・語句だけ指示通りに音程・音量・速さ・間を変化させてください。",
    "発言の本文だけを発声し、指示文や前置きは絶対に読み上げないでください。",
    styleHint ? `全体の雰囲気: ${styleHint}` : ""
  ].filter(Boolean).join("\n");

  const promptText = [
    systemInstruction,
    "",
    "【箇所ごとの演出指示】",
    cueLines,
    "",
    "【読み上げるセリフ】",
    parsed.plainText
  ].join("\n");

  return {
    parsed,
    systemInstruction,
    promptText
  };
}

export function buildEdgeSegmentParams(segment, baseRatePct = 5, basePitchHz = 2) {
  const ratePct = clamp(Math.round(baseRatePct + (segment.rateMultiplier - 1) * 100), -45, 70);
  const pitchHz = clamp(Math.round(basePitchHz + segment.pitchSemitones * 6), -40, 50);
  const volPct = clamp(Math.round(segment.volumeDb * 8), -60, 60);
  return {
    rate: `${ratePct >= 0 ? "+" : ""}${ratePct}%`,
    pitch: `${pitchHz >= 0 ? "+" : ""}${pitchHz}Hz`,
    volume: `${volPct >= 0 ? "+" : ""}${volPct}%`
  };
}
