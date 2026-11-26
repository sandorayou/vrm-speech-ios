// motor-network.js
// 汎用解剖学キネマティクス ＆ 連想運動生成エンジン（Continuous Motor Generation Engine）

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

export const ANATOMICAL_POSES = {
  IDLE: {
    name: "IDLE",
    shoulderZ: -0.02, shoulderY: 0.0,
    upperArm: { down: 1.38, forward: 0.05, twist: -0.08 },
    elbowBend: 0.22, forearmTwist: 0.05,
    wrist: { twist: 0.0, flex: 0.05, tilt: 0.0 },
    fingers: "relaxed", isWave: false
  },
  REST_SOFT: {
    name: "REST_SOFT",
    shoulderZ: 0.0, shoulderY: 0.03,
    upperArm: { down: 1.32, forward: 0.18, twist: -0.35 },
    elbowBend: 0.65, forearmTwist: 0.25,
    wrist: { twist: 0.1, flex: 0.05, tilt: 0.0 },
    fingers: "relaxed", isWave: false
  },
  GREET_RAISE: {
    name: "GREET_RAISE",
    shoulderZ: 0.14, shoulderY: 0.08,
    upperArm: { down: 0.85, forward: 0.35, twist: 1.25 },
    elbowBend: 1.45, forearmTwist: -0.55,
    wrist: { twist: 0.0, flex: -0.10, tilt: 0.0 },
    fingers: "open", isWave: true
  },
  EXPLAIN_OPEN: {
    name: "EXPLAIN_OPEN",
    shoulderZ: 0.04, shoulderY: 0.06,
    upperArm: { down: 1.18, forward: 0.35, twist: 0.10 },
    elbowBend: 1.18, forearmTwist: 0.80,
    wrist: { twist: 0.45, flex: -0.15, tilt: 0.0 },
    fingers: "open", isWave: false
  },
  PRESENT_OFFER: {
    name: "PRESENT_OFFER",
    shoulderZ: 0.06, shoulderY: 0.12,
    upperArm: { down: 0.88, forward: 0.68, twist: 0.05 },
    elbowBend: 0.72, forearmTwist: 0.85,
    wrist: { twist: 0.45, flex: -0.18, tilt: 0.0 },
    fingers: "open", isWave: false
  },
  THINK_CHEST: {
    name: "THINK_CHEST",
    shoulderZ: 0.03, shoulderY: 0.08,
    upperArm: { down: 1.15, forward: 0.52, twist: -0.45 },
    elbowBend: 1.92, forearmTwist: 0.20,
    wrist: { twist: 0.15, flex: 0.15, tilt: 0.0 },
    fingers: "pinch", isWave: false
  },
  EMPHASIS_BEAT: {
    name: "EMPHASIS_BEAT",
    shoulderZ: 0.06, shoulderY: 0.08,
    upperArm: { down: 1.05, forward: 0.52, twist: -0.20 },
    elbowBend: 1.38, forearmTwist: 0.35,
    wrist: { twist: 0.15, flex: -0.05, tilt: 0.10 },
    fingers: "pinch", isWave: false
  },
  COMPARE_HIGH: {
    name: "COMPARE_HIGH",
    shoulderZ: 0.06, shoulderY: 0.08,
    upperArm: { down: 0.90, forward: 0.48, twist: 0.15 },
    elbowBend: 1.05, forearmTwist: 0.85,
    wrist: { twist: 0.45, flex: -0.15, tilt: 0.0 },
    fingers: "open", isWave: false
  },
  COMPARE_LOW: {
    name: "COMPARE_LOW",
    shoulderZ: 0.02, shoulderY: 0.04,
    upperArm: { down: 1.20, forward: 0.35, twist: 0.10 },
    elbowBend: 0.95, forearmTwist: 0.75,
    wrist: { twist: 0.40, flex: -0.10, tilt: 0.0 },
    fingers: "open", isWave: false
  },
  QUESTION_SPREAD: {
    name: "QUESTION_SPREAD",
    shoulderZ: 0.05, shoulderY: 0.04,
    upperArm: { down: 1.05, forward: 0.32, twist: 0.35 },
    elbowBend: 1.12, forearmTwist: 0.90,
    wrist: { twist: 0.50, flex: -0.18, tilt: 0.0 },
    fingers: "open", isWave: false
  },
  POINT_SIDE: {
    name: "POINT_SIDE",
    shoulderZ: 0.10, shoulderY: 0.05,
    upperArm: { down: 0.35, forward: 0.38, twist: 0.15 },
    elbowBend: 0.18, forearmTwist: 0.10,
    wrist: { twist: 0.0, flex: -0.10, tilt: 0.0 },
    fingers: "point", isWave: false
  }
};

