import * as THREE from "three";
import { smoothDampScalar, smoothDampVec3 } from "./SpringDamper.js";

/**
 * Unified Unconscious Motion Field:
 * Generates organic, non-repetitive whole-body unconscious behaviors at 60fps:
 * 1. Stance weight-shift state machine (left / center / right foot loading)
 * 2. Asymmetric organic breathing & micro-postural sway
 * 3. Eye -> Head -> Chest gaze cascade with natural saccades
 * 4. Onset-driven co-speech gestures (purposeful beats + smooth settle)
 */
export class ContinuousMotionField {
  constructor(rig) {
    this.rig = rig;
    this.mode = "idle"; // "idle" | "listening" | "thinking" | "speaking"
    this.phase = Math.random() * 100;
    this.energy = 0;
    this.prevEnergy = 0;

    // Gaze saccades smoothed with critically-damped spring
    this.nextGlanceAt = 0;
    this.glanceOffset = new THREE.Vector3();
    this.glanceVel = new THREE.Vector3();
    this.targetGlanceOffset = new THREE.Vector3();

    // Unconscious weight-shift state machine
    this.stanceState = 0; // -1 (left), 0 (center), +1 (right)
    this.nextWeightShiftAt = 0;
    this.weightShiftX = 0;
    this.weightShiftVel = { value: 0 };

    // Onset-driven co-speech gesture state (spring-smoothed to avoid abrupt target jumps)
    this.gestureActiveUntil = 0;
    this.nextGestureBeatAt = 0;
    this.gestureHandSide = "both";
    this.gestureBeatCount = 0;
    this.gestureTargetR = new THREE.Vector3(0.22, 1.0, -0.24);
    this.gestureTargetL = new THREE.Vector3(-0.22, 0.97, -0.22);
    this.smoothedGestureR = new THREE.Vector3(0.22, 1.0, -0.24);
    this.smoothedGestureL = new THREE.Vector3(-0.22, 0.97, -0.22);
    this.gestureVelR = new THREE.Vector3();
    this.gestureVelL = new THREE.Vector3();
    this.gestureInit = false;
  }

  setRig(rig) {
    this.rig = rig;
  }

  setMode(mode) {
    if (this.mode !== mode) {
      this.mode = mode;
    }
  }

