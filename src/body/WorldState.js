import * as THREE from "three";
import { characterAxesInWorld } from "./CoordinateFrame.js";

export class WorldState {
  constructor(rig) {
    this.rig = rig;
    this.locomotion = null;
    this.stateSeq = 0;
    this.lastArmTracking = [];
    this.lastLandmarkTracking = [];
    this.lastTrajectorySamples = [];
    this.environment = {
      floor: { height: 0, normal: [0, 1, 0], bounds: { min: [-5, 0, -5], max: [5, 0, 5] } },
      obstacles: [],
      objects: []
    };
  }

  setRig(rig) {
    this.rig = rig;
  }

  setLocomotionController(controller) {
    this.locomotion = controller;
  }

  setEnvironment(environment = {}) {
    const obstacles = Array.isArray(environment.obstacles) ? environment.obstacles : [];
    const objects = Array.isArray(environment.objects) ? environment.objects : [];
    const validBox = item => Array.isArray(item?.min) && Array.isArray(item?.max)
      && [...item.min, ...item.max].length === 6
      && [...item.min, ...item.max].every(Number.isFinite)
      && item.min.every((value, index) => value <= item.max[index]);
    this.environment = {
      floor: environment.floor && Number.isFinite(environment.floor.height)
        ? { height: environment.floor.height, normal: [0, 1, 0], bounds: environment.floor.bounds ?? null }
        : this.environment.floor,
      obstacles: obstacles.filter(validBox).map(item => ({
        id: String(item.id ?? "obstacle").slice(0, 64), min: [...item.min], max: [...item.max]
      })),
      objects: objects.filter(item => Array.isArray(item.position) && item.position.length === 3
        && item.position.every(Number.isFinite)).map(item => ({
        id: String(item.id ?? "object").slice(0, 64), type: String(item.type ?? "object").slice(0, 32),
        position: [...item.position], size: Array.isArray(item.size) && item.size.length === 3
          && item.size.every(Number.isFinite) ? [...item.size] : null
      }))
    };
  }

