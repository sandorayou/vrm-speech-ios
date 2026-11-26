export const prompt = `次の内容を、VRMキャラが声に出して説明する自然な日本語の台本にしてください。聞き手に話す口調で短く区切り、見出し・箇条書き・読み上げない記号は避けてください。数式や略語は読み方を書いてください。JSON配列だけを返してください。
[
  {
    "text": "こんにちは！今日は身体の動かし方についてお話ししますね。",
    "reading": "こんにちはきょうはからだのうごかしかたについておはなししますね",
    "gesture": "greet",
    "accent": "お話ししますね",
    "position": [0, 0, 0.2],
    "activations": { "approach": 0.7, "openness": 0.8, "warmth": 0.7 },
    "strength": 0.7
  },
  {
    "text": "実は、人間は考えるときに無意識に肘を深く曲げたりするんです。",
    "reading": "じつはにんげんはかんがえるときにむいしきにひじをふかくまげたりするんです",
    "gesture": "explain",
    "accent": "肘を深く曲げたり",
    "activations": { "internalize": 0.85, "focus_in": 0.7, "asymmetry": 0.8 },
    "strength": 0.75
  }
]
readingはtext全体の発音をひらがなで書き、句読点は省きます。textを読み上げ、readingは口の母音形状を合わせるために使います。
長い説明を通して正面向きの同じ姿勢を続けず、話題が切り替わる場面では視線・頭・胸・腰・足の向きを内容に合う大きさで変えてください。
腕を動かす場面では肩・肘・手首・指と腰の重心移動を連動させ、移動では支持脚と踏み出す足を分けます。
聞き手との距離や対象の位置に合わせて動作の大きさを調整し、肘をしっかり曲げ伸ばしして自然につなぎます。

gestureは言葉の一致ではなく発話の意図で選びます: neutral, explain, example, compare, contrast, emphasis, question, greet, nod, point-left, point-right。
activationsには、その瞬間の連想ニューロンの衝動（0.0〜1.0）を複数指定できます:
- approach: 聞き手へ近づきたい衝動（小さな前傾や手の差し出し。root移動は行わない）
- retreat: 距離を取りたい衝動（視線や姿勢を引く。root移動は行わない）
- orient_L / orient_R: 左右へ身体を向ける
- openness: 手を広げる・胸を開く
- focus_in: 脇を締め、肘を深く曲げて要点に集中する
- internalize: 思考・内省・顎や胸元に手を添える
- project: 相手へ提示・差し出す
- weigh_balance: 比較・天秤・左右のゆらぎ
- sequence: 順序・区切り・話題転換ステップ
- assertion: 確信・強調・ビート
- question_seek: 問いかけ・首傾げ
- warmth: 親愛・共感・柔らかなバネ
- asymmetry: 左右非対称・片手を休めて片手で語る
- weight_shift: その場の微小な重心調整（root移動は起こさない）

locomotionは明示的に歩かせる場合だけ指定します: "step"（一歩）、"walk"（歩行）、"shuffle"（小さな踏み替え）。
横や左・右という単語だけではキャラクター全体を移動させず、視線・肩・手の向きで表してください。移動を指示する場合は「左へ一歩」のように方向と足運びを明記してください。
position:[x,y,z]は絶対移動先（メートル単位）、positionDelta:[x,y,z]は現在位置からのワールド座標での相対移動です。正面が初期方向なら前進は-Z、後退は+Zです。使用時は両足の接地を交互に切り替え、腰の重心移動と腕振りも同期します。
returnAfterSpeech:trueを指定すると、移動先でセリフを話した後、自然な歩行で開始位置へ戻ります。移動先に残るか、動作を見せてから戻るかは、会話と演出に合わせて選びます。
targetsには部位別の到達目標点（leftHand, rightHand, leftFoot, rightFoot, gaze）を指定できます。
accentは身振りの山を合わせる本文中の語句、strengthは0.0〜1.0（通常0.5〜0.85）です。
短い一文ごとに同じ形で終わらせず、複数の部位を時間差で動かしてください。台本では必要に応じてdurationSec（動作全体の秒数）、holdGestureSec（目標姿勢を保つ秒数）を指定します。通常の説明は1.2〜2.4秒、深く考える・見せる動作は2〜3.5秒を目安にし、発話中は小さな手指・視線・頭部の反応を続け、最後にゆっくり戻します。左右の腕は話題や行ごとに交替し、比較や説明は両腕を使います。`;

