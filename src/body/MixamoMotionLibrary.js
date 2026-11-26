import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

/**
 * Mixamo bone name -> VRM 1.0 normalized humanoid bone name.
 * Supports both `mixamorigHips` and `mixamorig:Hips` naming conventions.
 */
const MIXAMO_TO_VRM_MAP = {
  Hips: "hips",
  Spine: "spine",
  Spine1: "chest",
  Spine2: "upperChest",
  Neck: "neck",
  Head: "head",
  LeftShoulder: "leftShoulder",
  LeftArm: "leftUpperArm",
  LeftForeArm: "leftLowerArm",
  LeftHand: "leftHand",
  LeftHandThumb1: "leftThumbMetacarpal",
  LeftHandThumb2: "leftThumbProximal",
  LeftHandThumb3: "leftThumbDistal",
  LeftHandIndex1: "leftIndexProximal",
  LeftHandIndex2: "leftIndexIntermediate",
  LeftHandIndex3: "leftIndexDistal",
  LeftHandMiddle1: "leftMiddleProximal",
  LeftHandMiddle2: "leftMiddleIntermediate",
  LeftHandMiddle3: "leftMiddleDistal",
  LeftHandRing1: "leftRingProximal",
  LeftHandRing2: "leftRingIntermediate",
  LeftHandRing3: "leftRingDistal",
  LeftHandPinky1: "leftLittleProximal",
  LeftHandPinky2: "leftLittleIntermediate",
  LeftHandPinky3: "leftLittleDistal",
  RightShoulder: "rightShoulder",
  RightArm: "rightUpperArm",
  RightForeArm: "rightLowerArm",
  RightHand: "rightHand",
  RightHandThumb1: "rightThumbMetacarpal",
  RightHandThumb2: "rightThumbProximal",
  RightHandThumb3: "rightThumbDistal",
  RightHandIndex1: "rightIndexProximal",
  RightHandIndex2: "rightIndexIntermediate",
  RightHandIndex3: "rightIndexDistal",
  RightHandMiddle1: "rightMiddleProximal",
  RightHandMiddle2: "rightMiddleIntermediate",
  RightHandMiddle3: "rightMiddleDistal",
  RightHandRing1: "rightRingProximal",
  RightHandRing2: "rightRingIntermediate",
  RightHandRing3: "rightRingDistal",
  RightHandPinky1: "rightLittleProximal",
  RightHandPinky2: "rightLittleIntermediate",
  RightHandPinky3: "rightLittleDistal",
  LeftUpLeg: "leftUpperLeg",
  LeftLeg: "leftLowerLeg",
  LeftFoot: "leftFoot",
  LeftToeBase: "leftToes",
  RightUpLeg: "rightUpperLeg",
  RightLeg: "rightLowerLeg",
  RightFoot: "rightFoot",
  RightToeBase: "rightToes",
};

function normalizeMixamoBoneKey(rawName) {
  return String(rawName || "")
    .replace(/^mixamorig[:_]?/i, "")
    .trim();
}

let cachedAssetPromise = null;

async function loadMixamoSourceAsset(url = "/animations/Xbot.glb") {
  if (!cachedAssetPromise) {
    const loader = new GLTFLoader();
    cachedAssetPromise = loader.loadAsync(url).catch((err) => {
      cachedAssetPromise = null;
      throw err;
    });
  }
  return cachedAssetPromise;
}

/**
 * Retarget a single Mixamo AnimationClip onto a loaded VRM instance.
 */
