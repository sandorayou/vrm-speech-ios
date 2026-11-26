// Shared dance vocabulary (no three.js dependency): used by the browser
// DanceEngine to build poses and by the dev server to prompt/validate the AI
// choreographer. Directions are character-relative:
//   arm vectors  [out, up, forward] in the upper-chest frame (out = away from body side)
//   leg offsets  [out, up, forward] metres for a 1.6 m tall character
// Every move is a list of compact keys; the AI can author new moves in the
// exact same format, so library moves and improvised moves share one path.

export const ARM_PRESETS = {
  down:        { u: [0.18, -1, 0.02], l: [0.12, -1, 0.16], f: "relaxed", d: "腕を下ろす" },
  hip:         { u: [0.72, -0.68, -0.12], l: [-0.5, -0.8, 0.28], f: "fist", h: [0.2, 0], d: "腰に手" },
  front:       { u: [0.25, -0.1, 1], l: [0.05, 0.02, 1], f: "open", d: "前に伸ばす" },
  up:          { u: [0.2, 1, 0.05], l: [0.1, 1, 0.08], f: "open", d: "真上" },
  v_up:        { u: [0.75, 0.85, 0.15], l: [0.7, 0.92, 0.15], f: "open", d: "斜め上V字" },
  side:        { u: [1, 0.05, 0.05], l: [1, 0.08, 0.12], f: "open", d: "真横" },
  side_low:    { u: [0.8, -0.55, 0.1], l: [0.8, -0.45, 0.22], f: "open", d: "斜め下に開く" },
  chest:       { u: [0.35, -0.75, 0.35], l: [-0.7, 0.3, 0.6], f: "open", d: "胸の前" },
  heart:       { u: [0.5, -0.45, 0.55], l: [-0.85, 0.3, 0.42], f: "heart", h: [0.45, 0], d: "胸の前でハート" },
  heart_up:    { u: [0.45, 0.88, 0.18], l: [-0.8, 0.55, 0.18], f: "heart", h: [0.3, 0], d: "頭上でハート" },
  cheek:       { u: [0.3, -0.8, 0.45], l: [-0.38, 0.85, 0.32], f: "open", h: [-0.3, 0], d: "頬に手(かわいい)" },
  paw:         { u: [0.32, -0.72, 0.5], l: [-0.1, 0.92, 0.38], f: "paw", h: [0.95, 0], d: "猫の手" },
  point_up:    { u: [0.45, 0.8, 0.42], l: [0.38, 0.86, 0.45], f: "point", d: "斜め上を指差し" },
  point_front: { u: [0.22, 0.15, 1], l: [0.1, 0.2, 1], f: "point", d: "前を指差し" },
  punch_up:    { u: [0.2, 0.95, 0.2], l: [0.1, 1, 0.15], f: "fist", d: "拳を突き上げ" },
  punch_front: { u: [0.15, 0.12, 1], l: [0.05, 0.18, 1], f: "fist", d: "前にパンチ" },
  salute:      { u: [0.78, 0.08, 0.35], l: [-0.55, 0.8, 0.18], f: "open", d: "敬礼" },
  wave:        { u: [0.85, 0.25, 0.15], l: [0.4, 0.92, 0.05], f: "open", d: "手を振る(外)" },
  wave_in:     { u: [0.85, 0.25, 0.15], l: [0.02, 0.98, 0.12], f: "open", d: "手を振る(内)" },
  clap:        { u: [0.3, -0.3, 0.8], l: [-0.6, 0.48, 0.62], f: "open", tw: 0.9, d: "顔の前で拍手" },
  cross:       { u: [0.15, -0.4, 0.85], l: [-0.9, 0.35, 0.25], f: "fist", d: "胸の前でクロス" },
  gun:         { u: [0.15, 0.02, 1], l: [0, 0.12, 1], f: "gun", d: "指鉄砲" },
  peace_eye:   { u: [0.42, -0.6, 0.5], l: [-0.42, 0.9, 0.18], f: "peace", d: "目元でピース" },
  back:        { u: [0.15, -0.9, -0.45], l: [0.1, -0.85, -0.3], f: "relaxed", d: "後ろに振る" },
  swing_front: { u: [0.1, -0.8, 0.6], l: [0.02, -0.15, 1], f: "relaxed", d: "前に振る" },
  overhead:    { u: [0.6, 0.86, 0.08], l: [-0.78, 0.6, 0.12], f: "open", d: "頭の上で手を合わせる" },
  mic:         { u: [0.25, -0.8, 0.45], l: [-0.48, 0.78, 0.5], f: "fist", d: "マイクを口元に" },
  elbow_up:    { u: [1, 0.12, 0.02], l: [0.08, 1, 0.12], f: "fist", d: "力こぶ/ガッツ" },
  open_low:    { u: [0.65, -0.75, 0.25], l: [0.75, -0.35, 0.55], f: "open", tw: -0.6, d: "手のひらを見せる" },
  roll_hi:     { u: [0.3, -0.5, 0.6], l: [-0.6, 0.45, 0.6], f: "relaxed", d: "腕回し上" },
  roll_lo:     { u: [0.3, -0.72, 0.5], l: [-0.6, -0.15, 0.75], f: "relaxed", d: "腕回し下" },
  wiper_in:    { u: [0.2, 0.15, 0.95], l: [-0.4, 0.88, 0.3], f: "open", d: "ワイパー内" },
  wiper_out:   { u: [0.62, 0.18, 0.75], l: [0.48, 0.88, 0.22], f: "open", d: "ワイパー外" },
  frame:       { u: [0.55, -0.15, 0.7], l: [-0.55, 0.75, 0.3], f: "gun", d: "指で顔を囲む" },
  pray:        { u: [0.25, -0.75, 0.55], l: [-0.75, 0.35, 0.55], f: "open", tw: 1.1, d: "胸の前で手を合わせる" }
};

