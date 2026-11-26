import * as THREE from "three";
import { rootLocalPointToWorld } from "./CoordinateFrame.js";

export class ActionScheduler {
  constructor() {
    this.currentPlan = null;
    this.planStartTime = null; // in seconds
    this.onPlanCompleted = null;
    this.onSpeechTrigger = null;
    this.triggeredSpeech = new Set();
    this.speechHold = null;
    this.capturedInitialPositions = new Map();
    this.capturedInitialRotations = new Map();
    this.capturedInitialRootYaw = null;
  }

  enqueue(plan, currentTimeSec, initialBodyPositions = {}, initialBodyRotations = {}, initialRootYaw = null) {
    this._releaseSpeechAssets(this.currentPlan);
    this.currentPlan = plan;
    this.planStartTime = currentTimeSec;
    this.speechHold = null;
    this.triggeredSpeech.clear();
    this.capturedInitialPositions.clear();
    this.capturedInitialRotations.clear();
    this.capturedInitialRootYaw = Number.isFinite(Number(initialRootYaw)) ? Number(initialRootYaw) : null;

    if (initialBodyPositions) {
      for (const [part, pos] of Object.entries(initialBodyPositions)) {
        if (pos) {
          this.capturedInitialPositions.set(part, new THREE.Vector3().fromArray(pos));
        }
      }
    }
    if (initialBodyRotations) {
      for (const [part, rotation] of Object.entries(initialBodyRotations)) {
        if (Array.isArray(rotation) && rotation.length === 3 && rotation.every(Number.isFinite)) {
          this.capturedInitialRotations.set(part, [...rotation]);
        }
      }
    }
  }

  stop() {
    this._releaseSpeechAssets(this.currentPlan);
    this.currentPlan = null;
    this.planStartTime = null;
    this.speechHold = null;
    this.triggeredSpeech.clear();
    this.capturedInitialPositions.clear();
    this.capturedInitialRotations.clear();
    this.capturedInitialRootYaw = null;
  }

