import { estimateSpeechDurationSec } from "./SpeechTiming.js";

export class ActionProtocol {
  // These are the task-space targets currently consumed by WholeBodySolver.
  // Reject unsupported tracks instead of silently accepting motions that do nothing.
  static ALLOWED_PARTS = new Set([
    "root", "gaze", "leftHand", "rightHand", "leftElbowHint", "rightElbowHint",
    "leftFoot", "rightFoot", "leftKneeHint", "rightKneeHint",
    "leftWrist", "rightWrist", "hips", "chest", "head", "leftFingers", "rightFingers", "landmark", "expression"
  ]);
  static ALLOWED_LANDMARKS = new Set(["headTop"]);
  static ALLOWED_RELATIVE_LANDMARKS = new Set(["chest", "headTop"]);
  static FINGER_PARTS = new Set(["leftFingers", "rightFingers"]);
  static ALLOWED_FINGER_SHAPES = new Set([
    "relaxed", "open", "curl", "fist", "point", "pointUp", "pinch", "peace", "fleming", "gun", "thumbsUp", "touchLandmark"
  ]);
  static ALLOWED_EXPRESSIONS = new Set(["neutral", "happy", "surprised", "sad", "relaxed", "winkLeft", "winkRight"]);
  static ROTATION_LIMITS = {
    hips: [0.25, 0.25, 0.18],
    chest: [0.35, 0.4, 0.25],
    head: [0.4, 0.55, 0.35],
    leftWrist: [0.75, 0.55, 0.55],
    rightWrist: [0.75, 0.55, 0.55]
  };

  static ALLOWED_FRAMES = new Set(["world", "rootLocal", "bone", "relative"]);
  static ALLOWED_REFERENCES = new Set(["head", "neck", "chest", "hips", "leftHand", "rightHand"]);