export function promptForScene(profile, listener) {
  const scene = {
    avatar: profile ?? null,
    listener: listener ?? {distance:1.5, angle:0, eyeHeight:1.55}
  };
  return `${prompt}

【この実行環境の実測情報】
${JSON.stringify(scene)}
キャラクターは連想ニューラルネットワークと人間工学マルコフ遷移エンジンを備えており、セリフ内容・activations・距離・骨格寸法に応じて自律的かつ確率的に自然な肘の曲げ・足運び・重心移動を選択します。
positionでの移動は明示された場合だけにしてください。横・左・右は移動指示がなければ視線や上半身の向きとして解釈してください。
発話と動作の意味に合わせてspeechTimingを指定してください。これから行う動作の予告は"before"（発話終了後に開始）、動作しながらの説明は"during"、到着・成功・結果を伝える言葉は"after"（動作終了後に発話）です。一つの返答に予告と結果の両方がある場合は、同じ動作を重複させず別の行に分けてください。
移動では"locomotion":"step"または"walk"とpositionDeltaを指定し、歩行中は両足交互の接地・腰の重心移動・対側の腕振りを同期します。元の位置へ戻る演出を選ぶ場合は"returnAfterSpeech":trueを付けてください。
各文のaction beatは発話タイミングに分散させ、同じ腕だけを一度動かして止めないでください。複数のbeatで腕を交替し、head、chest、hips、gaze、fingersも内容に応じて含めてください。`;
}

export const demo = [
  {
    "text": "こんにちは！手を大きく振ってご挨拶しますね！",
    "reading": "こんにちはてをおおきくふってごあいさつしますね",
    "accent": "大きく振って",
    "strength": 0.85
  },
  {
    "text": "実は、人間は考えるときに無意識に肘を深く曲げて顎に手を添えるんです。",
    "reading": "じつはにんげんはかんがえるときにむいしきにひじをふかくまげてあごにてをそえるんです",
    "accent": "顎に手を添えるんです",
    "strength": 0.8
  },
  {
    "text": "左の図と右の図、二つの違いを比べてみましょう。",
    "reading": "ひだりのずとみぎのずふたつのちがいをくらべてみましょう",
    "accent": "比べてみましょう",
    "strength": 0.8
  },
  {
    "text": "あっちの空を見上げてごらん、星がとても綺麗だよ！",
    "reading": "あっちのそらをみあげてごらんほしがとてもきれいだよ",
    "accent": "星がとても綺麗",
    "strength": 0.85
  },
  {
    "text": "一番大切なポイントは、キビキビとメリハリをつけて動くことです！",
    "reading": "いちばんたいせつなぽいんとはきびきびとめりはりをつけてうごくことです",
    "accent": "大切なポイント",
    "strength": 0.9
  },
  {
    "text": "よく頑張りました！いえーい、ハイタッチしよう！",
    "reading": "よくがんばりましたいえーいはいたっちしよう",
    "accent": "ハイタッチしよう",
    "strength": 0.9
  },
  {
    "text": "どうでしょうか？関節の向きや動き方、自然になりましたか？",
    "reading": "どうでしょうかかんせつのむきやうごきかたしぜんになりましたか",
    "accent": "自然になりましたか",
    "strength": 0.75
  },
  {
    "text": "それではまたね！バイバイ、また明日もお話ししようね！",
    "reading": "それではまたねばいばいまたあしたもおはなししようね",
    "gesture": "greet",
    "accent": "バイバイ",
    "strength": 0.9
  }
];

const gestures = new Set(["neutral","explain","example","compare","contrast","emphasis","question","greet","nod","point-left","point-right","walk","step","skip","jump","jump-one-leg","wink","high-five","cheer","bow","tilt-head","touch-head","think"]);
const expressions = new Set(["happy","surprised","sad"]);
const partOptions = {
  arms: new Set(["neutral","explain","example","compare","contrast","emphasis","question","greet","point-left","point-right"]),
  hands: new Set(["open","curl","pinch","point","peace","fleming","gun","fist","thumbsUp","relaxed"]),
  fingers: new Set(["open","curl","point","pinch","peace","fleming","gun","fist","thumbsUp","relaxed"]),
  head: new Set(["neutral","nod","look-left","look-right","tilt-left","tilt-right"]),
  torso: new Set(["neutral","turn-left","turn-right","lean-forward"]),
  hips: new Set(["centered","shift-left","shift-right"]),
  feet: new Set(["planted","step-left","step-right"])
};