  sample(currentTimeSec, rig = null) {
    if (!this.currentPlan || this.planStartTime === null) {
      return { active: false, targets: {} };
    }
    if (this.capturedInitialRootYaw === null && rig?.avatar?.scene) {
      this.capturedInitialRootYaw = Number(rig.avatar.scene.rotation?.y) || 0;
    }

    if (this.speechHold?.finished) {
      this.planStartTime = currentTimeSec - this.speechHold.at;
      this.speechHold = null;
    }
    let elapsed = this.speechHold?.at ?? (currentTimeSec - this.planStartTime);
    const duration = this.currentPlan.durationSec;

    if (elapsed < 0) {
      return {
        active: true,
        planId: this.currentPlan.planId,
        elapsedSec: 0,
        progress: 0,
        targets: {}
      };
    }

    // 発話トリガー
    if (!this.speechHold && this.currentPlan.speech && this.onSpeechTrigger) {
      for (const sp of this.currentPlan.speech) {
        if (!this.triggeredSpeech.has(sp) && elapsed >= sp.startSec) {
          this.triggeredSpeech.add(sp);
          const playback = this.onSpeechTrigger({ ...sp });
          sp.audioUrl = null;
          if (sp.waitForEnd && playback?.then) {
            const hold = { at: sp.startSec, finished: false };
            this.speechHold = hold;
            elapsed = hold.at;
            const release = () => { hold.finished = true; };
            void Promise.resolve(playback).then(release, release);
            break;
          }
        }
      }
    }

    if (elapsed >= duration) {
      const finishedPlan = this.currentPlan;
      this._releaseSpeechAssets(finishedPlan);
      this.currentPlan = null;
      this.planStartTime = null;
      if (this.onPlanCompleted) {
        this.onPlanCompleted(finishedPlan);
      }
      return { active: false, targets: {}, completedPlanId: finishedPlan.planId };
    }

    const targets = {};
    if (this.currentPlan.posture) targets.posture = this.currentPlan.posture;

    const tracks = this.currentPlan.tracks;
    const authoredSteps = ["root", "leftFoot", "rightFoot"].every(part => tracks.some(track => track.part === part));
    for (const track of tracks) {
      if (track.part === "locomotion") {
        const key = track.keys.findLast(item => elapsed >= item.t);
        if (key && key.speed > 0) targets.locomotion = { speed: key.speed };
        continue;
      }
      if (track.part === "landmark") {
        const pointTarget = this._sampleTrack(track, elapsed, rig);
        if (pointTarget) {
          targets.landmarks ||= {};
          targets.landmarks[track.reference] = {
            position: pointTarget.position,
            frame: pointTarget.frame,
            blend: 1.0
          };
        }
        continue;
      }
      if (track.part === "expression") {
        const key = track.keys.findLast(item => elapsed >= item.t) || track.keys[0];
        if (key && (key.value || key.holdRest)) {
          targets.expression = {
            value: key.holdRest ? "neutral" : key.value,
            weight: Number.isFinite(key.weight) ? key.weight : 1.0
          };
        }
        continue;
      }
      if (["leftFingers", "rightFingers"].includes(track.part)) {
        const shape = this._sampleShapeTrack(track, elapsed);
        if (shape) targets[track.part] = shape;
        continue;
      }
      if (["hips", "chest", "head", "leftWrist", "rightWrist"].includes(track.part)) {
        const rotation = this._sampleRotationTrack(track, elapsed);
        if (rotation) {
          targets[track.part] = { rotation, frame: "rootLocal", blend: 1.0 };
        }
        continue;
      }
      const syncStep = authoredSteps && ["root", "leftFoot", "rightFoot"].includes(track.part);
      const targetPos = this._sampleTrack(track, elapsed, rig, syncStep);
      if (targetPos) {
        const target = {
          position: targetPos.position,
          frame: targetPos.frame,
          blend: 1.0,
          ...(targetPos.hold ? { hold: true } : {})
        };
        if (targetPos.requestedPosition) target.requestedPosition = targetPos.requestedPosition;
        if (track.part === "root") {
          const rotation = this._sampleRootRotationTrack(track, elapsed);
          const rawYaw = this._sampleYawTrack(track, elapsed);
          const baseYaw = track.frame === "rootLocal" ? (this.capturedInitialRootYaw ?? 0) : 0;
          const yaw = Number.isFinite(rawYaw) ? baseYaw + rawYaw : null;
          const targetYaw = Number.isFinite(yaw) ? yaw : rotation?.[1];
          if (Number.isFinite(targetYaw)) {
            target.yaw = targetYaw;
            const yawKeys = track.keys.filter(key => Number.isFinite(key.yaw));
            const turnKeys = yawKeys.length ? yawKeys
              : track.keys.filter(key => Array.isArray(key.rotation)).map(key => ({ t: key.t, yaw: key.rotation[1] }));
            target.fullTurn = turnKeys.some((key, index) => index > 0
              && Math.abs(key.yaw - turnKeys[index - 1].yaw) > Math.PI)
              || (turnKeys.length > 1
                && Math.abs(turnKeys[turnKeys.length - 1].yaw - turnKeys[0].yaw) > Math.PI * 1.5);
          }
          if (rotation) {
            target.rotation = rotation;
          }
        }
        targets[track.part] = target;
      }
    }

    return {
      active: true,
      planId: this.currentPlan.planId,
      elapsedSec: elapsed,
      progress: Math.min(1.0, elapsed / duration),
      locomotionStart: this.currentPlan.locomotionStart,
      locomotionEnd: this.currentPlan.locomotionEnd,
      locomotionDurationSec: this.currentPlan.locomotionDurationSec,
      targets
    };
  }

  _releaseSpeechAssets(plan) {
    if (!Array.isArray(plan?.speech) || typeof URL === "undefined") return;
    for (const speech of plan.speech) {
      if (!speech?.audioUrl) continue;
      URL.revokeObjectURL(speech.audioUrl);
      speech.audioUrl = null;
    }
  }