  sample(dt, options = {}) {
    const {
      isSpeaking = false,
      isListening = false,
      isThinking = false,
      audioEnergy = 0,
      listenerPosition = [0, 1.55, -1.5],
      scheduledTargets = {},
      nowMs = performance.now(),
      locomotionActive = false
    } = options;

    this.phase += dt;
    const t = this.phase;

    this.prevEnergy = this.energy;
    const targetEnergy = isSpeaking ? THREE.MathUtils.clamp(audioEnergy || 0.55, 0.2, 1.4) : 0.0;
    this.energy += (targetEnergy - this.energy) * (1 - Math.exp(-10 * dt));

    if (isSpeaking) this.mode = "speaking";
    else if (isThinking) this.mode = "thinking";
    else if (isListening) this.mode = "listening";
    else this.mode = "idle";

    const out = {};
    const h = this.rig?.height || 1.65;

    // 1. Unconscious Stance Weight-Shift (left / center / right) when standing
    if (!locomotionActive && !scheduledTargets.hips) {
      if (nowMs >= this.nextWeightShiftAt) {
        const choices = [-1, 0, 1].filter(s => s !== this.stanceState);
        this.stanceState = choices[Math.floor(Math.random() * choices.length)];
        this.nextWeightShiftAt = nowMs + 4200 + Math.random() * 4500;
      }
      const targetShift = this.stanceState * h * 0.022;
      this.weightShiftX = smoothDampScalar(this.weightShiftX, targetShift, this.weightShiftVel, 1.35, dt);
      out.unconsciousWeightShift = this.weightShiftX; // meters (+right, -left)
    } else {
      this.weightShiftX = smoothDampScalar(this.weightShiftX, 0, this.weightShiftVel, 0.45, dt);
    }

    // 2. Asymmetric organic breathing (faster inhale, slower relaxed exhale)
    const breathCycle = (t * 0.24) % 1; // ~4.1s per breath
    const breathWave = breathCycle < 0.38
      ? Math.sin((breathCycle / 0.38) * Math.PI * 0.5)
      : Math.cos(((breathCycle - 0.38) / 0.62) * Math.PI * 0.5);
    const breathAmp = this.mode === "speaking" ? 0.022 : 0.016;

    // Small organic finger motion keeps idle, listening, and speaking hands alive;
    // conscious finger tracks always take priority in the caller.
    if (!scheduledTargets.leftFingers) {
      const pulse = this.mode === "speaking" ? 0.08 : this.mode === "thinking" ? 0.04 : 0.03;
      const curlOffset = Math.sin(t * 1.55 + 0.6) * pulse;
      out.leftFingers = { fromShape: "relaxed", toShape: "relaxed", mix: 1, curlOffset, blend: 0.75 };
    }
    if (!scheduledTargets.rightFingers) {
      const pulse = this.mode === "speaking" ? 0.09 : this.mode === "thinking" ? 0.04 : 0.03;
      const curlOffset = Math.sin(t * 1.55) * pulse;
      out.rightFingers = { fromShape: "relaxed", toShape: "relaxed", mix: 1, curlOffset, blend: 0.75 };
    }

    // 3. Continuous Gaze with natural saccades + Spring-Damper smoothing
    if (!scheduledTargets.gaze) {
      if (nowMs >= this.nextGlanceAt) {
        if (this.mode === "thinking") {
          this.targetGlanceOffset.set((Math.random() > 0.5 ? 1 : -1) * 0.34, 0.16 + Math.random() * 0.10, 0);
          this.nextGlanceAt = nowMs + 1500 + Math.random() * 1400;
        } else if (this.mode === "listening") {
          this.targetGlanceOffset.set((Math.random() - 0.5) * 0.07, (Math.random() - 0.5) * 0.04, 0);
          this.nextGlanceAt = nowMs + 2000 + Math.random() * 2200;
        } else {
          this.targetGlanceOffset.set((Math.random() - 0.5) * 0.28, (Math.random() - 0.5) * 0.11, 0);
          this.nextGlanceAt = nowMs + 2400 + Math.random() * 3600;
        }
      }
      smoothDampVec3(this.glanceOffset, this.targetGlanceOffset, this.glanceVel, 0.22, dt);
      out.gaze = {
        position: [
          listenerPosition[0] + this.glanceOffset.x,
          listenerPosition[1] + this.glanceOffset.y,
          listenerPosition[2] + this.glanceOffset.z
        ],
        frame: "world"
      };
    }

    // 4. Head & Chest sympathetic cascade
    const w1 = Math.sin(t * 0.71);
    const w2 = Math.sin(t * 1.37 + 1.1);
    const w3 = Math.cos(t * 0.43 + 2.3);

    if (!scheduledTargets.head) {
      let pitch = (breathWave - 0.5) * 0.012 + w3 * 0.015;
      let yaw = w1 * 0.022;
      let roll = -this.weightShiftX * 1.1 + w2 * 0.012;
      if (this.mode === "listening") {
        pitch += Math.max(0, Math.sin(t * 2.6)) * 0.038;
        roll += 0.035;
      } else if (this.mode === "thinking") {
        pitch -= 0.055 + w3 * 0.015;
        yaw += 0.08 * Math.sin(t * 0.45);
        roll += 0.065;
      } else if (this.mode === "speaking") {
        pitch += (w2 * 0.035 + Math.sin(t * 4.1) * 0.015) * this.energy;
        yaw += w1 * 0.055 * this.energy;
        roll += w3 * 0.03 * this.energy;
      }
      out.head = { rotation: [pitch, yaw, roll], frame: "rootLocal", blend: 0.78 };
    }

    if (!scheduledTargets.chest && !locomotionActive) {
      let cPitch = (breathWave - 0.5) * breathAmp;
      let cYaw = this.glanceOffset.x * 0.14 + w3 * 0.016;
      let cRoll = -this.weightShiftX * 0.85 + w1 * 0.010;
      if (this.mode === "speaking") {
        cPitch += w2 * 0.022 * this.energy;
        cYaw += w1 * 0.038 * this.energy;
      } else if (this.mode === "listening") {
        cPitch -= 0.022;
      }
      out.chest = { rotation: [cPitch, cYaw, cRoll], frame: "rootLocal", blend: 0.72 };
    }

    // 5. Onset-driven Co-Speech / Thinking Hand Gestures (purposeful beats, smooth spring interpolation)
    // Skip procedural hand gestures while walking so locomotion arm swing stays unobstructed.
    if (!locomotionActive) {
      if (this.mode === "speaking" && this.energy > 0.25) {
        const energyRise = this.energy - this.prevEnergy;
        if (nowMs >= this.nextGestureBeatAt || (energyRise > 0.14 && nowMs >= this.gestureActiveUntil - 200)) {
          this.gestureHandSide = this.gestureBeatCount === 0
            ? "both"
            : (Math.random() > 0.35 ? "right" : (Math.random() > 0.5 ? "left" : "both"));
          this.gestureBeatCount++;
          const rx = 0.20 + Math.random() * 0.08;
          const ry = h * (0.58 + Math.random() * 0.09);
          const rz = -0.20 - Math.random() * 0.09;
          this.gestureTargetR.set(rx, ry, rz);
          this.gestureTargetL.set(-rx, ry - 0.03, rz + 0.02);
          if (!this.gestureInit) {
            this.smoothedGestureR.copy(this.gestureTargetR);
            this.smoothedGestureL.copy(this.gestureTargetL);
            this.gestureInit = true;
          }
          this.gestureActiveUntil = nowMs + 1050 + Math.random() * 750;
          this.nextGestureBeatAt = nowMs + 1400 + Math.random() * 1400;
        }

        smoothDampVec3(this.smoothedGestureR, this.gestureTargetR, this.gestureVelR, 0.22, dt);
        smoothDampVec3(this.smoothedGestureL, this.gestureTargetL, this.gestureVelL, 0.22, dt);

        if (nowMs < this.gestureActiveUntil) {
          const remainingMs = this.gestureActiveUntil - nowMs;
          const fadeOut = THREE.MathUtils.clamp(remainingMs / 280, 0.15, 1);
          if (!scheduledTargets.rightHand && (this.gestureHandSide === "right" || this.gestureHandSide === "both")) {
            out.rightHand = {
              position: [
                this.smoothedGestureR.x + w1 * 0.02 * this.energy,
                this.smoothedGestureR.y + w2 * 0.025 * this.energy,
                this.smoothedGestureR.z
              ],
              frame: "rootLocal",
              blend: 0.82 * fadeOut
            };
          }
          if (!scheduledTargets.leftHand && (this.gestureHandSide === "left" || this.gestureHandSide === "both")) {
            out.leftHand = {
              position: [
                this.smoothedGestureL.x + w3 * 0.02 * this.energy,
                this.smoothedGestureL.y - w2 * 0.02 * this.energy,
                this.smoothedGestureL.z
              ],
              frame: "rootLocal",
              blend: 0.78 * fadeOut
            };
          }
        }
      } else if (this.mode === "thinking" && !scheduledTargets.rightHand) {
        out.rightHand = {
          position: [0.14 + w1 * 0.012, h * 0.74 + (breathWave - 0.5) * 0.01, -0.22],
          frame: "rootLocal",
          blend: 0.65
        };
      }
    }

    return out;
  }
}