// 1. 関節の解剖学的可動域（人間の生体力学限界: rad）
export const JOINT_LIMITS = {
  shoulderZ: { min: -0.08, max: 0.25 },     // 鎖骨の挙上・下制
  shoulderY: { min: -0.10, max: 0.28 },     // 鎖骨の前方牽引・後退
  upperDown: { min: -0.35, max: 1.48 },     // 上腕の挙上・下制 (-0.3=頭上万歳・ハイタッチ, 1.45=体側下垂)
  upperForward: { min: -0.30, max: 1.15 },  // 上腕の前後スイング (-0.3=後方伸展, 1.1=前方水平)
  upperTwist: { min: -0.75, max: 1.30 },    // 上腕の内旋・外旋
  elbowBend: { min: 0.16, max: 2.10 },      // 肘ヒンジ屈曲（絶対に逆折れしない: ~9°〜120°）
  forearmTwist: { min: -0.75, max: 0.95 },  // 前腕の回内・回外（手のひらの上・下・内・外）
  wristTwist: { min: -0.45, max: 0.65 },    // 手首の回旋
  wristFlex: { min: -0.65, max: 0.55 },     // 手首の掌屈・背屈
  wristTilt: { min: -0.35, max: 0.35 }      // 手首の橈屈・尺屈
};

// 2. 普遍的身体意図（17次元の連続的運動パラメータ）
export const INTENT_DIMENSIONS = [
  "reach_x",       // 手を横へ広げる (+1: 外側, -1: 正中線・胸元へ交差)
  "reach_y",       // 手の高さ (+1: 頭上・ハイタッチ, 0: 胸〜腰, -1: 体側)
  "reach_z",       // 手の前方突出 (+1: 相手へ差し出す・握手, -1: 体に引きつける)
  "palm_face",     // 手のひらの向き (+1: 上/相手向き, 0: 内側・太もも向き, -1: 下向き)
  "hand_shape",    // 手の形 (+1: 開く/パー, 0: リラックス, -1: 握る/指差し/ピンチ)
  "approach",      // 相手への前進衝動 (+1: 接近, -1: 後退)
  "lateral",       // 左右への関心・ステップ移動 (+1: 右, -1: 左)
  "torso_lean",    // 体幹の前傾・後傾 (+1: 前傾, -1: 後傾)
  "torso_yaw",     // 体幹の旋回
  "weight_shift",  // 重心・支持脚の移動
  "wave_motion",   // 手振り・バイバイ・拍子
  "high_five",     // ハイタッチ・前方タッチ打撃
  "beat_pulse",    // 強調ビート・アクセント
  "neck_nod",      // うなずき・首の傾き
  "asymmetry",     // 左右非対称性
  "intensity",     // 動作の力強さ・キレ
  "jump",          // ジャンプ・跳躍
  "fidget"         // 生体ゆらぎ
];

const INTENT_INDEX = new Map(INTENT_DIMENSIONS.map((n, i) => [n, i]));

