// Isomorphic storage helper: uses Node fs when running on server, or localStorage in browser/iOS
let nodeFs = null;
let nodePath = null;
if (typeof process !== "undefined" && process.versions?.node) {
  try {
    const fsMod = "node:" + "fs";
    const pathMod = "node:" + "path";
    nodeFs = await import(/* @vite-ignore */ fsMod);
    nodePath = await import(/* @vite-ignore */ pathMod);
  } catch {}
}

const DEFAULT_MIND_STATE = {
  version: 2,
  mood: {
    valence: 0.25,   // -1.0 (sad/upset) .. +1.0 (happy/warm)
    arousal: 0.35,   //  0.0 (calm/sleepy) .. 1.0 (excited)
    trust: 0.30,     //  0.0 (stranger) .. 1.0 (close friend)
    boredom: 0.0,    //  0.0 (engaged) .. 1.0 (bored/repetitive)
    curiosity: 0.65, //  0.0 .. 1.0
  },
  facts: [],         // 物事の記憶 (Semantic / Fact Memory: subject, category, key, value, weight, confidence, recallCount, ...)
  episodes: [],      // 出来事・情景の記憶 (Episodic Memory: userMsg, aiMsg, weights, salience, context, recallCount, ...)
  recentInputs: [],
  totalTurns: 0,
  updatedAt: Date.now(),
};

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

// Routine command noise (tablet movement, test repeats, generic greetings) should get down-weighted
const ROUTINE_COMMAND_RE = /^(?:タブレットを?(?:左|右|上|下|真ん中|中央|近く)|(?:一歩)?(?:前|後ろ|右|左)へ?(?:動|移動|歩)|ジャンプして|手を振って|ウインクして|ダンス踊って|ニコニコのMMDみたいな)/u;
const STOP_TOKENS = new Set([
  "これ", "それ", "あれ", "ここ", "そこ", "あそこ", "わたし", "あなた", "自分", "今日", "明日", "昨日",
  "ちょっと", "少し", "すごく", "とても", "かなり", "ほんと", "本当", "なんか", "みたい", "感じ", "こと", "もの",
  "よう", "そう", "どう", "なに", "なん", "から", "まで", "だけ", "くらい", "ぐらい", "とか", "って", "です", "ます",
  "した", "して", "する", "いる", "ある", "なる", "れる", "られる", "ない", "たい", "しい", "だね", "だよ", "かな",
  "タブレット", "右側", "左側", "真ん中", "画面", "パネル", "ポーズ", "ジャンプ", "ハイタッチ"
]);

export function extractKeywords(text) {
  const s = String(text || "")
    .replace(/\{[^}]*\}/g, (m) => m.replace(/[{^_!~><|}+]/g, ""))
    .replace(/\[[^\]]*\]/g, " ")
    .trim();
  if (!s) return [];
  const matches = s.match(/[一-龠々〆ヵヶ]{2,10}|[ァ-ヴー]{2,12}|[a-zA-Z0-9]{2,16}|[ぁ-ん]{3,8}/gu) || [];
  const out = [];
  const seen = new Set();
  for (const raw of matches) {
    const w = raw.toLowerCase();
    if (STOP_TOKENS.has(w) || seen.has(w)) continue;
    seen.add(w);
    out.push(w);
  }
  return out.slice(0, 14);
}

function charBigrams(str) {
  const s = String(str || "").replace(/[\s、。！？!?.,「」『』（）()\[\]]/g, "").toLowerCase();
  const set = new Set();
  for (let i = 0; i < s.length - 1; i++) {
    set.add(s.slice(i, i + 2));
  }
  if (set.size === 0 && s.length > 0) set.add(s);
  return set;
}

export function similarity(a, b) {
  const sa = charBigrams(a);
  const sb = charBigrams(b);
  if (sa.size === 0 || sb.size === 0) return 0;
  let inter = 0;
  for (const x of sa) if (sb.has(x)) inter++;
  const bigramSim = inter / Math.max(sa.size, sb.size);

  const ka = extractKeywords(a);
  const kb = new Set(extractKeywords(b));
  let kwOverlap = 0;
  if (ka.length > 0 && kb.size > 0) {
    let hit = 0;
    for (const k of ka) if (kb.has(k)) hit++;
    kwOverlap = hit / Math.min(ka.length, kb.size);
  }
  return clamp(bigramSim * 0.65 + kwOverlap * 0.55, 0, 1);
}

/**
 * Extract semantic "Fact / Thing" memories (物事の記憶) from user & AI utterances.
 * Examples: user's name, character's nickname, preferences (likes/dislikes), promises/plans, profile attributes, explicit memory requests.
 */