export const LEG_PRESETS = {
  stand:     { p: [0, 0, 0], d: "そろえて立つ" },
  wide:      { p: [0.1, 0, 0], d: "肩幅" },
  step_out:  { p: [0.2, 0, 0.02], d: "横に踏み出す" },
  step_fwd:  { p: [0.03, 0, 0.26], d: "前に踏み出す" },
  step_back: { p: [0.02, 0.02, -0.24], pitch: 0.35, d: "後ろに引く" },
  kick:      { p: [0.04, 0.3, 0.42], pitch: -0.25, d: "前に蹴り上げ" },
  knee_up:   { p: [0.03, 0.3, 0.16], pitch: 0.45, d: "膝を上げる" },
  tiptoe:    { p: [0, 0.07, 0.01], pitch: 0.65, d: "つま先立ち" },
  cross:     { p: [-0.15, 0, 0.1], yaw: -0.2, d: "前で足を交差" },
  tap_side:  { p: [0.24, 0.02, 0.04], pitch: 0.55, d: "横につま先タップ" },
  tap_front: { p: [0.04, 0.02, 0.22], pitch: 0.55, d: "前につま先タップ" },
  heel:      { p: [0.05, 0.03, 0.24], pitch: -0.6, d: "前にかかとタッチ" },
  lift:      { p: [0.02, 0.12, -0.05], pitch: 0.25, d: "軽く足を浮かす" },
  back_flick:{ p: [0.03, 0.22, -0.2], pitch: 0.6, d: "後ろに足を跳ね上げる" }
};

// Finger curls [thumb, index, middle, ring, little] 0=straight 1=closed.
export const FINGER_SHAPES = {
  relaxed: [0.25, 0.22, 0.28, 0.32, 0.36],
  open:    [0.05, 0.02, 0.02, 0.04, 0.06],
  fist:    [0.65, 1, 1, 1, 1],
  point:   [0.6, 0, 1, 1, 1],
  peace:   [0.7, 0, 0, 1, 1],
  gun:     [0, 0, 1, 1, 1],
  heart:   [0.3, 0.55, 0.55, 0.55, 0.55],
  paw:     [0.45, 0.8, 0.8, 0.8, 0.8]
};

export const FACES = ["neutral", "cool", "calm", "smile", "happy", "wink", "surprised"];
export const GROOVES = ["bounce", "up", "sway", "none"];
export const EASES = ["hit", "flow", "smooth", "linear", "in", "out", "hold"];

// Numeric key fields: [min, max]
export const KEY_NUMBERS = {
  lean: [-0.85, 0.85],   // 上体の左右傾き (+ = 本人の左)
  twist: [-0.9, 0.9],    // 上体のひねり (+ = 本人の左を向く)
  bow: [-0.65, 0.8],     // 前屈(+)・胸を反らす(-)
  shift: [-0.85, 0.85],  // 腰の左右移動 (+ = 本人の左)
  drop: [0, 0.9],        // 膝を曲げて沈む
  jump: [0, 0.85],       // ジャンプの高さ (重力・着地吸収あり)
  spin: [-1, 1],         // この振りの開始からの回転数 (+ = 左回り, 人間的な最大1回転)
  nod: [-0.8, 0.8],      // うなずき(+)・見上げ(-)
  tilt: [-0.75, 0.75],   // 首かしげ (+ = 本人の左)
  turn: [-0.85, 0.85],   // 顔の向き (+ = 本人の左)
  lsh: [-0.45, 0.45],    // 左肩をすくめる
  rsh: [-0.45, 0.45],
  mx: [-0.55, 0.55],     // 横移動m (+ = 本人の左)
  mz: [-0.55, 0.55]      // 前後移動m (+ = 前)
};