function retargetMixamoClip(sourceClip, sourceScene, vrm) {
  const tracks = [];
  const restRotationInverse = new THREE.Quaternion();
  const parentRestWorldRotation = new THREE.Quaternion();
  const _quatA = new THREE.Quaternion();
  const _vec3 = new THREE.Vector3();

  sourceScene.updateMatrixWorld(true);
  vrm.scene.updateMatrixWorld(true);

  // Find Mixamo hips height for proportional vertical/sway scaling
  const mixamoHips =
    sourceScene.getObjectByName("mixamorig:Hips") ||
    sourceScene.getObjectByName("mixamorigHips");
  const motionHipsHeight = mixamoHips ? Math.abs(mixamoHips.position.y) || 1.0 : 1.0;

  const vrmHips = vrm.humanoid?.getNormalizedBoneNode("hips");
  const vrmHipsY = vrmHips ? vrmHips.getWorldPosition(_vec3).y : 0.9;
  const vrmRootY = vrm.scene.getWorldPosition(new THREE.Vector3()).y;
  const vrmHipsHeight = Math.max(0.2, Math.abs(vrmHipsY - vrmRootY));
  const hipsPositionScale = vrmHipsHeight / motionHipsHeight;

  const isVrm0 = vrm.meta?.metaVersion === "0";

  // Build quick lookup from normalized Mixamo name to scene node
  const sourceNodes = new Map();
  sourceScene.traverse((obj) => {
    if (obj.name) {
      sourceNodes.set(obj.name, obj);
      sourceNodes.set(normalizeMixamoBoneKey(obj.name), obj);
    }
  });

  for (const track of sourceClip.tracks) {
    const dotIdx = track.name.lastIndexOf(".");
    if (dotIdx <= 0) continue;
    const rawNodeName = track.name.slice(0, dotIdx);
    const propertyName = track.name.slice(dotIdx + 1);

    const mixamoKey = normalizeMixamoBoneKey(rawNodeName);
    const vrmBoneName = MIXAMO_TO_VRM_MAP[mixamoKey];
    if (!vrmBoneName) continue;

    const vrmNode = vrm.humanoid?.getNormalizedBoneNode(vrmBoneName);
    const mixamoRigNode = sourceNodes.get(rawNodeName) || sourceNodes.get(mixamoKey);
    if (!vrmNode || !mixamoRigNode) continue;

    if (track instanceof THREE.QuaternionKeyframeTrack) {
      mixamoRigNode.getWorldQuaternion(restRotationInverse).invert();
      if (mixamoRigNode.parent) {
        mixamoRigNode.parent.getWorldQuaternion(parentRestWorldRotation);
      } else {
        parentRestWorldRotation.identity();
      }

      const values = Float32Array.from(track.values);
      for (let i = 0; i < values.length; i += 4) {
        _quatA.fromArray(values, i);
        _quatA.premultiply(parentRestWorldRotation).multiply(restRotationInverse);
        _quatA.toArray(values, i);
      }

      if (isVrm0) {
        for (let i = 0; i < values.length; i += 4) {
          values[i] = -values[i];
          values[i + 2] = -values[i + 2];
        }
      }

      tracks.push(
        new THREE.QuaternionKeyframeTrack(
          `${vrmNode.name}.quaternion`,
          track.times,
          values
        )
      );
    } else if (track instanceof THREE.VectorKeyframeTrack && propertyName === "position" && vrmBoneName === "hips") {
      // Keep vertical bounce & subtle lateral sway relative to the VRM's own rest hips position,
      // removing forward root drift so LocomotionController owns world XZ travel cleanly
      // and feet stay grounded without floating or sinking.
      const values = Float32Array.from(track.values);
      const count = values.length / 3;
      const baseX = values[0] || 0;
      const baseZ = values[2] || 0;
      const endX = values[(count - 1) * 3] || baseX;
      const endZ = values[(count - 1) * 3 + 2] || baseZ;
      let sumY = 0;
      for (let i = 0; i < count; i++) sumY += values[i * 3 + 1] || 0;
      const meanY = count > 0 ? sumY / count : motionHipsHeight;
      const restHipsX = vrmHips ? vrmHips.position.x : 0;
      const restHipsY = vrmHips ? vrmHips.position.y : vrmHipsHeight;
      const restHipsZ = vrmHips ? vrmHips.position.z : 0;

      for (let i = 0; i < count; i++) {
        const alpha = count > 1 ? i / (count - 1) : 0;
        const ix = i * 3;
        // Detrend horizontal drift so loops stay in-place
        const dx = values[ix] - (baseX + (endX - baseX) * alpha);
        const dy = (values[ix + 1] || meanY) - meanY;
        const dz = values[ix + 2] - (baseZ + (endZ - baseZ) * alpha);
        values[ix] = restHipsX + dx * hipsPositionScale * (isVrm0 ? -1 : 1);
        values[ix + 1] = restHipsY + dy * hipsPositionScale;
        values[ix + 2] = restHipsZ + dz * hipsPositionScale * (isVrm0 ? -1 : 1);
      }

      tracks.push(
        new THREE.VectorKeyframeTrack(
          `${vrmNode.name}.position`,
          track.times,
          values
        )
      );
    }
  }

  return new THREE.AnimationClip(sourceClip.name, sourceClip.duration, tracks);
}

