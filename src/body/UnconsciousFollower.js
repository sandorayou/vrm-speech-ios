import * as THREE from "three";
import { smoothDampScalar, smoothDampVec3 } from "./SpringDamper.js";

/**
 * UnconsciousFollower ("幹→枝葉" 自動追従エンジン):
 * Observes the conscious layer's ongoing actions (hand targets, locomotion velocity/acceleration,
 * speech/thinking/listening transitions) and automatically generates organic secondary/unconscious
 * follow-up motions across the whole body:
 *   1. Distal Follow-through (wrist drag & subtle inertia from hand velocity)
 *   2. Anticipatory Gaze Coupling (briefly glancing toward large conscious hand actions)
 *   3. Cognitive-Motor Reflexes (pre-speech inhale & forward engagement, thinking gaze aversion)
 *   4. Locomotion Inertia & Banking (forward lean on acceleration, deceleration settle, turn banking)
 *   5. Thoracic & Pelvic Sympathetic Coupling (breathing + counter-balance)
 */
export class UnconsciousFollower {
  constructor(rig) {
    this.rig = rig;

    // Hand velocity tracking (for wrist follow-through & gaze coupling)
    this.prevHandPos = { left: null, right: null };
    this.handVel = { left: new THREE.Vector3(), right: new THREE.Vector3() };
    this.smoothedHandVel = { left: new THREE.Vector3(), right: new THREE.Vector3() };
    this.handVelSpring = { left: new THREE.Vector3(), right: new THREE.Vector3() };

    // Locomotion velocity/acceleration tracking (for inertia lean & banking)
    this.prevRootPos = null;
    this.prevRootYaw = 0;
    this.prevRootVel = new THREE.Vector3();
    this.smoothedLeanPitch = 0;
    this.leanPitchVel = { value: 0 };
    this.smoothedBankRoll = 0;
    this.bankRollVel = { value: 0 };

    // Cognitive transition reflex states
    this.wasSpeaking = false;
    this.wasThinking = false;
    this.preSpeechInhaleTimer = 0; // counts down from 0.42s on speech onset
    this.thinkingTimer = 0;
    this.gazeHandPullWeight = 0;
    this.gazeHandPullVel = { value: 0 };
    this.gazeHandTargetWorld = new THREE.Vector3();
    this.gazeHandTargetVel = new THREE.Vector3();
  }

  setRig(rig) {
    this.rig = rig;
    this.prevHandPos = { left: null, right: null };
    this.prevRootPos = null;
  }

