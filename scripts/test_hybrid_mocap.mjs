import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import fs from "node:fs";
import path from "node:path";
import { AvatarRig } from "../src/body/AvatarRig.js";
import { WholeBodySolver } from "../src/body/WholeBodySolver.js";
import { WorldState } from "../src/body/WorldState.js";
import { MixamoMotionLibrary } from "../src/body/MixamoMotionLibrary.js";

function createMockVrmAvatar() {
  const root = new THREE.Group();
  const nodes = new Map();
  const makeBone = (name, parent, x, y, z) => {
    const b = new THREE.Object3D();
    b.name = name;
    b.position.set(x, y, z);
    parent.add(b);
    nodes.set(name, b);
    return b;
  };
  const hips = makeBone("hips", root, 0, 0.95, 0);
  const spine = makeBone("spine", hips, 0, 0.09, 0);
  const chest = makeBone("chest", spine, 0, 0.12, 0);
  const upperChest = makeBone("upperChest", chest, 0, 0.12, 0);
  const neck = makeBone("neck", upperChest, 0, 0.14, 0);
  const head = makeBone("head", neck, 0, 0.09, 0);
  makeBone("leftEye", head, -0.03, 0.06, -0.05);
  makeBone("rightEye", head, 0.03, 0.06, -0.05);

  const lShoulder = makeBone("leftShoulder", upperChest, -0.04, 0.11, 0);
  const lUpper = makeBone("leftUpperArm", lShoulder, -0.11, -0.02, 0);
  const lLower = makeBone("leftLowerArm", lUpper, -0.24, 0, 0);
  makeBone("leftHand", lLower, -0.24, 0, 0);

  const rShoulder = makeBone("rightShoulder", upperChest, 0.04, 0.11, 0);
  const rUpper = makeBone("rightUpperArm", rShoulder, 0.11, -0.02, 0);
  const rLower = makeBone("rightLowerArm", rUpper, 0.24, 0, 0);
  makeBone("rightHand", rLower, 0.24, 0, 0);

  const lUpLeg = makeBone("leftUpperLeg", hips, -0.09, -0.05, 0);
  const lLoLeg = makeBone("leftLowerLeg", lUpLeg, 0, -0.42, 0);
  const lFoot = makeBone("leftFoot", lLoLeg, 0, -0.42, 0);
  makeBone("leftToes", lFoot, 0, -0.06, -0.12);

  const rUpLeg = makeBone("rightUpperLeg", hips, 0.09, -0.05, 0);
  const rLoLeg = makeBone("rightLowerLeg", rUpLeg, 0, -0.42, 0);
  const rFoot = makeBone("rightFoot", rLoLeg, 0, -0.42, 0);
  makeBone("rightToes", rFoot, 0, -0.06, -0.12);

  const boxMesh = new THREE.Mesh(new THREE.BoxGeometry(0.4, 1.7, 0.25));
  boxMesh.position.set(0, 0.85, 0);
  root.add(boxMesh);

  return {
    scene: root,
    meta: { metaVersion: "1" },
    userData: {},
    humanoid: { getNormalizedBoneNode: (name) => nodes.get(name) || null },
    update: () => {}
  };
}

function assert(cond, msg) {
  if (!cond) throw new Error("ASSERTION FAILED: " + msg);
}

