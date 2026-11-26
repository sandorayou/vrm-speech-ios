import { rootLocalOffsetToWorld } from "./CoordinateFrame.js";

const HAND_ONLY_DIR_RE = /(?:手|腕)(?:を|も)?(?:少し|まっすぐ)?(?:真?前|前方|後ろ|うしろ|後方)(?:に|へ)/u;
const BODY_TRAVEL_VERB_RE = /歩|足|全身|体を|移動|進ん|下がっ|下がって|近づ|離れ|後退|前進/u;
const EXPLICIT_TURN_RE = /振り返|後ろを向|うしろを向|反対を向|後ろ向き|一回転|一周|回転して|その場で回|くるん/u;

export function detectRequestedTravelIntent(message) {
  const text = String(message || "").normalize("NFKC").trim();
  const wantsTurn = EXPLICIT_TURN_RE.test(text);
  const armOnly = HAND_ONLY_DIR_RE.test(text) && !BODY_TRAVEL_VERB_RE.test(text);
  if (armOnly) return { localDir: null, wantsTurn };

  if (/(?:前|前方|こっち|こちら)(?:の方|側)?(?:に向かって|に向けて|の方向に|の方向へ|に|へ)?(?:少し|ちょっと|一歩|半歩|まっすぐ)?(?:歩|進|出|行|来|移動|動)|前進|近づ/u.test(text)) {
    return { localDir: [0, 0, -1], wantsTurn };
  }
  if (/(?:後ろ|うしろ|後方)(?:の方|側)?(?:に向かって|に向けて|の方向に|の方向へ|に|へ)?(?:少し|ちょっと|一歩|半歩|まっすぐ)?(?:歩|進|行|下が|移動|動)|下がっ|下がって|後退|バック|離れ/u.test(text)) {
    return { localDir: [0, 0, 1], wantsTurn };
  }
  if (/右(?:の方|側)?(?:に向かって|に向けて|の方向に|の方向へ|に|へ)(?:少し|ちょっと|一歩|半歩)?(?:動|移動|行|歩|進|ずれ)/u.test(text)) {
    return { localDir: [1, 0, 0], wantsTurn };
  }
  if (/左(?:の方|側)?(?:に向かって|に向けて|の方向に|の方向へ|に|へ)(?:少し|ちょっと|一歩|半歩)?(?:動|移動|行|歩|進|ずれ)/u.test(text)) {
    return { localDir: [-1, 0, 0], wantsTurn };
  }
  return { localDir: null, wantsTurn };
}

export function detectRequestedHandZSign(message) {
  const text = String(message || "").normalize("NFKC").trim();
  const asksBack = /(?:手|腕)(?:を|も)?(?:少し|まっすぐ)?(?:後ろ|うしろ|後方)(?:に|へ|で)|背中側|胸の(?:後ろ|裏)|背中で/u.test(text);
  const asksFront = /(?:手|腕)(?:を|も)?(?:少し|まっすぐ)?(?:真?前|前方)(?:に|へ|で)|胸の(?:真)?前/u.test(text);
  if (asksBack && !asksFront) return 1;  // rootLocal +Z = spine / back side
  if (asksFront && !asksBack) return -1; // rootLocal -Z = chest / front side
  return 0;
}

function fixRootTargets(targets, expectedWorldDir, currentYaw, rootOrigin, wantsTurn) {
  if (!targets || typeof targets !== "object") return;
  const [ex, , ez] = expectedWorldDir;

  const correctRootPos = pos => {
    if (!Array.isArray(pos) || pos.length !== 3) return pos;
    const dx = Number(pos[0]) - rootOrigin[0];
    const dz = Number(pos[2]) - rootOrigin[2];
    const dist = Math.hypot(dx, dz);
    if (dist <= 0.03) return pos;
    const dot = dx * ex + dz * ez;
    if (dot < -1e-4) {
      return [
        Number((rootOrigin[0] + ex * dist).toFixed(4)),
        Number(pos[1]),
        Number((rootOrigin[2] + ez * dist).toFixed(4))
      ];
    }
    return pos;
  };

  if (Array.isArray(targets.root)) {
    targets.root = correctRootPos(targets.root);
  } else if (targets.root && typeof targets.root === "object") {
    if (Array.isArray(targets.root.position)) {
      targets.root.position = correctRootPos(targets.root.position);
    }
    if (!wantsTurn && Array.isArray(targets.root.rotation) && Number.isFinite(Number(targets.root.rotation[1]))) {
      if (Math.cos(Number(targets.root.rotation[1]) - currentYaw) < 0) {
        targets.root.rotation[1] = currentYaw;
      }
    }
  }
  if (!wantsTurn && Number.isFinite(Number(targets.rootYaw))) {
    if (Math.cos(Number(targets.rootYaw) - currentYaw) < 0) {
      targets.rootYaw = currentYaw;
    }
  }
  if (!wantsTurn && Array.isArray(targets.rootRotation) && Number.isFinite(Number(targets.rootRotation[1]))) {
    if (Math.cos(Number(targets.rootRotation[1]) - currentYaw) < 0) {
      targets.rootRotation[1] = currentYaw;
    }
  }
}