  _sampleShapeTrack(track, elapsed) {
    const keys = track.keys;
    const resolve = key => key.shape || (key.holdCurrent || key.holdRest ? "relaxed" : "relaxed");
    if (keys.length === 1 || elapsed <= keys[0].t) {
      const shape = resolve(keys[0]);
      return { fromShape: shape, toShape: shape, contactLandmark: keys[0].contactLandmark, mix: 1, blend: 1 };
    }
    for (let i = 0; i < keys.length - 1; i++) {
      const current = keys[i];
      const next = keys[i + 1];
      if (elapsed < current.t || elapsed > next.t) continue;
      const span = Math.max(Number.EPSILON, next.t - current.t);
      const u = THREE.MathUtils.clamp((elapsed - current.t) / span, 0, 1);
      const mix = u * u * (3 - 2 * u);
      return { fromShape: resolve(current), toShape: resolve(next), contactLandmark: next.contactLandmark ?? current.contactLandmark, mix, blend: 1 };
    }
    const last = keys.at(-1);
    const shape = resolve(last);
    return { fromShape: shape, toShape: shape, contactLandmark: last.contactLandmark, mix: 1, blend: 1 };
  }

  _sampleRotationTrack(track, elapsed) {
    const keys = track.keys;
    const resolve = key => {
      if (key.holdCurrent && this.capturedInitialRotations.has(track.part)) {
        return this.capturedInitialRotations.get(track.part);
      }
      if (key.holdRest) return [0, 0, 0];
      return key.rotation || [0, 0, 0];
    };
    if (elapsed <= keys[0].t) return resolve(keys[0]);
    const last = keys[keys.length - 1];
    if (elapsed >= last.t) return resolve(last);

    for (let i = 0; i < keys.length - 1; i++) {
      const k1 = keys[i];
      const k2 = keys[i + 1];
      if (elapsed < k1.t || elapsed > k2.t) continue;
      const k0 = i > 0 ? keys[i - 1] : k1;
      const k3 = i < keys.length - 2 ? keys[i + 2] : k2;
      const u = THREE.MathUtils.clamp(
        (elapsed - k1.t) / Math.max(Number.EPSILON, k2.t - k1.t), 0, 1
      );
      const r0 = resolve(k0);
      const r1 = resolve(k1);
      const r2 = resolve(k2);
      const r3 = resolve(k3);
      // Root positions are authored absolute waypoints. Cubic Catmull-Rom can
      // overshoot at jump landings and sharp turns, entering positions the
      // planner never specified. Keep the curve smooth and bounded instead.
      if (track.part === "root") {
        const eased = u * u * (3 - 2 * u);
        return r1.map((value, axis) => THREE.MathUtils.lerp(value, r2[axis], eased));
      }
      return r1.map((value, axis) => this._timedCatmullRom(
        r0[axis], value, r2[axis], r3[axis],
        k0.t, k1.t, k2.t, k3.t, u, k1, k2
      ));
    }
    return resolve(last);
  }

  _sampleYawTrack(track, elapsed) {
    const keys = track.keys.filter(key => Number.isFinite(key.yaw));
    if (!keys.length || elapsed < keys[0].t) return null;
    if (elapsed >= keys[keys.length - 1].t) return keys[keys.length - 1].yaw;

    for (let i = 0; i < keys.length - 1; i++) {
      const current = keys[i];
      const next = keys[i + 1];
      if (elapsed < current.t || elapsed > next.t) continue;
      const span = Math.max(Number.EPSILON, next.t - current.t);
      const u = THREE.MathUtils.clamp((elapsed - current.t) / span, 0, 1);
      const eased = u * u * (3 - 2 * u);
      const authoredDelta = next.yaw - current.yaw;
      // Keep explicit multi-turn changes (for example a full spin). Small
      // changes still take the shortest path across the -π/π boundary.
      const delta = Math.abs(authoredDelta) > Math.PI
        ? authoredDelta
        : Math.atan2(Math.sin(authoredDelta), Math.cos(authoredDelta));
      return current.yaw + delta * eased;
    }
    return keys[keys.length - 1].yaw;
  }