// 3. 自然言語の意味素（セマンティック・パターン群）
// 単語一致だけでなく、助詞・動詞・感情・空間表現から連続運動ベクトルを合成
const SEMANTIC_MAPPINGS = [
  // 挨拶・手振り・ハイタッチ・歓迎
  { p: /頭のてっぺん|頭の上|頭触って|頭に手を|頭を触/u, v: { reach_y: 1.0, reach_z: -0.10, reach_x: -0.60, palm_face: -0.90, hand_shape: 0.95, approach: 0.15, touch_head: 1.0, intensity: 0.95 } },
  { p: /座って|すわって|座る|腰掛け|着席/u, v: { reach_y: -0.60, reach_z: 0.10, reach_x: -0.20, torso_lean: 0.20, sit: 1.0, intensity: 0.95 } },
  { p: /ハイタッチ|タッチ|ぱちん|パチン|いえーい|イエーイ/u, v: { reach_y: 0.98, reach_z: 0.95, reach_x: 0.10, palm_face: 0.98, hand_shape: 0.98, approach: 0.92, torso_lean: 0.45, high_five: 0.98, intensity: 0.95 } },
  { p: /バイバイ|ばいばい|またね|じゃあね|さようなら|さよなら|また明日|手を振|手振|大きく振/u, v: { reach_y: 0.72, reach_z: 0.35, reach_x: 0.35, palm_face: 0.85, hand_shape: 0.95, wave_motion: 0.98 } },
  { p: /右手を振/u, v: { reach_y: 0.72, reach_z: 0.35, reach_x: 0.35, palm_face: 0.85, hand_shape: 0.95, wave_motion: 0.98, lateral: 0.8 } },
  { p: /左手を振/u, v: { reach_y: 0.72, reach_z: 0.35, reach_x: -0.35, palm_face: 0.85, hand_shape: 0.95, wave_motion: 0.98, lateral: -0.8 } },
  { p: /バンザイ|万歳|ばんざい|やったー|ヤッター/u, v: { reach_y: 1.0, reach_z: 0.45, reach_x: 0.45, palm_face: 0.90, hand_shape: 0.95, approach: 0.40, intensity: 0.95, asymmetry: -0.9 } },
  { p: /お辞儀|おじぎ|ペコリ|ぺこり|よろしく/u, v: { reach_y: -0.60, reach_z: 0.15, reach_x: -0.20, torso_lean: 0.95, neck_nod: 0.85, approach: 0.25 } },
  { p: /首をかしげ|首傾げ|不思議|はてな/u, v: { reach_y: 0.35, reach_z: 0.10, reach_x: -0.45, palm_face: 0.50, hand_shape: -0.50, neck_nod: 0.35, lateral: 0.4 } },
  { p: /片足|片脚|けんけん|ケンケン/u, v: { reach_y: 0.70, reach_z: 0.30, reach_x: 0.35, palm_face: 0.70, hand_shape: 0.80, approach: 0.50, intensity: 0.95, jump: 0.95, asymmetry: 0.90 } },
  { p: /こんにちは|おはよう|こんばんは|はじめまして|やっほー/u, v: { reach_y: 0.68, reach_z: 0.40, reach_x: 0.30, palm_face: 0.85, hand_shape: 0.90, wave_motion: 0.85, approach: 0.50 } },
  { p: /ジャンプ|ぴょん|跳|飛び|跳ね|ピョン/u, v: { reach_y: 0.80, reach_z: 0.30, reach_x: 0.40, palm_face: 0.60, hand_shape: 0.90, approach: 0.60, intensity: 0.95, jump: 0.95 } },
  { p: /ぴょー/u, v: { reach_y: 0.80, reach_z: 0.30, reach_x: 0.40, palm_face: 0.60, hand_shape: 0.90, approach: 0.60, intensity: 0.95, jump: 0.95 } },
  { p: /うなず|うんうん|頷|なるほど|了解|わかりました/u, v: { reach_y: -0.15, reach_z: 0.20, reach_x: 0.05, palm_face: 0.40, neck_nod: 0.95, approach: 0.30 } },
  { p: /ありがとう|感謝|嬉しい|うれしい|助かり/u, v: { reach_y: 0.25, reach_z: 0.35, reach_x: 0.15, palm_face: 0.80, hand_shape: 0.60, approach: 0.40, neck_nod: 0.50 } },

  // 指差し・方向・空間
  { p: /左側|左に|左へ|向かって左|あっち|そっち/u, v: { reach_y: 0.30, reach_z: 0.40, reach_x: -0.80, lateral: 0.65, hand_shape: -0.80, torso_yaw: 0.50 } },
  { p: /右側|右に|右へ|向かって右/u, v: { reach_y: 0.30, reach_z: 0.40, reach_x: 0.80, lateral: -0.65, hand_shape: -0.80, torso_yaw: -0.50 } },
  { p: /上|空|見上げ|高く|上空/u, v: { reach_y: 0.95, reach_z: 0.45, reach_x: 0.20, palm_face: 0.60, neck_nod: -0.40 } },
  { p: /下|足元|ここ|手元|地面/u, v: { reach_y: -0.50, reach_z: 0.35, reach_x: 0.10, palm_face: -0.60, neck_nod: 0.40 } },

  // 思考・悩み・内省・秘密
  { p: /考える|考え|実は|思う|なぜ|理由|悩み|無意識|心|記憶|昔/u, v: { reach_y: 0.45, reach_z: -0.15, reach_x: -0.65, palm_face: -0.20, hand_shape: -0.60, torso_lean: 0.25, neck_nod: 0.35 } },
  { p: /どうしよう|困った|わからない|知らな/u, v: { reach_y: 0.10, reach_z: 0.25, reach_x: 0.60, palm_face: 0.85, hand_shape: 0.80, neck_nod: 0.45 } },

  // 強調・確信・気合い・力強さ
  { p: /大切|重要|ポイント|一番|絶対|必ず|最高|真実|結論|決意|頑張/u, v: { reach_y: 0.20, reach_z: 0.55, reach_x: -0.10, palm_face: 0.20, hand_shape: -0.75, approach: 0.65, torso_lean: 0.45, intensity: 0.90, beat_pulse: 0.70 } },
  { p: /だめ|禁止|ストップ|待って|やめて/u, v: { reach_y: 0.35, reach_z: 0.80, reach_x: 0.0, palm_face: 0.95, hand_shape: 0.95, torso_lean: -0.25, intensity: 0.95 } },

  // 比較・天秤・対比
  { p: /比べ|比較|違い|一方|他方|どちら|二つの|それぞれ/u, v: { reach_y: 0.15, reach_z: 0.35, reach_x: 0.55, palm_face: 0.85, lateral: 0.55, asymmetry: 0.95 } },

  // 提示・説明・広がり
  { p: /ご覧|示す|見て|例えば|たとえば|こちら|紹介|どうぞ/u, v: { reach_y: 0.10, reach_z: 0.75, reach_x: 0.30, palm_face: 0.85, hand_shape: 0.85, approach: 0.45 } },
  { p: /広がり|全体|世界|みなさん|全員|自由|可能性/u, v: { reach_y: 0.30, reach_z: 0.45, reach_x: 0.75, palm_face: 0.75, hand_shape: 0.90, approach: 0.40 } },

  // 問いかけ・首傾げ
  { p: /ですか|でしょうか|どう思|どうして|知って|？|\?/u, v: { reach_y: 0.15, reach_z: 0.30, reach_x: 0.45, palm_face: 0.80, hand_shape: 0.85, neck_nod: 0.50 } },

  // 肯定・うなずき
  { p: /そうですね|なるほど|たしかに|了解|わかりました|はい/u, v: { reach_y: -0.20, reach_z: 0.10, reach_x: 0.05, neck_nod: 0.65, approach: 0.20 } }
];