const NEUTRAL = { la: "down", ra: "down", ll: "stand", rl: "stand", drop: 0.12, face: "neutral" };

export const MOVES = {
  ready: { beats: 4, groove: "bounce", desc: "リズムに乗って準備(イントロ用)", keys: [
    { b: 0, la: "down", ra: "down", ll: "wide", rl: "wide", drop: 0.2, ease: "smooth" },
    { b: 1, la: "swing_front", ra: "back", shift: 0.3, tilt: 0.15 },
    { b: 2, la: "back", ra: "swing_front", shift: -0.3, tilt: -0.15 },
    { b: 3, la: "swing_front", ra: "back", shift: 0.2, tilt: 0.1 }
  ] },
  step_touch: { beats: 2, groove: "bounce", desc: "左右ステップタッチ+手拍子", keys: [
    { b: 0, ll: "step_out", rl: "stand", shift: 0.7, la: "side_low", ra: "side_low", lean: -0.15, ease: "hit" },
    { b: 1, ll: "stand", rl: "tap_side", shift: 0.35, la: "clap", ra: "clap", tilt: 0.25 }
  ] },
  clap_bounce: { beats: 2, groove: "bounce", desc: "顔の前で手拍子", keys: [
    { b: 0, la: "clap", ra: "clap", ll: "wide", rl: "wide", drop: 0.3, nod: 0.2, ease: "hit" },
    { b: 0.5, la: "chest", ra: "chest", drop: 0.15, nod: 0 },
    { b: 1, la: "clap", ra: "clap", drop: 0.3, nod: 0.2, tilt: 0.2 },
    { b: 1.5, la: "chest", ra: "chest", drop: 0.15, nod: 0, tilt: 0 }
  ] },
  heart: { beats: 4, groove: "sway", desc: "胸の前でハートを作って揺れる", keys: [
    { b: 0, la: "heart", ra: "heart", lean: 0.45, tilt: 0.5, shift: 0.4, rl: "tap_side", ll: "stand", face: "happy", ease: "hit" },
    { b: 1, lean: 0.25, tilt: 0.3, ease: "flow" },
    { b: 2, lean: -0.45, tilt: -0.5, shift: -0.4, ll: "tap_side", rl: "stand", ease: "flow" },
    { b: 3, lean: -0.25, tilt: -0.3 }
  ] },
  heart_up: { beats: 4, groove: "sway", desc: "頭上の大きなハート", keys: [
    { b: 0, la: "heart_up", ra: "heart_up", lean: 0.35, shift: 0.4, ll: "stand", rl: "tap_side", nod: -0.15, face: "happy", ease: "hit" },
    { b: 2, lean: -0.35, shift: -0.4, rl: "stand", ll: "tap_side", ease: "flow" },
    { b: 3.5, lean: 0, shift: 0, ll: "stand" }
  ] },
  kira_point: { beats: 2, groove: "bounce", desc: "キラッと斜め上を指差して決め", keys: [
    { b: 0, ra: "point_up", la: "hip", lean: -0.4, twist: -0.3, tilt: -0.35, shift: 0.3, rl: "tap_side", ll: "stand", face: "wink", ease: "hit" },
    { b: 1.5, lean: -0.3, tilt: -0.25 }
  ] },
  wave_overhead: { beats: 4, groove: "sway", desc: "両手を上げて大きく左右に振る", keys: [
    { b: 0, la: "v_up", ra: "v_up", lean: 0.55, shift: 0.5, ll: "wide", rl: "wide", nod: -0.2, face: "happy", ease: "flow" },
    { b: 1, lean: 0.1, shift: 0.1 },
    { b: 2, lean: -0.55, shift: -0.5 },
    { b: 3, lean: -0.1, shift: -0.1 }
  ] },
  arm_roll: { beats: 4, groove: "bounce", desc: "胸の前で腕をぐるぐる回す", keys: [
    { b: 0, la: "roll_hi", ra: "roll_lo", drop: 0.35, twist: 0.2, ll: "wide", rl: "wide", ease: "flow" },
    { b: 0.5, la: "roll_lo", ra: "roll_hi", twist: -0.2 },
    { b: 1, la: "roll_hi", ra: "roll_lo", twist: 0.2 },
    { b: 1.5, la: "roll_lo", ra: "roll_hi", twist: -0.2 },
    { b: 2, la: "roll_hi", ra: "roll_lo", twist: 0.2, drop: 0.5, bow: 0.15 },
    { b: 2.5, la: "roll_lo", ra: "roll_hi", twist: -0.2 },
    { b: 3, la: "punch_up", ra: "hip", drop: 0.1, bow: -0.15, twist: 0, face: "happy", ease: "hit" }
  ] },
  kick_step: { beats: 2, groove: "bounce", desc: "前キック+パンチ", keys: [
    { b: 0, rl: "kick", ll: "stand", la: "punch_front", ra: "back", bow: -0.1, shift: 0.4, twist: -0.25, ease: "hit" },
    { b: 1, rl: "stand", la: "down", ra: "down", shift: 0, twist: 0, bow: 0, drop: 0.3 }
  ] },
  spin: { beats: 4, groove: "none", desc: "その場でくるっと一回転", keys: [
    { b: 0, la: "chest", ra: "chest", drop: 0.4, twist: -0.4, ll: "stand", rl: "stand", ease: "smooth" },
    { b: 1, spin: 0.45, la: "side", ra: "side", drop: 0.05, twist: 0, ll: "tiptoe", rl: "tiptoe", ease: "in" },
    { b: 2, spin: 1, ease: "out" },
    { b: 3, la: "v_up", ra: "v_up", ll: "stand", rl: "tap_side", drop: 0.2, face: "happy", ease: "hit" }
  ] },
  jump_pose: { beats: 2, groove: "none", desc: "しゃがんでジャンプ、両手V", keys: [
    { b: 0, la: "down", ra: "back", drop: 0.55, bow: 0.25, ll: "stand", rl: "stand", ease: "smooth" },
    { b: 0.6, jump: 1, la: "v_up", ra: "v_up", drop: 0, bow: -0.15, ll: "lift", rl: "lift", face: "happy", ease: "out" },
    { b: 1.15, jump: 0, ll: "stand", rl: "stand", drop: 0.5, bow: 0.1, ease: "in" },
    { b: 1.6, drop: 0.2, bow: 0, ease: "smooth" }
  ] },
  body_wave: { beats: 4, groove: "none", desc: "胸から腰へのボディウェーブ", keys: [
    { b: 0, la: "open_low", ra: "open_low", bow: -0.35, drop: 0.1, nod: -0.2, ll: "wide", rl: "wide", face: "cool", ease: "flow" },
    { b: 1, bow: 0.35, drop: 0.45, nod: 0.25 },
    { b: 2, bow: -0.35, drop: 0.1, nod: -0.2, la: "side_low", ra: "side_low" },
    { b: 3, bow: 0.3, drop: 0.4, nod: 0.2 }
  ] },
  neko: { beats: 4, groove: "bounce", desc: "猫の手で左右にかわいく揺れる", keys: [
    { b: 0, la: "paw", ra: "paw", lean: 0.4, tilt: 0.5, shift: 0.4, ll: "stand", rl: "tap_side", face: "happy", ease: "hit" },
    { b: 1, lean: -0.4, tilt: -0.5, shift: -0.4, rl: "stand", ll: "tap_side" },
    { b: 2, lean: 0.4, tilt: 0.5, shift: 0.4, ll: "stand", rl: "tap_side" },
    { b: 3, la: "paw", ra: "down", lean: 0, tilt: 0.3, shift: 0, drop: 0.35, rl: "stand", face: "wink" }
  ] },
  finger_gun: { beats: 2, groove: "bounce", desc: "指鉄砲でバーン", keys: [
    { b: 0, ra: "gun", la: "hip", twist: -0.4, lean: -0.15, rl: "step_fwd", ll: "stand", face: "wink", ease: "hit" },
    { b: 0.5, nod: -0.1, bow: -0.1 },
    { b: 1, nod: 0, bow: 0, drop: 0.3 }
  ] },
  shimmy: { beats: 2, groove: "none", desc: "肩を交互に揺らすシミー", keys: [
    { b: 0, la: "open_low", ra: "open_low", lsh: 0.25, rsh: -0.1, twist: 0.15, drop: 0.3, ll: "wide", rl: "wide", face: "cool", ease: "flow" },
    { b: 0.5, lsh: -0.1, rsh: 0.25, twist: -0.15 },
    { b: 1, lsh: 0.25, rsh: -0.1, twist: 0.15 },
    { b: 1.5, lsh: -0.1, rsh: 0.25, twist: -0.15 }
  ] },
  cross_open: { beats: 4, groove: "bounce", desc: "腕をクロスして溜め→大きく開く", keys: [
    { b: 0, la: "cross", ra: "cross", drop: 0.45, bow: 0.2, nod: 0.2, ll: "stand", rl: "stand", face: "cool", ease: "hit" },
    { b: 2, la: "side", ra: "side", drop: 0.05, bow: -0.2, nod: -0.15, ll: "wide", rl: "wide", face: "happy", ease: "hit" },
    { b: 3.5, drop: 0.15, bow: 0, nod: 0 }
  ] },
  wiper: { beats: 4, groove: "sway", desc: "両手のワイパー振り", keys: [
    { b: 0, la: "wiper_out", ra: "wiper_in", shift: 0.4, lean: 0.2, ll: "wide", rl: "wide", ease: "flow" },
    { b: 1, la: "wiper_in", ra: "wiper_out", shift: -0.4, lean: -0.2 },
    { b: 2, la: "wiper_out", ra: "wiper_in", shift: 0.4, lean: 0.2 },
    { b: 3, la: "wiper_in", ra: "wiper_out", shift: -0.4, lean: -0.2 }
  ] },
  march: { beats: 2, groove: "none", desc: "膝を上げて元気に行進", keys: [
    { b: 0, ll: "knee_up", rl: "stand", la: "back", ra: "swing_front", shift: -0.3, ease: "hit" },
    { b: 0.5, ll: "stand", la: "down", ra: "down", shift: 0, drop: 0.25 },
    { b: 1, rl: "knee_up", la: "swing_front", ra: "back", shift: 0.3, drop: 0.1 },
    { b: 1.5, rl: "stand", la: "down", ra: "down", shift: 0, drop: 0.25 }
  ] },
  side_hop: { beats: 2, groove: "none", desc: "横に跳んで戻る", keys: [
    { b: 0, drop: 0.45, la: "chest", ra: "chest", ease: "smooth" },
    { b: 0.4, jump: 0.35, mx: 0.22, la: "side", ra: "side", ll: "lift", rl: "lift", drop: 0.05, ease: "out" },
    { b: 0.8, jump: 0, ll: "stand", rl: "stand", drop: 0.4, ease: "in" },
    { b: 1.2, jump: 0.3, mx: 0, la: "v_up", ra: "chest", ll: "lift", rl: "lift", drop: 0.05, ease: "out" },
    { b: 1.6, jump: 0, ll: "stand", rl: "stand", drop: 0.35, ease: "in" }
  ] },
  peace: { beats: 2, groove: "bounce", desc: "目元でピース", keys: [
    { b: 0, ra: "peace_eye", la: "hip", tilt: -0.4, lean: -0.3, shift: 0.3, rl: "tap_side", face: "wink", ease: "hit" },
    { b: 1.5, tilt: -0.25 }
  ] },
  hand_wave: { beats: 2, groove: "bounce", desc: "片手でバイバイ", keys: [
    { b: 0, ra: "wave", la: "hip", tilt: -0.2, ease: "flow" },
    { b: 0.5, ra: "wave_in", tilt: -0.1 },
    { b: 1, ra: "wave", tilt: -0.2 },
    { b: 1.5, ra: "wave_in", tilt: -0.1 }
  ] },
  groove: { beats: 2, groove: "bounce", desc: "腕を振って軽くノる", keys: [
    { b: 0, la: "swing_front", ra: "back", shift: 0.3, twist: 0.15, ll: "wide", rl: "wide", ease: "flow" },
    { b: 1, la: "back", ra: "swing_front", shift: -0.3, twist: -0.15 }
  ] },
  pull_down: { beats: 2, groove: "none", desc: "拳を上から力強く引き下ろす", keys: [
    { b: 0, la: "punch_up", ra: "punch_up", drop: 0.05, bow: -0.2, nod: -0.25, ll: "wide", rl: "wide", face: "cool", ease: "hit" },
    { b: 1, la: "elbow_up", ra: "elbow_up", drop: 0.55, bow: 0.2, nod: 0.15, ease: "hit" }
  ] },
  salute: { beats: 2, groove: "bounce", desc: "ウインク敬礼", keys: [
    { b: 0, ra: "salute", la: "hip", twist: -0.2, tilt: -0.2, rl: "tap_side", face: "wink", ease: "hit" },
    { b: 1.5, tilt: -0.1 }
  ] },
  mic_sing: { beats: 4, groove: "sway", desc: "マイクを持って歌う", keys: [
    { b: 0, ra: "mic", la: "open_low", lean: 0.25, tilt: 0.2, shift: 0.3, face: "happy", ease: "flow" },
    { b: 2, la: "side_low", lean: -0.25, tilt: -0.2, shift: -0.3, nod: -0.15 }
  ] },
  cheek_sway: { beats: 4, groove: "sway", desc: "両手を頬に当てて揺れる", keys: [
    { b: 0, la: "cheek", ra: "cheek", lean: 0.4, tilt: 0.45, shift: 0.35, rl: "tap_front", ll: "stand", face: "happy", ease: "flow" },
    { b: 2, lean: -0.4, tilt: -0.45, shift: -0.35, ll: "tap_front", rl: "stand" }
  ] },
  pose_finish: { beats: 4, groove: "none", desc: "決めポーズでフィニッシュ", keys: [
    { b: 0, ra: "point_up", la: "hip", lean: -0.4, tilt: -0.4, twist: -0.2, shift: 0.3, rl: "tap_side", ll: "stand", drop: 0.1, face: "wink", ease: "hit" },
    { b: 3.5, lean: -0.35 }
  ] }
};