export function extractSemanticFacts(userMsg, aiMsg = "") {
  const msg = String(userMsg || "").trim();
  if (!msg || msg.length < 3) return [];
  const extracted = [];

  const cleanValue = (v) => String(v || "")
    .replace(/^[はがもをにへとや、。\s]+|[だよだねなのさねよ！!？?。、\s]+$/gu, "")
    .replace(/(?:なんだ|なんです|です|ます|だよ|だね|かな|かも)$/u, "")
    .trim()
    .slice(0, 48);

  // 1. User's Name
  const userNameMatch = msg.match(/(?:私|僕|俺|わたし|ぼく|おれ|自分)の?名前は「?([^「」。、！？!?\s]{1,16})」?(?:です|だよ|って呼んで|といいます|っていう)?/u)
    || msg.match(/「?([^「」。、！？!?\s]{1,16})」?って呼んで(?:ね|ください)?/u);
  if (userNameMatch) {
    const val = cleanValue(userNameMatch[1]);
    if (val && !STOP_TOKENS.has(val)) {
      extracted.push({
        category: "profile",
        subject: "user",
        key: "user_name",
        label: "ユーザーの名前・呼び名",
        value: val,
        baseWeight: 0.95
      });
    }
  }

  // 2. Character's Name given by user
  const charNameMatch = msg.match(/(?:君|あなた|お前|キミ)の?名前は「?([^「」。、！？!?\s]{1,16})」?(?:だよ|ね|にする|って呼ぶ)/u);
  if (charNameMatch) {
    const val = cleanValue(charNameMatch[1]);
    if (val && !STOP_TOKENS.has(val)) {
      extracted.push({
        category: "profile",
        subject: "character",
        key: "character_name",
        label: "自分の名前",
        value: val,
        baseWeight: 0.96
      });
    }
  }

  // 3. Likes / Favorites (好きなもの・推し・趣味)
  const likeMatch = msg.match(/(?:私|僕|俺|自分)?(?:は|って)?([^。、！？!?]{2,24}?)(?:が|を)?(?:大好き|一番好き|めっちゃ好き|超好き|好き|ハマって(?:いる|る)|推し)(?:なんだ|です|だよ|でね|なの|!|！|。|$)/u);
  if (likeMatch) {
    const val = cleanValue(likeMatch[1]);
    if (val && val.length >= 2 && !/君|あなた|お前/u.test(val)) {
      extracted.push({
        category: "preference_like",
        subject: "user",
        key: `like:${val.toLowerCase()}`,
        label: "ユーザーの好きなもの",
        value: val,
        baseWeight: /大好き|一番|めっちゃ|超/u.test(msg) ? 0.88 : 0.78
      });
    }
  }

  // 4. Dislikes / Weaknesses (嫌いなもの・苦手なもの)
  const dislikeMatch = msg.match(/(?:私|僕|俺|自分)?(?:は|って)?([^。、！？!?]{2,24}?)(?:が|は)?(?:大嫌い|嫌い|苦手|ダメ|無理)(?:なんだ|です|だよ|でね|なの|!|！|。|$)/u);
  if (dislikeMatch) {
    const val = cleanValue(dislikeMatch[1]);
    if (val && val.length >= 2 && !/君|あなた|お前/u.test(val)) {
      extracted.push({
        category: "preference_dislike",
        subject: "user",
        key: `dislike:${val.toLowerCase()}`,
        label: "ユーザーの苦手・嫌いなもの",
        value: val,
        baseWeight: 0.82
      });
    }
  }

  // 5. Promises / Shared Future Plans (約束・今度やること)
  const promiseMatch = msg.match(/(?:今度|また今度|明日|来週|あとで|次に)(?:一緒に)?([^。！？!?]{3,32}?)(?:しようね|しよう|行こう|遊ぼう|話そう|見よう|約束)/u)
    || msg.match(/([^。！？!?]{3,32}?)(?:って|と)?約束(?:だよ|ね|しよう)/u);
  if (promiseMatch) {
    const val = cleanValue(promiseMatch[1]);
    if (val && val.length >= 2) {
      extracted.push({
        category: "promise",
        subject: "shared",
        key: `promise:${val.slice(0, 12).toLowerCase()}`,
        label: "ふたりの約束・予定",
        value: val,
        baseWeight: 0.90
      });
    }
  }

  // 6. User Profile / Attribute (仕事・専攻・住んでいる場所・誕生日・ペット等)
  const attrMatch = msg.match(/誕生日は?([0-9０-９]{1,2}月[0-9０-９]{1,2}日|[0-9０-９]{1,2}月)/u);
  if (attrMatch) {
    extracted.push({
      category: "profile",
      subject: "user",
      key: "user_birthday",
      label: "ユーザーの誕生日",
      value: cleanValue(attrMatch[1]),
      baseWeight: 0.92
    });
  }

  const jobStudyMatch = msg.match(/(?:私|僕|俺)は([^。、！？!?]{2,20}?)(?:を専攻して|を勉強して|の研究をして|の仕事をして|で働いて|の学生|のエンジニア|のプログラマ)/u);
  if (jobStudyMatch) {
    const val = cleanValue(jobStudyMatch[0].replace(/^(?:私|僕|俺)は/u, ""));
    if (val) {
      extracted.push({
        category: "profile",
        subject: "user",
        key: "user_occupation",
        label: "ユーザーの所属・活動",
        value: val,
        baseWeight: 0.85
      });
    }
  }

  // 7. Explicit Memory Instruction (「〇〇って覚えて」「忘れないで」)
  const explicitMatch = msg.match(/(.{3,45}?)(?:って|と|こと|を)?(?:覚えておいて|覚えてて|覚えてね|忘れないで|記憶して)/u);
  if (explicitMatch && extracted.length === 0) {
    const val = cleanValue(explicitMatch[1]);
    if (val && val.length >= 2) {
      extracted.push({
        category: "explicit_fact",
        subject: "shared",
        key: `memo:${val.slice(0, 14).toLowerCase()}`,
        label: "覚えておくべき事柄",
        value: val,
        baseWeight: 0.94
      });
    }
  }

  return extracted;
}