// 4. 2次臨界減衰バネ
export class SmoothSpring {
  constructor(initialValue = 0, omega = 14) {
    this.value = initialValue;
    this.velocity = 0;
    this.target = initialValue;
    this.omega = omega;
  }
  reset(val = 0) {
    this.value = val;
    this.target = val;
    this.velocity = 0;
  }
  update(target, dt, omega = this.omega) {
    this.target = target;
    const f = 1 + 2 * dt * omega;
    const oo = omega * omega;
    const hoo = dt * oo;
    const hhoo = dt * hoo;
    const detInv = 1 / (f + hhoo);
    const detX = f * this.value + dt * this.velocity + hhoo * target;
    const detV = this.velocity + hoo * (target - this.value);
    this.value = detX * detInv;
    this.velocity = detV * detInv;
    return this.value;
  }
}

// 5. 汎用モーター・ネットワーク（Continuous Motor Associative Network）
export class MotorAssociativeNetwork {
  constructor() {
    this.currentPlan = null;
    this.autonomousPosition = [0, 0, 0];
    this.stepStartPos = [0, 0, 0];
    this.stepTargetPos = [0, 0, 0];
    this.lastSide = Math.random() < 0.5 ? -1 : 1;

    this.springs = {
      rootX: new SmoothSpring(0, 9.0),
      rootZ: new SmoothSpring(0, 9.0),
      hipShift: new SmoothSpring(0, 11.0),
      torsoYaw: new SmoothSpring(0, 11.0),
      torsoLean: new SmoothSpring(0, 11.0),
      left: {
        shoulderZ: new SmoothSpring(-0.02, 14.0),
        shoulderY: new SmoothSpring(0.0, 14.0),
        upperDown: new SmoothSpring(1.38, 14.0),
        upperForward: new SmoothSpring(0.05, 14.0),
        upperTwist: new SmoothSpring(-0.08, 14.0),
        elbowBend: new SmoothSpring(0.22, 16.0),
        forearmTwist: new SmoothSpring(0.05, 16.0),
        wristTwist: new SmoothSpring(0.0, 16.0),
        wristFlex: new SmoothSpring(0.05, 16.0),
        wristTilt: new SmoothSpring(0.0, 16.0)
      },
      right: {
        shoulderZ: new SmoothSpring(-0.02, 14.0),
        shoulderY: new SmoothSpring(0.0, 14.0),
        upperDown: new SmoothSpring(1.38, 14.0),
        upperForward: new SmoothSpring(0.05, 14.0),
        upperTwist: new SmoothSpring(-0.08, 14.0),
        elbowBend: new SmoothSpring(0.22, 16.0),
        forearmTwist: new SmoothSpring(0.05, 16.0),
        wristTwist: new SmoothSpring(0.0, 16.0),
        wristFlex: new SmoothSpring(0.05, 16.0),
        wristTilt: new SmoothSpring(0.0, 16.0)
      }
    };
  }