/**
 * Manages real human mocap clips (from Mixamo Xbot.glb) retargeted onto the active VRM,
 * providing a natural base layer (idle, walk, run, agree, headShake, sad_pose)
 * beneath WholeBodySolver and ContinuousMotionField.
 */
export class MixamoMotionLibrary {
  constructor(vrm) {
    this.vrm = vrm;
    this.mixer = vrm?.scene ? new THREE.AnimationMixer(vrm.scene) : null;
    this.actions = new Map();
    this.currentState = null;
    this.activeWeight = 0;
    this.ready = false;
    this.loading = false;
    this.loadError = null;
  }

  async init(url = "/animations/Xbot.glb") {
    if (!this.vrm || !this.mixer || this.loading) return;
    this.loading = true;
    try {
      const gltf = await loadMixamoSourceAsset(url);
      for (const clip of gltf.animations || []) {
        const retargeted = retargetMixamoClip(clip, gltf.scene, this.vrm);
        const action = this.mixer.clipAction(retargeted);
        if (clip.name === "agree" || clip.name === "headShake") {
          action.setLoop(THREE.LoopOnce, 1);
          action.clampWhenFinished = false;
        } else {
          action.setLoop(THREE.LoopRepeat, Infinity);
        }
        this.actions.set(clip.name, action);
      }

      if (this.actions.has("idle")) {
        const idleAction = this.actions.get("idle");
        idleAction.reset().setEffectiveWeight(1).play();
        this.currentState = "idle";
        this.activeWeight = 1;
      } else if (this.actions.has("walk")) {
        const walkAction = this.actions.get("walk");
        walkAction.reset().setEffectiveWeight(0).play();
        this.currentState = "walk";
      }
      this.ready = this.actions.size > 0;
    } catch (err) {
      this.loadError = err;
      console.warn("[MixamoMotionLibrary] Failed to load mocap base clips:", err);
    } finally {
      this.loading = false;
    }
  }

  transitionTo(stateName, fadeSec = 0.28) {
    if (!this.ready || !this.actions.has(stateName)) return;
    if (this.currentState === stateName) return;

    const prev = this.currentState ? this.actions.get(this.currentState) : null;
    const next = this.actions.get(stateName);
    next.enabled = true;
    next.reset().setEffectiveWeight(1).play();
    if (prev && prev !== next) {
      prev.crossFadeTo(next, fadeSec, true);
    }
    this.currentState = stateName;
  }

  playOneShot(name, fadeSec = 0.18) {
    if (!this.ready || !this.actions.has(name)) return;
    const action = this.actions.get(name);
    action.reset().setEffectiveWeight(0.85).fadeIn(fadeSec).play();
  }

  update(dt, options = {}) {
    if (!this.ready || !this.mixer) return false;
    const {
      isWalking = false,
      isTurning = false,
      isSitting = false,
      speed = 0,
      walkSpeed = 0.8,
    } = options;

    const wantsBaseMocap = !isSitting;
    const targetWeight = wantsBaseMocap ? 1 : 0;
    this.activeWeight += (targetWeight - this.activeWeight) * (1 - Math.exp(-10 * dt));

    if (this.activeWeight < 0.01) {
      this.activeWeight = 0;
      for (const action of this.actions.values()) {
        action.setEffectiveWeight(0);
      }
      return false;
    }

    let desired = "idle";
    if (isWalking && speed > 1.35 && this.actions.has("run")) {
      desired = "run";
    } else if ((isWalking || isTurning) && this.actions.has("walk")) {
      desired = "walk";
    } else if (!this.actions.has("idle") && this.actions.has("walk")) {
      desired = "walk";
    }

    if (this.actions.has(desired)) {
      const fadeSec = desired === "idle" ? 0.32 : 0.22;
      this.transitionTo(desired, fadeSec);
      const active = this.actions.get(desired);
      active.setEffectiveWeight(this.activeWeight);
      if (desired === "idle") {
        active.timeScale = 0.92;
      } else {
        const refSpeed = desired === "run" ? 2.2 : Math.max(0.4, walkSpeed);
        const speedScale = isTurning && !isWalking
          ? 0.65
          : THREE.MathUtils.clamp(speed / refSpeed, 0.5, 1.45);
        active.timeScale = speedScale;
      }
    }

    this.mixer.update(dt);
    return true;
  }

  dispose() {
    if (this.mixer) {
      this.mixer.stopAllAction();
      this.mixer = null;
    }
    this.actions.clear();
    this.ready = false;
  }
}