export class CharacterMindEngine {
  constructor(storagePath) {
    this.storagePath = storagePath;
    this.state = structuredClone(DEFAULT_MIND_STATE);
    this._load();
  }

  _load() {
    try {
      if (nodeFs && this.storagePath && nodeFs.existsSync(this.storagePath)) {
        const raw = JSON.parse(nodeFs.readFileSync(this.storagePath, "utf8"));
        if (raw && typeof raw === "object") {
          this.state = {
            ...structuredClone(DEFAULT_MIND_STATE),
            ...raw,
            version: 2,
            mood: { ...DEFAULT_MIND_STATE.mood, ...(raw.mood || {}) },
            facts: Array.isArray(raw.facts) ? raw.facts : [],
            episodes: Array.isArray(raw.episodes) ? raw.episodes : [],
            recentInputs: Array.isArray(raw.recentInputs) ? raw.recentInputs : [],
          };
          this._migrateAndCleanLegacyMemories();
        }
      }
    } catch {
      this.state = structuredClone(DEFAULT_MIND_STATE);
    }
  }

  /**
   * Deduplicate legacy spam episodes and extract any missed semantic facts from existing episodes.
   */
  _migrateAndCleanLegacyMemories() {
    const deduped = [];
    for (const ep of this.state.episodes) {
      if (!ep || !ep.userMsg) continue;
      const isRoutine = ROUTINE_COMMAND_RE.test(ep.userMsg);
      if (isRoutine) {
        ep.salience = Math.min(ep.salience || 0.3, 0.28);
      }
      if (!Array.isArray(ep.keywords) || ep.keywords.length === 0) {
        ep.keywords = extractKeywords(`${ep.userMsg} ${ep.aiMsg || ""}`);
      }
      if (!ep.weights) {
        ep.weights = this.computeMemoryWeights(ep.userMsg, ep.aiMsg || "", 0, ep.context || {});
      }
      const existing = deduped.find(d => similarity(d.userMsg, ep.userMsg) >= 0.82);
      if (existing) {
        // Merge duplicate episodes instead of bloating memory
        existing.recallCount = Math.min(15, (existing.recallCount || 0) + 1);
        existing.lastRecalledAt = Math.max(existing.lastRecalledAt || 0, ep.lastRecalledAt || 0);
        if (isRoutine) existing.recallCount = Math.min(existing.recallCount, 2);
      } else {
        deduped.push(ep);
      }
      // Also backfill semantic facts
      const facts = extractSemanticFacts(ep.userMsg, ep.aiMsg);
      for (const f of facts) {
        this._upsertFact(f, ep.createdAt || Date.now());
      }
    }
    this.state.episodes = deduped.slice(-500);

    // Recover healthy baseline if mood was stuck at extreme negative/boredom from automated test scripts
    if (this.state.mood.boredom >= 0.95 && this.state.mood.trust <= 0.02) {
      this.state.mood = { ...DEFAULT_MIND_STATE.mood };
    }
  }