export function expandMoveKeys(move, mirror = false) {
  const out = [];
  let prev = { ...NEUTRAL };
  for (const raw of move.keys) {
    const key = { ...prev, ...raw };
    // Arms/legs/face carry over. Torso/head/translation channels carry too, so
    // a key only lists what changes, exactly like a choreographer's notes.
    prev = { ...key };
    delete prev.b;
    out.push(mirror ? mirrorKey(key) : key);
  }
  return out;
}

export function mirrorKey(key) {
  const m = { ...key, la: key.ra, ra: key.la, ll: key.rl, rl: key.ll, lsh: key.rsh, rsh: key.lsh };
  for (const field of ["lean", "twist", "shift", "spin", "tilt", "turn", "mx"]) {
    if (Number.isFinite(key[field])) m[field] = -key[field];
  }
  return m;
}

const clampNum = (value, [min, max]) => Math.min(max, Math.max(min, value));

function sanitizeArmSpec(val) {
  if (typeof val === "string" && ARM_PRESETS[val]) return val;
  if (Array.isArray(val) && val.length >= 6 && val.slice(0, 6).every(n => Number.isFinite(Number(n)))) {
    const u = val.slice(0, 3).map(n => Math.max(-1.2, Math.min(1.2, Number(n))));
    const l = val.slice(3, 6).map(n => Math.max(-1.2, Math.min(1.2, Number(n))));
    return { u, l, f: "relaxed" };
  }
  if (val && typeof val === "object" && Array.isArray(val.u) && Array.isArray(val.l) && val.u.length >= 3 && val.l.length >= 3) {
    const u = val.u.slice(0, 3).map(n => Math.max(-1.2, Math.min(1.2, Number(n) || 0)));
    const l = val.l.slice(0, 3).map(n => Math.max(-1.2, Math.min(1.2, Number(n) || 0)));
    const out = { u, l, f: FINGER_SHAPES[val.f] ? val.f : "relaxed" };
    if (Number.isFinite(Number(val.tw))) out.tw = Math.max(-1.5, Math.min(1.5, Number(val.tw)));
    if (Array.isArray(val.h) && val.h.length >= 2) {
      out.h = [
        Math.max(-1.0, Math.min(1.0, Number(val.h[0]) || 0)),
        Math.max(-0.6, Math.min(0.6, Number(val.h[1]) || 0))
      ];
    }
    return out;
  }
  return null;
}

