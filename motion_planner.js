const names = [
  "approach", "retreat", "orient_L", "orient_R", "openness", "focus_in",
  "internalize", "project", "weigh_balance", "sequence", "assertion",
  "question_seek", "warmth", "asymmetry", "weight_shift", "micro_fidget"
];
const index = new Map(names.map((name, i) => [name, i]));

const links = [
  ["approach", "project", 0.22], ["project", "openness", 0.16],
  ["openness", "warmth", 0.14], ["focus_in", "assertion", 0.18],
  ["internalize", "question_seek", 0.18], ["weigh_balance", "asymmetry", 0.2],
  ["sequence", "orient_R", 0.14], ["sequence", "weight_shift", 0.12],
  ["assertion", "weight_shift", 0.12], ["question_seek", "internalize", 0.1]
];

function add(values, name, amount) {
  const i = index.get(name);
  if (i !== undefined) values[i] = Math.max(values[i], Math.min(1, amount));
}

function activationFor(item, listenerDistance) {
  const text = item.text ?? "";
  const gesture = item.gesture ?? "neutral";
  const values = Array(names.length).fill(0);
  const explicit = item.activations ?? {};
  const suppressRootTranslation = !item.locomotion && !item.position && !item.positionDelta;
const cues = [
    ["approach", /近づ|歩み寄|こちらへ|前へ|一歩/u, 0.72],
    ["retreat", /引いて|離れて|全体を|俯瞰/u, 0.68],
    ["orient_L", /左側|左に|左へ/u, 0.62],
    ["orient_R", /右側|右に|右へ/u, 0.62],
    ["openness", /広が|全体|一緒に|歓迎|可能性/u, 0.62],
    ["focus_in", /重要|大事|核心|要点|ポイント/u, 0.68],
    ["internalize", /考え|理由|なぜ|振り返|悩/u, 0.55],
    ["project", /示|ご覧|こちら|たとえば|例えば/u, 0.62],
    ["weigh_balance", /比べ|比較|それぞれ|一方/u, 0.68],
    ["sequence", /まず|次に|続いて|最後に|一方/u, 0.64],
    ["assertion", /重要|大事|必ず|結論|確か/u, 0.62],
    ["question_seek", /ですか|でしょうか|なぜ|どう思|？|\?/u, 0.68],
    ["warmth", /ありがとう|うれ|嬉|安心|一緒/u, 0.58]
  ];
  for (const [name, pattern, weight] of cues) {
    if (pattern.test(text) && !Number.isFinite(explicit[name])
      && !(suppressRootTranslation && ["approach", "retreat"].includes(name))) add(values, name, weight);
  }
  const gestureCue = {
    explain:["project",0.36], example:["project",0.45], compare:["weigh_balance",0.62],
    contrast:["sequence",0.6], emphasis:["assertion",0.62], question:["question_seek",0.72],
    greet:["warmth",0.65], nod:["warmth",0.35]
  }[gesture];
  if (gestureCue) add(values, gestureCue[0], gestureCue[1]);
  if (Number.isFinite(item.strength)) add(values, "assertion", item.strength * (gesture === "emphasis" ? 0.65 : 0.3));
  if (suppressRootTranslation) {
    values[index.get("approach")] = 0;
    values[index.get("retreat")] = 0;
  }
  for (const [name, value] of Object.entries(explicit)) {
    if (index.has(name) && Number.isFinite(value)) values[index.get(name)] = Math.max(0, Math.min(1, value));
  }
  if (listenerDistance <= 1) {
    add(values, "focus_in", 0.22);
    add(values, "warmth", 0.2);
  } else if (listenerDistance >= 2.5) {
    add(values, "openness", 0.25);
    add(values, "project", 0.24);
  }
  for (const [name, value] of Object.entries(item.associations ?? {})) {
    if (index.has(name) && Number.isFinite(value)) add(values, name, Math.max(0, Math.min(1, value)));
  }
  add(values, "asymmetry", 0.35);
  if (!Number.isFinite(explicit.weight_shift)) add(values, "weight_shift", gesture === "neutral" ? 0.18 : 0.38);
  if (!Number.isFinite(explicit.micro_fidget)) add(values, "micro_fidget", 0.12);
  const diffused = values.slice();
  for (const [from, to, weight] of links) {
    diffused[index.get(to)] = Math.min(1, diffused[index.get(to)] + values[index.get(from)] * weight);
  }
  const inhibit = [["approach","retreat"],["openness","internalize"]];
  for (const [left, right] of inhibit) {
    const li = index.get(left), ri = index.get(right);
    if (diffused[li] > diffused[ri]) diffused[ri] *= 0.45;
    else diffused[li] *= 0.45;
  }
  return diffused;
}