  _save() {
    try {
      if (nodeFs && nodePath && this.storagePath) {
        nodeFs.mkdirSync(nodePath.dirname(this.storagePath), { recursive: true });
        nodeFs.writeFileSync(this.storagePath, JSON.stringify(this.state, null, 2), "utf8");
      }
    } catch {}
  }

  /**
   * 5-Axis Human-like Memory Weighting (記憶の5軸重み付け計算)
   * Returns individual component weights [0..1] and the composite initial weight W0 [0.10..1.00].
   */
  computeMemoryWeights(userMsg, aiMsg = "", rewardSignal = 0, context = {}) {
    const msg = String(userMsg || "").trim();
    const combined = `${msg} ${aiMsg}`;

    // 1. Emotional Weight (感情強度: 喜び・褒め・驚き・ショック・タッチ等の情動喚起)
    let emotional = Math.min(1.0, Math.abs(rewardSignal) * 1.45);
    if (/大好き|最高|嬉しい|感動|びっくり|驚|泣|寂しい|ごめん|ありがとう|好き|楽しい|かわいい/u.test(combined)) {
      emotional = Math.max(emotional, 0.72);
    }
    if (context.touch) {
      emotional = Math.max(emotional, 0.65);
    }

    // 2. Novelty Weight (新奇性: 直近や既存のエピソードとどれだけ違う新しい話題か)
    let maxRecentSim = 0;
    for (const prev of this.state.recentInputs.slice(-12)) {
      const s = similarity(msg, prev.text);
      if (s > maxRecentSim) maxRecentSim = s;
    }
    let novelty = clamp(1.0 - maxRecentSim * 1.15, 0.05, 1.0);
    if (ROUTINE_COMMAND_RE.test(msg)) {
      novelty = Math.min(novelty, 0.18);
    }

    // 3. Personal & Social Relevance (自己・対人関連性: 名前、好き嫌い、誕生日、約束、二人の関係)
    let personal = 0.15;
    if (/名前|呼んで|誕生日|専攻|仕事|趣味|家族|ペット|秘密|悩み/u.test(msg)) personal = Math.max(personal, 0.88);
    if (/好き|嫌い|苦手|推し|ハマっ/u.test(msg)) personal = Math.max(personal, 0.80);
    if (/約束|今度一緒に|また明日|ずっと|友達|仲良し/u.test(msg)) personal = Math.max(personal, 0.85);
    if (/私|僕|俺|あなた|君|キミ/u.test(msg)) personal = Math.max(personal, 0.45);

    // 4. Explicit EncodingCue (明示的記銘指示: 「覚えておいて」「忘れないで」「大事な話」)
    let explicit = 0.0;
    if (/覚えて|忘れないで|記憶して|メモして|大事な話|ここ重要|絶対だよ/u.test(msg)) {
      explicit = 1.0;
    }

    // 5. Embodied / Situational Impact (身体・状況関与: タッチ、ダンス、特別アクション、YouTubeスパチャ等)
    let embodied = 0.15;
    if (context.touch) embodied = 0.78;
    else if (context.youtubeComment?.superchat) embodied = 0.85;
    else if (context.action && !["neutral", "explain", "nod"].includes(context.action)) embodied = 0.55;

    // Composite initial weight W0
    let composite =
      emotional * 0.26 +
      novelty * 0.20 +
      personal * 0.30 +
      explicit * 0.16 +
      embodied * 0.08;

    // Boost when explicit or high personal fact is present
    if (explicit >= 0.9) composite = Math.max(composite, 0.92);
    else if (personal >= 0.82 && novelty >= 0.4) composite = Math.max(composite, 0.78);

    // Penalty for routine mechanical commands ("タブレットを左に動かして" etc.)
    if (ROUTINE_COMMAND_RE.test(msg) && explicit === 0 && personal < 0.5) {
      composite = Math.min(composite, 0.24);
    }

    return {
      emotional: Number(emotional.toFixed(2)),
      novelty: Number(novelty.toFixed(2)),
      personal: Number(personal.toFixed(2)),
      explicit: Number(explicit.toFixed(2)),
      embodied: Number(embodied.toFixed(2)),
      composite: Number(clamp(composite, 0.10, 1.0).toFixed(2)),
    };
  }