  capture(options = {}) {
    this.stateSeq++;
    const isSpeaking = Boolean(options.isSpeaking);
    const scene = this.rig?.avatar?.scene;

    if (scene) {
      scene.updateMatrixWorld(true);
    }

    const rootPos = new THREE.Vector3();
    let rootYaw = 0;
    let rootRotation = [0, 0, 0];
    if (scene) {
      scene.getWorldPosition(rootPos);
      const rootEuler = new THREE.Euler().setFromQuaternion(
        scene.getWorldQuaternion(new THREE.Quaternion()), "YXZ"
      );
      rootYaw = rootEuler.y;
      rootRotation = [rootEuler.x, rootEuler.y, rootEuler.z];
    }

    const landmarksWorld = {};
    const trackedLandmarks = new Set([
      ...this.rig?.bones?.keys?.() ?? [],
      "headTop", "leftShoulder", "rightShoulder", "leftElbow", "rightElbow"
    ]);
    const boneAliases = {
      leftShoulder: "leftUpperArm", rightShoulder: "rightUpperArm",
      leftElbow: "leftLowerArm", rightElbow: "rightLowerArm"
    };
    for (const name of trackedLandmarks) {
      const pos = new THREE.Vector3();
      const worldPos = this.rig?.getLandmarkWorldPosition(boneAliases[name] || name, pos);
      if (worldPos) {
        landmarksWorld[name] = [
          Number(worldPos.x.toFixed(4)),
          Number(worldPos.y.toFixed(4)),
          Number(worldPos.z.toFixed(4))
        ];
      }
    }
    // Publish readable anatomical aliases (knee, ankle, palm, etc.) alongside
    // the normalized VRM bone names. These are skeletal anchors, not surface
    // points, and missing optional VRM bones remain unavailable in bodyMap.
    for (const [name, definition] of Object.entries(this.rig?.bodyCalibration?.points ?? {})) {
      if (!definition.available || !definition.bone || !Array.isArray(definition.offsetBoneLocal)) continue;
      const bone = this.rig.getBone(definition.bone);
      if (!bone) continue;
      const worldPos = bone.localToWorld(new THREE.Vector3(...definition.offsetBoneLocal));
      landmarksWorld[name] = [
        Number(worldPos.x.toFixed(4)),
        Number(worldPos.y.toFixed(4)),
        Number(worldPos.z.toFixed(4))
      ];
    }

    const leftArmReach = this.rig?.armLengths.get("left")?.total ?? 0.5;
    const rightArmReach = this.rig?.armLengths.get("right")?.total ?? 0.5;
    const leftShoulder = this.rig?.getBoneWorldPosition("leftUpperArm", new THREE.Vector3());
    const rightShoulder = this.rig?.getBoneWorldPosition("rightUpperArm", new THREE.Vector3());
    const shoulderWidth = leftShoulder && rightShoulder ? leftShoulder.distanceTo(rightShoulder) : 0.3;
    const toRootLocal = position => {
      if (!position) return null;
      const local = scene ? scene.worldToLocal(position.clone()) : position.clone().sub(rootPos);
      return local.toArray().map(value => Number(value.toFixed(4)));
    };
    const handWorkspace = {
      left: { centerRootLocal: toRootLocal(leftShoulder), radius: Number((leftArmReach * 0.995).toFixed(3)) },
      right: { centerRootLocal: toRootLocal(rightShoulder), radius: Number((rightArmReach * 0.995).toFixed(3)) }
    };

    const worldAxes = characterAxesInWorld(rootYaw);
    const roundVec = vec => vec.map(value => Number(value.toFixed(4)));

    return {
      stateSeq: this.stateSeq,
      timeSec: Number((performance.now() / 1000).toFixed(3)),
      feedback: {
        lastResult: options.lastResult || "success",
        unreachableTargets: Array.isArray(options.lastUnreachableReport)
          ? options.lastUnreachableReport : [],
        armTracking: this.lastArmTracking,
        landmarkTracking: this.lastLandmarkTracking,
        trajectorySamples: this.lastTrajectorySamples
      },
      units: { distance: "meters", time: "seconds" },
      coordinateFrames: {
        world: "scene world coordinates (Y-up; camera/listener starts on -Z; yaw=0 faces world -Z)",
        rootLocal: "character-local coordinates relative to avatar root (+Y up, -Z chest/forward, +Z back, +X character right, -X character left)"
      },
      environment: {
        floor: this.environment.floor,
        obstacles: this.environment.obstacles,
        objects: this.environment.objects
      },
      avatar: {
        height: Number((this.rig?.height ?? 1.6).toFixed(3)),
        root: {
          position: [
            Number(rootPos.x.toFixed(4)),
            Number(rootPos.y.toFixed(4)),
            Number(rootPos.z.toFixed(4))
          ],
          yawRad: rootYaw,
          rotationRad: rootRotation,
          forwardWorld: roundVec(worldAxes.forward),
          backWorld: roundVec(worldAxes.back),
          rightWorld: roundVec(worldAxes.right)
        },
        currentPose: options.currentPose || "standing",
        support: {
          leftFoot: (!this.locomotion?.isWalking && !this.locomotion?.isTurning) || !this.locomotion.footContacts.left.swinging,
          rightFoot: (!this.locomotion?.isWalking && !this.locomotion?.isTurning) || !this.locomotion.footContacts.right.swinging
        },
        landmarksWorld,
        limbs: {
          leftArmReach: Number(leftArmReach.toFixed(3)),
          rightArmReach: Number(rightArmReach.toFixed(3)),
          shoulderWidth: Number(shoulderWidth.toFixed(3))
        },
        handWorkspace,
        bodyMap: this.rig?.bodyCalibration ?? null
      },
      activity: {
        isSpeaking,
        activeUtterance: options.activeUtterance || null,
        isWalking: Boolean(this.locomotion?.isWalking),
        isTurning: Boolean(this.locomotion?.isTurning),
        walkSpeed: Number((this.locomotion?.currentSpeed ?? 0).toFixed(3))
      }
    };
  }
}