function fixHandTargetsZ(targets, expectedZSign) {
  if (!targets || typeof targets !== "object" || !expectedZSign) return;
  for (const part of ["leftHand", "rightHand"]) {
    const val = targets[part];
    if (!val) continue;
    if (Array.isArray(val) && val.length === 3 && Number.isFinite(Number(val[2]))) {
      const z = Number(val[2]);
      if (expectedZSign < 0 && z > 0.02) val[2] = -Math.abs(z);
      else if (expectedZSign > 0 && z < -0.02) val[2] = Math.abs(z);
    } else if (typeof val === "object" && val.frame !== "world" && Array.isArray(val.position) && val.position.length === 3) {
      const z = Number(val.position[2]);
      if (Number.isFinite(z)) {
        if (expectedZSign < 0 && z > 0.02) val.position[2] = -Math.abs(z);
        else if (expectedZSign > 0 && z < -0.02) val.position[2] = Math.abs(z);
      }
    }
  }
}

/**
 * Ensures AI-generated root movement and hand front/back targets respect the
 * two coordinate frames (character-local rootLocal vs world) so "walk forward"
 * never turns the character around or moves backward, and "hand in front/back"
 * never flips chest (-Z) and spine (+Z).
 */
export function enforceLineCoordinateConsistency(line, message, currentYaw = 0, rootStartPosition = null) {
  if (!line || typeof line !== "object") return line;
  const rootOrigin = Array.isArray(rootStartPosition) && rootStartPosition.length === 3
    ? rootStartPosition.map(Number) : [0, 0, 0];

  const { localDir, wantsTurn } = detectRequestedTravelIntent(message);
  if (localDir) {
    const expectedWorldDir = rootLocalOffsetToWorld(localDir, currentYaw);
    const [ex, , ez] = expectedWorldDir;

    if (Array.isArray(line.positionDelta) && line.positionDelta.length === 3) {
      const dx = Number(line.positionDelta[0]) || 0;
      const dy = Number(line.positionDelta[1]) || 0;
      const dz = Number(line.positionDelta[2]) || 0;
      const dist = Math.hypot(dx, dz);
      if (dist > 1e-4 && (dx * ex + dz * ez) < -1e-4) {
        line.positionDelta = [
          Number((ex * dist).toFixed(4)),
          dy,
          Number((ez * dist).toFixed(4))
        ];
      }
    }

    if (Array.isArray(line.position) && line.position.length === 3) {
      const dx = Number(line.position[0]) - rootOrigin[0];
      const dz = Number(line.position[2]) - rootOrigin[2];
      const dist = Math.hypot(dx, dz);
      if (dist > 0.03 && (dx * ex + dz * ez) < -1e-4) {
        line.position = [
          Number((rootOrigin[0] + ex * dist).toFixed(4)),
          Number(line.position[1]),
          Number((rootOrigin[2] + ez * dist).toFixed(4))
        ];
      }
    }

    fixRootTargets(line.targets, expectedWorldDir, currentYaw, rootOrigin, wantsTurn);
    if (Array.isArray(line.beats)) {
      for (const beat of line.beats) {
        fixRootTargets(beat?.targets, expectedWorldDir, currentYaw, rootOrigin, wantsTurn);
      }
    }
  }

  const expectedHandZSign = detectRequestedHandZSign(message);
  if (expectedHandZSign) {
    fixHandTargetsZ(line.targets, expectedHandZSign);
    if (Array.isArray(line.beats)) {
      for (const beat of line.beats) {
        fixHandTargetsZ(beat?.targets, expectedHandZSign);
      }
    }
  }

  return line;
}