function parseParts(parts) {
  if (!parts || typeof parts !== "object" || Array.isArray(parts)) return undefined;
  const result = {};
  for (const [part, options] of Object.entries(partOptions)) {
    const value = parts[part];
    if (options.has(value)) {
      result[part] = value;
      continue;
    }

    // Models sometimes describe a pose in Japanese instead of using the
    // compact enum values. Convert those descriptions into labels consumed by
    // the motion controller so valid cues don't silently become neutral.
    if (typeof value !== "string") continue;
    const text = value.toLowerCase();
    let inferred;
    if (part === "arms") {
      if (/振|wave|挨拶|あいさつ/u.test(text)) inferred = "greet";
      else if (/頭|髪|touch-head|head/u.test(text)) inferred = "touch-head";
      else if (/指|point/u.test(text)) inferred = /左|left/u.test(text) ? "point-left" : "point-right";
      else if (/比べ|比較|compare/u.test(text)) inferred = "compare";
      else if (/質問|question/u.test(text)) inferred = "question";
      else if (/強調|胸|emphasis/u.test(text)) inferred = "emphasis";
      else if (/説明|example|explain/u.test(text)) inferred = "explain";
      else if (/下ろ|降ろ|自然|neutral|休/u.test(text)) inferred = "neutral";
    } else if (part === "hands" || part === "fingers") {
      if (/開|パー|open/u.test(text)) inferred = "open";
      else if (/つま|摘|pinch/u.test(text)) inferred = "pinch";
      else if (/指差|指さ|point/u.test(text)) inferred = "point";
      else if (/握|曲|curl|拳/u.test(text)) inferred = "curl";
      else if (/自然|力を抜|リラックス|relaxed/u.test(text)) inferred = "relaxed";
    } else if (part === "head") {
      if (/うなず|頷|会釈|nod/u.test(text)) inferred = "nod";
      else if (/左|left/u.test(text) && /傾|tilt/u.test(text)) inferred = "tilt-left";
      else if (/右|right/u.test(text) && /傾|tilt/u.test(text)) inferred = "tilt-right";
      else if (/左|left/u.test(text) && /見|look/u.test(text)) inferred = "look-left";
      else if (/右|right/u.test(text) && /見|look/u.test(text)) inferred = "look-right";
    } else if (part === "torso") {
      if (/前|会釈|lean|bow/u.test(text)) inferred = "lean-forward";
      else if (/左|left/u.test(text) && /向|turn/u.test(text)) inferred = "turn-left";
      else if (/右|right/u.test(text) && /向|turn/u.test(text)) inferred = "turn-right";
    } else if (part === "hips") {
      if (/左|left/u.test(text) && /重心|shift|移/u.test(text)) inferred = "shift-left";
      else if (/右|right/u.test(text) && /重心|shift|移/u.test(text)) inferred = "shift-right";
      else if (/中央|正面|center/u.test(text)) inferred = "centered";
    } else if (part === "feet") {
      if (/左|left/u.test(text) && /踏|step|一歩/u.test(text)) inferred = "step-left";
      else if (/右|right/u.test(text) && /踏|step|一歩/u.test(text)) inferred = "step-right";
      else if (/動かさ|固定|planted/u.test(text)) inferred = "planted";
    }
    if (inferred && (options.has(inferred) || (part === "arms" && inferred === "touch-head"))) {
      result[part] = inferred;
    }
  }
  if (!result.fingers && result.hands) result.fingers = result.hands;
  return Object.keys(result).length ? result : undefined;
}

function parseVector3(value, limit = 3) {
  const components = Array.isArray(value) ? value
    : value && typeof value === "object" ? [value.x, value.y, value.z] : null;
  if (!components || components.length !== 3 || !components.every(Number.isFinite)) return undefined;
  return components.map(component => Math.max(-limit, Math.min(limit, component)));
}