  reset() {
    this.currentPlan = null;
    this.autonomousPosition = [0, 0, 0];
    this.stepStartPos = [0, 0, 0];
    this.stepTargetPos = [0, 0, 0];
    this.springs.rootX.reset(0);
    this.springs.rootZ.reset(0);
    this.springs.hipShift.reset(0);
    this.springs.torsoYaw.reset(0);
    this.springs.torsoLean.reset(0);
    for (const side of ["left", "right"]) {
      const s = this.springs[side];
      s.shoulderZ.reset(-0.02);
      s.shoulderY.reset(0.0);
      s.upperDown.reset(1.38);
      s.upperForward.reset(0.05);
      s.upperTwist.reset(-0.08);
      s.elbowBend.reset(0.22);
      s.forearmTwist.reset(0.05);
      s.wristTwist.reset(0.0);
      s.wristFlex.reset(0.05);
      s.wristTilt.reset(0.0);
    }
  }

  // どんな入力テキストからも、16次元の連続的運動ベクトルを合成
  synthesizeIntentVector(line, listenerDistance = 1.5) {
    const text = line?.text ?? "";
    const gesture = line?.gesture ?? "neutral";
    const explicitAct = line?.activations ?? {};
    const v = {};
    for (const dim of INTENT_DIMENSIONS) v[dim] = 0;

    // 1. セマンティック意味素マッチング（累積合成）
    let matchCount = 0;
    for (const entry of SEMANTIC_MAPPINGS) {
      if (entry.p.test(text)) {
        matchCount++;
        for (const [dim, weight] of Object.entries(entry.v)) {
          v[dim] = (v[dim] ?? 0) + weight;
        }
      }
    }
    // 複数ヒットした場合は自然に正規化
    if (matchCount > 1) {
      for (const dim of INTENT_DIMENSIONS) {
        v[dim] = Math.max(-1, Math.min(1, v[dim] / Math.sqrt(matchCount)));
      }
    } else if (matchCount === 0) {
      // マッチしない日常会話文でも、文字長や句読点、話しかけ調から穏やかな語りかけ姿勢を自動生成
      v.reach_z = 0.35 + (Math.random() - 0.5) * 0.15;
      v.reach_y = 0.10 + (Math.random() - 0.5) * 0.10;
      v.palm_face = 0.65;
      v.approach = 0.20;
    }

    // 2. ジェスチャー指定・activations・AI構造化アクション指定によるダイレクトオーバーライド
    if (gesture === "greet") v.wave_motion = Math.max(v.wave_motion, 0.92);
    if (gesture === "nod") v.neck_nod = Math.max(v.neck_nod, 0.95);
    if (gesture === "touch-head" || explicitAct.touch_head) {
      v.touch_head = 1.0;
      v.reach_y = 1.0;
      v.reach_z = -0.10;
      v.reach_x = -0.60;
      v.palm_face = -0.90;
      v.hand_shape = 0.95;
      v.wave_motion = 0;
    }
    if (gesture === "sit" || explicitAct.sit) {
      v.sit = 1.0;
      v.wave_motion = 0;
    }
    if (explicitAct.approach) v.approach = explicitAct.approach;
    if (explicitAct.warmth) v.warmth = explicitAct.warmth;
    if (explicitAct.high_five) {
      v.high_five = Math.max(v.high_five, explicitAct.high_five);
      v.reach_y = Math.max(v.reach_y, 0.98);
      v.reach_z = Math.max(v.reach_z, 0.95);
      v.palm_face = Math.max(v.palm_face, 0.98);
      v.hand_shape = Math.max(v.hand_shape, 0.98);
      v.approach = Math.max(v.approach, 0.90);
      v.torso_lean = Math.max(v.torso_lean, 0.45);
      v.wave_motion = 0; // ハイタッチ時は絶対に横振りしない
    }
    if (explicitAct.jump) {
      v.jump = Math.max(v.jump, explicitAct.jump);
      v.intensity = Math.max(v.intensity, 0.95);
      v.wave_motion = 0;
    }
    if (explicitAct.asymmetry !== undefined) {
      v.asymmetry = explicitAct.asymmetry;
    }
    if (explicitAct.wave_motion) {
      v.wave_motion = Math.max(v.wave_motion, explicitAct.wave_motion);
    }
    if (explicitAct.neck_nod) {
      v.neck_nod = Math.max(v.neck_nod, explicitAct.neck_nod);
    }
    if (explicitAct.torso_lean) {
      v.torso_lean = Math.max(v.torso_lean, explicitAct.torso_lean);
    }
    if (explicitAct.lateral !== undefined) {
      v.lateral = explicitAct.lateral;
    }
    if (explicitAct.internalize) { v.reach_x = -0.65; v.reach_y = 0.45; v.reach_z = -0.15; }
    if (explicitAct.weigh_balance) { v.reach_x = 0.55; v.palm_face = 0.85; v.lateral = 0.5; }
    if (explicitAct.assertion) { v.intensity = explicitAct.assertion; v.torso_lean = 0.4; }

    // 3. 自然な確率的微小ゆらぎ（毎回同じにならない生命感）
    v.fidget = (Math.random() - 0.5) * 0.08;
    v.reach_x += (Math.random() - 0.5) * 0.08;
    v.reach_y += (Math.random() - 0.5) * 0.06;
    v.reach_z += (Math.random() - 0.5) * 0.06;

    return v;
  }

