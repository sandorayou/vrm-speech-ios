import * as THREE from "three";

export class PoseMixer {
  constructor(rig) {
    this.rig = rig;
    this.blinkAt = performance.now() + 2000;
    this.blinkStarted = -Infinity;
    this.expressionValues = { happy: 0, surprised: 0, sad: 0, relaxed: 0, winkLeft: 0, winkRight: 0 };
    this._appliedChestDelta = new THREE.Quaternion();
    this._appliedHeadDelta = new THREE.Quaternion();
  }

  setRig(rig) {
    this.rig = rig;
  }

  compose(dt, options = {}) {
    if (!this.rig || !this.rig.avatar) return;

    const now = performance.now();
    const avatar = this.rig.avatar;

    // Autonomous IK owns these joints after its solve pass. Reapplying the
    // idle pose here would erase the requested torso and gaze rotations.
    if (!options.preserveBodyPose) {
      const swayTime = now * 0.0018;
      const bodySwayX = Math.sin(swayTime * 0.8) * 0.02;
      const bodySwayZ = Math.cos(swayTime * 0.6) * 0.015;
      const breath = Math.sin(swayTime * 1.5) * 0.025;

      const hips = this.rig.getBone("hips");
      if (hips) {
        const hipsBase = this.rig.getRestRotation("hips");
        hips.quaternion.slerp(
          hipsBase.clone().multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(breath * 0.4, bodySwayX * 0.6, bodySwayZ * 0.4))),
          0.12
        );
      }