  static validate(plan, currentState = null) {
    if (!plan || typeof plan !== "object") {
      return { ok: false, reason: "ActionPlan must be a valid JSON object" };
    }

    if (!plan.planId || typeof plan.planId !== "string") {
      return { ok: false, reason: "Missing or invalid planId" };
    }

    const requestedDurationSec = Number(plan.durationSec);
    if (!Number.isFinite(requestedDurationSec) || requestedDurationSec <= 0 || requestedDurationSec > 60.0) {
      return { ok: false, reason: "durationSec must be a positive finite number <= 60.0" };
    }
    const requestedSpeechEnd = Array.isArray(plan.speech) ? plan.speech.reduce((latest, speech) => {
      if (!speech?.text) return latest;
      const start = Number(speech.startSec);
      return Math.max(latest, (Number.isFinite(start) ? Math.max(0, start) : 0) + estimateSpeechDurationSec(speech.text));
    }, 0) : 0;
    const durationSec = Math.min(60, Math.max(requestedDurationSec, requestedSpeechEnd));

    if (!Array.isArray(plan.tracks)) {
      return { ok: false, reason: "tracks must be an array" };
    }

    const validatedTracks = [];
    for (let trackIdx = 0; trackIdx < plan.tracks.length; trackIdx++) {
      const track = plan.tracks[trackIdx];
      if (!track || typeof track !== "object") {
        return { ok: false, reason: `Track at index ${trackIdx} is not an object` };
      }

      if (!this.ALLOWED_PARTS.has(track.part)) {
        return { ok: false, reason: `Unknown or disallowed body part: ${track.part}` };
      }

      const frame = track.frame || "rootLocal";
      if (!this.ALLOWED_FRAMES.has(frame)) {
        return { ok: false, reason: `Invalid frame '${frame}' for part ${track.part}` };
      }
      if (track.part === "landmark") {
        if (!this.ALLOWED_LANDMARKS.has(track.reference)) {
          return { ok: false, reason: `Unsupported landmark target '${track.reference}'` };
        }
        if (frame === "relative" && !this.ALLOWED_RELATIVE_LANDMARKS.has(track.relativeTo)) {
          return { ok: false, reason: `Landmark ${track.reference} needs a supported relativeTo point` };
        }
        if (frame !== "relative" && frame !== "world" && frame !== "rootLocal") {
          return { ok: false, reason: `Landmark target ${track.reference} needs world, rootLocal, or relative coordinates` };
        }
      } else if (frame === "relative") {
        return { ok: false, reason: `Relative coordinates are only supported for landmark tracks` };
      }
      if (track.part === "root" && frame === "bone") {
        return { ok: false, reason: "Root tracks cannot use a bone-relative frame" };
      }
      if (frame === "bone" && !this.ALLOWED_REFERENCES.has(track.reference)) {
        return { ok: false, reason: `Track ${track.part} needs a supported reference bone when frame is 'bone'` };
      }
      if (this.ROTATION_LIMITS[track.part] && frame !== "rootLocal") {
        return { ok: false, reason: `Rotation tracks for ${track.part} must use frame 'rootLocal'` };
      }
      if (this.FINGER_PARTS.has(track.part) && frame !== "rootLocal") {
        return { ok: false, reason: `Finger tracks for ${track.part} must use frame 'rootLocal'` };
      }

      if (!Array.isArray(track.keys) || track.keys.length === 0) {
        return { ok: false, reason: `Track ${track.part} must have non-empty keys array` };
      }

      const validatedKeys = [];
      let prevTime = -1e-6;

      for (let keyIdx = 0; keyIdx < track.keys.length; keyIdx++) {
        const key = track.keys[keyIdx];
        if (!key || typeof key !== "object") {
          return { ok: false, reason: `Keyframe ${keyIdx} in track ${track.part} must be an object` };
        }
        const requestedTime = Number(key.t);
        if (!Number.isFinite(requestedTime) || requestedTime < 0 || requestedTime > requestedDurationSec + 0.1) {
          return { ok: false, reason: `Keyframe time t=${requestedTime} out of range [0, ${requestedDurationSec}] in track ${track.part}` };
        }
        // Keep gesture tempo authored by the planner. If speech runs longer,
        // the body can settle naturally while the utterance finishes.
        const t = Math.min(requestedDurationSec, requestedTime);
        if (t < prevTime) {
          return { ok: false, reason: `Keyframes must be sorted in ascending order of t in track ${track.part}` };
        }
        prevTime = t;

        const valKey = { t };
        if (track.part === "gaze" && ["rootLocal", "world"].includes(key.frame)) {
          valKey.frame = key.frame;
        }
        if (key.holdCurrent) {
          valKey.holdCurrent = true;
        } else if (key.holdRest) {
          valKey.holdRest = true;
        } else if (key.position) {
          if (!Array.isArray(key.position) || key.position.length !== 3) {
            return { ok: false, reason: `Key position must be [x, y, z] in track ${track.part}` };
          }
          for (let i = 0; i < 3; i++) {
            const p = Number(key.position[i]);
            if (!Number.isFinite(p) || Math.abs(p) > 20.0) {
              return { ok: false, reason: `Key position coordinate out of bounds (>20m) or NaN in track ${track.part}` };
            }
          }
          valKey.position = [Number(key.position[0]), Number(key.position[1]), Number(key.position[2])];
          if (track.part === "leftHand" || track.part === "rightHand") {
            const requestedPosition = Array.isArray(key.requestedPosition)
              && key.requestedPosition.length === 3
              && key.requestedPosition.every(value => Number.isFinite(Number(value)) && Math.abs(Number(value)) <= 20)
              ? key.requestedPosition.map(Number) : valKey.position;
            valKey.requestedPosition = [...requestedPosition];
            valKey.position = this._constrainHandReach(track.part, valKey.position, frame, currentState);
          }
        }

        if (key.rotation) {
          const limits = track.part === "root" ? [Math.PI * 4, Math.PI * 20, Math.PI * 4]
            : this.ROTATION_LIMITS[track.part];
          if (!limits || !Array.isArray(key.rotation) || key.rotation.length !== 3) {
            return { ok: false, reason: `Rotation must be [pitch, yaw, roll] for a supported body part in track ${track.part}` };
          }
          const rotation = key.rotation.map(Number);
          if (!rotation.every(Number.isFinite) || rotation.some((value, i) => Math.abs(value) > limits[i])) {
            return { ok: false, reason: `Rotation exceeds anatomical limits in track ${track.part}` };
          }
          valKey.rotation = rotation;
        }

        if (key.yaw !== undefined) {
          const yaw = Number(key.yaw);
          if (track.part !== "root" || !Number.isFinite(yaw) || Math.abs(yaw) > Math.PI * 20) {
            return { ok: false, reason: `Yaw must be finite and within ±20π on root tracks` };
          }
          valKey.yaw = yaw;
        }

        if (key.shape !== undefined) {
          if (!this.FINGER_PARTS.has(track.part) || !this.ALLOWED_FINGER_SHAPES.has(key.shape)) {
            return { ok: false, reason: `Unsupported finger shape '${key.shape}' in track ${track.part}` };
          }
          valKey.shape = key.shape;
        }

        if (key.value !== undefined) {
          if (track.part !== "expression" || !this.ALLOWED_EXPRESSIONS.has(key.value)) {
            return { ok: false, reason: `Unsupported expression value '${key.value}' in track ${track.part}` };
          }
          valKey.value = key.value;
          if (Number.isFinite(Number(key.weight))) {
            valKey.weight = Math.max(0, Math.min(1, Number(key.weight)));
          }
        }

        if (!valKey.holdCurrent && !valKey.holdRest && !valKey.position && !valKey.rotation && !valKey.shape && !valKey.value && valKey.yaw === undefined) {
          return { ok: false, reason: `Keyframe ${keyIdx} in track ${track.part} needs position, rotation, shape, yaw, holdCurrent, or holdRest` };
        }
        if (track.part === "root" && !valKey.position && !valKey.holdCurrent && !valKey.holdRest) {
          return { ok: false, reason: `Root keyframe ${keyIdx} needs a position or a root-position hold` };
        }
        if (this.ROTATION_LIMITS[track.part] && !valKey.holdCurrent && !valKey.holdRest && !valKey.rotation) {
          return { ok: false, reason: `Rotation keyframe required for track ${track.part}` };
        }
        if (!this.ROTATION_LIMITS[track.part] && valKey.rotation) {
          if (track.part !== "root") {
            return { ok: false, reason: `Rotation keys are not supported for track ${track.part}` };
          }
        }
        if (this.FINGER_PARTS.has(track.part) && (valKey.position || valKey.rotation)) {
          return { ok: false, reason: `Finger tracks ${track.part} use shape keys, not positions or rotations` };
        }
        if (this.FINGER_PARTS.has(track.part) && valKey.holdCurrent) {
          return { ok: false, reason: `Finger tracks ${track.part} need an explicit shape or holdRest key` };
        }
        if (!this.FINGER_PARTS.has(track.part) && valKey.shape) {
          return { ok: false, reason: `Shape keys are not supported for track ${track.part}` };
        }

        // Multiple targets may land on the same timestamp. Keep the last
        // declaration so the scheduler never samples a zero-length segment
        // that could cause a one-frame jump.
        if (validatedKeys.length && t === validatedKeys[validatedKeys.length - 1].t) {
          validatedKeys[validatedKeys.length - 1] = valKey;
        } else {
          validatedKeys.push(valKey);
        }
      }

      validatedTracks.push({
        part: track.part,
        frame,
        reference: track.reference || null,
        ...(track.part === "landmark" && track.relativeTo ? { relativeTo: track.relativeTo } : {}),
        keys: validatedKeys
      });
    }

    // Always settle gesture tracks at their authored end time. Speech may
    // extend the plan's lifetime, but must not leave a limb frozen mid-pose.
    for (const track of validatedTracks) {
      if (track.part === "root" || !track.keys.length) continue;
      const lastKey = track.keys[track.keys.length - 1];
      if (track.part === "landmark") {
        if (lastKey.holdRest) {
          if (lastKey.t >= requestedDurationSec) {
            const previous = track.keys[track.keys.length - 2];
            const restTime = Math.max(previous ? previous.t + 0.01 : 0,
              requestedDurationSec - 0.12);
            if (restTime < requestedDurationSec) lastKey.t = restTime;
          }
        } else {
          if (lastKey.t >= requestedDurationSec) {
            const previous = track.keys[track.keys.length - 2];
            lastKey.t = Math.max(previous ? previous.t + 0.01 : 0,
              requestedDurationSec - 0.24);
          }
          track.keys.push({ t: requestedDurationSec - 0.08, holdRest: true });
        }
        continue;
      }
      if (track.part === "gaze") {
        if (!lastKey.position || lastKey.t >= requestedDurationSec) continue;
        track.keys.push({
          t: requestedDurationSec,
          position: [...lastKey.position],
          ...(lastKey.frame ? { frame: lastKey.frame } : {})
        });
        continue;
      }
      if (lastKey.holdRest) continue;
      const restKey = { t: requestedDurationSec, holdRest: true };
      if (lastKey.t >= requestedDurationSec) track.keys[track.keys.length - 1] = restKey;
      else track.keys.push(restKey);
    }

    // A vertical root trajectory represents a jump. Never leave the avatar
    // suspended at its final authored height: append a timed landing at the
    // captured floor level while preserving final X/Z and yaw.
    const rootTrack = validatedTracks.find(track => track.part === "root" && track.frame === "world");
    const floorY = Number(currentState?.avatar?.root?.position?.[1]);
    const finalRootKey = rootTrack?.keys.at(-1);
    if (rootTrack && Number.isFinite(floorY) && Array.isArray(finalRootKey?.position)
      && Math.abs(finalRootKey.position[1] - floorY) > 0.015) {
      let landingTime = Math.min(requestedDurationSec,
        Math.max(finalRootKey.t + 0.35, Math.min(requestedDurationSec, finalRootKey.t + 1.2)));
      if (landingTime <= finalRootKey.t) {
        const previousRootKey = rootTrack.keys[rootTrack.keys.length - 2];
        finalRootKey.t = Math.max(previousRootKey ? previousRootKey.t + 0.01 : 0,
          requestedDurationSec - 0.45);
        landingTime = requestedDurationSec;
      }
      const landingKey = {
        t: landingTime,
        position: [finalRootKey.position[0], floorY, finalRootKey.position[2]],
        ...(Number.isFinite(finalRootKey.yaw) ? { yaw: finalRootKey.yaw } : {})
      };
      rootTrack.keys.push(landingKey);
    }

    if (validatedTracks.length === 0) {
      return { ok: false, reason: "ActionPlan must contain at least one executable track" };
    }

    const validatedSpeech = [];
    if (Array.isArray(plan.speech)) {
      for (const sp of plan.speech) {
        if (sp && sp.text) {
          const requestedStart = Number(sp.startSec);
          const startSec = Math.max(0, Math.min(
            durationSec,
            Number.isFinite(requestedStart) ? requestedStart : 0
          ));
          validatedSpeech.push({
            startSec,
            text: String(sp.text),
            expression: this.ALLOWED_EXPRESSIONS.has(sp.expression)
              ? sp.expression : "neutral"
          });
        }
      }
    }

    return {
      ok: true,
      plan: {
        planId: plan.planId,
        baseStateSeq: Number(plan.baseStateSeq) || 0,
        durationSec,
        intent: plan.intent || "",
        posture: ["standing", "sitting"].includes(plan.posture) ? plan.posture : null,
        speech: validatedSpeech,
        tracks: validatedTracks,
        constraints: plan.constraints || { feetPlanted: true },
        onUnreachable: plan.onUnreachable || "project-and-report"
      }
    };
  }