  _sampleRootRotationTrack(track, elapsed) {
    const keys = track.keys.filter(key => Array.isArray(key.rotation));
    if (!keys.length || elapsed < keys[0].t || elapsed > keys[keys.length - 1].t) return null;
    const resolve = key => key.rotation;
    if (elapsed <= keys[0].t) return resolve(keys[0]);
    if (elapsed >= keys[keys.length - 1].t) return resolve(keys[keys.length - 1]);
    for (let i = 0; i < keys.length - 1; i++) {
      const k1 = keys[i], k2 = keys[i + 1];
      if (elapsed < k1.t || elapsed > k2.t) continue;
      const k0 = i > 0 ? keys[i - 1] : k1;
      const k3 = i < keys.length - 2 ? keys[i + 2] : k2;
      const u = THREE.MathUtils.clamp((elapsed - k1.t) / Math.max(Number.EPSILON, k2.t - k1.t), 0, 1);
      return [0, 1, 2].map(axis => this._timedCatmullRom(
        k0.rotation[axis], k1.rotation[axis], k2.rotation[axis], k3.rotation[axis],
        k0.t, k1.t, k2.t, k3.t, u, k1, k2
      ));
    }
    return resolve(keys[keys.length - 1]);
  }

  _sampleTrack(track, elapsed, rig, syncStep = false) {
    const keys = track.keys;
    if (track.frame === "bone" && (!rig || !rig.getBone(track.reference))) return null;
    const resolveKey = key => {
      const resolved = this._resolveKeyPosition(key, track, rig);
      if (!resolved) return null;
      const requestedKey = Array.isArray(key.requestedPosition)
        ? { ...key, position: key.requestedPosition }
        : key;
      const requested = this._resolveKeyPosition(requestedKey, track, rig);
      return { ...resolved, requestedPosition: requested?.position ?? resolved.position };
    };
    if (keys.length === 1) {
      const r = resolveKey(keys[0]);
      return r ? { ...r, hold: Boolean(keys[0].holdCurrent || keys[0].holdRest) } : null;
    }

    if (elapsed <= keys[0].t) {
      const r = resolveKey(keys[0]);
      return r ? { ...r, hold: Boolean(keys[0].holdCurrent || keys[0].holdRest) } : null;
    }

    const lastKey = keys[keys.length - 1];
    if (elapsed >= lastKey.t) {
      const r = resolveKey(lastKey);
      return r ? { ...r, hold: Boolean(lastKey.holdCurrent || lastKey.holdRest) } : null;
    }

    // Catmull-Rom スプライン補間により、中間地点で速度が0にならず滑らかな連続軌道を生成
    for (let i = 0; i < keys.length - 1; i++) {
      const k1 = keys[i];
      const k2 = keys[i + 1];
      if (elapsed >= k1.t && elapsed <= k2.t) {
        const k0 = i > 0 ? keys[i - 1] : k1;
        const k3 = i < keys.length - 2 ? keys[i + 2] : k2;

        const span = Math.max(Number.EPSILON, k2.t - k1.t);
        const u = (elapsed - k1.t) / span;
        if (k2.swing) {
          const first = resolveKey(k1);
          const next = resolveKey(k2);
          const eased = u * u * (3 - 2 * u);
          const position = first.position.map((value, axis) => THREE.MathUtils.lerp(value, next.position[axis], eased));
          const stride = Math.hypot(next.position[0] - first.position[0], next.position[2] - first.position[2]);
          if (stride > 0.015) position[1] += Math.min(0.08, stride * 0.5) * Math.sin(Math.PI * eased);
          return { position, frame: first.frame };
        }
        if (syncStep) {
          // Use the same progress for pelvis and feet so opposing local
          // offsets keep the support foot still in world space.
          const first = resolveKey(k1);
          const next = resolveKey(k2);
          const eased = u * u * (3 - 2 * u);
          const interpolate = (a, b) => a.map((v, axis) => THREE.MathUtils.lerp(v, b[axis], eased));
          return {
            position: interpolate(first.position, next.position),
            requestedPosition: interpolate(first.requestedPosition, next.requestedPosition),
            frame: first.frame
          };
        }

        const p0 = this._resolveKeyPosition(k0, track, rig).position;
        const p1 = this._resolveKeyPosition(k1, track, rig).position;
        const p2 = this._resolveKeyPosition(k2, track, rig).position;
        const p3 = this._resolveKeyPosition(k3, track, rig).position;
        const q0 = resolveKey(k0).requestedPosition;
        const q1 = resolveKey(k1).requestedPosition;
        const q2 = resolveKey(k2).requestedPosition;
        const q3 = resolveKey(k3).requestedPosition;
        const t0 = k0.t;
        const t1 = k1.t;
        const t2 = k2.t;
        const t3 = k3.t;

        const interpPos = [
          this._timedCatmullRom(p0[0], p1[0], p2[0], p3[0], t0, t1, t2, t3, u, k1, k2),
          this._timedCatmullRom(p0[1], p1[1], p2[1], p3[1], t0, t1, t2, t3, u, k1, k2),
          this._timedCatmullRom(p0[2], p1[2], p2[2], p3[2], t0, t1, t2, t3, u, k1, k2)
        ];
        const requestedPosition = [
          this._timedCatmullRom(q0[0], q1[0], q2[0], q3[0], t0, t1, t2, t3, u, k1, k2),
          this._timedCatmullRom(q0[1], q1[1], q2[1], q3[1], t0, t1, t2, t3, u, k1, k2),
          this._timedCatmullRom(q0[2], q1[2], q2[2], q3[2], t0, t1, t2, t3, u, k1, k2)
        ];

        const isPassiveHold = Boolean(
          (k1.holdCurrent || k1.holdRest) && (k2.holdCurrent || k2.holdRest)
        );
        return {
          position: interpPos,
          requestedPosition,
          frame: "rootLocal",
          ...(isPassiveHold ? { hold: true } : {})
        };
      }
    }

    return resolveKey(lastKey);
  }