  _upsertFact(factData, now = Date.now()) {
    const existing = this.state.facts.find(f =>
      f.key === factData.key ||
      (f.category === factData.category && f.subject === factData.subject && f.label === factData.label && f.category === "profile")
    );
    if (existing) {
      existing.value = factData.value;
      existing.weight = Number(clamp(Math.max(existing.weight || 0.7, factData.baseWeight || 0.75) + 0.06, 0.2, 1.0).toFixed(2));
      existing.confidence = Number(clamp((existing.confidence || 0.8) + 0.08, 0.3, 1.0).toFixed(2));
      existing.recallCount = (existing.recallCount || 0) + 1;
      existing.updatedAt = now;
      existing.lastRecalledAt = now;
      existing.keywords = extractKeywords(`${existing.label} ${existing.value}`);
      return existing;
    }
    const created = {
      id: `fact-${now}-${Math.random().toString(36).slice(2, 6)}`,
      category: factData.category || "general",
      subject: factData.subject || "user",
      key: factData.key || `fact:${now}`,
      label: factData.label || "記憶した事柄",
      value: factData.value,
      weight: Number(clamp(factData.baseWeight || 0.8, 0.2, 1.0).toFixed(2)),
      currentStrength: Number(clamp(factData.baseWeight || 0.8, 0.2, 1.0).toFixed(3)),
      confidence: 0.88,
      recallCount: 0,
      keywords: extractKeywords(`${factData.label} ${factData.value}`),
      createdAt: now,
      updatedAt: now,
      lastRecalledAt: now,
    };
    this.state.facts.push(created);
    return created;
  }

  /**
   * Apply human-like Ebbinghaus forgetting curve in real human time with spacing effect and 4-tier clarity resolution.
   * Memories are NEVER hard-deleted by time passage: instead, they settle into a permanent residual trace (dormant / fuzzy)
   * so strong associative cues can always re-awaken them, just like human long-term memory.
   */
  applyForgetting(now = Date.now()) {
    // 1. Update semantic facts (物事の記憶: 半減期が長く、決して完全消滅せず潜在痕跡として残る)
    for (const fact of this.state.facts) {
      const refTime = fact.lastRecalledAt || fact.updatedAt || fact.createdAt || now;
      const ageHours = Math.max(0, (now - refTime) / 3600000);
      const baseWeight = clamp(fact.weight || 0.75, 0.15, 1.0);
      // Facts have a long half-life: 3 to 30+ days, extended by recalls
      const halfLifeHours = (72 + baseWeight * 480) * (1 + Math.min(15, fact.recallCount || 0) * 0.7);
      // Residual trace floor: high-weight facts never drop below 0.18..0.35
      const residualFloor = clamp(baseWeight * 0.28, 0.12, 0.38);
      const decayed = baseWeight * Math.pow(0.5, ageHours / halfLifeHours);
      const strength = Math.max(residualFloor, decayed);
      fact.currentStrength = Number(strength.toFixed(3));
      fact.clarity = strength >= 0.65 ? "vivid" : strength >= 0.35 ? "clear" : "fuzzy";
    }

    // 2. Update episodic memories (出来事の記憶: 実時間で減衰しても削除せず、潜在・休眠記憶(dormant)として脳内に残す)
    for (const ep of this.state.episodes) {
      const refTime = ep.lastRecalledAt || ep.createdAt || now;
      const ageHours = Math.max(0, (now - refTime) / 3600000);
      const w = clamp(ep.salience || 0.45, 0.1, 1.0);
      // Spacing effect: recalls slow down decay
      const effectiveRecalls = ROUTINE_COMMAND_RE.test(ep.userMsg)
        ? Math.min(1, ep.recallCount || 0)
        : Math.min(12, ep.recallCount || 0);
      const halfLifeHours = (6 + Math.pow(w, 1.4) * 120) * (1 + effectiveRecalls * 0.6);
      // Residual trace floor: memories never vanish to 0; they settle into a dormant trace (0.05..0.22)
      const residualFloor = clamp(w * 0.18 + Math.min(0.08, effectiveRecalls * 0.015), 0.05, 0.24);
      const decayed = w * Math.pow(0.5, ageHours / halfLifeHours);
      const strength = Math.max(residualFloor, decayed);

      ep.currentStrength = Number(strength.toFixed(3));
      ep.clarity = strength >= 0.68
        ? "vivid"     // 鮮明（セリフや状況までくっきり覚えている）
        : strength >= 0.40
        ? "gist"      // 要点記憶（大まかな内容・雰囲気を覚えている）
        : strength >= 0.20
        ? "fuzzy"     // うろ覚え（「なんか前にそんな話した気がする」程度）
        : "dormant";  // 潜在・休眠記憶（普段は忘れているが強いキーワード一致で「あ！思い出した！」と蘇る）
    }

    // 3. Natural mood homeostasis over idle time
    const idleMin = Math.max(0, (now - (this.state.updatedAt || now)) / 60000);
    if (idleMin > 1.5) {
      const decay = Math.exp(-idleMin / 25);
      this.state.mood.boredom = Number((this.state.mood.boredom * decay).toFixed(3));
      this.state.mood.arousal = Number((0.35 + (this.state.mood.arousal - 0.35) * decay).toFixed(3));
      if (this.state.mood.valence < 0.15) {
        this.state.mood.valence = Number((0.15 + (this.state.mood.valence - 0.15) * decay).toFixed(3));
      }
    }
  }

