import { gestureHandDirection, getContactPoint } from "./RequestedBodyAction.js";
import * as THREE from "three";
import { smoothDampQuat } from "./SpringDamper.js";

export class WholeBodySolver {
  constructor(rig) {
    this.rig = rig;
    this._targetWorld = new THREE.Vector3();
    this._requestedTargetWorld = new THREE.Vector3();
    this._targetRel = new THREE.Vector3();
    this._targetRelAvatar = new THREE.Vector3();
    this._spineTargetLocal = new THREE.Vector3();
    this._targetDir = new THREE.Vector3();
    this._solvedTargetWorld = new THREE.Vector3();
    this._avatarWorldRotation = new THREE.Quaternion();
    this._avatarInverseRotation = new THREE.Quaternion();
    this._shoulderWorld = new THREE.Vector3();
    this._spineWorld = new THREE.Vector3();
    this._hipsWorld = new THREE.Vector3();
    this._torsoBottom = new THREE.Vector3();
    this._torsoTop = new THREE.Vector3();
    this._torsoAxis = new THREE.Vector3();
    this._torsoClosest = new THREE.Vector3();
    this._torsoDelta = new THREE.Vector3();
    this._torsoSide = new THREE.Vector3();
    this._headWorld = new THREE.Vector3();
    this._gazeDir = new THREE.Vector3();
    this._jointWorld = new THREE.Vector3();
    this._effectorWorld = new THREE.Vector3();
    this._fromDirection = new THREE.Vector3();
    this._toDirection = new THREE.Vector3();
    this._jointWorldRotation = new THREE.Quaternion();
    this._parentWorldRotation = new THREE.Quaternion();
    this._worldCorrection = new THREE.Quaternion();
    this._desiredLocalRotation = new THREE.Quaternion();
    this._poleRotationAxis = new THREE.Vector3();

    // 肘のポール方向を滑らかに保持する内部ステート（不連続反転の防止）
    const rootRotation = rig.avatar?.scene?.getWorldQuaternion(new THREE.Quaternion()) ?? new THREE.Quaternion();
    this._currentPole = {};
    for (const [side, fallback] of [
      ["left", [-0.5, -0.8, -0.3]],
      ["right", [0.5, -0.8, -0.3]]
    ]) {
      this._currentPole[side] = (rig.armLengths.get(side)?.bendDirection?.clone()
        ?? new THREE.Vector3(...fallback).normalize()).applyQuaternion(rootRotation).normalize();
    }

    this._angularVels = new Map();

    // Hybrid Mocap+IK blending state (prevents per-frame mocap overwrite from fighting IK)
    this._armIkBlend = { left: 0, right: 0 };
    this._lastIkArmQuats = { left: {}, right: {} };
    this._forearmRollSmoothed = { left: 0, right: 0 };
    this._hipsOffsetSmoothed = new THREE.Vector3();
    this._spineAddSmoothed = new THREE.Quaternion();
    this._chestAddSmoothed = new THREE.Quaternion();
    this._neckAddSmoothed = new THREE.Quaternion();
    this._headAddSmoothed = new THREE.Quaternion();
    this._fingerCurlSmoothed = {
      left: [0.24, 0.22, 0.28, 0.34, 0.40],
      right: [0.24, 0.22, 0.28, 0.34, 0.40]
    };
  }

  setRig(rig) {
    this.rig = rig;
    this._angularVels.clear();
    this._armIkBlend = { left: 0, right: 0 };
    this._lastIkArmQuats = { left: {}, right: {} };
    this._forearmRollSmoothed = { left: 0, right: 0 };
    this._hipsOffsetSmoothed.set(0, 0, 0);
    this._spineAddSmoothed.identity();
    this._chestAddSmoothed.identity();
    this._neckAddSmoothed.identity();
    this._headAddSmoothed.identity();
    this._fingerCurlSmoothed = {
      left: [0.24, 0.22, 0.28, 0.34, 0.40],
      right: [0.24, 0.22, 0.28, 0.34, 0.40]
    };
    const rootRotation = rig?.avatar?.scene?.getWorldQuaternion(new THREE.Quaternion()) ?? new THREE.Quaternion();
    for (const side of ["left", "right"]) {
      const calibrated = rig?.armLengths.get(side)?.bendDirection;
      if (calibrated) this._currentPole[side].copy(calibrated).applyQuaternion(rootRotation).normalize();
    }
  }

  solve(targets, worldState, dt, locomotionActive = false, options = {}) {
    if (!this.rig || !this.rig.avatar) return {};

    const results = { unreachable: [], armTracking: [] };
    const isSitting = targets.posture === "sitting" || Number.isFinite(targets.hips?.height);
    const mocapBaseActive = Boolean(options?.mocapBaseActive) && !isSitting;

    // 0. Posture / Sitting height & Subconscious Balance Reflex (Null-space)
    if (isSitting) {
      this._solveSittingPosture(targets, dt);
    } else {
      this._solveBalanceCompensation(targets, dt, locomotionActive, mocapBaseActive);
    }

    // 1. Hips/chest posture must be applied before arm IK so the shoulders
    // move first and the hand solver can compensate for the changed torso.
    const hipsRotation = targets.hips;
    if (hipsRotation?.rotation) this._applyBodyRotation("hips", hipsRotation, dt, null, mocapBaseActive ? this.rig.getBone("hips")?.quaternion : null);
    const spineCooperation = this._solveSpineCooperation(targets, dt, !targets.chest?.rotation, mocapBaseActive);
    const chestRotation = targets.chest;
    if (chestRotation?.rotation) {
      if (mocapBaseActive) {
        const chestBone = this.rig.getBone("chest");
        if (chestBone) {
          const [pitch, yaw, roll] = chestRotation.rotation;
          const desiredAdd = new THREE.Quaternion().setFromEuler(new THREE.Euler(
            pitch + (spineCooperation?.pitch || 0),
            yaw + (spineCooperation?.yaw || 0),
            roll + (spineCooperation?.roll || 0),
            "YXZ"
          ));
          const blend = (1 - Math.exp(-8 * dt)) * THREE.MathUtils.clamp(chestRotation.blend ?? 0.85, 0, 1);
          this._chestAddSmoothed.slerp(desiredAdd, blend);
          chestBone.quaternion.multiply(this._chestAddSmoothed);
        }
      } else {
        this._applyBodyRotation("chest", chestRotation, dt, spineCooperation);
      }
    } else if (mocapBaseActive) {
      this._chestAddSmoothed.slerp(new THREE.Quaternion(), 1 - Math.exp(-7 * dt));
      const chestBone = this.rig.getBone("chest");
      if (chestBone) chestBone.quaternion.multiply(this._chestAddSmoothed);
    } else if (!targets.leftHand && !targets.rightHand && !isSitting && !locomotionActive) {
      // Ensure spine & chest settle smoothly to rest pose when idle (prevents drift)
      const idleBlend = 1 - Math.exp(-6 * dt);
      for (const part of ["spine", "chest", "upperChest"]) {
        const bone = this.rig.getBone(part);
        const rest = this.rig.getRestRotation(part);
        if (bone && rest) bone.quaternion.slerp(rest, idleBlend);
      }
    }

    // 2. 左右腕の自然な全身協調IK（鎖骨・上腕・前腕・手首）
    // When mocapBaseActive is true, snapshot the mocap arm pose, solve IK from the
    // persistent IK pose (so multi-frame damping works cleanly), and blend smoothly
    // between mocap and IK on activate/release.
    const armPartSuffixes = ["Shoulder", "UpperArm", "LowerArm", "Hand"];
    const mocapArmSnapshot = { left: null, right: null };
    for (const side of ["left", "right"]) {
      const targetConfig = targets[side + "Hand"];
      if (mocapBaseActive) {
        mocapArmSnapshot[side] = {};
        for (const suf of armPartSuffixes) {
          const b = this.rig.getBone(side + suf);
          if (b) mocapArmSnapshot[side][suf] = b.quaternion.clone();
        }
      }

      if (targetConfig) {
        if (mocapBaseActive) {
          this._armIkBlend[side] += (1 - this._armIkBlend[side]) * (1 - Math.exp(-11 * dt));
          for (const suf of armPartSuffixes) {
            const b = this.rig.getBone(side + suf);
            const prevIk = this._lastIkArmQuats[side][suf];
            if (b && prevIk) b.quaternion.copy(prevIk);
          }
          this.rig.avatar?.scene?.updateMatrixWorld(true);
        }
        const fingers = targets[side + "Fingers"];
        const task = this._gestureHandTask(side, fingers);
        const contactTarget = this._contactHandTarget(side, targetConfig, task);
        const res = this._solveArm(side, contactTarget, dt, targets[side + "ElbowHint"], task);
        results.armTracking.push({ part: side + "Hand", ...res });
        if (!res.reachable) {
          results.unreachable.push({ part: side + "Hand", ...res });
        }
      } else if (mocapBaseActive) {
        this._armIkBlend[side] += (0 - this._armIkBlend[side]) * (1 - Math.exp(-6 * dt));
        if (this._armIkBlend[side] > 0.005) {
          for (const suf of armPartSuffixes) {
            const b = this.rig.getBone(side + suf);
            const prevIk = this._lastIkArmQuats[side][suf];
            const mocapQ = mocapArmSnapshot[side]?.[suf];
            if (b && prevIk && mocapQ) {
              b.quaternion.copy(mocapQ).slerp(prevIk, this._armIkBlend[side]);
            }
          }
        }
      } else {
        // Unoccupied arm performs natural FK walk swing during locomotion,
        // or subconscious counter-balance & relaxed idle pose when standing.
        if (locomotionActive && targets.walkArmSwing) {
          this._applyWalkArmSwing(side, targets.walkArmSwing, targets[side + "Wrist"], dt, targets);
        } else if (!locomotionActive) {
          this._applyIdleArmPose(side, targets[side + "Wrist"], dt, targets);
        }
      }
    }

    // Wrist orientation is independent of hand position. Apply forearm pronation/supination
    // to LowerArm (radioulnar axis) and 2-DoF flexion/deviation ONLY to Hand (no wrist twist).
    for (const side of ["left", "right"]) {
      const wristConfig = targets[side + "Wrist"];
      if (wristConfig?.rotation && (!mocapBaseActive || targets[side + "Hand"] || this._armIkBlend[side] > 0.05)) {
        this._applyWristRotation(side, wristConfig, dt);
      } else {
        this._forearmRollSmoothed[side] += (0 - this._forearmRollSmoothed[side]) * (1 - Math.exp(-10 * dt));
      }
      const fingers = targets[side + "Fingers"];
      if (targets[side + "Hand"] && fingers) this._aimGestureHand(side, fingers, dt);
      if (!mocapBaseActive || fingers || targets[side + "Hand"]) {
        this._solveFingerPose(side, fingers, dt);
      }
    }

    // Post-solve self-collision guard & mocap-IK blend finalization
    for (const side of ["left", "right"]) {
      if (targets[side + "Hand"]) {
        this._enforcePostSolveArmCollision(side, dt);
        if (mocapBaseActive) {
          for (const suf of armPartSuffixes) {
            const b = this.rig.getBone(side + suf);
            if (b) {
              this._lastIkArmQuats[side][suf] = b.quaternion.clone();
              const mocapQ = mocapArmSnapshot[side]?.[suf];
              if (mocapQ && this._armIkBlend[side] < 0.995) {
                b.quaternion.copy(mocapQ).slerp(this._lastIkArmQuats[side][suf], this._armIkBlend[side]);
              }
            }
          }
        }
      }
    }

    // 3. 視線 (gaze) と頭部・首の協調回旋
    const gazeConfig = targets["gaze"];
    const gazeHeadOffset = gazeConfig ? this._solveGaze(gazeConfig, dt, mocapBaseActive) : null;

    if (gazeHeadOffset || targets.head?.rotation) {
      const headTarget = targets.head?.rotation ? targets.head : { rotation: [0, 0, 0], blend: 1 };
      if (mocapBaseActive) {
        const headBone = this.rig.getBone("head");
        if (headBone) {
          const [pitch, yaw, roll] = headTarget.rotation;
          const desiredAdd = new THREE.Quaternion().setFromEuler(new THREE.Euler(
            pitch + (gazeHeadOffset?.pitch || 0),
            yaw + (gazeHeadOffset?.yaw || 0),
            roll + (gazeHeadOffset?.roll || 0),
            "YXZ"
          ));
          const blend = (1 - Math.exp(-9 * dt)) * THREE.MathUtils.clamp(headTarget.blend ?? 1, 0, 1);
          this._headAddSmoothed.slerp(desiredAdd, blend);
          headBone.quaternion.multiply(this._headAddSmoothed);
        }
      } else {
        this._applyBodyRotation("head", headTarget, dt, gazeHeadOffset);
      }
    } else if (mocapBaseActive) {
      this._headAddSmoothed.slerp(new THREE.Quaternion(), 1 - Math.exp(-7 * dt));
      const headBone = this.rig.getBone("head");
      if (headBone) headBone.quaternion.multiply(this._headAddSmoothed);
    } else {
      const idleHeadBlend = 1 - Math.exp(-6 * dt);
      for (const part of ["neck", "head"]) {
        const bone = this.rig.getBone(part);
        const rest = this.rig.getRestRotation(part);
        if (bone && rest) bone.quaternion.slerp(rest, idleHeadBlend);
      }
    }

    // Explicit landmark goals take precedence over gaze/posture rotations.
    // Solve the head/neck/spine chain with bounded CCD so the virtual skull-top
    // anchor can move relative to the torso while preserving joint limits.
    for (const [pointName, config] of Object.entries(targets.landmarks || {})) {
      if (pointName === "headTop" && config?.position) {
        results.landmarkTracking ||= [];
        results.landmarkTracking.push({ point: pointName, ...this._solveHeadTop(config, dt) });
      }
    }

    // 4. 足の接地制約 (feetPlanted)
    for (const side of ["left", "right"]) {
      const footTarget = targets[side + "Foot"];
      if (footTarget?.position) this._solveLegFoot(side, footTarget, targets[side + "KneeHint"], dt, options.authoredSteps || locomotionActive);
    }
    if (!mocapBaseActive) {
      this._enforceFootPlacement(dt, locomotionActive, targets);
    }

    for (const tracking of results.armTracking) {
      const side = tracking.part.startsWith("left") ? "left" : "right";
      const task = this._gestureHandTask(side, targets[side + "Fingers"]);
      if (!task?.landmark || task.weight < 0.99) continue;
      const point = getContactPoint(this.rig, side, task.landmark);
      const fingertip = this.rig.getBoneWorldPosition(side + "IndexDistal");
      const preceding = this.rig.getBoneWorldPosition(side + "IndexIntermediate");
      if (!point || !fingertip || !preceding) continue;
      const scene = this.rig.avatar.scene;
      scene.localToWorld(point);
      fingertip.addScaledVector(fingertip.clone().sub(preceding), 0.58);
      tracking.contactError = fingertip.distanceTo(point);
      tracking.contactLandmark = task.landmark;
    }

    return results;
  }