function sanitizeLegSpec(val) {
  if (typeof val === "string" && LEG_PRESETS[val]) return val;
  if (Array.isArray(val) && val.length >= 3 && val.slice(0, 3).every(n => Number.isFinite(Number(n)))) {
    return {
      p: [
        Math.max(-0.22, Math.min(0.42, Number(val[0]))),
        Math.max(0, Math.min(0.42, Number(val[1]))),
        Math.max(-0.35, Math.min(0.45, Number(val[2])))
      ]
    };
  }
  if (val && typeof val === "object" && Array.isArray(val.p) && val.p.length >= 3) {
    const out = {
      p: [
        Math.max(-0.22, Math.min(0.42, Number(val.p[0]) || 0)),
        Math.max(0, Math.min(0.42, Number(val.p[1]) || 0)),
        Math.max(-0.35, Math.min(0.45, Number(val.p[2]) || 0))
      ]
    };
    if (Number.isFinite(Number(val.yaw))) out.yaw = Math.max(-0.9, Math.min(0.9, Number(val.yaw)));
    if (Number.isFinite(Number(val.pitch))) out.pitch = Math.max(-0.75, Math.min(0.75, Number(val.pitch)));
    return out;
  }
  return null;
}

// Validate one AI-authored key into the shared compact format (supports both presets and free 3D vectors).
export function sanitizeKey(raw, beats) {
  if (!raw || typeof raw !== "object") return null;
  const b = Number(raw.b);
  if (!Number.isFinite(b) || b < 0 || b >= beats) return null;
  const key = { b: Math.round(b * 4) / 4 };
  for (const field of ["la", "ra"]) {
    const arm = sanitizeArmSpec(raw[field]);
    if (arm) key[field] = arm;
  }
  for (const field of ["ll", "rl"]) {
    const leg = sanitizeLegSpec(raw[field]);
    if (leg) key[field] = leg;
  }
  for (const [field, range] of Object.entries(KEY_NUMBERS)) {
    const value = Number(raw[field]);
    if (raw[field] !== undefined && Number.isFinite(value)) key[field] = clampNum(value, range);
  }
  if (FACES.includes(raw.face)) key.face = raw.face;
  if (EASES.includes(raw.ease)) key.ease = raw.ease;
  for (const field of ["lf", "rf"]) if (FINGER_SHAPES[raw[field]]) key[field] = raw[field];
  return key;
}