function parseTargets(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const result = {};
  for (const name of [
    "leftHand", "rightHand", "leftFoot", "rightFoot", "gaze",
    "leftElbow", "rightElbow", "leftElbowHint", "rightElbowHint",
    "leftKneeHint", "rightKneeHint"
  ]) {
    const raw = value[name];
    const target = parseVector3(Array.isArray(raw) ? raw : raw?.position, 20);
    if (target) result[name] = Array.isArray(raw) ? target : {
      position: target,
      frame: raw.frame === "world" ? "world" : "rootLocal"
    };
  }
  for (const name of ["hips", "chest", "head"]) {
    const rotation = parseVector3(value[name]?.rotation ?? value[name], Math.PI);
    if (rotation) result[name] = { rotation, frame: "rootLocal" };
  }
  for (const name of ["leftWrist", "rightWrist"]) {
    const rotation = parseVector3(value[name]?.rotation ?? value[name], 0.75);
    if (rotation) result[name] = rotation;
  }
  for (const name of ["leftFingers", "rightFingers"]) {
    const rawShape = typeof value[name] === "string" ? value[name] : value[name]?.shape;
    if (typeof rawShape === "string" && ["relaxed", "open", "curl", "fist", "point", "pointUp", "pinch", "peace", "fleming", "gun", "thumbsUp", "touchLandmark"].includes(rawShape)) {
      result[name] = rawShape;
    }
  }
  const root = parseVector3(Array.isArray(value.root) ? value.root : value.root?.position, 20);
  const rootRotation = parseVector3(value.root?.rotation ?? value.rootRotation, 20 * Math.PI);
  if (root || rootRotation) result.root = {
    ...(root ? { position: root } : {}),
    ...(rootRotation ? { rotation: rootRotation } : {})
  };
  if (Number.isFinite(value.rootYaw)) result.rootYaw = Math.max(-20 * Math.PI, Math.min(20 * Math.PI, value.rootYaw));
  if (Array.isArray(value.landmarks)) {
    result.landmarks = value.landmarks.slice(0, 16).flatMap(target => {
      if (!target || typeof target !== "object" || typeof target.point !== "string"
        || !/^[\w-]{1,48}$/u.test(target.point)) return [];
      const offset = parseVector3(target.offset, 20);
      if (!offset) return [];
      if (target.point !== "headTop" || !["chest", "headTop"].includes(target.relativeTo)) return [];
      return [{ point: target.point, relativeTo: target.relativeTo, offset }];
    });
  }
  return Object.keys(result).length ? result : undefined;
}

function parseActivations(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const res = {};
  for (const [k, v] of Object.entries(value)) {
    if (Number.isFinite(v)) res[k] = Math.max(-1, Math.min(1, v));
  }
  return Object.keys(res).length ? res : undefined;
}

function parseDuration(value, min = 0.45, max = 12) {
  const seconds = typeof value === "number" ? value
    : typeof value === "string" ? Number(value.replace(/\s*(?:秒|s|sec|seconds?)\s*$/iu, "")) : NaN;
  return Number.isFinite(seconds) ? Math.max(min, Math.min(max, seconds)) : undefined;
}

function parseMotion(value) {
  return value === "walk" || value === "step" || value === "skip" || value === "idle" ? value : undefined;
}

function inferExpression(text) {
  if (/びっくり|驚き|なんと/u.test(text)) return "surprised";
  if (/ありがとう|うれしい|嬉しい|楽しい/u.test(text)) return "happy";
  if (/残念|悲しい|困っ/u.test(text)) return "sad";
  return "neutral";
}

function infer(text) {
  if (/ウインク|ういんく/u.test(text)) return "wink";
  if (/片足ジャンプ|片脚ジャンプ|けんけん/u.test(text)) return "jump-one-leg";
  if (/ジャンプ|ぴょん|跳/u.test(text)) return "jump";
  if (/バンザイ|万歳|やったー|イェイ|いえーい/u.test(text)) return "cheer";
  if (/お辞儀|おじぎ|ぺこり|ペコリ/u.test(text)) return "bow";
  if (/首をかしげ|首を傾げ/u.test(text)) return "tilt-head";
  if (/スキップ/u.test(text)) return "skip";
  if (/歩いて|あるいて|歩行|散歩|歩こ|前進/u.test(text)) return "walk";
  if (/一歩前|前に出て|前に進|下がって|後ろに|後退/u.test(text)) return "step";
  if (/こんにちは|おはよう|こんばんは|はじめまして|よろしくお願いします|お会いできて|バイバイ|ばいばい|またね|じゃあね|さようなら|さよなら|手を振|大きく振|ご挨拶|やっほー/u.test(text)) return "greet";
  if (/ありがとう|助かりました|お疲れさまでした|おつかれさまでした/u.test(text)) return "nod";
  if (/そうですね|なるほど|たしかに|その通り/u.test(text)) return "nod";
  if (/以上です|これで終わり|まとめると|最後に/u.test(text)) return "nod";
  if (/左.{0,10}(見|指|注目)|左側にある.{0,8}(図|もの|画面|項目)/u.test(text)) return "point-left";
  if (/右.{0,10}(見|指|注目)|右側にある.{0,8}(図|もの|画面|項目)/u.test(text)) return "point-right";
  if (/でしょうか|ですか[？?。！!]?$|ますか[？?。！!]?$|どう思|どうでしょう(?:か|[？?])|なぜ.{0,8}(?:か|でしょうか)/u.test(text)) return "question";
  if (/一方|対照的|反対に|しかし|ところが|ただし|逆に/u.test(text)) return "contrast";
  if (/比べ|比較|違い/u.test(text)) return "compare";
  if (/大事|重要|ポイント|特に|一番/u.test(text)) return "emphasis";
  if (/たとえば|例えば|具体例|具体的には/u.test(text)) return "example";
  return /まず|つまり|説明|お話し/u.test(text) ? "explain" : "neutral";
}