      const spine = this.rig.getBone("spine");
      if (spine) {
        const spineBase = this.rig.getRestRotation("spine");
        spine.quaternion.slerp(
          spineBase.clone().multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(breath * 0.5, -bodySwayX * 0.5, 0))),
          0.12
        );
      }

      const chest = this.rig.getBone("chest");
      if (chest) {
        const chestBase = this.rig.getRestRotation("chest");
        chest.quaternion.slerp(
          chestBase.clone().multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(breath, bodySwayX * 0.3, -bodySwayZ * 0.3))),
          0.12
        );
      }

      const neck = this.rig.getBone("neck");
      if (neck) {
        const neckBase = this.rig.getRestRotation("neck");
        neck.quaternion.slerp(
          neckBase.clone().multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(-breath * 0.3, -bodySwayX * 0.4, bodySwayZ * 0.2))),
          0.10
        );
      }
    } else if (!options.skipChestBreath) {
      // Additive subtle chest breathing without accumulating across frames
      const breathPhase = now * 0.0021;
      const breath = Math.sin(breathPhase) * 0.015;
      const chest = this.rig.getBone("chest");
      if (chest) {
        // Undo previous frame's delta before applying new delta (prevents spin/fold accumulation)
        chest.quaternion.multiply(this._appliedChestDelta.clone().invert());
        this._appliedChestDelta.setFromEuler(new THREE.Euler(breath, 0, 0, "YXZ"));
        chest.quaternion.multiply(this._appliedChestDelta);
      }
    }

    // 2. 自動瞬き・表情・ウインク
    if (now >= this.blinkAt) {
      this.blinkStarted = now;
      this.blinkAt = now + 2500 + Math.random() * 2500;
    }
    const blinkProgress = (now - this.blinkStarted) / 155;
    let autoBlink = blinkProgress >= 0 && blinkProgress <= 1 ? Math.sin(Math.PI * blinkProgress) : 0;
    if (avatar.expressionManager) {
      const allowedExpressions = ["happy", "surprised", "sad", "relaxed", "winkLeft", "winkRight"];
      const activeExpression = allowedExpressions.includes(options.expression)
        ? options.expression : "neutral";
      const expressionWeight = THREE.MathUtils.clamp(options.expressionWeight ?? 0.38, 0, 1);
      const isWinking = activeExpression === "winkLeft" || activeExpression === "winkRight";
      const expressionBlend = 1 - Math.exp(-(isWinking ? 12 : 4.5) * dt);

      for (const name of Object.keys(this.expressionValues)) {
        let target = 0;
        if (name === "winkLeft") {
          target = activeExpression === "winkLeft" ? Math.max(0.85, expressionWeight) : 0;
        } else if (name === "winkRight") {
          target = activeExpression === "winkRight" ? Math.max(0.85, expressionWeight) : 0;
        } else if (name === "happy") {
          target = activeExpression === "happy" ? expressionWeight : (isWinking ? 0.16 : 0);
        } else {
          target = activeExpression === name ? expressionWeight : 0;
        }
        const value = this.expressionValues[name] + (target - this.expressionValues[name]) * expressionBlend;
        this.expressionValues[name] = value;
        if (name === "happy") {
          avatar.expressionManager.setValue("happy", value);
          avatar.expressionManager.setValue("Joy", value);
          avatar.expressionManager.setValue("joy", value);
        } else if (name === "relaxed") {
          avatar.expressionManager.setValue("relaxed", value);
          avatar.expressionManager.setValue("Fun", value);
          avatar.expressionManager.setValue("fun", value);
        } else if (name === "surprised") {
          avatar.expressionManager.setValue("surprised", value);
          avatar.expressionManager.setValue("Surprised", value);
        } else if (name === "sad") {
          avatar.expressionManager.setValue("sad", value);
          avatar.expressionManager.setValue("Sorrow", value);
          avatar.expressionManager.setValue("sorrow", value);
        } else if (name === "winkLeft") {
          avatar.expressionManager.setValue("blinkLeft", value);
          avatar.expressionManager.setValue("blink_l", value);
          avatar.expressionManager.setValue("Blink_L", value);
        } else if (name === "winkRight") {
          avatar.expressionManager.setValue("blinkRight", value);
          avatar.expressionManager.setValue("blink_r", value);
          avatar.expressionManager.setValue("Blink_R", value);
        }
      }

      // Suppress bilateral auto-blink while winking so only one eye closes
      if (this.expressionValues.winkLeft > 0.05 || this.expressionValues.winkRight > 0.05) {
        autoBlink = 0;
      }
      avatar.expressionManager.setValue("blink", autoBlink);
      avatar.expressionManager.setValue("Blink", autoBlink);
    }

    // 3. 発話時の口パク（母音バリエーション＋エネルギー連動）と会話頷き（Co-speech Nod）
    if (options.isSpeaking) {
      const energy = THREE.MathUtils.clamp(options.audioEnergy ?? 1.0, 0.15, 1.5);
      const t = now * 0.001;
      const aa = THREE.MathUtils.clamp((0.22 + 0.36 * Math.abs(Math.sin(now * 0.014))) * energy, 0, 1);
      const ih = THREE.MathUtils.clamp(0.18 * Math.max(0, Math.sin(now * 0.019 + 1.1)) * energy, 0, 0.6);
      const ou = THREE.MathUtils.clamp(0.16 * Math.max(0, Math.cos(now * 0.011 + 0.5)) * energy, 0, 0.6);
      avatar.expressionManager?.setValue("aa", aa);
      avatar.expressionManager?.setValue("ih", ih);
      avatar.expressionManager?.setValue("ou", ou);

      // Subtle co-speech head nod without accumulating across frames
      if (!options.skipHeadNod) {
        const nodPitch = Math.sin(t * 5.2) * 0.025 * energy + Math.sin(t * 2.1) * 0.012;
        const nodYaw = Math.sin(t * 1.7) * 0.018 * energy;
        const head = this.rig.getBone("head");
        if (head) {
          head.quaternion.multiply(this._appliedHeadDelta.clone().invert());
          this._appliedHeadDelta.setFromEuler(new THREE.Euler(nodPitch, nodYaw, 0, "YXZ"));
          head.quaternion.multiply(this._appliedHeadDelta);
        }
      }
    } else {
      if (!options.skipHeadNod) {
        const head = this.rig.getBone("head");
        if (head) {
          head.quaternion.multiply(this._appliedHeadDelta.clone().invert());
          this._appliedHeadDelta.identity();
        }
      }
      avatar.expressionManager?.setValue("aa", 0);
      avatar.expressionManager?.setValue("ih", 0);
      avatar.expressionManager?.setValue("ou", 0);
    }

    // Autonomous mode updates the VRM before IK so look-at and spring bones
    // run first. A second update here can overwrite the solved head/neck pose.
    if (!options.skipAvatarUpdate) avatar.update(dt);
  }
}