  /**
   * Evaluate user input through reward & novelty system, update mood, and recall weighted memories.
   */
  processUserInput(message, context = {}) {
    const now = Date.now();
    this.applyForgetting(now);

    const msg = String(message || "").trim();
    const msgKeywords = new Set(extractKeywords(msg));

    // 1. Novelty & repetition check against recent inputs
    let maxSim = 0;
    let repeatCount = 0;
    for (const prev of this.state.recentInputs.slice(-10)) {
      const sim = similarity(msg, prev.text);
      if (sim > maxSim) maxSim = sim;
      if (sim >= 0.72) repeatCount++;
    }

    // 2. Social & emotional reward signal
    let reward = 0;
    if (/ありがとう|すごい|かわいい|かっこいい|大好き|好き|楽しい|嬉しい|最高|いいね|面白い|天才|えらい|優しい/u.test(msg)) {
      reward += 0.38;
    } else if (/こんにちは|おはよう|こんばんは|元気|よろしく|やっほー/u.test(msg)) {
      reward += 0.14;
    }
    if (context.touch) {
      reward += /headTop|face|rightHand|leftHand/u.test(context.touch.part || "") ? 0.22 : 0.10;
    }
    if (/つまらない|嫌い|ばか|黙れ|うざい|ダメ|最悪/u.test(msg)) {
      reward -= 0.42;
    }
    if (repeatCount >= 2) {
      reward -= 0.10 * Math.min(3, repeatCount - 1);
    }

    // Update mood & reward state
    const m = this.state.mood;
    m.valence = Number(clamp(m.valence + reward * 0.45, -1.0, 1.0).toFixed(3));
    m.arousal = Number(clamp(m.arousal + (maxSim < 0.4 ? 0.12 : -0.08) + Math.abs(reward) * 0.22, 0.08, 1.0).toFixed(3));
    m.trust = Number(clamp(m.trust + (reward > 0 ? 0.045 : reward < 0 ? -0.04 : 0.012), 0.0, 1.0).toFixed(3));
    m.boredom = Number(clamp(repeatCount >= 2 ? m.boredom + 0.22 * repeatCount : m.boredom * 0.6, 0.0, 1.0).toFixed(3));
    m.curiosity = Number(clamp(maxSim < 0.38 ? m.curiosity + 0.12 : m.curiosity - 0.10, 0.15, 1.0).toFixed(3));

    // 3. Extract any new semantic facts immediately on input so they are available right away
    const newFacts = extractSemanticFacts(msg);
    for (const nf of newFacts) {
      this._upsertFact(nf, now);
    }

    // 4. Weighted Recall of Semantic Facts (物事の記憶の想起)
    const isAskingMemory = /覚えて|記憶|私の名前|僕の名前|俺の名前|好きな|嫌いな|約束|誕生日|何だっけ|知ってる/u.test(msg);
    const recalledFacts = [];
    for (const fact of this.state.facts) {
      const strength = fact.currentStrength ?? fact.weight ?? 0.75;
      const textSim = similarity(msg, `${fact.label} ${fact.value}`);
      let kwHit = 0;
      for (const k of (fact.keywords || [])) {
        if (msgKeywords.has(k) || msg.toLowerCase().includes(k)) kwHit += 0.45;
      }
      // Core identity facts (user_name, character_name) or high-weight facts are always readily accessible
      const isCoreIdentity = fact.key === "user_name" || fact.key === "character_name";
      const queryBoost = isAskingMemory ? 0.35 : 0;
      const recallScore = strength * 0.55 + textSim * 0.75 + Math.min(0.8, kwHit) + (isCoreIdentity ? 0.45 : 0) + queryBoost;

      if (recallScore >= 0.48 || isCoreIdentity) {
        if (textSim >= 0.25 || kwHit > 0 || isAskingMemory) {
          fact.lastRecalledAt = now;
          fact.recallCount = (fact.recallCount || 0) + 1;
          fact.currentStrength = Number(clamp(strength + 0.08, 0.1, 1.0).toFixed(3));
        }
        recalledFacts.push({
          ...fact,
          recallScore: Number(recallScore.toFixed(3)),
        });
      }
    }
    recalledFacts.sort((a, b) => b.recallScore - a.recallScore);

    // 5. Weighted Associative Recall of Episodic Memories (出来事記憶の重み付き連想想起)
    const recalledEpisodes = [];
    for (const ep of this.state.episodes) {
      // Skip routine command noise unless explicitly asked
      if (ROUTINE_COMMAND_RE.test(ep.userMsg) && (ep.salience || 0) < 0.4) continue;

      const strength = ep.currentStrength ?? ep.salience ?? 0.45;
      const simUser = similarity(msg, ep.userMsg);
      const simAi = similarity(msg, ep.aiMsg);
      const textSim = Math.max(simUser, simAi * 0.85);

      let kwOverlap = 0;
      for (const k of (ep.keywords || [])) {
        if (msgKeywords.has(k)) kwOverlap += 0.32;
      }

      // Mood-congruent recall bonus (今の気分と似た感情の記憶は思い出しやすい)
      const epValence = ep.moodValence ?? 0.2;
      const moodCongruence = Math.max(0, 1 - Math.abs(m.valence - epValence)) * 0.12;

      const totalScore = textSim * 0.75 + Math.min(0.65, kwOverlap) + strength * 0.42 + moodCongruence + (isAskingMemory ? 0.22 : 0);

      // Dormant memories require a strong direct trigger (e.g. textSim >= 0.35 or kwOverlap >= 0.32) to awaken
      const threshold = ep.clarity === "dormant" ? 0.62 : 0.46;
      const hasTrigger = textSim >= 0.20 || kwOverlap >= 0.30 || (strength >= 0.78 && !ROUTINE_COMMAND_RE.test(ep.userMsg));

      if (totalScore >= threshold && hasTrigger) {
        const wasDormant = ep.clarity === "dormant" || ep.clarity === "fuzzy";
        ep.lastRecalledAt = now;
        ep.recallCount = (ep.recallCount || 0) + 1;
        // Reconsolidation: recalling a memory strengthens its weight!
        ep.currentStrength = Number(clamp(strength + (wasDormant ? 0.18 : 0.08), 0.15, 1.0).toFixed(3));
        recalledEpisodes.push({
          ...ep,
          wasDormantAwakening: wasDormant && (textSim >= 0.32 || kwOverlap >= 0.32),
          score: Number(totalScore.toFixed(3)),
        });
      }
    }
    recalledEpisodes.sort((a, b) => b.score - a.score);

    this.state.recentInputs.push({ text: msg, at: now });
    if (this.state.recentInputs.length > 20) this.state.recentInputs.shift();
    this.state.totalTurns++;
    this.state.updatedAt = now;
    this._save();

    return {
      mood: { ...m },
      reward: Number(reward.toFixed(2)),
      repeatCount,
      facts: recalledFacts.slice(0, 6),
      memories: recalledEpisodes.slice(0, 4),
    };
  }