const modes = [
  {id:"rest_L", group:"rest", side:-1, vector:{weight_shift:0.45,asymmetry:0.5}, parts:{hips:"shift-left"}},
  {id:"rest_R", group:"rest", side:1, vector:{weight_shift:0.45,asymmetry:0.5}, parts:{hips:"shift-right"}},
  {id:"offer_L", group:"open", side:-1, vector:{project:0.72,openness:0.55,warmth:0.3}, parts:{hands:"open",fingers:"open",hips:"shift-right"}},
  {id:"offer_R", group:"open", side:1, vector:{project:0.72,openness:0.55,warmth:0.3}, parts:{hands:"open",fingers:"open",hips:"shift-left"}},
  {id:"chest_open_L", group:"open", side:-1, vector:{openness:0.72,warmth:0.38}, parts:{arms:"explain",hands:"open",fingers:"open",hips:"shift-right"}},
  {id:"chest_open_R", group:"open", side:1, vector:{openness:0.72,warmth:0.38}, parts:{arms:"explain",hands:"open",fingers:"open",hips:"shift-left"}},
  {id:"focus_L", group:"focus", side:-1, vector:{focus_in:0.7,internalize:0.3,assertion:0.35}, parts:{hands:"pinch",fingers:"pinch",hips:"shift-right"}},
  {id:"focus_R", group:"focus", side:1, vector:{focus_in:0.7,internalize:0.3,assertion:0.35}, parts:{hands:"pinch",fingers:"pinch",hips:"shift-left"}},
  {id:"reflect_L", group:"reflect", side:-1, vector:{internalize:0.72,question_seek:0.3}, parts:{head:"tilt-left",hips:"shift-right"}},
  {id:"reflect_R", group:"reflect", side:1, vector:{internalize:0.72,question_seek:0.3}, parts:{head:"tilt-right",hips:"shift-left"}},
  {id:"weigh_L", group:"compare", side:-1, vector:{weigh_balance:0.72,asymmetry:0.5}, parts:{arms:"compare",hands:"open",fingers:"open",hips:"shift-right"}},
  {id:"weigh_R", group:"compare", side:1, vector:{weigh_balance:0.72,asymmetry:0.5}, parts:{arms:"compare",hands:"open",fingers:"open",hips:"shift-left"}},
  {id:"beat_L", group:"assert", side:-1, vector:{assertion:0.78,focus_in:0.4}, parts:{hands:"pinch",fingers:"pinch",hips:"shift-right"}},
  {id:"beat_R", group:"assert", side:1, vector:{assertion:0.78,focus_in:0.4}, parts:{hands:"pinch",fingers:"pinch",hips:"shift-left"}},
  {id:"question_L", group:"question", side:-1, vector:{question_seek:0.78,openness:0.4}, parts:{hands:"open",fingers:"open",head:"tilt-left",hips:"shift-right"}},
  {id:"question_R", group:"question", side:1, vector:{question_seek:0.78,openness:0.4}, parts:{hands:"open",fingers:"open",head:"tilt-right",hips:"shift-left"}}
];