export function sanitizeCustomMove(raw) {
  if (!raw || typeof raw !== "object") return null;
  const rawBeats = Number(raw.beats);
  const beats = Number.isFinite(rawBeats) && rawBeats >= 1 && rawBeats <= 16 ? Math.round(rawBeats * 2) / 2 : null;
  if (!beats || !Array.isArray(raw.keys)) return null;
  const keys = raw.keys.map(key => sanitizeKey(key, beats)).filter(Boolean)
    .sort((a, b) => a.b - b.b)
    .filter((key, index, list) => index === 0 || key.b !== list[index - 1].b);
  if (!keys.length) return null;
  if (keys[0].b !== 0) keys[0].b = 0;
  return {
    beats,
    groove: GROOVES.includes(raw.groove) ? raw.groove : "bounce",
    desc: typeof raw.desc === "string" ? raw.desc.slice(0, 40) : "AIの即興振り",
    keys
  };
}

// Normalise a whole AI choreography. Returns null when nothing usable remains.
export function sanitizeChoreography(raw, targetBeats = 32) {
  if (!raw || typeof raw !== "object") return null;
  const custom = {};
  if (raw.custom && typeof raw.custom === "object") {
    for (const [name, move] of Object.entries(raw.custom).slice(0, 12)) {
      const id = String(name).replace(/[^\w-]/gu, "").slice(0, 24);
      const clean = sanitizeCustomMove(move);
      if (id && clean) custom[id] = clean;
    }
  }
  const seqRaw = Array.isArray(raw.seq) ? raw.seq : Array.isArray(raw.sequence) ? raw.sequence : [];
  const seq = [];
  let total = 0;
  for (const item of seqRaw) {
    if (total >= targetBeats + 12) break;
    const name = typeof item === "string" ? item : item?.m ?? item?.move;
    const move = custom[name] || MOVES[name];
    if (!move || name === "ready") continue;
    const n = Math.max(1, Math.min(8, Math.round(Number(item?.n) || 1)));
    const intensity = Number.isFinite(Number(item?.int)) ? Math.min(1.25, Math.max(0.3, Number(item.int))) : 1;
    seq.push({
      m: name,
      n,
      mir: Boolean(item?.mir),
      alt: item?.alt === undefined ? false : Boolean(item.alt),
      int: intensity,
      ...(FACES.includes(item?.face) ? { face: item.face } : {})
    });
    total += move.beats * n;
  }
  if (!seq.length) return null;
  const bpm = Math.round(Math.min(170, Math.max(68, Number(raw.bpm) || 112)));
  const styles = ["idol", "cute", "cool", "energetic", "chill"];
  return {
    text: typeof raw.text === "string" ? raw.text.trim().slice(0, 60) : "",
    bpm,
    style: styles.includes(raw.style) ? raw.style : "cool",
    key: Number.isInteger(Number(raw.key)) ? ((Number(raw.key) % 12) + 12) % 12 : Math.floor(Math.random() * 12),
    custom,
    seq,
    totalBeats: total
  };
}