  /**
   * Record the outcome of a conversation turn with 5-axis weighting & semantic fact extraction.
   */
  recordOutcome(userMsg, aiText, rewardHint = 0, context = {}) {
    const now = Date.now();
    const msg = String(userMsg || "").trim();
    const reply = String(aiText || "").trim();
    if (!msg) return null;

    // 1. Extract and store/reinforce Semantic Facts (物事の記憶)
    const facts = extractSemanticFacts(msg, reply);
    for (const f of facts) {
      this._upsertFact(f, now);
    }

    // 2. Compute 5-axis weights for Episodic Memory (出来事の記憶)
    const weights = this.computeMemoryWeights(msg, reply, rewardHint, context);
    const salience = weights.composite;

    // Skip recording low-weight routine commands if we already have enough memories
    if (salience < 0.28 && this.state.episodes.length >= 12 && facts.length === 0) {
      this.state.updatedAt = now;
      this._save();
      return { recorded: false, salience, weights, factsExtracted: facts.length };
    }

    // Check if a very similar episode already exists recently -> reinforce instead of duplicating
    const existing = this.state.episodes.find(ep => similarity(ep.userMsg, msg) >= 0.80);
    if (existing) {
      existing.aiMsg = reply.slice(0, 140) || existing.aiMsg;
      existing.salience = Number(clamp(Math.max(existing.salience || 0.4, salience) + 0.05, 0.15, 1.0).toFixed(2));
      existing.currentStrength = existing.salience;
      existing.weights = weights;
      existing.recallCount = (existing.recallCount || 0) + 1;
      existing.lastRecalledAt = now;
      this.state.updatedAt = now;
      this._save();
      return { recorded: true, reinforced: true, episode: existing, weights, factsExtracted: facts.length };
    }

    const episode = {
      id: `ep-${now}`,
      userMsg: msg.slice(0, 140),
      aiMsg: reply.slice(0, 140),
      salience,
      currentStrength: salience,
      clarity: salience >= 0.68 ? "vivid" : salience >= 0.40 ? "gist" : "fuzzy",
      weights,
      keywords: extractKeywords(`${msg} ${reply}`),
      moodValence: this.state.mood.valence,
      context: {
        ...(context.touch ? { touchPart: context.touch.partJa || context.touch.part } : {}),
        ...(context.action ? { action: context.action } : {}),
      },
      recallCount: 0,
      createdAt: now,
      lastRecalledAt: now,
    };

    this.state.episodes.push(episode);
    // Keep up to 500 memories in long-term dormant storage; if exceeded, only drop trivial routine commands first
    if (this.state.episodes.length > 500) {
      this.state.episodes.sort((a, b) => (b.currentStrength || b.salience) - (a.currentStrength || a.salience));
      this.state.episodes = this.state.episodes.slice(0, 500);
    }
    this.state.updatedAt = now;
    this._save();
    return { recorded: true, episode, weights, factsExtracted: facts.length };
  }

