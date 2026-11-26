export function estimateSpeechDurationSec(text) {
  const source = String(text ?? "").replace(/\{[^{}|]*\||[{}|]/gu, "");
  const spokenCharacters = Array.from(source.replace(/[\s、。！？!?,.，…・「」『』（）()]/gu, "")).length;
  const pauses = (source.match(/[、，,;；:：]/gu) || []).length * 0.16
    + (source.match(/[。！？!?…]/gu) || []).length * 0.28;
  return spokenCharacters / 5.0 + pauses + 0.55;
}

function stripInlineMarkup(text) {
  return String(text ?? "")
    .replace(/\{[^a-zA-Z0-9\u3040-\u30ff\u4e00-\u9faf]*([^{}]*)\}/gu, "$1")
    .replace(/[|]/gu, "");
}

/**
 * Compute cumulative spoken time weight up to `charIndex` in `cleanText`,
 * accounting for comma/period pauses so word timestamps match TTS cadence.
 */
export function estimateTimeAtCharIndex(cleanText, charIndex, totalDurationSec = null) {
  const source = stripInlineMarkup(cleanText);
  if (!source.length) return 0;
  const clamped = Math.max(0, Math.min(source.length, charIndex));
  const totalDur = Number.isFinite(totalDurationSec) && totalDurationSec > 0.15
    ? totalDurationSec
    : estimateSpeechDurationSec(source);

  const charWeight = ch => {
    if (/[\s「」『』（）()]/u.test(ch)) return 0.05;
    if (/[、，,;；:：]/u.test(ch)) return 0.85;
    if (/[。！？!?…]/u.test(ch)) return 1.45;
    if (/[ー〜~っッ]/u.test(ch)) return 0.8;
    return 1.0;
  };

  let totalWeight = 0;
  let prefixWeight = 0;
  for (let i = 0; i < source.length; i++) {
    const w = charWeight(source[i]);
    totalWeight += w;
    if (i < clamped) prefixWeight += w;
  }
  if (totalWeight <= 1e-6) return 0;
  // TTS usually has ~0.08s leading onset and ~0.12s trailing tail
  const activeSpan = Math.max(0.1, totalDur - 0.18);
  return Math.min(totalDur, 0.06 + activeSpan * (prefixWeight / totalWeight));
}

// 1. Impact / execution cues: action peak (or jump takeoff) happens right ON this word
const EXECUTION_IMPACT_RE = /ぴょーん|ぴょんっ?|ピョン|ジャンプ|とうっ|とぅっ|えいっ?|やあっ?|そりゃ|ほらっ|はいっ|パチン|ぱちん|パチッ|パチリ|キラッ|シャキーン|敬礼|ビシッ|ドーン|じゃんっ|ポーズ|実に面白い|ウインク|ウィンク|ピース|イェイ|いえーい|やったー|バンザイ|万歳|ぺこり|ペコリ|バイバイ|ばいばい|またね/gu;

// 2. Countdown / trigger cues: action starts right AFTER this word finishes
const COUNTDOWN_CUE_RE = /せーのっ?|いくぞ|行くぞ|スリー[、,\s]*ツー[、,\s]*ワン|3[、,\s]*2[、,\s]*1/gu;

// 3. Preparatory announcement phrases: action must wait until AFTER this clause finishes
const ANNOUNCEMENT_CLAUSE_RE = /(?:じゃあ|それじゃあ|では|よし|うん|オッケー|わかった)?[、,\s]*(?:いまから|今から|これから|ちょっと|さっそく|まずは)?[、,\s]*(?:いくよ|行くよ|いきます|行きます|とぶよ|跳ぶよ|飛ぶよ|やってみるね|やってみるよ|やるね|やるよ|見せるね|見せるよ|見ててね|見ててよ|動くね|動くよ|ポーズするね|ポーズとるね|ジャンプするね|ジャンプするよ|回ってみるね|回るよ|歩くね|歩くよ)[！!。、,\s]*/gu;

/**
 * Universally resolves when a physical action's start and peak/apex should occur
 * relative to the spoken utterance start (`speechStartSec = 0`).
 *
 * Prevents "acting first, then saying 'Here I go / I'm jumping!'" across all actions
 * (jumps, poses, gestures, turns, winks, high-fives, etc.).
 *
 * @param {string} rawText - Spoken text of the line/sentence
 * @param {number} speechDurationSec - Actual or estimated TTS duration in seconds
 * @param {object} options
 * @param {string} [options.gesture] - Gesture/action kind
 * @param {string} [options.accent] - Optional explicit accent phrase
 * @param {number} [options.leadUpSec=0.42] - Time from action start (windup/reach) to action apex
 * @param {string} [options.speechTiming] - Explicit "before" | "during" | "after"
 * @returns {{
 *   mode: "impact" | "countdown" | "after-announcement" | "before" | "focus" | "default",
 *   anchorSec: number,
 *   actionStartOffsetSec: number,
 *   matchedCue: string | null
 * }}
 */
export function resolveSpeechActionAnchor(rawText, speechDurationSec, options = {}) {
  const clean = stripInlineMarkup(rawText).trim();
  const dur = Number.isFinite(speechDurationSec) && speechDurationSec > 0.2
    ? speechDurationSec
    : estimateSpeechDurationSec(clean);
  const leadUpSec = Number.isFinite(options.leadUpSec) ? Math.max(0.12, options.leadUpSec) : 0.42;

  if (!clean) {
    return { mode: "default", anchorSec: leadUpSec, actionStartOffsetSec: 0, matchedCue: null };
  }

  // Explicit speechTiming="before": finish the announcement first, then start action
  if (options.speechTiming === "before") {
    const startOffset = Math.max(0.15, dur - 0.18);
    return {
      mode: "before",
      anchorSec: startOffset + leadUpSec,
      actionStartOffsetSec: startOffset,
      matchedCue: null
    };
  }

  // Find the last announcement clause (e.g. "よし、行くよ、跳ぶよ！")
  let announcementEndIdx = -1;
  let announcementMatchText = null;
  for (const m of clean.matchAll(ANNOUNCEMENT_CLAUSE_RE)) {
    const endIdx = m.index + m[0].length;
    if (endIdx > announcementEndIdx) {
      announcementEndIdx = endIdx;
      announcementMatchText = m[0];
    }
  }

  // Find execution impact cues (prefer the LAST one, or one that appears after any announcement)
  let bestImpact = null;
  for (const m of clean.matchAll(EXECUTION_IMPACT_RE)) {
    bestImpact = { index: m.index, text: m[0], centerIdx: m.index + m[0].length * 0.45 };
  }

  // Find countdown cues ("せーのっ！")
  let bestCountdown = null;
  for (const m of clean.matchAll(COUNTDOWN_CUE_RE)) {
    bestCountdown = { index: m.index, text: m[0], endIdx: m.index + m[0].length };
  }

  // Case 1: Both countdown ("せーの") and impact ("ぴょん！") exist, or impact cue after announcement
  if (bestImpact && (!bestCountdown || bestImpact.index >= bestCountdown.index)) {
    const impactSec = estimateTimeAtCharIndex(clean, bestImpact.centerIdx, dur);
    const minStart = announcementEndIdx > 0 && bestImpact.index >= announcementEndIdx - 2
      ? Math.max(0, estimateTimeAtCharIndex(clean, announcementEndIdx, dur) - leadUpSec * 0.65)
      : 0;
    const startOffset = Math.max(minStart, impactSec - leadUpSec);
    return {
      mode: "impact",
      anchorSec: startOffset + leadUpSec,
      actionStartOffsetSec: startOffset,
      matchedCue: bestImpact.text
    };
  }

  // Case 2: Countdown cue ("行くよ、せーのっ！") without a trailing impact word -> peak right after countdown ends
  if (bestCountdown) {
    const countdownEndSec = estimateTimeAtCharIndex(clean, bestCountdown.endIdx, dur);
    // Start windup/crouch during "せーの", peak/takeoff right as "せーの" finishes
    const anchorSec = countdownEndSec + 0.08;
    const startOffset = Math.max(0, anchorSec - leadUpSec);
    return {
      mode: "countdown",
      anchorSec: startOffset + leadUpSec,
      actionStartOffsetSec: startOffset,
      matchedCue: bestCountdown.text
    };
  }

  // Case 3: Preparatory announcement clause ("行くよ！跳ぶよ！", "今からポーズするね！")
  if (announcementEndIdx > 0) {
    const clauseEndSec = estimateTimeAtCharIndex(clean, announcementEndIdx, dur);
    // Begin windup near the end of the announcement clause so main movement executes right as the announcement finishes
    const startOffset = Math.max(0.12, clauseEndSec - Math.min(0.22, leadUpSec * 0.4));
    return {
      mode: "after-announcement",
      anchorSec: startOffset + leadUpSec,
      actionStartOffsetSec: startOffset,
      matchedCue: announcementMatchText
    };
  }

  // Case 4: Explicit accent phrase in the line that isn't at the very first setup words
  const accent = typeof options.accent === "string" ? options.accent.trim() : "";
  if (accent && clean.includes(accent)) {
    const idx = clean.lastIndexOf(accent);
    const accentSec = estimateTimeAtCharIndex(clean, idx + accent.length * 0.45, dur);
    const startOffset = Math.max(0, accentSec - leadUpSec);
    return {
      mode: "focus",
      anchorSec: startOffset + leadUpSec,
      actionStartOffsetSec: startOffset,
      matchedCue: accent
    };
  }

  // Case 5: Fractional focus (0..1) if provided
  if (Number.isFinite(options.focus)) {
    const focusCharIdx = Math.round(Math.max(0.08, Math.min(0.92, options.focus)) * clean.length);
    const focusSec = estimateTimeAtCharIndex(clean, focusCharIdx, dur);
    const startOffset = Math.max(0, focusSec - leadUpSec);
    return {
      mode: "focus",
      anchorSec: startOffset + leadUpSec,
      actionStartOffsetSec: startOffset,
      matchedCue: null
    };
  }

  // Default: conversational or unanchored gesture starts gently shortly after speech onset
  return {
    mode: "default",
    anchorSec: 0.15 + leadUpSec,
    actionStartOffsetSec: 0.15,
    matchedCue: null
  };
}