async function run() {
  const glbPath = path.resolve("public/animations/Xbot.glb");
  const buf = fs.readFileSync(glbPath);
  const arrayBuffer = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);

  GLTFLoader.prototype.loadAsync = function () {
    return new Promise((resolve, reject) => {
      this.parse(arrayBuffer, "", resolve, reject);
    });
  };

  const avatar = createMockVrmAvatar();
  const rig = new AvatarRig(avatar);
  const solver = new WholeBodySolver(rig);
  const worldState = new WorldState(rig);
  const mocap = new MixamoMotionLibrary(avatar);

  await mocap.init("/animations/Xbot.glb");
  assert(mocap.ready, "MixamoMotionLibrary must be ready");
  assert(mocap.actions.has("idle") && mocap.actions.has("walk") && mocap.actions.has("run"), "idle/walk/run clips must be loaded");
  console.log("[PASS] 1. Xbot.glb loaded & retargeted clips:", [...mocap.actions.keys()].join(", "));

  // 2. Test idle mocap base
  const restHipsY = rig.getRestPosition("hips").y;
  const idleHipsYs = [];
  const idleFootYs = [];
  let idleChestMotion = 0;
  let prevChestQ = null;
  for (let i = 0; i < 60; i++) {
    const active = mocap.update(1 / 30, { isWalking: false, isTurning: false, isSitting: false, speed: 0 });
    assert(active, "Idle mocap should be active");
    avatar.scene.updateMatrixWorld(true);
    solver.solve({ gaze: { position: [0, 1.5, -1.5], frame: "world" } }, worldState, 1 / 30, false, { mocapBaseActive: true });
    avatar.scene.updateMatrixWorld(true);
    idleHipsYs.push(rig.getBone("hips").position.y);
    idleFootYs.push(rig.getBoneWorldPosition("leftFoot").y, rig.getBoneWorldPosition("rightFoot").y);
    const cq = rig.getBone("chest").quaternion.clone();
    if (prevChestQ) idleChestMotion += cq.angleTo(prevChestQ);
    prevChestQ = cq;
  }
  const minHipsY = Math.min(...idleHipsYs);
  const maxHipsY = Math.max(...idleHipsYs);
  const minFootY = Math.min(...idleFootYs);
  const maxFootY = Math.max(...idleFootYs);
  assert(Math.abs(minHipsY - restHipsY) < 0.15 && Math.abs(maxHipsY - restHipsY) < 0.15,
    `Idle hips Y should stay near rest (${restHipsY.toFixed(3)}), got [${minHipsY.toFixed(3)}, ${maxHipsY.toFixed(3)}]`);
  assert(idleChestMotion > 0.01, `Idle mocap should have organic upper-body motion, got ${idleChestMotion}`);
  console.log(`[PASS] 2. Idle mocap grounded & organic: hipsY=[${minHipsY.toFixed(3)}, ${maxHipsY.toFixed(3)}] (rest=${restHipsY}), footY=[${minFootY.toFixed(3)}, ${maxFootY.toFixed(3)}], chestMotion=${idleChestMotion.toFixed(3)}rad`);

  // 3. Test walk mocap + simultaneous right-hand IK wave/raise (walking + gesture!)
  const targetHandPos = [0.28, 1.45, -0.32];
  let walkFootZMin = Infinity, walkFootZMax = -Infinity;
  let walkLeftHandZMin = Infinity, walkLeftHandZMax = -Infinity;
  let finalRightErr = Infinity;
  let maxPen = 0;

  for (let i = 0; i < 60; i++) {
    const active = mocap.update(1 / 30, { isWalking: true, isTurning: false, isSitting: false, speed: 0.8, walkSpeed: 0.8 });
    assert(active, "Walk mocap should be active");
    avatar.scene.updateMatrixWorld(true);
    solver.solve({
      rightHand: { position: targetHandPos, frame: "rootLocal", blend: 1.0 },
      gaze: { position: [0, 1.5, -1.5], frame: "world" }
    }, worldState, 1 / 30, true, { mocapBaseActive: true });
    avatar.scene.updateMatrixWorld(true);

    const lf = rig.getBoneWorldPosition("leftFoot");
    const lh = rig.getBoneWorldPosition("leftHand");
    const rh = rig.getBoneWorldPosition("rightHand");
    walkFootZMin = Math.min(walkFootZMin, lf.z);
    walkFootZMax = Math.max(walkFootZMax, lf.z);
    walkLeftHandZMin = Math.min(walkLeftHandZMin, lh.z);
    walkLeftHandZMax = Math.max(walkLeftHandZMax, lh.z);
    finalRightErr = rh.distanceTo(new THREE.Vector3(...targetHandPos));
    const col = solver.measureSelfCollision("right");
    maxPen = Math.max(maxPen, col.maxPenetration);
  }
  const footStride = walkFootZMax - walkFootZMin;
  const leftArmSwing = walkLeftHandZMax - walkLeftHandZMin;
  assert(footStride > 0.15, `Walk mocap must stride legs (got ${footStride.toFixed(3)}m)`);
  assert(leftArmSwing > 0.08, `Unoccupied left arm must keep swinging naturally during walk (got ${leftArmSwing.toFixed(3)}m)`);
  assert(finalRightErr < 0.04, `Right hand IK must reach target while walking (err=${finalRightErr.toFixed(4)}m)`);
  assert(maxPen < 0.005, `Right arm must not clip torso while walking+gesturing (maxPen=${maxPen.toFixed(4)}m)`);
  console.log(`[PASS] 3. Walk + simultaneous right-hand IK verified: legStride=${footStride.toFixed(3)}m, leftArmSwing=${leftArmSwing.toFixed(3)}m, rightHandErr=${finalRightErr.toFixed(4)}m, maxPen=${maxPen.toFixed(4)}m`);

  // 4. Test smooth release from IK back to mocap (no sudden jump)
  let maxReleaseJump = 0;
  let prevRH = rig.getBoneWorldPosition("rightHand").clone();
  for (let i = 0; i < 40; i++) {
    mocap.update(1 / 30, { isWalking: true, isTurning: false, isSitting: false, speed: 0.8, walkSpeed: 0.8 });
    avatar.scene.updateMatrixWorld(true);
    solver.solve({ gaze: { position: [0, 1.5, -1.5], frame: "world" } }, worldState, 1 / 30, true, { mocapBaseActive: true });
    avatar.scene.updateMatrixWorld(true);
    const curRH = rig.getBoneWorldPosition("rightHand");
    maxReleaseJump = Math.max(maxReleaseJump, curRH.distanceTo(prevRH));
    prevRH = curRH.clone();
  }
  assert(maxReleaseJump < 0.14, `Release from IK to mocap should be smooth without snapping (maxStep=${maxReleaseJump.toFixed(4)}m)`);
  assert(solver._armIkBlend.right < 0.02, `Right arm IK blend should decay cleanly to 0 (got ${solver._armIkBlend.right.toFixed(4)})`);
  console.log(`[PASS] 4. Smooth IK->mocap release verified: maxFrameStep=${maxReleaseJump.toFixed(4)}m, finalBlend=${solver._armIkBlend.right.toFixed(4)}`);

  console.log("ALL HYBRID MOCAP+IK TESTS PASSED!");
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