  // 連続運動ベクトルから、解剖学的関節角（オイラー角）を解析的に連続計算（逆運動学FK写像）
  solveJointAnglesFromVector(v, isLead, side) {
    // 両手バンザイ（asymmetry < -0.5 かつ reach_y > 0.8）のときはサポート手も一緒に高く挙げる！
    const isBothHandsCheer = v.asymmetry < -0.5 && v.reach_y > 0.75;
    if (!isLead && !isBothHandsCheer) {
      // サポート側の腕（リラックスまたはポケットに添える）
      const restPocket = Math.random() < 0.4;
      return {
        shoulderZ: restPocket ? -0.01 : 0.0,
        shoulderY: restPocket ? -0.02 : 0.02,
        upperArm: {
          down: restPocket ? 1.34 : 1.32,
          forward: restPocket ? 0.10 : 0.18,
          twist: restPocket ? -0.15 : -0.35
        },
        elbowBend: restPocket ? 0.45 : 0.65,
        forearmTwist: restPocket ? 0.15 : 0.25,
        wrist: { twist: 0.10, flex: 0.05, tilt: 0.0 },
        fingers: "relaxed",
        isWave: false,
        isHighFive: false
      };
    }

    // 【頭のてっぺんを触る専用キネマティクス】（touch_head > 0.5）
    // 腕を頭上へ高く挙上し、肘を曲げて手のひらを頭頂部へ自然に添える
    if (v.touch_head > 0.5) {
      return {
        name: "TOUCH_HEAD",
        shoulderZ: 0.22,
        shoulderY: 0.10,
        upperArm: {
          down: -0.65,   // 頭頂へ向けて上方に高く挙上
          forward: 0.28,  // やや前方から頭上へ
          twist: 0.85    // 肘が外〜前を向くよう外旋
        },
        elbowBend: 1.85, // 肘を深く曲げて手のひらを頭頂へ
        forearmTwist: -0.35,
        wrist: {
          twist: -0.20,
          flex: -0.45,   // 手首を曲げて手のひらを頭頂部に向ける
          tilt: 0.15
        },
        fingers: "open",
        isWave: false,
        isHighFive: false
      };
    }

    // 【ハイタッチ専用キネマティクス】（high_five > 0.5）
    // 手を振るのではなく、カメラ正面（聞き手）に向かって顔〜頭上の高さで手のひらを真っ直ぐ垂直に立て、前方に力強く押し出す！
    if (v.high_five > 0.5) {
      return {
        name: "HIGH_FIVE",
        shoulderZ: 0.20,
        shoulderY: 0.16,
        upperArm: {
          down: -0.22,   // 顔〜頭上の高さまでしっかり高く挙上（手振り0.85とは明確に別次元）
          forward: 0.72, // カメラ正面へ大きく前に突き出す
          twist: 1.05    // 肘の向きを整え、手のひらが真正面を向くよう外旋
        },
        elbowBend: 0.52, // 腕を前方へスッと伸ばす（手振りの1.45のように深く折り畳まない）
        forearmTwist: -0.45,
        wrist: {
          twist: -0.15,
          flex: -0.52,   // 手首をグッと背屈させ、手のひら（パー）を画面のユーザーに垂直に対面させる！
          tilt: 0.0
        },
        fingers: "open",
        isWave: false,   // 横ワイパー振りは絶対にしない
        isHighFive: true // 前方へのタッチ・プッシュ衝撃波を有効化
      };
    }

    // 挨拶・手振り（wave_motion > 0.5）の場合は、カメラ正面のX-Y平面で前腕が左右に大きくワイパーのように振れる専用解剖学アライメントを適用
    if (v.wave_motion > 0.5) {
      return {
        name: "WAVE",
        shoulderZ: 0.14,
        shoulderY: 0.08,
        upperArm: {
          down: clamp(0.85 - (v.reach_y - 0.65) * 0.25, 0.65, 0.98),
          forward: 0.35,
          twist: 1.25 // 上腕を約70度外旋させることで、肘のヒンジ軸が正面(+Z)を向き、肘の曲げ伸ばしが画面左右(X軸)の大きな手振りスイングになる！
        },
        elbowBend: 1.45,
        forearmTwist: -0.55, // 手のひらを正面の聞き手に向ける
        wrist: { twist: 0.0, flex: -0.10, tilt: 0.0 },
        fingers: "open",
        isWave: true,
        isHighFive: false
      };
    }

    // 1. 上腕下制角 upperDown:
    // reach_y = +1.0 (頭上・万歳) -> 0.25 rad
    // reach_y = 0.0 (水平〜胸) -> 0.95 rad
    // reach_y = -1.0 (体側) -> 1.40 rad
    const rawDown = 0.95 - v.reach_y * 0.70;
    const upperDown = clamp(rawDown, JOINT_LIMITS.upperDown.min, JOINT_LIMITS.upperDown.max);

    // 2. 上腕前方スイング upperForward:
    // reach_z = +1.0 (前へ突き出す・ハイタッチ) -> 0.75 rad
    // reach_z = 0.0 (通常) -> 0.35 rad
    // reach_z = -1.0 (胸・顎元に引き込む) -> 0.55 rad（肘を曲げて引き込む）
    const rawForward = 0.35 + Math.max(0, v.reach_z) * 0.40 + (v.reach_x < -0.2 ? 0.20 : 0);
    const upperForward = clamp(rawForward, JOINT_LIMITS.upperForward.min, JOINT_LIMITS.upperForward.max);

    // 3. 上腕回旋 upperTwist:
    // reach_x < 0 (身体の内側・顎へ手を寄せる) -> 負のtwist（上腕内旋）
    // reach_y > 0.4 (高く手を挙げる・手振り・ハイタッチ) -> 正のtwist（上腕外旋）
    let rawTwist = (v.reach_y > 0.3 ? 0.75 * v.reach_y : 0.10) + (v.reach_x < 0 ? v.reach_x * 0.65 : v.reach_x * 0.20);
    const upperTwist = clamp(rawTwist, JOINT_LIMITS.upperTwist.min, JOINT_LIMITS.upperTwist.max);

    // 4. 肘ヒンジ屈曲 elbowBend:
    // reach_z < 0 または reach_x < -0.3 (顎や胸に手を当てる) -> 深く曲げる (~1.85 rad)
    // reach_z > 0.4 (相手へ伸ばす)
    let rawElbow = 1.15;
    if (v.reach_z < 0 || v.reach_x < -0.3) {
      rawElbow = 1.65 - v.reach_z * 0.45;
    } else if (v.reach_z > 0.4) {
      rawElbow = 0.85 - (v.reach_z - 0.4) * 0.60;
    }
    const elbowBend = clamp(rawElbow, JOINT_LIMITS.elbowBend.min, JOINT_LIMITS.elbowBend.max);

    // 5. 前腕回外・回内 forearmTwist:
    let rawForearm = (v.reach_y > 0.5 ? -0.30 : v.palm_face * 0.80);
    const forearmTwist = clamp(rawForearm, JOINT_LIMITS.forearmTwist.min, JOINT_LIMITS.forearmTwist.max);

    // 6. 手首角度
    const wristTwist = clamp(v.palm_face * 0.35, JOINT_LIMITS.wristTwist.min, JOINT_LIMITS.wristTwist.max);
    const wristFlex = clamp(v.reach_y > 0.5 ? -0.30 : -v.palm_face * 0.15, JOINT_LIMITS.wristFlex.min, JOINT_LIMITS.wristFlex.max);
    const wristTilt = clamp(v.fidget * 0.5, JOINT_LIMITS.wristTilt.min, JOINT_LIMITS.wristTilt.max);

    // 7. 鎖骨挙上
    const shoulderZ = clamp(v.reach_y > 0.3 ? 0.14 * v.reach_y : 0.02, JOINT_LIMITS.shoulderZ.min, JOINT_LIMITS.shoulderZ.max);
    const shoulderY = clamp(0.04 + v.reach_z * 0.08, JOINT_LIMITS.shoulderY.min, JOINT_LIMITS.shoulderY.max);

    // 指の形状
    const fingers = v.hand_shape > 0.4 ? "open" : v.hand_shape < -0.4 ? "point" : "relaxed";

    return {
      name: "SOLVED",
      shoulderZ,
      shoulderY,
      upperArm: { down: upperDown, forward: upperForward, twist: upperTwist },
      elbowBend,
      forearmTwist,
      wrist: { twist: wristTwist, flex: wristFlex, tilt: wristTilt },
      fingers,
      isWave: v.wave_motion > 0.5
    };
  }

