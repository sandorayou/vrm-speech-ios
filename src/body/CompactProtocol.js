/**
 * Ultra-compact key expansion for AI & motion transport.
 * Allows short wire keys (rH, lH, ps, ro, fm, bt, tg, os, ds, tx, ex, gs, po)
 * while remaining 100% backward-compatible with full canonical keys.
 */

export const PART_ALIASES = {
  rH: "rightHand",
  lH: "leftHand",
  rW: "rightWrist",
  lW: "leftWrist",
  rF: "rightFoot",
  lF: "leftFoot",
  rE: "rightElbowHint",
  lE: "leftElbowHint",
  rK: "rightKneeHint",
  lK: "leftKneeHint",
  rFg: "rightFingers",
  lFg: "leftFingers",
  gz: "gaze",
  hd: "head",
  ch: "chest",
  hp: "hips",
  rt: "root",
  lm: "landmark",
};

const FRAME_ALIASES = {
  rl: "rootLocal",
  w: "world",
  b: "bone",
  r: "relative",
};

const EXP_ALIASES = {
  h: "happy",
  s: "surprised",
  d: "sad",
  n: "neutral",
};

const POSTURE_ALIASES = {
  sit: "sitting",
  std: "standing",
};

export function expandTargetValue(val) {
  if (Array.isArray(val)) return { position: val, frame: "rootLocal" };
  if (!val || typeof val !== "object") return val;
  const out = {};
  if (val.ps !== undefined) out.position = val.ps;
  if (val.position !== undefined) out.position = val.position;
  if (val.ro !== undefined) out.rotation = val.ro;
  if (val.rotation !== undefined) out.rotation = val.rotation;
  const rawFm = val.fm ?? val.frame;
  if (rawFm !== undefined) out.frame = FRAME_ALIASES[rawFm] || rawFm;
  if (val.bl !== undefined) out.blend = val.bl;
  if (val.blend !== undefined) out.blend = val.blend;
  if (val.yaw !== undefined) out.yaw = val.yaw;
  if (val.yw !== undefined) out.yaw = val.yw;
  if (val.height !== undefined) out.height = val.height;
  if (val.ht !== undefined) out.height = val.ht;
  for (const [k, v] of Object.entries(val)) {
    if (!["ps", "ro", "fm", "bl", "yw", "ht"].includes(k) && out[k] === undefined) {
      out[k] = v;
    }
  }
  return out;
}

export function expandTargetsMap(targets) {
  if (!targets || typeof targets !== "object" || Array.isArray(targets)) return targets;
  const out = {};
  for (const [key, val] of Object.entries(targets)) {
    const fullPart = PART_ALIASES[key] || key;
    if (fullPart === "posture") {
      out.posture = POSTURE_ALIASES[val] || val;
    } else if (fullPart === "rootYaw" || key === "rY") {
      out.rootYaw = val;
    } else if (fullPart === "rootRotation" || key === "rR") {
      out.rootRotation = val;
    } else {
      out[fullPart] = expandTargetValue(val);
    }
  }
  return out;
}

export function expandCompactDirectorItem(item) {
  if (!item || typeof item !== "object") return item;
  const out = { ...item };
  if (item.tx !== undefined && out.text === undefined) out.text = item.tx;
  if (item.gs !== undefined && out.gesture === undefined) out.gesture = item.gs;
  if (item.ds !== undefined && out.durationSec === undefined) out.durationSec = item.ds;
  if (item.hs !== undefined && out.holdSec === undefined) out.holdSec = item.hs;
  if (item.ex !== undefined && out.expression === undefined) {
    out.expression = EXP_ALIASES[item.ex] || item.ex;
  }
  if (item.po !== undefined && out.posture === undefined) {
    out.posture = POSTURE_ALIASES[item.po] || item.po;
  }
  if (item.tg !== undefined && out.targets === undefined) {
    out.targets = expandTargetsMap(item.tg);
  } else if (out.targets) {
    out.targets = expandTargetsMap(out.targets);
  }
  const rawBeats = item.bt ?? item.beats;
  if (Array.isArray(rawBeats)) {
    out.beats = rawBeats.map(b => {
      if (!b || typeof b !== "object") return b;
      const nb = { ...b };
      if (b.os !== undefined && nb.offsetSec === undefined) nb.offsetSec = b.os;
      if (b.ds !== undefined && nb.durationSec === undefined) nb.durationSec = b.ds;
      if (b.hs !== undefined && nb.holdSec === undefined) nb.holdSec = b.hs;
      if (b.gs !== undefined && nb.gesture === undefined) nb.gesture = b.gs;
      if (b.fc !== undefined && nb.focus === undefined) nb.focus = b.fc;
      if (b.tg !== undefined && nb.targets === undefined) nb.targets = expandTargetsMap(b.tg);
      else if (nb.targets) nb.targets = expandTargetsMap(nb.targets);
      return nb;
    });
  }
  return out;
}