  static _constrainHandReach(part, position, frame, state) {
    const avatar = state?.avatar;
    const root = avatar?.root;
    const side = part === "leftHand" ? "left" : "right";
    const shoulder = avatar?.landmarksWorld?.[side + "Shoulder"];
    const reach = Number(avatar?.limbs?.[side + "ArmReach"]);
    if (!root || !Array.isArray(root.position) || !Array.isArray(shoulder)
      || !Number.isFinite(reach) || reach <= 0 || frame === "bone") return position;

    const rootPosition = root.position.map(Number);
    if (!rootPosition.every(Number.isFinite)) return position;
    const yaw = Number(root.yawRad) || 0;
    const cosine = Math.cos(yaw);
    const sine = Math.sin(yaw);
    let world;
    if (frame === "world") {
      world = [...position];
    } else {
      const [x, y, z] = position;
      world = [
        rootPosition[0] + cosine * x + sine * z,
        rootPosition[1] + y,
        rootPosition[2] - sine * x + cosine * z
      ];
    }

    let dx = world[0] - shoulder[0];
    let dy = world[1] - shoulder[1];
    let dz = world[2] - shoulder[2];
    const distance = Math.hypot(dx, dy, dz);
    const workspaceRadius = Number(avatar?.handWorkspace?.[side]?.radius);
    const maxReach = Number.isFinite(workspaceRadius) && workspaceRadius > 0
      ? workspaceRadius : reach * 0.995;
    if (distance <= maxReach || distance < 1e-6) return position;

    const scale = maxReach / distance;
    world = [shoulder[0] + dx * scale, shoulder[1] + dy * scale, shoulder[2] + dz * scale];
    if (frame === "world") return world;

    dx = world[0] - rootPosition[0];
    dy = world[1] - rootPosition[1];
    dz = world[2] - rootPosition[2];
    return [cosine * dx - sine * dz, dy, sine * dx + cosine * dz];
  }
}