  /**
   * Computes unconscious follow-up adjustments ("枝葉") driven by the current conscious state ("幹").
   * Returns an object of non-intrusive target enrichments merged into WholeBodySolver.
   */
  update(dt, context = {}) {
    const clampedDt = Math.min(Math.max(dt, 1e-4), 0.1);
    const {
      consciousTargets = {},
      rootPosition = null,
      rootYaw = 0,
      isSpeaking = false,
      isThinking = false,
      isListening = false,
      audioEnergy = 0,
      listenerPosition = [0, 1.55, -1.5]
    } = context;

    const scene = this.rig?.avatar?.scene;
    const out = {
      chestAdditive: [0, 0, 0], // [pitch, yaw, roll]
      headAdditive: [0, 0, 0],
      hipsOffsetAdditive: [0, 0, 0],
      leftWrist: null,
      rightWrist: null,
      gazeBlendTarget: null,
      gazeBlendAlpha: 0
    };

    // --- 1. Cognitive Transition Reflexes (Pre-speech Inhale & Thinking Shift) ---
    if (isSpeaking && !this.wasSpeaking) {
      this.preSpeechInhaleTimer = 0.42;
    }
    if (isThinking) {
      this.thinkingTimer = Math.min(this.thinkingTimer + clampedDt, 4.0);
    } else {
      this.thinkingTimer = Math.max(0, this.thinkingTimer - clampedDt * 2.5);
    }
    this.wasSpeaking = isSpeaking;
    this.wasThinking = isThinking;

    if (this.preSpeechInhaleTimer > 0) {
      this.preSpeechInhaleTimer = Math.max(0, this.preSpeechInhaleTimer - clampedDt);
      const p = 1.0 - this.preSpeechInhaleTimer / 0.42;
      // Bell-shaped chest rise (inhale) + slight forward engagement
      const inhale = Math.sin(Math.PI * p);
      out.chestAdditive[0] += -0.028 * inhale; // slight chest lift
      out.hipsOffsetAdditive[1] += 0.004 * inhale;
      out.headAdditive[0] += -0.015 * inhale;
    }

    if (this.thinkingTimer > 0.05) {
      const depth = THREE.MathUtils.clamp(this.thinkingTimer / 1.5, 0, 1);
      // Subtle backward withdrawal + thoughtful tilt
      out.chestAdditive[0] += 0.025 * depth;
      out.chestAdditive[2] += 0.018 * depth;
      out.headAdditive[2] += 0.04 * depth;
      out.hipsOffsetAdditive[2] += 0.012 * depth; // pull CoM slightly back
    } else if (isSpeaking) {
      // Slight forward engagement while proposing/explaining
      const engage = THREE.MathUtils.clamp(audioEnergy * 0.6, 0.1, 0.7);
      out.chestAdditive[0] += -0.018 * engage;
      out.hipsOffsetAdditive[2] += -0.008 * engage;
    } else if (isListening) {
      out.chestAdditive[0] += -0.015;
    }

    // --- 2. Hand Velocity Tracking -> Distal Wrist Follow-through & Gaze Coupling ---
    let strongestHandSpeed = 0;
    let strongestHandWorld = null;

    for (const side of ["left", "right"]) {
      const handBone = this.rig?.getBone(side + "Hand");
      if (!handBone) continue;
      const curWorld = handBone.getWorldPosition(new THREE.Vector3());

      if (this.prevHandPos[side]) {
        this.handVel[side].subVectors(curWorld, this.prevHandPos[side]).multiplyScalar(1 / clampedDt);
        // Clamp extreme teleports
        if (this.handVel[side].lengthSq() > 16) this.handVel[side].setLength(4);
      } else {
        this.handVel[side].set(0, 0, 0);
      }
      this.prevHandPos[side] = curWorld.clone();

      smoothDampVec3(this.smoothedHandVel[side], this.handVel[side], this.handVelSpring[side], 0.12, clampedDt);

      // Convert velocity to avatar-local space for anatomically consistent wrist drag
      const localVel = this.smoothedHandVel[side].clone();
      if (scene) {
        const invRot = scene.getWorldQuaternion(new THREE.Quaternion()).invert();
        localVel.applyQuaternion(invRot);
      }

      const speed = localVel.length();
      // Only couple gaze when conscious layer is actively moving this hand
      if (consciousTargets[side + "Hand"] && speed > strongestHandSpeed) {
        strongestHandSpeed = speed;
        strongestHandWorld = curWorld;
      }

      // Wrist follow-through (drag opposite to hand velocity) only when the
      // conscious layer is actively driving this hand and no explicit wrist is authored.
      if (consciousTargets[side + "Hand"] && !consciousTargets[side + "Wrist"] && speed > 0.06) {
        const sign = side === "left" ? -1 : 1;
        // Moving up (+Y) -> wrist drags slightly down; moving forward (-Z) -> slight lag
        // WholeBodySolver._applyWristRotation expects [pitch(flex), yaw(dev), roll(forearm pronation)]
        const dragFlex = THREE.MathUtils.clamp(-localVel.y * 0.24, -0.28, 0.28);
        const dragDev = THREE.MathUtils.clamp(-localVel.x * 0.16 * sign, -0.20, 0.20);
        const dragPron = THREE.MathUtils.clamp(localVel.z * 0.14 * sign, -0.22, 0.22);
        out[side + "Wrist"] = {
          rotation: [dragFlex, dragDev, dragPron],
          blend: THREE.MathUtils.clamp(speed * 1.1, 0.15, 0.65)
        };
      }
    }

    // Anticipatory Gaze Coupling: briefly glance ~35% toward fast conscious hand gestures
    const wantsHandGlance = Boolean(!consciousTargets.gaze && strongestHandWorld && strongestHandSpeed > 0.28);
    const targetPull = wantsHandGlance ? THREE.MathUtils.clamp((strongestHandSpeed - 0.25) * 0.65, 0, 0.42) : 0;
    this.gazeHandPullWeight = smoothDampScalar(this.gazeHandPullWeight, targetPull, this.gazeHandPullVel, 0.22, clampedDt);

    if (strongestHandWorld && wantsHandGlance) {
      smoothDampVec3(this.gazeHandTargetWorld, strongestHandWorld, this.gazeHandTargetVel, 0.14, clampedDt);
    } else if (this.gazeHandPullWeight > 0.01) {
      const listenerVec = new THREE.Vector3(...listenerPosition);
      smoothDampVec3(this.gazeHandTargetWorld, listenerVec, this.gazeHandTargetVel, 0.25, clampedDt);
    }

    if (this.gazeHandPullWeight > 0.015) {
      out.gazeBlendTarget = this.gazeHandTargetWorld.toArray();
      out.gazeBlendAlpha = this.gazeHandPullWeight;
    }

    // --- 3. Locomotion Inertia Lean & Turn Banking ---
    if (rootPosition) {
      const curRoot = new THREE.Vector3(rootPosition.x, rootPosition.y, rootPosition.z);
      if (this.prevRootPos) {
        const curVel = curRoot.clone().sub(this.prevRootPos).multiplyScalar(1 / clampedDt);
        const accel = curVel.clone().sub(this.prevRootVel).multiplyScalar(1 / clampedDt);
        this.prevRootVel.copy(curVel);

        // Project onto avatar forward (-Z) and right (+X)
        const forward = new THREE.Vector3(-Math.sin(rootYaw), 0, -Math.cos(rootYaw));
        const right = new THREE.Vector3(Math.cos(rootYaw), 0, -Math.sin(rootYaw));
        const forwardSpeed = curVel.dot(forward);
        const forwardAccel = THREE.MathUtils.clamp(accel.dot(forward), -3, 3);
        const yawDelta = Math.atan2(Math.sin(rootYaw - this.prevRootYaw), Math.cos(rootYaw - this.prevRootYaw));
        const yawRate = THREE.MathUtils.clamp(yawDelta / clampedDt, -4, 4);

        // Lean forward slightly when accelerating/walking, settle back on braking
        const targetLean = THREE.MathUtils.clamp(-(forwardSpeed * 0.045 + forwardAccel * 0.028), -0.10, 0.07);
        // Bank slightly into turns
        const targetBank = THREE.MathUtils.clamp(-yawRate * 0.032 - curVel.dot(right) * 0.035, -0.09, 0.09);

        this.smoothedLeanPitch = smoothDampScalar(this.smoothedLeanPitch, targetLean, this.leanPitchVel, 0.18, clampedDt);
        this.smoothedBankRoll = smoothDampScalar(this.smoothedBankRoll, targetBank, this.bankRollVel, 0.18, clampedDt);

        out.chestAdditive[0] += this.smoothedLeanPitch;
        out.chestAdditive[2] += this.smoothedBankRoll;
        out.headAdditive[1] += THREE.MathUtils.clamp(yawRate * 0.08, -0.22, 0.22); // Look into turn!
      }
      this.prevRootPos = curRoot;
      this.prevRootYaw = rootYaw;
    }

    return out;
  }
}