export function vocabularyPromptText() {
  const arms = Object.entries(ARM_PRESETS).map(([k, v]) => `${k}(${v.d})`).join(", ");
  const legs = Object.entries(LEG_PRESETS).map(([k, v]) => `${k}(${v.d})`).join(", ");
  const moves = Object.entries(MOVES).filter(([k]) => k !== "ready")
    .map(([k, v]) => `${k}[${v.beats}拍](${v.desc})`).join(", ");
  return { arms, legs, moves };
}

// Local procedural improviser used only when every AI engine is unavailable.
// Generates fresh 3D-vector custom moves every time (no canned idol clichés).
export function improviseChoreography(targetBeats = 28, seed = Date.now()) {
  let state = seed % 2147483647 || 1;
  const rand = () => (state = state * 48271 % 2147483647) / 2147483647;
  const rRange = (a, b) => Math.round((a + rand() * (b - a)) * 100) / 100;
  const pick = list => list[Math.floor(rand() * list.length)];

  const styles = ["cool", "chill", "energetic"];
  const style = pick(styles);
  const bpm = style === "chill" ? Math.round(78 + rand() * 20)
    : style === "cool" ? Math.round(96 + rand() * 22)
    : Math.round(118 + rand() * 24);
  const groove = style === "chill" ? pick(["sway", "none"]) : pick(["bounce", "up", "sway"]);

  const randArm = () => {
    // Build anatomically natural upper arm + forward/inward flexed forearm
    const uUp = rRange(-0.90, 0.75);
    const uFwd = rRange(uUp > 0.2 ? -0.05 : -0.28, 0.85);
    const uOut = rRange(uFwd > 0.25 ? -0.15 : 0.15, 0.92);
    const uLen = Math.hypot(uOut, uUp, uFwd) || 1;
    const ux = uOut / uLen, uy = uUp / uLen, uz = uFwd / uLen;
    // Bend forearm forward & slightly inward by 18°..105°
    const fx = uUp > 0.5 ? -0.75 : -0.35;
    const fy = uUp > 0.5 ? -0.15 : 0.28;
    const fz = uUp > 0.5 ? 0.64 : 0.89;
    const d = fx * ux + fy * uy + fz * uz;
    let bx = fx - ux * d, by = fy - uy * d, bz = fz - uz * d;
    const bLen = Math.hypot(bx, by, bz) || 1;
    bx /= bLen; by /= bLen; bz /= bLen;
    const bend = rRange(0.32, 1.85);
    const lx = Math.round((ux * Math.cos(bend) + bx * Math.sin(bend)) * 100) / 100;
    const ly = Math.round((uy * Math.cos(bend) + by * Math.sin(bend)) * 100) / 100;
    const lz = Math.round((uz * Math.cos(bend) + bz * Math.sin(bend)) * 100) / 100;
    return [Math.round(ux * 100) / 100, Math.round(uy * 100) / 100, Math.round(uz * 100) / 100, lx, ly, lz];
  };
  const randLeg = (lifted = false) => [
    rRange(0.02, 0.24),
    lifted ? rRange(0.06, 0.24) : 0,
    rRange(-0.18, 0.24)
  ];

  const custom = {};
  const seq = [];
  let beats = 0;
  const moveCount = 4;
  for (let m = 0; m < moveCount && beats < targetBeats; m++) {
    const mBeats = pick([4, 4, 8]);
    const keys = [];
    const numKeys = mBeats === 8 ? 4 : 3;
    for (let k = 0; k < numKeys; k++) {
      const b = Math.round((k * (mBeats / numKeys)) * 4) / 4;
      const liftLeft = rand() < 0.22;
      const liftRight = !liftLeft && rand() < 0.22;
      const shift = liftLeft ? rRange(-0.55, -0.3) : liftRight ? rRange(0.3, 0.55) : rRange(-0.4, 0.4);
      keys.push({
        b,
        la: randArm(),
        ra: randArm(),
        ll: randLeg(liftLeft),
        rl: randLeg(liftRight),
        shift,
        drop: rRange(0.08, 0.42),
        lean: rRange(-0.32, 0.32),
        twist: rRange(-0.45, 0.45),
        bow: rRange(-0.15, 0.28),
        turn: rRange(-0.35, 0.35),
        tilt: rRange(-0.25, 0.25),
        lsh: rRange(-0.15, 0.3),
        rsh: rRange(-0.15, 0.3),
        lf: pick(["relaxed", "open", "fist"]),
        rf: pick(["relaxed", "open", "fist"]),
        face: pick(["neutral", "neutral", "cool", "calm"]),
        ease: pick(["flow", "smooth", "hit", "hold"])
      });
    }
    const id = `free_${m + 1}`;
    custom[id] = { beats: mBeats, groove, desc: "自由即興ムーブ", keys };
    const repeat = (beats + mBeats * 2 <= targetBeats + 2 && rand() < 0.45) ? 2 : 1;
    seq.push({ m: id, n: repeat, mir: false, alt: rand() < 0.5, int: rRange(0.85, 1.05), face: "neutral" });
    beats += mBeats * repeat;
  }
  return sanitizeChoreography({ text: "自由に踊ってみるね。", bpm, style, custom, seq }, targetBeats);
}