function focusPosition(text, requestedAccent, gesture) {
  const cuesByGesture = {
    jump: /ぴょんっ|ぴょーん|ぴょん|とうっ|それっ|ジャンプ|跳/u,
    "jump-one-leg": /けんけん|片足|片脚|ぴょん/u,
    wink: /パチッ|パチリ|ウインク|ういんく/u,
    "high-five": /パチン|ぱちん|パチッ|タッチ|はいっ/u,
    cheer: /やった|ばんざい|万歳|イェイ|いえーい|わーい/u,
    bow: /ペコリ|ぺこり|よろしく|ありがとう/u,
    skip: /るんるん|スキップ|ららら|ぴょん/u,
    walk: /てくてく|トコトコ|歩く|散歩/u,
    step: /一歩|前へ|後ろへ|下がる/u,
    "tilt-head": /ん？|はてな|どうした/u,
    compare: /比べ|比較|違い|それぞれ|どちら/u,
    contrast: /一方で|一方|反対に|対照的|しかし|ところが|ただし|逆に/u,
    "point-left": /左.{0,10}(?:図|画面|項目|グラフ|もの|見|指)/u,
    "point-right": /右.{0,10}(?:図|画面|項目|グラフ|もの|見|指)/u,
    question: /でしょうか|でしょう|ですか|ますか|どう思|どうでしょう|なぜ|何故/u,
    greet: /こんにちは|おはよう|こんばんは|はじめまして|よろしくお願いします|バイバイ|ばいばい|またね|じゃあね|さようなら|さよなら|手を振|大きく振/u,
    nod: /そうですね|なるほど|たしかに|以上です|まとめると|ありがとう/u
  };
  const cue = (gesture && cuesByGesture[gesture]?.exec(text))
    ?? /(?:せーのっ?|ぴょーん|ぴょんっ?|えいっ?|とうっ|パチン|ぱちん|パチッ|シャキーン|ポーズ|大切|重要|大事|ポイント|つまり|結論|たとえば|例えば|しかし|一方|具体的には|まず|最後に)/u.exec(text);
  const accent = typeof requestedAccent === "string" && requestedAccent.trim() && text.includes(requestedAccent.trim())
    ? requestedAccent.trim() : cue?.[0];
  if (!accent) {
    // If the text has a preparatory announcement ("行くよ、跳ぶよ！"), anchor focus right after the announcement
    const announceMatch = /(?:いくよ|行くよ|とぶよ|跳ぶよ|飛ぶよ|やってみるね|やるね|見ててね)[！!。、,\s]*/u.exec(text);
    if (announceMatch) {
      return Math.min(0.92, (announceMatch.index + announceMatch[0].length + 0.5) / Math.max(1, text.length));
    }
    return null;
  }
  const index = text.lastIndexOf(accent);
  return (index + accent.length * 0.5) / Math.max(1, text.length);
}