  _timedCatmullRom(p0, p1, p2, p3, t0, t1, t2, t3, u, startKey = null, endKey = null) {
    const dt01 = Math.max(Number.EPSILON, t1 - t0);
    const dt12 = Math.max(Number.EPSILON, t2 - t1);
    const dt23 = Math.max(Number.EPSILON, t3 - t2);
    let tangent1 = startKey?.holdCurrent || startKey?.holdRest
      ? 0 : ((p2 - p0) / (dt01 + dt12)) * dt12;
    let tangent2 = endKey?.holdCurrent || endKey?.holdRest
      ? 0 : ((p3 - p1) / (dt12 + dt23)) * dt12;

    // Limit neighboring tangents to the segment direction. A final coordinate
    // clamp prevents overshoot by flattening the curve abruptly; a monotone
    // Hermite limiter keeps the path inside the waypoint interval while
    // preserving a continuous velocity at the waypoint.
    const delta = p2 - p1;
    if (Math.abs(delta) < 1e-9) {
      tangent1 = 0;
      tangent2 = 0;
    } else {
      if (tangent1 * delta < 0) tangent1 = 0;
      if (tangent2 * delta < 0) tangent2 = 0;
      const alpha = tangent1 / delta;
      const beta = tangent2 / delta;
      const tangentMagnitude = alpha * alpha + beta * beta;
      if (tangentMagnitude > 9) {
        const limiter = 3 / Math.sqrt(tangentMagnitude);
        tangent1 *= limiter;
        tangent2 *= limiter;
      }
    }
    const u2 = u * u;
    const u3 = u2 * u;
    return (2 * u3 - 3 * u2 + 1) * p1
      + (u3 - 2 * u2 + u) * tangent1
      + (-2 * u3 + 3 * u2) * p2
      + (u3 - u2) * tangent2;
  }

