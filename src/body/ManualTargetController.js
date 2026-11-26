import * as THREE from "three";

export class ManualTargetController {
  constructor(rig) {
    this.rig = rig;
    this.targets = {
      rightHand: null, // { position: [x,y,z], frame: 'world' | 'rootLocal', blend: 1.0 }
      leftHand: null,
      headLook: null,
      chestTurn: null
    };

    // 内部作業用ベクトル・クォータニオン
    this._v1 = new THREE.Vector3();
    this._v2 = new THREE.Vector3();
    this._shoulderPos = new THREE.Vector3();
    this._elbowPos = new THREE.Vector3();
    this._wristPos = new THREE.Vector3();
    this._targetWorld = new THREE.Vector3();
    this._rot = new THREE.Quaternion();
    this._euler = new THREE.Euler();
  }

  setRig(rig) {
    this.rig = rig;
  }

  setTarget(part, config) {
    if (!config) {
      this.targets[part] = null;
      return true;
    }

    const { position, frame = "world", blend = 1.0 } = config;

    // バリデーション: 極端な値、NaN、欠損値の排除
    if (!Array.isArray(position) || position.length !== 3) {
      console.warn(`[ManualTargetController] Invalid position format for ${part}:`, position);
      return false;
    }

    for (const val of position) {
      if (typeof val !== "number" || isNaN(val) || !isFinite(val)) {
        console.warn(`[ManualTargetController] NaN or non-finite position for ${part}:`, position);
        return false;
      }
      if (Math.abs(val) > 20.0) { // 極端な大きな値を拒否（20メートル超）
        console.warn(`[ManualTargetController] Out of bounds position for ${part} (>20m):`, position);
        return false;
      }
    }

    this.targets[part] = {
      position: [...position],
      frame,
      blend: Math.max(0, Math.min(1, blend))
    };
    return true;
  }

  clearTarget(part) {
    if (part) {
      this.targets[part] = null;
    } else {
      for (const key of Object.keys(this.targets)) {
        this.targets[key] = null;
      }
    }
  }

  getTargetWorldPosition(part, targetOut = new THREE.Vector3()) {
    const target = this.targets[part];
    if (!target) return null;

    targetOut.fromArray(target.position);
    if (target.frame === "rootLocal") {
      const scene = this.rig?.avatar?.scene;
      if (scene) {
        scene.localToWorld(targetOut);
      }
    }
    return targetOut;
  }

  /**
   * 毎フレームの姿勢適用（発話とは完全に独立）
   */
  update(dt) {
    if (!this.rig || !this.rig.avatar) return;

    // 左右腕の2ボーン解析的IK
    for (const side of ["left", "right"]) {
      const targetConfig = this.targets[side + "Hand"];
      if (!targetConfig) continue;

      this.getTargetWorldPosition(side + "Hand", this._targetWorld);
      this._solveArmIK(side, this._targetWorld, targetConfig.blend, dt);
    }
  }

  _solveArmIK(side, targetWorldPos, blend, dt) {
    const isLeft = side === "left";
    const sideSign = isLeft ? -1 : 1;

    const upperBone = this.rig.getBone(side + "UpperArm");
    const lowerBone = this.rig.getBone(side + "LowerArm");
    const handBone = this.rig.getBone(side + "Hand");
    if (!upperBone || !lowerBone || !handBone) return;

    upperBone.getWorldPosition(this._shoulderPos);
    const targetRel = this._targetWorld.clone().sub(this._shoulderPos);

    const lengths = this.rig.armLengths.get(side);
    const L1 = lengths?.upper ?? 0.22;
    const L2 = lengths?.lower ?? 0.25;
    const totalLength = L1 + L2;

    // 到達距離のクランプ
    const dist = THREE.MathUtils.clamp(targetRel.length(), Math.abs(L1 - L2) + 0.002, totalLength * 0.995);
    const targetDir = targetRel.clone().normalize();

    // 2ボーン余弦定理
    const cosElbow = (L1 * L1 + L2 * L2 - dist * dist) / (2 * L1 * L2);
    const solvedElbow = Math.PI - Math.acos(THREE.MathUtils.clamp(cosElbow, -1.0, 1.0));

    const cosShoulder = (L1 * L1 + dist * dist - L2 * L2) / (2 * L1 * dist);
    const shoulderAngle = Math.acos(THREE.MathUtils.clamp(cosShoulder, -1.0, 1.0));

    // ポールベクトル（肘の曲がり方向）
    const pole = targetRel.y > 0.1 ? new THREE.Vector3(sideSign, 0, 0) : new THREE.Vector3(0, -1, 0);
    let planeNormal = new THREE.Vector3().crossVectors(targetDir, pole).normalize();
    if (planeNormal.lengthSq() < 1e-4) {
      planeNormal = new THREE.Vector3().crossVectors(targetDir, new THREE.Vector3(0, 0, -1)).normalize();
    }

    const upperDir = targetDir.clone().applyAxisAngle(planeNormal, -sideSign * shoulderAngle);
    const sinFwd = -upperDir.z;
    const solvedForward = Math.asin(THREE.MathUtils.clamp(sinFwd, -0.95, 0.95));
    const solvedDown = Math.atan2(-upperDir.y, upperDir.x * sideSign);
    const solvedTwist = targetRel.y > 0.1 ? 0.85 : 0.20;

    // ボーン回転を適用
    const slerpFactor = 1 - Math.exp(-12 * dt);

    // 上腕の回転
    const upperBase = this.rig.getRestRotation(side + "UpperArm");
    const targetUpperRot = upperBase.clone().multiply(
      new THREE.Quaternion().setFromEuler(
        new THREE.Euler(solvedDown, -sideSign * solvedForward, sideSign * solvedTwist, "YXZ")
      )
    );
    upperBone.quaternion.slerp(targetUpperRot, slerpFactor * blend);

    // 前腕の回転（肘曲げ）
    const lowerBase = this.rig.getRestRotation(side + "LowerArm");
    const targetLowerRot = lowerBase.clone().multiply(
      new THREE.Quaternion().setFromEuler(
        new THREE.Euler(0, sideSign * solvedElbow, 0)
      )
    );
    lowerBone.quaternion.slerp(targetLowerRot, slerpFactor * blend);

    // 手首の軽いアライメント
    if (targetRel.y > 0.1) {
      const handBase = this.rig.getRestRotation(side + "Hand");
      const targetHandRot = handBase.clone().multiply(
        new THREE.Quaternion().setFromEuler(
          new THREE.Euler(-0.4, sideSign * -0.3, 0)
        )
      );
      handBone.quaternion.slerp(targetHandRot, slerpFactor * blend);
    }
  }
}