const poolByGesture = {
  neutral:["rest_L","rest_R","reflect_L","reflect_R"],
  explain:["offer_L","offer_R","chest_open_L","chest_open_R","rest_L","rest_R"],
  example:["offer_L","offer_R","chest_open_L","chest_open_R"],
  compare:["weigh_L","weigh_R"],
  contrast:["weigh_L","weigh_R","offer_L","offer_R"],
  emphasis:["beat_L","beat_R","focus_L","focus_R"],
  question:["question_L","question_R","reflect_L","reflect_R"],
  greet:["offer_L","offer_R","chest_open_L","chest_open_R"],
  nod:["rest_L","rest_R","reflect_L","reflect_R"],
  "point-left":["rest_L","rest_R"], "point-right":["rest_L","rest_R"]
};

const transitions = {
  rest:["rest","open","focus","reflect","compare","assert","question"],
  open:["rest","open","focus","compare","assert","question"],
  focus:["rest","open","focus","reflect","assert","question"],
  reflect:["rest","open","focus","reflect","question"],
  compare:["rest","open","compare","assert"],
  assert:["rest","open","focus","assert","compare"],
  question:["rest","open","focus","reflect","question"]
};

function softmaxSample(scored, temperature = 0.42) {
  const peak = Math.max(...scored.map(item => item.score));
  const weights = scored.map(item => Math.exp(Math.max(-30, (item.score - peak) / temperature)));
  const total = weights.reduce((sum, value) => sum + value, 0);
  let pick = Math.random() * total;
  for (let i = 0; i < scored.length; i++) {
    pick -= weights[i];
    if (pick <= 0) return scored[i].mode;
  }
  return scored.at(-1).mode;
}

function missingPartSuggestions(item, mode) {
  const result = {};
  const explicitHandTarget = Boolean(item.targets?.leftHand || item.targets?.rightHand);
  for (const [part, value] of Object.entries(mode.parts)) {
    if (item.parts?.[part] !== undefined) continue;
    if (explicitHandTarget && ["arms","hands","fingers"].includes(part)) continue;
    result[part] = value;
  }
  return result;
}

export function planMotionSequence(lines, listenerDistance = 1.5) {
  const fatigue = new Map(modes.map(mode => [mode.id, 0]));
  let previousGroup = "rest";
  let previousSide = 0;
  const planned = [];
  for (const line of lines) {
    const items = [line, ...(line.beats ?? [])];
    for (const item of items) {
      const activations = activationFor(item, listenerDistance);
      const ids = poolByGesture[item.gesture] ?? poolByGesture.neutral;
      let candidates = ids.map(id => modes.find(mode => mode.id === id))
        .filter(mode => (transitions[previousGroup] ?? []).includes(mode.group));
      if (!candidates.length) candidates = [modes[0], modes[1]];
      const scored = candidates.map(mode => {
        const association = Object.entries(mode.vector)
          .reduce((sum, [name, weight]) => sum + activations[index.get(name)] * weight, 0);
        const transition = mode.group === previousGroup ? 0.22 : 0;
        const sideAlternation = mode.side !== previousSide ? 0.16 : 0;
        return {mode, score:association + transition + sideAlternation - fatigue.get(mode.id)};
      });
      const mode = softmaxSample(scored);
      item.associationsResolved = Object.fromEntries(names.map((name, i) => [name, Number(activations[i].toFixed(3))]));
      item.motionStyle = mode.id;
      item.suggestedParts = missingPartSuggestions(item, mode);
      item.lead = item.lead ?? mode.side;
      if (!item.parts?.hips && item.suggestedParts?.hips) {
        const movingFoot = item.parts?.feet;
        if (movingFoot === "step-left") item.suggestedParts.hips = "shift-right";
        if (movingFoot === "step-right") item.suggestedParts.hips = "shift-left";
      }
      for (const [id, amount] of fatigue) fatigue.set(id, Math.max(0, amount * 0.72 - 0.08));
      fatigue.set(mode.id, Math.min(1, fatigue.get(mode.id) + 0.55));
      previousGroup = mode.group;
      previousSide = mode.side;
      planned.push(item);
    }
  }
  return planned;
}