  _resolveKeyPosition(key, track, rig) {
    const keyFrame = key.frame ?? track.frame;
    const capturePart = track.part === "landmark" ? `landmark:${track.reference}` : track.part;
    if (key.holdCurrent && this.capturedInitialPositions.has(capturePart)) {
      const p = this.capturedInitialPositions.get(capturePart);
      if (track.part === "root") {
        const root = rig?.avatar?.scene;
        const parentLocal = root?.parent
          ? root.parent.worldToLocal(new THREE.Vector3(p.x, p.y, p.z))
          : new THREE.Vector3(p.x, p.y, p.z);
        return { position: parentLocal.toArray(), frame: "rootLocal" };
      }
      return { position: [p.x, p.y, p.z], frame: "rootLocal" };
    }

    if (key.holdRest && this.capturedInitialPositions.has(capturePart)) {
      const p = this.capturedInitialPositions.get(capturePart);
      if (track.part === "root") {
        const root = rig?.avatar?.scene;
        const parentLocal = root?.parent
          ? root.parent.worldToLocal(new THREE.Vector3(p.x, p.y, p.z))
          : new THREE.Vector3(p.x, p.y, p.z);
        return { position: parentLocal.toArray(), frame: "rootLocal" };
      }
      return { position: [p.x, p.y, p.z], frame: "rootLocal" };
    }

    if (key.position && track.part === "landmark" && track.frame === "relative") {
      const scene = rig?.avatar?.scene;
      const referenceWorld = rig?.getLandmarkWorldPosition(track.relativeTo, new THREE.Vector3());
      if (!scene || !referenceWorld) return null;
      scene.updateMatrixWorld(true);
      const originWorld = scene.getWorldPosition(new THREE.Vector3());
      const offsetWorld = scene.localToWorld(new THREE.Vector3(...key.position)).sub(originWorld);
      const targetWorld = referenceWorld.add(offsetWorld);
      return { position: scene.worldToLocal(targetWorld).toArray(), frame: "rootLocal" };
    }

    if (key.position) {
      if (keyFrame === "bone" && track.reference && rig) {
        // Apply the offset in the reference bone's oriented frame, then
        // convert that world point to rootLocal for the body solver.
        const refWorld = rig.getBoneWorldPosition(track.reference, new THREE.Vector3());
        const refRotation = rig.getBoneWorldQuaternion(track.reference, new THREE.Quaternion());
        if (!refWorld || !refRotation) {
          return null;
        }
        refWorld.add(new THREE.Vector3(...key.position).applyQuaternion(refRotation));
        const refLocal = rig.avatar?.scene ? rig.avatar.scene.worldToLocal(refWorld) : refWorld;
        return {
          position: refLocal.toArray(),
          frame: "rootLocal"
        };
      }

      if (track.part === "root" && keyFrame === "world") {
        const root = rig?.avatar?.scene;
        const worldPosition = new THREE.Vector3().fromArray(key.position);
        const parentLocal = root?.parent ? root.parent.worldToLocal(worldPosition) : worldPosition;
        return { position: parentLocal.toArray(), frame: "rootLocal" };
      }

      if (track.part === "root" && keyFrame === "rootLocal") {
        // Convert character-local root offset into world space anchored at the
        // plan's starting root pose so rootLocal travel moves relative to where
        // the character stood and faced when the plan began.
        const root = rig?.avatar?.scene;
        const startPosVec = this.capturedInitialPositions.get("root");
        const startPos = startPosVec
          ? [startPosVec.x, startPosVec.y, startPosVec.z]
          : root ? root.getWorldPosition(new THREE.Vector3()).toArray() : [0, 0, 0];
        const startYaw = this.capturedInitialRootYaw ?? (Number(root?.rotation?.y) || 0);
        const worldArr = rootLocalPointToWorld(key.position, startPos, startYaw);
        const worldPosition = new THREE.Vector3().fromArray(worldArr);
        const parentLocal = root?.parent ? root.parent.worldToLocal(worldPosition) : worldPosition;
        return { position: parentLocal.toArray(), frame: "rootLocal" };
      }

      if (keyFrame === "world" && rig?.avatar?.scene) {
        // world座標を rootLocal に統一変換
        const wPos = new THREE.Vector3().fromArray(key.position);
        const lPos = rig.avatar.scene.worldToLocal(wPos);
        return { position: [lPos.x, lPos.y, lPos.z], frame: "rootLocal" };
      }

      return { position: [...key.position], frame: "rootLocal" };
    }

    return { position: [0, 1, 0], frame: "rootLocal" };
  }
}