  _solveBalanceCompensation(targets, dt, locomotionActive, mocapBaseActive = false) {
    const hipsBone = this.rig.getBone("hips");
    const hipsRestPos = this.rig.getRestPosition("hips");
    if (!hipsBone || !hipsRestPos) return;

    const desiredOffset = new THREE.Vector3();
    const root = this.rig.avatar?.scene;
    let shiftX = 0;
    let shiftZ = 0;
    let handWeight = 0;

    // Counter-balance Center of Mass when AI reaches hands outward/forward
    for (const side of ["left", "right"]) {
      const hand = targets[side + "Hand"];
      if (!hand?.position) continue;
      this._spineTargetLocal.fromArray(hand.position);
      if (hand.frame !== "rootLocal" && root) root.worldToLocal(this._spineTargetLocal);
      // Reach forward (-Z) -> shift pelvis slightly backward (+Z) to keep CoM over feet
      shiftZ += THREE.MathUtils.clamp(-this._spineTargetLocal.z * 0.08, -0.04, 0.05);
      // Reach sideways (+/-X) -> shift pelvis slightly opposite (-/+X)
      shiftX += THREE.MathUtils.clamp(-this._spineTargetLocal.x * 0.06, -0.035, 0.035);
      handWeight++;
    }

    if (Array.isArray(targets.hips?.offsetLocal)) {
      desiredOffset.x += targets.hips.offsetLocal[0] || 0;
      desiredOffset.y += targets.hips.offsetLocal[1] || 0;
      desiredOffset.z += targets.hips.offsetLocal[2] || 0;
    } else if (handWeight > 0) {
      desiredOffset.x += shiftX / handWeight;
      desiredOffset.z += shiftZ / handWeight;
    }
    // Standing weight transfer remains active with mocap and follower offsets.
    if (!locomotionActive) {
      desiredOffset.x += targets.unconsciousWeightShift ?? 0;
    }

    const blend = 1 - Math.exp(-8 * dt);
    if (mocapBaseActive) {
      // Preserve mocap's organic hips motion and add subtle counter-balance offset on top
      this._hipsOffsetSmoothed.lerp(desiredOffset, blend);
      hipsBone.position.add(this._hipsOffsetSmoothed);
    } else {
      const desiredPos = hipsRestPos.clone().add(desiredOffset);
      hipsBone.position.lerp(desiredPos, blend);
      if (!targets.hips?.rotation && !locomotionActive) {
        const hipsRestRot = this.rig.getRestRotation("hips");
        const tiltRoll = THREE.MathUtils.clamp(-(desiredPos.x - hipsRestPos.x) * 1.2, -0.06, 0.06);
        const tiltPitch = THREE.MathUtils.clamp((desiredPos.z - hipsRestPos.z) * 0.9, -0.05, 0.05);
        const counterRot = hipsRestRot.multiply(
          new THREE.Quaternion().setFromEuler(new THREE.Euler(tiltPitch, 0, tiltRoll, "YXZ"))
        );
        hipsBone.quaternion.slerp(counterRot, blend);
      }
    }
    this.rig.avatar?.scene?.updateMatrixWorld(true);
  }