  // 汎用計画：どんなセリフでも自然な連続運動へと展開
  planForUtterance(line, listenerDistance = 1.5) {
    const v = this.synthesizeIntentVector(line, listenerDistance);

    // 主導手決定：左右交互ではなく、意図のlateralや左右のゆらぎで自律決定
    if (line?.lead === -1 || line?.lead === 1 || line?.lead === "left" || line?.lead === "right") {
      this.lastSide = (line.lead === 1 || line.lead === "right") ? 1 : -1;
    } else if (v.lateral > 0.4) {
      this.lastSide = 1; // 画面左＝キャラの右手
    } else if (v.lateral < -0.4) {
      this.lastSide = -1; // 画面右＝キャラの左手
    } else {
      this.lastSide = Math.random() < 0.7 ? -this.lastSide : this.lastSide;
    }
    const leadSide = this.lastSide; // 1: right, -1: left

    const leadPose = this.solveJointAnglesFromVector(v, true, leadSide);
    const supportPose = this.solveJointAnglesFromVector(v, false, -leadSide);

    const leftPose = leadSide === -1 ? leadPose : supportPose;
    const rightPose = leadSide === 1 ? leadPose : supportPose;

    // 体幹・頭部・腰の連動
    const torsoLean = clamp(v.torso_lean * 0.16 + (v.approach * 0.12), -0.15, 0.25);
    const torsoYaw = clamp((v.torso_yaw * 0.28) + (v.lateral * 0.18), -0.35, 0.35);
    const hipShift = clamp(-leadSide * (0.03 + Math.abs(v.lateral) * 0.02), -0.06, 0.06);

    // XZステップ移動量
    const stepFwd = clamp(v.approach * 0.32, -0.20, 0.38);
    const stepLat = clamp(v.lateral * 0.24 + ((Math.random() - 0.5) * 0.06), -0.30, 0.30);

    this.stepStartPos = [...this.autonomousPosition];
    if (Array.isArray(line?.positionDelta)) {
      const dx = line.positionDelta[0] || 0;
      const dz = line.positionDelta[2] ?? line.positionDelta[1] ?? 0;
      this.stepTargetPos = [
        this.autonomousPosition[0] + dx,
        0,
        this.autonomousPosition[2] + dz
      ];
    } else if (Array.isArray(line?.position)) {
      this.stepTargetPos = [
        line.position[0] + (Math.random() - 0.5) * 0.03,
        0,
        line.position[2] + (Math.random() - 0.5) * 0.03
      ];
    } else {
      let nextX = this.autonomousPosition[0] + stepLat;
      let nextZ = this.autonomousPosition[2] - stepFwd;
      if (Math.abs(nextX) > 0.45) nextX = this.autonomousPosition[0] - stepLat * 0.8;
      if (nextZ > 0.48 || nextZ < -0.25) nextZ = Math.max(-0.20, Math.min(0.42, nextZ));
      this.stepTargetPos = [nextX, 0, nextZ];
    }

    this.currentPlan = {
      leftPose,
      rightPose,
      torsoYaw,
      torsoLean,
      hipShift,
      leadSide,
      strength: line?.strength ?? (0.65 + Math.abs(v.intensity) * 0.25),
      intentVector: v
    };
  }

  stimulate(text, explicitActivations, listenerDistance, strength = 0.75) {
    this.planForUtterance({ text, activations: explicitActivations, strength }, listenerDistance);
  }

  update(dt) {}
}