function parseBeats(text, beats, durationSec, gesture) {
  if (!Array.isArray(beats)) return [];
  let searchFrom = 0;
  const parsed = [];
  for (const beat of beats.slice(0, gesture === "dance" ? 30 : 6)) {
    if (!beat || typeof beat !== "object") continue;
    let gesture = String(beat.gesture || "").toLowerCase().trim();
    if (["wave", "wave-left", "wave-right"].includes(gesture)) gesture = "greet";
    if (gesture === "highfive") gesture = "high-five";
    if (gesture === "step-forward" || gesture === "step-back") gesture = "step";
    if (!gesture || gesture.length > 48) continue;

    let focus;
    if (Number.isFinite(beat.focus)) {
      focus = Math.max(0, Math.min(1, beat.focus));
    } else if (typeof beat.at === "string" && beat.at.trim()) {
      const at = beat.at.trim();
      const index = text.indexOf(at, searchFrom);
      if (index < 0) continue;
      focus = (index + at.length * 0.5) / Math.max(1, text.length);
      searchFrom = index + at.length;
    } else if (Number.isFinite(beat.offsetSec)) {
      focus = Math.max(0, Math.min(1, beat.offsetSec / 8));
    } else {
      continue;
    }
    parsed.push({
      focus,
      gesture,
      offsetSec: Number.isFinite(beat.offsetSec)
        ? Math.max(0, Math.min(Math.max(8, durationSec ?? 0), beat.offsetSec)) : undefined,
      durationSec: Number.isFinite(beat.durationSec)
        ? Math.max(0.3, Math.min(8, beat.durationSec)) : undefined,
      duration: beat.duration,
      holdSec: Number.isFinite(beat.holdSec)
        ? Math.max(0, Math.min(30, beat.holdSec)) : undefined,
      parts: parseParts(beat.parts),
      targets: parseTargets(beat.targets),
      activations: parseActivations(beat.activations),
      motion: parseMotion(beat.motion),
      strength: Number.isFinite(beat.strength) ? Math.min(1, Math.max(0, beat.strength)) : undefined
    });
  }
  return parsed;
}

export function parseScript(source) {
  const input = source.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/iu, "$1").trim();
  if (!input) throw new Error("セリフを入力してください。");
  if (!input.startsWith("[")) {
    return input.split(/(?<=[。！？!?])|\n/u).map(line => line.trim()).filter(Boolean)
      .map((text, index) => {
        const gesture = infer(text);
        return {
          text,
          reading: "",
          gesture,
          parts: { arms: "explain", fingers: index % 2 ? "pinch" : "open" },
          expression: inferExpression(text),
          strength: 0.65,
          focus: focusPosition(text, undefined, gesture)
        };
      });
  }
  const lines = JSON.parse(input);
  if (!Array.isArray(lines) || !lines.length) throw new Error("台本にセリフがありません。");
  return lines.map((line, index) => {
    if (typeof line?.text !== "string" || !line.text.trim()) {
      throw new Error(`${index + 1}番目のセリフに text がありません。`);
    }
    const text = line.text.trim();
    const durationSec = parseDuration(line.durationSec ?? line.duration);
    const gesture = typeof line.gesture === "string" && line.gesture.trim() && line.gesture.length <= 48
      ? line.gesture.toLowerCase().trim() : infer(text);
    return {
      text,
      reading: typeof line.reading === "string" ? line.reading.replace(/[\s、。！？!?]/gu, "") : "",
      gesture,
      expression: expressions.has(line.expression) || line.expression === "neutral"
        ? line.expression : inferExpression(text),
      strength: Number.isFinite(line.strength) ? Math.min(1, Math.max(0, line.strength)) : 0.65,
      lead: (line.lead === -1 || line.lead === "left") ? -1 : (line.lead === 1 || line.lead === "right") ? 1 : undefined,
      leadBoth: line.lead === "both",
      parts: parseParts(line.parts),
      targets: parseTargets(line.targets),
      posture: ["standing", "sitting"].includes(line.posture) ? line.posture : undefined,
      holdSec: Number.isFinite(line.holdSec) ? Math.max(0, Math.min(30, line.holdSec)) : undefined,
      durationSec,
      holdGestureSec: parseDuration(line.holdGestureSec ?? line.holdGesture, 0, 20),
      activations: parseActivations(line.activations),
      position: parseVector3(line.position, 20),
      positionDelta: parseVector3(line.positionDelta),
      speechTiming: ["before", "during", "after"].includes(line.speechTiming) ? line.speechTiming : undefined,
      speechOnly: line.speechOnly === true,
      locomotion: ["walk", "step", "shuffle"].includes(String(line.locomotion ?? "").toLowerCase())
        ? String(line.locomotion).toLowerCase() : undefined,
      locomotionDurationSec: parseDuration(line.locomotionDurationSec, 0.5, 12),
      locomotionDelaySec: parseDuration(line.locomotionDelaySec, 0, 12),
      returnAfterSpeech: line.returnAfterSpeech === true || line.returnToStart === true,
      motion: parseMotion(line.motion),
      accent: line.accent,
      focus: focusPosition(text, line.accent, gesture),
      beats: parseBeats(text, line.beats, durationSec, gesture).map(beat => ({
        ...beat,
        durationSec: beat.durationSec ?? parseDuration(beat.duration, 0.3, 8)
      }))
    };
  });
}