  _applyIdleArmPose(side, wristTarget, dt, targets = {}) {
    const sign = side === "left" ? -1 : 1;
    const weight = 1 - Math.exp(-8 * dt);

    // Null-space counter-balance: if the opposite arm is reaching high/forward,
    // subtly swing this unoccupied arm slightly back & outward for natural balance.
    const otherSide = side === "left" ? "right" : "left";
    const otherHand = targets[otherSide + "Hand"];
    let counterPitch = 0;
    let counterOutward = 0;
    if (otherHand?.position) {
      const root = this.rig.avatar?.scene;
      this._spineTargetLocal.fromArray(otherHand.position);
      if (otherHand.frame !== "rootLocal" && root) root.worldToLocal(this._spineTargetLocal);
      const reachForward = THREE.MathUtils.clamp(-this._spineTargetLocal.z, 0, 0.6);
      const reachHigh = THREE.MathUtils.clamp(this._spineTargetLocal.y - 1.1, 0, 0.6);
      counterPitch = (reachForward * 0.25 + reachHigh * 0.22); // swing slightly back
      counterOutward = reachHigh * 0.14;
    }

    const breathShoulder = Math.sin(performance.now() * 0.0021) * 0.012;
    const pose = [
      [side + "Shoulder", [0, sign * 0.01, sign * (-0.04 + breathShoulder)], "XYZ"],
      [side + "UpperArm", [-0.05 + counterPitch, sign * 0.04, -sign * (1.46 - counterOutward)], "ZYX"],
      [side + "LowerArm", [0.06, sign * (0.16 - counterPitch * 0.2), 0], "YZX"],
      [side + "Hand", [0, 0, -sign * 0.05], "XYZ"]
    ];
    for (const [name, angles, order] of pose) {
      if (name.endsWith("Hand") && wristTarget?.rotation) continue;
      const bone = this.rig.getBone(name);
      if (!bone) continue;
      const target = this.rig.getRestRotation(name).multiply(
        new THREE.Quaternion().setFromEuler(new THREE.Euler(...angles, order))
      );
      bone.quaternion.slerp(target, weight);
    }

    // Relaxed natural finger curl when no explicit finger shape is active
    if (!targets?.[side + "Fingers"]) {
      for (const [finger, baseCurl] of [["Index", 0.16], ["Middle", 0.22], ["Ring", 0.28], ["Little", 0.34]]) {
        for (const [seg, ratio] of [["Proximal", 0.8], ["Intermediate", 1.0], ["Distal", 0.7]]) {
          const fBone = this.rig.getBone(`${side}${finger}${seg}`);
          if (!fBone) continue;
          const rest = this.rig.getRestRotation(`${side}${finger}${seg}`);
          const curlQ = rest.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, -sign * baseCurl * ratio, "XYZ")));
          fBone.quaternion.slerp(curlQ, weight * 0.6);
        }
      }
    }
  }

  _applyWalkArmSwing(side, walkArmSwing, wristTarget, dt, targets = {}) {
    const sign = side === "left" ? -1 : 1;
    const weight = 1 - Math.exp(-12 * dt);
    const phase = Number(walkArmSwing?.[side]) || 0; // +1 = swing forward (-Z), -1 = swing back (+Z)
    const amp = THREE.MathUtils.clamp(Number(walkArmSwing?.amplitude) || 0, 0, 1.25);

    const upperForward = 0.04 + phase * 0.48 * amp;
    const upperDown = 1.40 - Math.abs(phase) * 0.04 * amp;
    const upperTwist = -0.06 + phase * 0.06 * amp;
    const elbowBend = 0.24 + Math.max(0, phase) * 0.36 * amp + Math.max(0, -phase) * 0.05 * amp;
    const shoulderForward = phase * 0.06 * amp;

    const pose = [
      [side + "Shoulder", [0, sign * shoulderForward, -sign * 0.03], "XYZ"],
      [side + "UpperArm", [upperTwist, sign * upperForward, -sign * upperDown], "ZYX"],
      [side + "LowerArm", [0.05, sign * elbowBend, 0], "YZX"],
      [side + "Hand", [0.04, 0, -sign * (0.04 + phase * 0.05 * amp)], "XYZ"]
    ];
    for (const [name, angles, order] of pose) {
      if (name.endsWith("Hand") && wristTarget?.rotation) continue;
      const bone = this.rig.getBone(name);
      if (!bone) continue;
      const target = this.rig.getRestRotation(name).multiply(
        new THREE.Quaternion().setFromEuler(new THREE.Euler(...angles, order))
      );
      bone.quaternion.slerp(target, weight);
    }

    if (!targets?.[side + "Fingers"]) {
      for (const [finger, baseCurl] of [["Index", 0.20], ["Middle", 0.26], ["Ring", 0.32], ["Little", 0.38]]) {
        for (const [seg, ratio] of [["Proximal", 0.8], ["Intermediate", 1.0], ["Distal", 0.7]]) {
          const fBone = this.rig.getBone(`${side}${finger}${seg}`);
          if (!fBone) continue;
          const rest = this.rig.getRestRotation(`${side}${finger}${seg}`);
          const curlQ = rest.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, -sign * baseCurl * ratio, "XYZ")));
          fBone.quaternion.slerp(curlQ, weight * 0.6);
        }
      }
    }
  }

  _solveHeadTop(config, dt) {
    const scene = this.rig.avatar?.scene;
    const point = this.rig.getLandmarkWorldPosition("headTop", new THREE.Vector3());
    const joints = ["head", "neck", "upperChest", "chest", "spine"]
      .map(name => ({ name, bone: this.rig.getBone(name), limits: name === "head" ? [0.42, 0.5, 0.32]
        : name === "neck" ? [0.28, 0.32, 0.22] : [0.16, 0.18, 0.14] }))
      .filter(item => item.bone);
    if (!scene || !point || !joints.length) return { reachable: false, error: null };
    scene.updateMatrixWorld(true);
    const target = new THREE.Vector3(...config.position);
    if (config.frame === "rootLocal") scene.localToWorld(target);
    const startError = point.distanceTo(target);
    const blend = THREE.MathUtils.clamp(config.blend ?? 1, 0, 1);
    const step = (1 - Math.exp(-7 * dt)) * blend;
    for (let iteration = 0; iteration < 3; iteration++) {
      for (const { bone, name, limits } of joints) {
        scene.updateMatrixWorld(true);
        this.rig.getLandmarkWorldPosition("headTop", point);
        bone.getWorldPosition(this._jointWorld);
        this._fromDirection.subVectors(point, this._jointWorld);
        this._toDirection.subVectors(target, this._jointWorld);
        if (this._fromDirection.lengthSq() < 1e-8 || this._toDirection.lengthSq() < 1e-8) continue;
        this._worldCorrection.setFromUnitVectors(this._fromDirection.normalize(), this._toDirection.normalize());
        bone.getWorldQuaternion(this._jointWorldRotation);
        this._jointWorldRotation.premultiply(this._worldCorrection);
        bone.parent.getWorldQuaternion(this._parentWorldRotation).invert();
        this._desiredLocalRotation.copy(this._parentWorldRotation).multiply(this._jointWorldRotation);
        const rest = this.rig.getRestRotation(name);
        const relative = rest.clone().invert().multiply(this._desiredLocalRotation);
        const euler = new THREE.Euler().setFromQuaternion(relative, "YXZ");
        euler.x = THREE.MathUtils.clamp(euler.x, -limits[0], limits[0]);
        euler.y = THREE.MathUtils.clamp(euler.y, -limits[1], limits[1]);
        euler.z = THREE.MathUtils.clamp(euler.z, -limits[2], limits[2]);
        const limited = rest.clone().multiply(new THREE.Quaternion().setFromEuler(euler));
        bone.quaternion.slerp(limited, step);
      }
    }
    scene.updateMatrixWorld(true);
    this.rig.getLandmarkWorldPosition("headTop", point);
    const error = point.distanceTo(target);
    return { reachable: error < 0.06, error, initialError: startError,
      targetWorld: target.toArray(), actualWorld: point.toArray() };
  }

  _applyBodyRotation(part, config, dt, additiveRotation = null, baseRotationOverride = null) {
    const bone = this.rig.getBone(part);
    if (!bone) return;
    const [pitch, yaw, roll] = config.rotation;
    const offset = new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, yaw, roll, "YXZ"));
    const target = baseRotationOverride ? baseRotationOverride.clone() : this.rig.getRestRotation(part);
    if (additiveRotation) {
      target.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(
        additiveRotation.pitch,
        additiveRotation.yaw,
        additiveRotation.roll,
        "YXZ"
      )));
    }
    target.multiply(offset);
    const blend = THREE.MathUtils.clamp(config.blend ?? 1, 0, 1);
    const smoothTime = part === "head" ? 0.14 : (part === "hips" ? 0.18 : 0.22);
    let vel = this._angularVels.get(part);
    if (!vel) {
      vel = new THREE.Vector3();
      this._angularVels.set(part, vel);
    }
    smoothDampQuat(bone.quaternion, target, vel, smoothTime / Math.max(0.25, blend), dt);
  }

  _applyWristRotation(side, config, dt) {
    const hand = this.rig.getBone(side + "Hand");
    const lowerArm = this.rig.getBone(side + "LowerArm");
    if (!hand) return;

    // Anatomical separation:
    // 1. Axial twist (pronation/supination: +/-85 deg = +/-1.48 rad) happens in the FOREARM
    //    (radius crossing ulna along lowerRestDirection), NEVER at the wrist joint.
    // 2. The wrist joint (Hand) has strictly 2 DoFs: flexion/extension (pitch) and radial/ulnar deviation (yaw).
    const pitch = THREE.MathUtils.clamp(config.rotation[0] ?? 0, -1.22, 1.31);
    const yaw = THREE.MathUtils.clamp(config.rotation[1] ?? 0, -0.35, 0.61);
    const forearmRoll = THREE.MathUtils.clamp(config.rotation[2] ?? 0, -1.48, 1.48);
    const blend = THREE.MathUtils.clamp(config.blend ?? 1, 0, 1);
    const slerpWeight = (1 - Math.exp(-18 * dt)) * blend;

    const targetRoll = forearmRoll * blend;
    this._forearmRollSmoothed[side] += (targetRoll - this._forearmRollSmoothed[side]) * (1 - Math.exp(-14 * dt));
    if (lowerArm && Math.abs(this._forearmRollSmoothed[side]) > 1e-4) {
      const lowerAxis = this.rig.armLengths.get(side)?.lowerRestDirection
        || new THREE.Vector3(side === "left" ? -1 : 1, 0, 0);
      const pronationQ = new THREE.Quaternion().setFromAxisAngle(lowerAxis, this._forearmRollSmoothed[side]);
      lowerArm.quaternion.multiply(pronationQ).normalize();
    }

    // Wrist receives 2-DoF only (roll = 0 prevents rag-wringing mesh distortion)
    const target = this.rig.getRestRotation(side + "Hand").clone().multiply(
      new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, yaw, 0, "YXZ"))
    );
    hand.quaternion.slerp(target, slerpWeight);
  }

  _gestureHandTask(side, config) {
    if (!config) return null;
    const nextDirection = gestureHandDirection(side, config.toShape, config.contactLandmark, this.rig);
    const shape = nextDirection ? config.toShape : config.fromShape;
    const direction = nextDirection ?? gestureHandDirection(side, shape, config.contactLandmark, this.rig);
    if (!direction) return null;
    const weight = config.fromShape === config.toShape ? 1 : nextDirection ? config.mix : 1 - config.mix;
    return { shape, direction, weight, landmark: config.contactLandmark };
  }

  _contactHandTarget(side, target, task) {
    if (!task || target.frame !== "rootLocal") return target;
    const { direction, weight, landmark } = task;
    const point = getContactPoint(this.rig, side, landmark);
    if (!point) return target;
    const scene = this.rig.avatar.scene;
    const hand = this.rig.getBoneWorldPosition(side + "Hand");
    const fingertip = this.rig.getBoneWorldPosition(side + "IndexDistal");
    if (!hand || !fingertip) return target;
    const offset = scene.worldToLocal(fingertip).sub(scene.worldToLocal(hand));
    const nominalTip = direction.clone().multiplyScalar(offset.length());
    const correction = offset.clone().sub(nominalTip).clampLength(0, this.rig.height * 0.045);
    const estimatedTip = nominalTip.addScaledVector(correction, weight * 0.75)
      .addScaledVector(direction, this.rig.height * 0.009);
    const position = new THREE.Vector3(...target.position).lerp(point.sub(estimatedTip), weight).toArray();
    return { ...target, position, requestedPosition: position };
  }

  _aimGestureHand(side, config, dt) {
    const scene = this.rig.avatar?.scene;
    const hand = this.rig.getBone(side + "Hand");
    const index = this.rig.getBone(side + "IndexProximal");
    if (!scene || !hand?.parent || !index) return;
    const task = this._gestureHandTask(side, config);
    if (!task) return;
    const { shape, direction, weight, landmark } = task;
    const axis = index.position.clone();
    for (const segment of ["Intermediate", "Distal"]) {
      const offset = this.rig.getRestPosition(side + "Index" + segment);
      if (offset) axis.add(offset);
    }
    axis.normalize();
    const rest = this.rig.getRestRotation(side + "Hand");
    const current = axis.applyQuaternion(rest);
    const contact = getContactPoint(this.rig, side, landmark);
    if (contact) {
      const wrist = scene.worldToLocal(hand.getWorldPosition(new THREE.Vector3()));
      contact.sub(wrist);
      if (contact.lengthSq() > 1e-4) direction.lerp(contact.normalize(), 0.65).normalize();
    }
    const desired = direction
      .applyQuaternion(scene.getWorldQuaternion(new THREE.Quaternion()))
      .applyQuaternion(hand.parent.getWorldQuaternion(new THREE.Quaternion()).invert());
    const correction = new THREE.Quaternion().setFromUnitVectors(current, desired);
    const target = correction.multiply(rest);
    const distance = rest.angleTo(target);
    const limit = shape?.startsWith("touch") ? 1.65 : 1.48;
    if (distance > limit) target.slerp(rest, 1 - limit / distance);
    hand.quaternion.slerp(target, (1 - Math.exp(-24 * dt)) * weight);
  }

  _solveFingerPose(side, config, dt) {
    const FINGER_SHAPES = {
      relaxed:       [0.28, 0.24, 0.30, 0.36, 0.42],
      open:          [0.00, 0.00, 0.00, 0.00, 0.00],
      curl:          [0.85, 0.95, 1.00, 1.00, 1.00],
      fist:          [0.95, 1.00, 1.00, 1.00, 1.00],
      point:         [0.88, 0.02, 1.00, 1.00, 1.00],
      pointUp:       [0.88, 0.02, 1.00, 1.00, 1.00],
      peace:         [0.92, 0.02, 0.02, 1.00, 1.00],
      fleming:       [0.00, 0.02, 0.35, 1.00, 1.00],
      gun:           [0.00, 0.02, 1.00, 1.00, 1.00],
      thumbsUp:      [0.00, 1.00, 1.00, 1.00, 1.00],
      pinch:         [0.65, 0.68, 0.24, 0.28, 0.34],
      touchLandmark: [0.28, 0.05, 0.24, 0.28, 0.32]
    };
    const shapeCurl = (shape, fingerIdx) => {
      if (shape?.startsWith("touch")) return FINGER_SHAPES.touchLandmark[fingerIdx];
      const table = FINGER_SHAPES[shape] || FINGER_SHAPES.relaxed;
      return table[fingerIdx];
    };
    const mix = THREE.MathUtils.clamp(config?.mix ?? 1, 0, 1);
    const curlOffset = Number.isFinite(config?.curlOffset) ? config.curlOffset : 0;
    const smoothRate = 1 - Math.exp(-14 * dt);
    const fingers = ["Thumb", "Index", "Middle", "Ring", "Little"];
    const smoothed = this._fingerCurlSmoothed[side];
    const tmpQ = new THREE.Quaternion();

    for (let fi = 0; fi < fingers.length; fi++) {
      const finger = fingers[fi];
      const segments = finger === "Thumb" ? ["Metacarpal", "Proximal", "Distal"]
        : ["Proximal", "Intermediate", "Distal"];
      const segAngles = finger === "Thumb" ? [0.85, 0.95, 1.05] : [1.35, 1.55, 1.05];
      const targetCurl = Number.isFinite(config?.curl)
        ? THREE.MathUtils.clamp(config.curl, 0, 1)
        : THREE.MathUtils.clamp(
            THREE.MathUtils.lerp(shapeCurl(config?.fromShape, fi), shapeCurl(config?.toShape, fi), mix) + curlOffset,
            0, 1
          );
      smoothed[fi] += (targetCurl - smoothed[fi]) * smoothRate;
      const curlVal = smoothed[fi];

      for (let index = 0; index < segments.length; index++) {
        const name = side + finger + segments[index];
        const bone = this.rig.getBone(name);
        if (!bone) continue;
        const rest = this.rig.getRestRotation(name);
        const angle = curlVal * segAngles[index];
        const flexAxis = this.rig.getFingerFlexAxis?.(name);
        if (flexAxis) {
          tmpQ.setFromAxisAngle(flexAxis, angle);
        } else {
          tmpQ.setFromEuler(new THREE.Euler(0, 0, (side === "left" ? 1 : -1) * angle, "XYZ"));
        }
        bone.quaternion.copy(rest).multiply(tmpQ);
      }
    }
  }

  _solveSpineCooperation(targets, dt, applyChest = true, mocapBaseActive = false) {
    // 手のターゲット位置から上半身のリーチ拡張（前屈・側屈・回旋）を計算
    const rHand = targets["rightHand"];
    const lHand = targets["leftHand"];
    if (!rHand && !lHand) {
      if (mocapBaseActive) {
        this._spineAddSmoothed.slerp(new THREE.Quaternion(), 1 - Math.exp(-7 * dt));
        const spine = this.rig.getBone("spine");
        if (spine) spine.quaternion.multiply(this._spineAddSmoothed);
      }
      return { pitch: 0, yaw: 0, roll: 0 };
    }

    let targetX = 0;
    let targetY = 0;
    let targetZ = 0;
    let weight = 0;

    const root = this.rig.avatar?.scene;
    if (root) root.updateMatrixWorld(true);
    for (const hand of [rHand, lHand]) {
      if (!hand?.position) continue;
      this._spineTargetLocal.fromArray(hand.position);
      if (hand.frame !== "rootLocal" && root) root.worldToLocal(this._spineTargetLocal);
      targetX += this._spineTargetLocal.x;
      targetY += this._spineTargetLocal.y;
      targetZ += this._spineTargetLocal.z;
      weight++;
    }
    if (!weight) return { pitch: 0, yaw: 0, roll: 0 };
    targetX /= weight;
    targetY /= weight;
    targetZ /= weight;

    // 基準高さ（胸付近 1.2m）および体幹中心(rootLocal Z=0)からの偏差に応じた前屈・側屈
    // rootLocalでは胸側(前)が-Z、背中側(後)が+Z
    const spinePitch = THREE.MathUtils.clamp(targetZ * 0.25 - (targetY - 1.2) * 0.2, -0.25, 0.35);
    const spineRoll = THREE.MathUtils.clamp(-targetX * 0.2, -0.2, 0.2);
    const spineYaw = THREE.MathUtils.clamp(-targetX * 0.15, -0.25, 0.25);
    const cooperation = { pitch: spinePitch * 0.4, yaw: spineYaw * 0.5, roll: spineRoll * 0.5 };

    const slerpFactor = 1 - Math.exp(-8 * dt);

    const spine = this.rig.getBone("spine");
    if (spine) {
      const addQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(spinePitch * 0.6, spineYaw * 0.5, spineRoll * 0.5, "YXZ"));
      if (mocapBaseActive) {
        this._spineAddSmoothed.slerp(addQ, slerpFactor);
        spine.quaternion.multiply(this._spineAddSmoothed);
      } else {
        const base = this.rig.getRestRotation("spine");
        const targetRot = base.clone().multiply(addQ);
        spine.quaternion.slerp(targetRot, slerpFactor);
      }
    }

    const chest = this.rig.getBone("chest");
    if (chest && applyChest) {
      const addChestQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(spinePitch * 0.4, spineYaw * 0.5, spineRoll * 0.5, "YXZ"));
      if (mocapBaseActive) {
        this._chestAddSmoothed.slerp(addChestQ, slerpFactor);
        chest.quaternion.multiply(this._chestAddSmoothed);
      } else {
        const base = this.rig.getRestRotation("chest");
        const targetRot = base.clone().multiply(addChestQ);
        chest.quaternion.slerp(targetRot, slerpFactor);
      }
    }
    return cooperation;
  }

  _solveArm(side, targetConfig, dt, elbowHintConfig = null, handTask = null) {
    const isLeft = side === "left";
    const sideSign = isLeft ? -1 : 1;

    const shoulderBone = this.rig.getBone(side + "Shoulder");
    const upperBone = this.rig.getBone(side + "UpperArm");
    const lowerBone = this.rig.getBone(side + "LowerArm");
    const handBone = this.rig.getBone(side + "Hand");
    if (!upperBone || !lowerBone || !handBone) return { reachable: true };

    // 目標座標のワールド変換
    this._targetWorld.fromArray(targetConfig.position);
    if (targetConfig.frame === "rootLocal" && this.rig.avatar?.scene) {
      this.rig.avatar.scene.localToWorld(this._targetWorld);
    }
    this._requestedTargetWorld.fromArray(targetConfig.requestedPosition || targetConfig.position);
    if (targetConfig.frame === "rootLocal" && this.rig.avatar?.scene) {
      this.rig.avatar.scene.localToWorld(this._requestedTargetWorld);
    }
    // Keep task-space contacts on the avatar surface. A requested touch on the
    // head should stop at the skin envelope; other targets must not drive the
    // hand into the skull or jacket volume.
    // Named contacts already target the calibrated surface. The broader
    // clearance used for free gestures can push those wrists out of reach.
    if (!(handTask?.weight > 0.65 && handTask.shape.startsWith("touch"))) {
      this._projectHandOutsideHead(side);
      this._projectHandOutsideTorso(side);
    }
    this._projectTargetOutsideBodyColliders(side, this._targetWorld, 0.032);

    const lengths = this.rig.armLengths.get(side);
    const L1 = lengths?.upper ?? 0.22;
    const L2 = lengths?.lower ?? 0.25;
    const totalLength = L1 + L2;
    const avatarRoot = this.rig.avatar?.scene;
    if (avatarRoot) avatarRoot.getWorldQuaternion(this._avatarWorldRotation);
    else this._avatarWorldRotation.identity();

    upperBone.getWorldPosition(this._shoulderWorld);
    this._targetRel.copy(this._targetWorld).sub(this._shoulderWorld);
    this._avatarInverseRotation.copy(this._avatarWorldRotation).invert();
    this._targetRelAvatar.copy(this._targetRel).applyQuaternion(this._avatarInverseRotation);
    const shoulderHeightFactor = THREE.MathUtils.clamp((this._targetRelAvatar.y + 0.1) / 0.5, 0, 1);

    // Raise and rotate the clavicle first. Its motion shifts the upper-arm
    // origin, so arm reach and joint angles must be solved from the new point.
    if (shoulderBone) {
      const shoulderBase = this.rig.getRestRotation(side + "Shoulder");
      const shoulderElevation = THREE.MathUtils.clamp((this._targetRelAvatar.y - 0.05) * 0.40, -0.15, 0.45);
      const shoulderForward = THREE.MathUtils.clamp(-this._targetRelAvatar.z * 0.20, -0.2, 0.35);
      const targetShoulderRot = shoulderBase.clone().multiply(
        new THREE.Quaternion().setFromEuler(
          new THREE.Euler(0, sideSign * shoulderForward, sideSign * shoulderElevation, "ZYX")
        )
      );
      const shoulderBlend = 1 - Math.exp(-18 * dt);
      shoulderBone.quaternion.slerp(targetShoulderRot, shoulderBlend * (targetConfig.blend ?? 1.0));
      avatarRoot?.updateMatrixWorld(true);
    }

    upperBone.getWorldPosition(this._shoulderWorld);
    this._targetRel.copy(this._targetWorld).sub(this._shoulderWorld);
    this._targetRelAvatar.copy(this._targetRel).applyQuaternion(this._avatarInverseRotation);
    const heightFactor = THREE.MathUtils.clamp((this._targetRelAvatar.y + 0.1) / 0.5, 0, 1);
    const rawDist = this._targetRel.length();
    const minReach = Math.abs(L1 - L2) + 0.02;
    const maxReach = totalLength * 0.995;
    // Allow a small measurement margin so floating point noise at the arm
    // extension limit does not report an otherwise reachable target as failed.
    const isReachable = rawDist >= minReach - 0.005 && rawDist <= maxReach + 0.01;
    let dist = THREE.MathUtils.clamp(rawDist, minReach, maxReach);
    if (rawDist > 1e-6) this._targetDir.copy(this._targetRel).multiplyScalar(1 / rawDist);
    else this._targetDir.set(0, 0, -1).applyQuaternion(this._avatarWorldRotation).normalize();
    // Allow full human extension (~0.8 deg) up to deep flexion
    const requestedFlex = Math.PI - Math.acos(THREE.MathUtils.clamp(
      (L1 * L1 + L2 * L2 - dist * dist) / (2 * L1 * L2), -1, 1
    ));
    const elbowFlex = THREE.MathUtils.clamp(requestedFlex, 0.015, handTask?.landmark ? 2.65 : 2.45);
    dist = Math.sqrt(Math.max(0.001, L1 * L1 + L2 * L2 + 2 * L1 * L2 * Math.cos(elbowFlex)));
    this._solvedTargetWorld.copy(this._shoulderWorld).addScaledVector(this._targetDir, dist);
    const targetDir = this._targetDir;

    // 2ボーン余弦定理による関節角
    const cosElbow = (L1 * L1 + L2 * L2 - dist * dist) / (2 * L1 * L2);
    // Do not use Euler hinge angles: the local axis varies by VRM model.

    // 【重要改善】高さ判定の不連続分岐を完全撤廃し、連続的なポールベクトルへSlerp補間！
    // 腕が上がるにつれて滑らかに外側・斜め上へ移行し、急激な反転を完全に防止
    const desiredPole = new THREE.Vector3(
      sideSign * (0.3 + 0.7 * heightFactor),
      -1.0 + 1.2 * heightFactor,
      -0.2 * heightFactor
    ).normalize();
    desiredPole.applyQuaternion(this._avatarWorldRotation).normalize();
    const calibratedBend = lengths?.bendDirection;
    if (calibratedBend) {
      this._toDirection.copy(calibratedBend).applyQuaternion(this._avatarWorldRotation).normalize();
      const restInfluence = THREE.MathUtils.lerp(0.5, 0.2, heightFactor);
      desiredPole.lerp(this._toDirection, restInfluence).normalize();
    }

    // An elbow hint controls the bend plane while the wrist remains solved by
    // the two-bone IK. Projecting onto the plane avoids changing hand reach.
    if (elbowHintConfig?.position) {
      const hintWorld = new THREE.Vector3().fromArray(elbowHintConfig.position);
      if (elbowHintConfig.frame === "rootLocal" && this.rig.avatar?.scene) {
        this.rig.avatar.scene.localToWorld(hintWorld);
      }
      const hintedPole = hintWorld.sub(this._shoulderWorld);
      hintedPole.addScaledVector(targetDir, -hintedPole.dot(targetDir));
      if (hintedPole.lengthSq() > 1e-4) desiredPole.copy(hintedPole.normalize());
    }

    const pole = this._currentPole[side];
    // Remove the component along shoulder-to-wrist so the pole is a true
    // elbow-plane direction; otherwise the elbow drifts along the arm axis.
    desiredPole.addScaledVector(targetDir, -desiredPole.dot(targetDir));
    if (desiredPole.lengthSq() > 1e-6) desiredPole.normalize();
    else desiredPole.copy(pole);

    const along = (L1 * L1 - L2 * L2 + dist * dist) / (2 * dist);
    // Compute collision-safe desired pole BEFORE temporal smoothing so that
    // the elbow never snaps discontinuously by 30-60 deg between frames.
    const safeDesiredPole = this._chooseCollisionSafeElbowPole(
      side, desiredPole, pole, targetDir, this._shoulderWorld,
      this._solvedTargetWorld, L1, L2, along
    );
    safeDesiredPole.addScaledVector(targetDir, -safeDesiredPole.dot(targetDir));
    if (safeDesiredPole.lengthSq() > 1e-6) safeDesiredPole.normalize();

    const poleBlend = 1 - Math.exp(-11 * dt);
    // Keep pole orthogonal to targetDir and rotate strictly around targetDir
    // with bounded angular velocity so antipodal flips can never pass through targetDir.
    pole.addScaledVector(targetDir, -pole.dot(targetDir));
    if (pole.lengthSq() < 1e-5) pole.copy(safeDesiredPole);
    else pole.normalize();

    const poleDot = THREE.MathUtils.clamp(pole.dot(safeDesiredPole), -1, 1);
    this._poleRotationAxis.crossVectors(pole, safeDesiredPole);
    const signedPoleAngle = Math.atan2(targetDir.dot(this._poleRotationAxis), poleDot);
    const maxPoleStep = Math.max(0.06, 7.5 * dt);
    const poleStep = THREE.MathUtils.clamp(signedPoleAngle * poleBlend, -maxPoleStep, maxPoleStep);
    pole.applyAxisAngle(targetDir, poleStep);
    pole.addScaledVector(targetDir, -pole.dot(targetDir));
    if (pole.lengthSq() < 1e-5) pole.copy(safeDesiredPole);
    pole.normalize();

    let planeNormal = new THREE.Vector3().crossVectors(targetDir, pole).normalize();
    if (planeNormal.lengthSq() < 1e-4) {
      const fallbackAxis = new THREE.Vector3(0, 0, -1).applyQuaternion(this._avatarWorldRotation);
      planeNormal.crossVectors(targetDir, fallbackAxis);
      if (planeNormal.lengthSq() < 1e-4) {
        fallbackAxis.set(1, 0, 0).applyQuaternion(this._avatarWorldRotation);
        planeNormal.crossVectors(targetDir, fallbackAxis);
      }
      planeNormal.normalize();
    }

    // Analytic two-bone IK: use the measured rest-pose bend plane and aim
    // each bone's actual child vector. This avoids assumed Euler hinge axes,
    // which differ between normalized VRM rigs and caused reverse elbows.
    const height = Math.sqrt(Math.max(0, L1 * L1 - along * along));
    const elbowWorld = this._shoulderWorld.clone()
      .addScaledVector(targetDir, along)
      .addScaledVector(pole, height);
    const slerpFactor = (1 - Math.exp(-18 * dt)) * THREE.MathUtils.clamp(targetConfig.blend ?? 1, 0, 1);
    const maxArmStep = Math.max(0.10, 9.0 * dt);
    this._aimArmBoneAtChildPosition(side, "UpperArm", upperBone, lowerBone, elbowWorld, slerpFactor, 3.05, maxArmStep);
    avatarRoot?.updateMatrixWorld(true);
    this._aimArmBoneAtChildPosition(side, "LowerArm", lowerBone, handBone, this._solvedTargetWorld, slerpFactor, 2.65, maxArmStep);

    // 3. 手首 (Hand)
    const handBase = this.rig.getRestRotation(side + "Hand");
    const wristFlex = THREE.MathUtils.lerp(0.01, -0.04, heightFactor);
    const wristTilt = sideSign * 0.02;
    const targetHandRot = handBase.clone().multiply(
      new THREE.Quaternion().setFromEuler(new THREE.Euler(0.03, wristTilt, -sideSign * wristFlex, "XYZ"))
    );
    handBone.quaternion.slerp(targetHandRot, slerpFactor * (targetConfig.blend ?? 1) * (1 - (handTask?.weight ?? 0)));

    // Keep the wrist at its calibrated orientation unless explicitly authored;
    // an endpoint target alone never implies wrist twisting.
    this.rig.avatar?.scene?.updateMatrixWorld(true);
    handBone.getWorldPosition(this._effectorWorld);
    const targetError = this._effectorWorld.distanceTo(this._requestedTargetWorld);
    const projectedTargetError = this._effectorWorld.distanceTo(this._solvedTargetWorld);

    return {
      reachable: isReachable,
      errorDist: Math.abs(rawDist - dist),
      requestedDistance: rawDist,
      solvedDistance: dist,
      targetError,
      projectedTargetError,
      targetWorld: this._requestedTargetWorld.toArray(),
      projectedTargetWorld: this._solvedTargetWorld.toArray(),
      actualWorld: this._effectorWorld.toArray()
    };
  }

  _projectHandOutsideTorso(side) {
    const hips = this.rig.getBone("hips");
    const torsoTop = this.rig.getBone("upperChest") || this.rig.getBone("chest") || this.rig.getBone("spine");
    if (!hips || !torsoTop) return;
    hips.getWorldPosition(this._torsoBottom);
    torsoTop.getWorldPosition(this._torsoTop);
    this._torsoAxis.subVectors(this._torsoTop, this._torsoBottom);
    const axisLengthSq = this._torsoAxis.lengthSq();
    if (axisLengthSq < 1e-6) return;
    const t = THREE.MathUtils.clamp(
      this._torsoDelta.subVectors(this._targetWorld, this._torsoBottom).dot(this._torsoAxis) / axisLengthSq, 0, 1
    );
    this._torsoClosest.copy(this._torsoBottom).addScaledVector(this._torsoAxis, t);
    this._torsoDelta.subVectors(this._targetWorld, this._torsoClosest);
    const leftShoulder = this.rig.getBone("leftShoulder") || this.rig.getBone("leftUpperArm");
    const rightShoulder = this.rig.getBone("rightShoulder") || this.rig.getBone("rightUpperArm");
    const shoulderWidth = leftShoulder && rightShoulder
      ? leftShoulder.getWorldPosition(this._shoulderWorld).distanceTo(rightShoulder.getWorldPosition(this._spineWorld))
      : 0.3;
    // Include clothing/body thickness with a safety margin. The earlier narrow
    // radius placed the wrist just outside the skeleton capsule but still
    // inside a broad jacket mesh.
    const radius = THREE.MathUtils.clamp(shoulderWidth * 0.62, 0.17, 0.24);
    const distance = this._torsoDelta.length();
    if (distance >= radius) return;
    if (distance < 1e-5) {
      this.rig.avatar?.scene?.getWorldQuaternion(this._avatarWorldRotation);
      this._torsoSide.set(side === "left" ? -1 : 1, 0, 0)
        .applyQuaternion(this._avatarWorldRotation).normalize();
      this._torsoDelta.copy(this._torsoSide);
    } else {
      this._torsoDelta.multiplyScalar(1 / distance);
    }
    this._targetWorld.copy(this._torsoClosest).addScaledVector(this._torsoDelta, radius);
  }

  _projectHandOutsideHead(side) {
    const head = this.rig.getBone("head");
    if (!head) return;
    const headTop = this.rig.getLandmarkWorldPosition("headTop", new THREE.Vector3());
    head.getWorldPosition(this._headWorld);
    const center = this._headWorld.clone();
    let radius = 0.14;
    if (headTop) {
      const up = headTop.sub(this._headWorld);
      radius = THREE.MathUtils.clamp(up.length() * 1.15, 0.12, 0.17);
      center.addScaledVector(up, 0.35);
    }
    // Extra clearance accounts for the hand/palm volume, rather than treating
    // the wrist joint as a dimensionless point.
    // However, when a gesture intentionally places the hand directly in front
    // of the face (e.g., Galileo pose, covering eyes/glasses, touching chin),
    // keep the clearance tight so the hand stays right in front of the face
    // instead of being pushed sideways or upward above the head.
    this.rig.avatar?.scene?.getWorldQuaternion(this._avatarWorldRotation);
    const front = new THREE.Vector3(0, 0, -1).applyQuaternion(this._avatarWorldRotation);
    this._torsoDelta.subVectors(this._targetWorld, center);
    const distance = this._torsoDelta.length();
    const isFrontOfFace = distance > 1e-5 && (this._torsoDelta.dot(front) / distance) > 0.45;
    const safeRadius = isFrontOfFace ? Math.min(radius * 0.78, 0.115) : radius + 0.015;
    if (distance >= safeRadius) return;
    if (distance < 1e-5) {
      this._torsoSide.set(side === "left" ? -0.25 : 0.25, 0.02, -1)
        .applyQuaternion(this._avatarWorldRotation).normalize();
    } else {
      this._torsoSide.copy(this._torsoDelta).multiplyScalar(1 / distance);
      // If the planner put a hand behind the skull, route it around the cheek
      // toward the avatar's front instead of accepting a rear-to-front cut.
      if (this._torsoSide.dot(front) < -0.25) this._torsoSide.lerp(front, 0.65).normalize();
    }
    this._targetWorld.copy(center).addScaledVector(this._torsoSide, safeRadius);
  }

  _chooseCollisionSafeElbowPole(side, preferredPole, currentPole, targetDir, shoulder, target, upperLength, lowerLength, along) {
    const hips = this.rig.getBone("hips");
    const torsoTop = this.rig.getBone("upperChest") || this.rig.getBone("chest") || this.rig.getBone("spine");
    if (!hips || !torsoTop) return preferredPole;
    const torsoStart = hips.getWorldPosition(new THREE.Vector3());
    const torsoEnd = torsoTop.getWorldPosition(new THREE.Vector3());
    const torsoAxis = torsoEnd.clone().sub(torsoStart);
    const axisLengthSq = torsoAxis.lengthSq();
    if (axisLengthSq < 1e-6) return preferredPole;
    const left = this.rig.getBone("leftShoulder") || this.rig.getBone("leftUpperArm");
    const right = this.rig.getBone("rightShoulder") || this.rig.getBone("rightUpperArm");
    const width = left && right
      ? left.getWorldPosition(new THREE.Vector3()).distanceTo(right.getWorldPosition(new THREE.Vector3()))
      : 0.3;
    const torsoRadius = THREE.MathUtils.clamp(width * 0.58, 0.16, 0.22);
    const head = this.rig.getBone("head");
    const headCenter = head?.getWorldPosition(new THREE.Vector3()) ?? null;
    const headTop = head ? this.rig.getLandmarkWorldPosition("headTop", new THREE.Vector3()) : null;
    const headRadius = headCenter && headTop
      ? THREE.MathUtils.clamp(headCenter.distanceTo(headTop) * 1.15, 0.12, 0.17) + 0.025
      : 0.15;
    const sideSign = side === "left" ? -1 : 1;
    const root = this.rig.avatar?.scene;
    const rootQuat = root ? root.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion();
    const outward = new THREE.Vector3(sideSign, 0, 0).applyQuaternion(rootQuat).normalize();
    const downDir = new THREE.Vector3(0, -1, 0).applyQuaternion(rootQuat).normalize();
    // Anatomical pole anchor: human elbows can only point outward/downward/slightly-forward,
    // NEVER upward over the shoulder or across the back (which causes 360-degree upper-arm spinning).
    const anatomicalPole = new THREE.Vector3(sideSign * 0.65, -0.72, -0.22).applyQuaternion(rootQuat).normalize();
    anatomicalPole.addScaledVector(targetDir, -anatomicalPole.dot(targetDir));
    if (anatomicalPole.lengthSq() > 1e-5) anatomicalPole.normalize();
    else anatomicalPole.copy(preferredPole);

    const elbowHeight = Math.sqrt(Math.max(0, upperLength * upperLength - along * along));
    // Search only within ±115 degrees of preferredPole instead of a full 360-degree circle
    // so the elbow pole can never wrap around the arm axis and spin the upper arm endlessly.
    const stepCount = 25;
    const maxSearchAngle = Math.PI * 0.64; // ~115 deg
    const best = preferredPole.clone();
    let bestCost = Infinity;
    const elbow = new THREE.Vector3();
    const sample = new THREE.Vector3();
    const torsoClosest = new THREE.Vector3();
    const candidate = new THREE.Vector3();
    const upper = new THREE.Vector3();
    const forearm = new THREE.Vector3();
    const torsoSamples = [0.55, 0.82];
    const armSamples = [0.2, 0.45, 0.7, 0.9];

    for (let i = 0; i < stepCount; i++) {
      const frac = (i / (stepCount - 1)) * 2 - 1; // -1 .. +1
      const angle = frac * maxSearchAngle;
      candidate.copy(preferredPole).applyAxisAngle(targetDir, angle).normalize();
      elbow.copy(shoulder).addScaledVector(targetDir, along).addScaledVector(candidate, elbowHeight);
      let cost = (1 - THREE.MathUtils.clamp(candidate.dot(preferredPole), -1, 1)) * 0.45;
      cost += (1 - THREE.MathUtils.clamp(candidate.dot(anatomicalPole), -1, 1)) * 0.35;
      if (currentPole) {
        cost += (1 - THREE.MathUtils.clamp(candidate.dot(currentPole), -1, 1)) * 0.35;
      }
      // Penalize anatomically impossible upward-pointing elbows when hand is near chest/face
      const upwardDot = -candidate.dot(downDir);
      if (upwardDot > 0.25) {
        cost += (upwardDot - 0.25) * 2.5;
      }
      const scorePoint = point => {
        const t = THREE.MathUtils.clamp(sample.copy(point).sub(torsoStart).dot(torsoAxis) / axisLengthSq, 0, 1);
        torsoClosest.copy(torsoStart).addScaledVector(torsoAxis, t);
        const torsoPenetration = Math.max(0, torsoRadius - point.distanceTo(torsoClosest));
        cost += torsoPenetration * torsoPenetration * 500;
        if (headCenter) {
          // Only check upper-arm & mid-forearm against head center, not the wrist near the face
          const headPenetration = Math.max(0, (headRadius - 0.03) - point.distanceTo(headCenter));
          cost += headPenetration * headPenetration * 450;
        }
      };
      for (const t of torsoSamples) scorePoint(upper.copy(shoulder).lerp(elbow, t));
      for (const t of [0.2, 0.45]) scorePoint(forearm.copy(elbow).lerp(target, t));
      // Keep the elbow on its own side of the body
      cost += Math.max(0, -candidate.dot(outward)) * 0.45;
      if (cost < bestCost) {
        bestCost = cost;
        best.copy(candidate);
      }
    }
    return best;
  }

  _solveGaze(gazeConfig, dt, mocapBaseActive = false) {
    const head = this.rig.getBone("head");
    const neck = this.rig.getBone("neck");
    if (!head) return;

    this._targetWorld.fromArray(gazeConfig.position);
    if (gazeConfig.frame === "rootLocal" && this.rig.avatar?.scene) {
      this.rig.avatar.scene.localToWorld(this._targetWorld);
    }

    head.getWorldPosition(this._headWorld);
    this._gazeDir.subVectors(this._targetWorld, this._headWorld).normalize();
    if (this.rig.avatar?.scene) {
      this.rig.avatar.scene.getWorldQuaternion(this._avatarWorldRotation);
      this._avatarInverseRotation.copy(this._avatarWorldRotation).invert();
      this._gazeDir.applyQuaternion(this._avatarInverseRotation);
    }

    // VRM faces local -Z. Measure gaze angles in avatar space so the neutral
    // target has zero yaw, and positive pitch raises the face toward the target.
    const yaw = THREE.MathUtils.clamp(Math.atan2(-this._gazeDir.x, -this._gazeDir.z), -0.6, 0.6);
    const pitch = THREE.MathUtils.clamp(Math.atan2(
      this._gazeDir.y,
      Math.hypot(this._gazeDir.x, this._gazeDir.z)
    ), -0.4, 0.4);

    const slerpFactor = 1 - Math.exp(-8 * dt);

    if (neck) {
      const addNeck = new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch * 0.35, yaw * 0.35, 0, "YXZ"));
      if (mocapBaseActive) {
        this._neckAddSmoothed.slerp(addNeck, slerpFactor);
        neck.quaternion.multiply(this._neckAddSmoothed);
      } else {
        const neckBase = this.rig.getRestRotation("neck");
        const targetNeckRot = neckBase.clone().multiply(addNeck);
        neck.quaternion.slerp(targetNeckRot, slerpFactor);
      }
    }

    const headPitch = pitch * 0.65;
    const headYaw = yaw * 0.65;
    return { pitch: headPitch, yaw: headYaw, roll: 0 };
  }

  _enforceFootPlacement(dt, locomotionActive = false, targets = {}) {
    if (locomotionActive) return;
    const isSitting = targets?.posture === "sitting" || Number.isFinite(targets?.hips?.height);
    for (const side of ["left", "right"]) {
      if (targets?.[side + "Foot"]?.position) continue;
      if (!isSitting) {
        const restFoot = this.rig.legRestFootPositions.get(side);
        if (restFoot) {
          this._solveLegFoot(side, { position: restFoot.toArray(), frame: "rootLocal", rotation: true, blend: 0.85 }, null, dt);
          continue;
        }
      }
      const foot = this.rig.getBone(side + "Foot");
      const base = this.rig.legRestFootRotations.get(side);
      if (foot && base) {
        foot.quaternion.slerp(base, 1 - Math.exp(-15 * dt));
      }
    }
  }

  _solveLegFoot(side, config, kneeHintConfig, dt, authoredStep = false) {
    const upper = this.rig.getBone(side + "UpperLeg");
    const lower = this.rig.getBone(side + "LowerLeg");
    const foot = this.rig.getBone(side + "Foot");
    const lengths = this.rig.legLengths.get(side);
    const scene = this.rig.avatar?.scene;
    if (!upper || !lower || !foot || !lengths || !scene) return;

    if (authoredStep) {
      upper.quaternion.copy(this.rig.getRestRotation(side + "UpperLeg"));
      lower.quaternion.copy(this.rig.getRestRotation(side + "LowerLeg"));
    }
    const target = new THREE.Vector3(...config.position);
    if (config.frame === "rootLocal") scene.localToWorld(target);
    scene.updateMatrixWorld(true);
    const hipWorld = upper.getWorldPosition(new THREE.Vector3());
    const toTarget = target.sub(hipWorld);
    const rawDistance = toTarget.length();
    if (rawDistance < 1e-5) return;
    const distance = THREE.MathUtils.clamp(rawDistance,
      Math.abs(lengths.upper - lengths.lower) + 0.008,
      (lengths.upper + lengths.lower) * (authoredStep ? 0.999 : 0.985));
    const direction = toTarget.multiplyScalar(1 / rawDistance);
    const hips = this.rig.getBone("hips");
    const hipsRotation = hips?.getWorldQuaternion(new THREE.Quaternion()) ?? this._avatarWorldRotation;
    const pole = lengths.bendDirection.clone().applyQuaternion(hipsRotation);
    if (kneeHintConfig?.position) {
      const hint = new THREE.Vector3(...kneeHintConfig.position);
      if (kneeHintConfig.frame === "rootLocal") scene.localToWorld(hint);
      pole.copy(hint.sub(hipWorld));
    }
    pole.addScaledVector(direction, -pole.dot(direction));
    if (pole.lengthSq() < 1e-5) {
      pole.copy(lengths.bendDirection).applyQuaternion(hipsRotation);
      pole.addScaledVector(direction, -pole.dot(direction));
    }
    if (pole.lengthSq() < 1e-5) return;
    pole.normalize();

    const along = (lengths.upper ** 2 - lengths.lower ** 2 + distance ** 2) / (2 * distance);
    const height = Math.sqrt(Math.max(0, lengths.upper ** 2 - along ** 2));
    const kneeWorld = hipWorld.clone().addScaledVector(direction, along).addScaledVector(pole, height);
    // Scheduled positions are already interpolated. A second low-pass pass
    // lets the support foot lag behind the pelvis and drag along the floor.
    const blend = authoredStep ? 1 : (1 - Math.exp(-15 * dt)) * THREE.MathUtils.clamp(config.blend ?? 1, 0, 1);
    this._aimBoneAtChildPosition(upper, lower, kneeWorld, blend);
    scene.updateMatrixWorld(true);
    const reachableTarget = authoredStep ? hipWorld.clone().addScaledVector(direction, distance) : target;
    this._aimBoneAtChildPosition(lower, foot, reachableTarget, blend);
    scene.updateMatrixWorld(true);
    const footRest = this.rig.legRestFootRotations.get(side)?.clone();
    if (footRest) {
      if (Number.isFinite(config.anklePitch)) {
        const targetFoot = footRest.clone().multiply(
          new THREE.Quaternion().setFromEuler(new THREE.Euler(config.anklePitch, 0, 0))
        );
        foot.quaternion.slerp(targetFoot, blend);
      } else if (authoredStep || config.rotation) {
        if (authoredStep) {
          const worldRest = this.rig.legRestFootRootRotations.get(side);
          if (worldRest) {
            footRest.copy(foot.parent.getWorldQuaternion(new THREE.Quaternion()).invert())
              .multiply(scene.getWorldQuaternion(new THREE.Quaternion())).multiply(worldRest);
          }
        }
        foot.quaternion.slerp(footRest, blend);
      }
    }
  }

  _aimBoneAtChildPosition(bone, child, targetWorld, blend) {
    if (!bone?.parent || blend <= 0) return;
    bone.getWorldPosition(this._jointWorld);
    child.getWorldPosition(this._effectorWorld);
    this._fromDirection.subVectors(this._effectorWorld, this._jointWorld);
    this._toDirection.subVectors(targetWorld, this._jointWorld);
    if (this._fromDirection.lengthSq() < 1e-8 || this._toDirection.lengthSq() < 1e-8) return;
    this._worldCorrection.setFromUnitVectors(this._fromDirection.normalize(), this._toDirection.normalize());
    bone.getWorldQuaternion(this._jointWorldRotation);
    this._jointWorldRotation.premultiply(this._worldCorrection);
    bone.parent.getWorldQuaternion(this._parentWorldRotation).invert();
    this._desiredLocalRotation.copy(this._parentWorldRotation).multiply(this._jointWorldRotation);
    bone.quaternion.slerp(this._desiredLocalRotation, blend);
  }

  _aimArmBoneAtChildPosition(side, part, bone, child, targetWorld, blend, maxSwing, maxStepRad = Infinity) {
    if (!bone?.parent || blend <= 0) return;
    const restSegment = this.rig.armLengths.get(side)?.[part === "UpperArm" ? "upperRestDirection" : "lowerRestDirection"];
    if (!restSegment) return this._aimBoneAtChildPosition(bone, child, targetWorld, blend);

    // Rebuild from the calibrated rest frame each solve, then clamp total
    // swing relative to that frame. This prevents a distant or behind-body
    // goal from winding the shoulder/forearm through arbitrary rotations.
    const parentWorld = bone.parent.getWorldQuaternion(new THREE.Quaternion());
    const restLocal = this.rig.getRestRotation(side + part);
    const restWorld = parentWorld.multiply(restLocal);
    const from = restSegment.clone().applyQuaternion(restWorld).normalize();
    bone.getWorldPosition(this._jointWorld);
    const to = this._toDirection.subVectors(targetWorld, this._jointWorld);
    if (to.lengthSq() < 1e-8) return;
    to.normalize();
    const swing = new THREE.Quaternion().setFromUnitVectors(from, to);
    const swingAngle = 2 * Math.acos(THREE.MathUtils.clamp(Math.abs(swing.w), -1, 1));
    if (swingAngle > maxSwing) {
      swing.slerp(new THREE.Quaternion(), 1 - maxSwing / swingAngle);
    }
    const desiredWorld = swing.multiply(restWorld);
    bone.parent.getWorldQuaternion(this._parentWorldRotation).invert();
    const desiredLocal = this._parentWorldRotation.multiply(desiredWorld);
    let effectiveBlend = blend;
    if (Number.isFinite(maxStepRad)) {
      const deltaAngle = bone.quaternion.angleTo(desiredLocal);
      if (deltaAngle * effectiveBlend > maxStepRad && deltaAngle > 1e-5) {
        effectiveBlend = maxStepRad / deltaAngle;
      }
    }
    bone.quaternion.slerp(desiredLocal, effectiveBlend);
  }

  _closestPointsSegments(p1, q1, p2, q2) {
    const d1 = new THREE.Vector3().subVectors(q1, p1);
    const d2 = new THREE.Vector3().subVectors(q2, p2);
    const r = new THREE.Vector3().subVectors(p1, p2);
    const a = d1.dot(d1);
    const e = d2.dot(d2);
    const f = d2.dot(r);
    let s = 0;
    let t = 0;
    if (a <= 1e-10 && e <= 1e-10) {
      return { c1: p1.clone(), c2: p2.clone(), dist: p1.distanceTo(p2) };
    }
    if (a <= 1e-10) {
      t = THREE.MathUtils.clamp(f / e, 0, 1);
    } else {
      const c = d1.dot(r);
      if (e <= 1e-10) {
        s = THREE.MathUtils.clamp(-c / a, 0, 1);
      } else {
        const b = d1.dot(d2);
        const denom = a * e - b * b;
        s = denom > 1e-10 ? THREE.MathUtils.clamp((b * f - c * e) / denom, 0, 1) : 0;
        t = (b * s + f) / e;
        if (t < 0) {
          t = 0;
          s = THREE.MathUtils.clamp(-c / a, 0, 1);
        } else if (t > 1) {
          t = 1;
          s = THREE.MathUtils.clamp((b - c) / a, 0, 1);
        }
      }
    }
    const c1 = p1.clone().addScaledVector(d1, s);
    const c2 = p2.clone().addScaledVector(d2, t);
    return { c1, c2, dist: c1.distanceTo(c2) };
  }

  _resolveBodyCollidersWorld() {
    const colliders = this.rig?.bodyColliders || [];
    const out = [];
    for (const c of colliders) {
      const bA = this.rig.getBone(c.boneA);
      const bB = this.rig.getBone(c.boneB);
      if (!bA || !bB) continue;
      out.push({
        ...c,
        pA: bA.localToWorld(c.localA.clone()),
        pB: bB.localToWorld(c.localB.clone())
      });
    }
    return out;
  }

  _projectTargetOutsideBodyColliders(side, targetVec, effectorRadius = 0.03) {
    const colliders = this._resolveBodyCollidersWorld();
    if (!colliders.length) return;
    const bodyGroups = new Set(["torso", "head", "left_leg", "right_leg"]);
    const rootQuat = this.rig.avatar?.scene?.getWorldQuaternion(this._avatarWorldRotation) ?? this._avatarWorldRotation.identity();
    for (let pass = 0; pass < 2; pass++) {
      for (const c of colliders) {
        if (!bodyGroups.has(c.group)) continue;
        // _projectHandOutsideHead already handles head clearance with front-of-face awareness
        if (c.group === "head") continue;
        const { c2, dist } = this._closestPointsSegments(targetVec, targetVec, c.pA, c.pB);
        const minDist = c.radius + effectorRadius;
        if (dist < minDist) {
          const normal = dist > 1e-5
            ? targetVec.clone().sub(c2).multiplyScalar(1 / dist)
            : new THREE.Vector3(side === "left" ? -0.3 : 0.3, 0, -1).applyQuaternion(rootQuat).normalize();
          targetVec.copy(c2).addScaledVector(normal, minDist);
        }
      }
    }
  }

  measureSelfCollision(sideFilter = null) {
    const resolved = this._resolveBodyCollidersWorld();
    const armGroups = sideFilter ? new Set([`${sideFilter}_arm`, `${sideFilter}_hand`])
      : new Set(["left_arm", "left_hand", "right_arm", "right_hand"]);
    const bodyGroups = new Set(["torso", "head", "left_leg", "right_leg"]);
    let maxPenetration = 0;
    const contacts = [];
    for (const c1 of resolved) {
      if (!armGroups.has(c1.group)) continue;
      for (const c2 of resolved) {
        if (!bodyGroups.has(c2.group)) continue;
        if (c1.name.includes("upperArm") && ["COL_thorax_upper", "COL_thorax_lower", "COL_neck", "COL_thorax"].includes(c2.name)) {
          continue;
        }
        const { c1: pt1, c2: pt2, dist } = this._closestPointsSegments(c1.pA, c1.pB, c2.pA, c2.pB);
        const pen = (c1.radius + c2.radius) - dist;
        if (pen > 0) {
          maxPenetration = Math.max(maxPenetration, pen);
          const rootQuat = this.rig.avatar?.scene?.getWorldQuaternion(this._avatarWorldRotation) ?? this._avatarWorldRotation.identity();
          const normal = dist > 1e-5 ? pt1.clone().sub(pt2).multiplyScalar(1 / dist)
            : new THREE.Vector3(0, 0, -1).applyQuaternion(rootQuat).normalize();
          contacts.push({ mover: c1.name, blocker: c2.name, penetration: pen, normal });
        }
      }
    }
    return { maxPenetration, contacts };
  }

  _enforcePostSolveArmCollision(side, dt = 1 / 60) {
    const handBone = this.rig.getBone(side + "Hand");
    const lowerBone = this.rig.getBone(side + "LowerArm");
    const upperBone = this.rig.getBone(side + "UpperArm");
    if (!handBone || !lowerBone || !upperBone) return;

    this.rig.avatar?.scene?.updateMatrixWorld(true);
    const { maxPenetration, contacts } = this.measureSelfCollision(side);
    if (maxPenetration <= 0.002) return;

    // Combine contact normals without over-summing multiple overlapping colliders
    // (which previously caused high-frequency snapping against the IK solver).
    const pushDir = new THREE.Vector3();
    let maxArmPen = 0;
    for (const ct of contacts) {
      // Skip head blocker when hand is intentionally posing near the face
      if (ct.blocker === "COL_head") continue;
      if (ct.mover.includes("hand_palm") || ct.mover.includes("tip_") || ct.mover.includes("forearm")) {
        pushDir.addScaledVector(ct.normal, ct.penetration);
        if (ct.penetration > maxArmPen) maxArmPen = ct.penetration;
      }
    }
    if (pushDir.lengthSq() < 1e-8 || maxArmPen <= 0.002) return;
    pushDir.normalize().multiplyScalar(maxArmPen + 0.003);
    const handPos = handBone.getWorldPosition(new THREE.Vector3());
    const correctedHandPos = handPos.add(pushDir);
    const smoothBlend = THREE.MathUtils.clamp(1 - Math.exp(-20 * dt), 0.18, 0.72);
    const maxStep = Math.max(0.06, 4.5 * dt);
    this._aimArmBoneAtChildPosition(side, "LowerArm", lowerBone, handBone, correctedHandPos, smoothBlend, 2.45, maxStep);
    this.rig.avatar?.scene?.updateMatrixWorld(true);
  }

  _solveSittingPosture(targets, dt) {
    const hips = this.rig.getBone("hips");
    const hipsRest = this.rig.getRestPosition("hips");
    const scene = this.rig.avatar?.scene;
    if (!hips || !hipsRest || !scene) return;

    const targetHeight = Number.isFinite(targets.hips?.height) ? targets.hips.height : 0.45;
    const standingHipY = Math.max(0.6, this.rig.height * 0.54);
    const dropY = THREE.MathUtils.clamp(standingHipY - targetHeight, 0.0, 0.55);
    const desiredHipsPos = hipsRest.clone();
    desiredHipsPos.y -= dropY;
    const blend = 1 - Math.exp(-8 * dt);
    hips.position.lerp(desiredHipsPos, blend);

    // Bend thighs forward (~85 deg) and knees downward (~85 deg) unless explicit foot targets override
    for (const side of ["left", "right"]) {
      if (targets[side + "Foot"]?.position) continue;
      const upperLeg = this.rig.getBone(side + "UpperLeg");
      const lowerLeg = this.rig.getBone(side + "LowerLeg");
      if (upperLeg) {
        const restU = this.rig.getRestRotation(side + "UpperLeg");
        const sitU = restU.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(-1.45, 0, 0, "YXZ")));
        upperLeg.quaternion.slerp(sitU, blend);
      }
      if (lowerLeg) {
        const restL = this.rig.getRestRotation(side + "LowerLeg");
        const sitL = restL.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(1.45, 0, 0, "YXZ")));
        lowerLeg.quaternion.slerp(sitL, blend);
      }
    }
  }
}