  formatPromptContext(mindSnapshot) {
    const mood = mindSnapshot?.mood || this.state.mood;
    const reward = mindSnapshot?.reward || 0;
    const facts = Array.isArray(mindSnapshot?.facts) ? mindSnapshot.facts : this.state.facts.slice(0, 5);
    const memories = Array.isArray(mindSnapshot?.memories) ? mindSnapshot.memories : [];

    const moodDesc = [
      `気分=${mood.valence > 0.35 ? "とても良い" : mood.valence < -0.2 ? "少し落ち込み" : "穏やか"}`,
      `親密度=${Math.round(mood.trust * 100)}%`,
      `退屈度=${Math.round(mood.boredom * 100)}%`,
      `好奇心=${Math.round(mood.curiosity * 100)}%`,
    ].join(", ");

    const directive = reward > 0.2
      ? "ユーザーから好意的な言葉があり気分が上がっています。嬉しそうに親しみを込めて返答してください。"
      : "";

    const factLines = facts.map(f => {
      const s = f.currentStrength ?? f.weight ?? 0.8;
      const clarityTag = s >= 0.70 ? `[確信:重み${Math.round(s * 100)}%]` : s >= 0.38 ? `[記憶:重み${Math.round(s * 100)}%]` : `[うろ覚え:重み${Math.round(s * 100)}%]`;
      return `- ${clarityTag} ${f.label}: 「${f.value}」`;
    });

    const memLines = memories.map(ep => {
      const s = ep.currentStrength ?? ep.salience ?? 0.5;
      const wPct = Math.round(s * 100);
      if (ep.wasDormantAwakening) {
        return `- [⚡今の発言で急に思い出した記憶 (重み${wPct}%)] 前にユーザーが「${ep.userMsg}」と言ったこと（「あ、今ので思い出したんだけど！」と自然に触れてよい）`;
      }
      if (s >= 0.68) {
        return `- [鮮明な記憶 (重み${wPct}%)] ユーザー「${ep.userMsg}」→ 自分「${ep.aiMsg}」`;
      }
      if (s >= 0.38) {
        return `- [要点記憶 (重み${wPct}%)] 以前に「${ep.userMsg}」という話題で話した`;
      }
      return `- [うろ覚え・曖昧 (重み${wPct}%)] いつだったか忘れたけれど「${(ep.keywords || []).slice(0, 3).join("・") || ep.userMsg.slice(0, 18)}」について話した気がする（「たしか〜だったっけ？」と少し曖昧に話すこと）`;
    });

    return [
      `[内部感情・報酬状態] ${moodDesc}`,
      directive ? `[振る舞い指針] ${directive}` : "",
      factLines.length ? `[物事の記憶（事実・好み・約束 / 重み付き長期記憶）]\n${factLines.join("\n")}` : "",
      memLines.length ? `[想起された過去の出来事（重みと鮮明度に応じて自然に会話に活かすこと）]\n${memLines.join("\n")}` : "",
    ].filter(Boolean).join("\n");
  }
}
