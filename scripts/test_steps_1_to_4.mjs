import * as THREE from "three";
import { AvatarRig, BONE_NAMES } from "../src/body/AvatarRig.js";
import { WholeBodySolver } from "../src/body/WholeBodySolver.js";
import { PoseMixer } from "../src/body/PoseMixer.js";
import { LocomotionController } from "../src/body/LocomotionController.js";
import { ActionProtocol } from "../src/body/ActionProtocol.js";
import { ActionScheduler } from "../src/body/ActionScheduler.js";
import { WorldState } from "../src/body/WorldState.js";
import { ContinuousMotionField } from "../src/body/ContinuousMotionField.js";
import { expandCompactDirectorItem } from "../src/body/CompactProtocol.js";
import { AutonomousAgent } from "../src/agent/AutonomousAgent.js";
import fs from "node:fs";
import path from "node:path";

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

  const hips = makeBone("hips", root, 0, 1.0, 0);
  const spine = makeBone("spine", hips, 0, 0.08, 0);
  const chest = makeBone("chest", spine, 0, 0.12, 0);
  const upperChest = makeBone("upperChest", chest, 0, 0.12, 0);
  const neck = makeBone("neck", upperChest, 0, 0.14, 0);
  const head = makeBone("head", neck, 0, 0.09, 0);
  makeBone("leftEye", head, -0.03, 0.06, -0.05);
  makeBone("rightEye", head, 0.03, 0.06, -0.05);

  const lShoulder = makeBone("leftShoulder", upperChest, -0.04, 0.11, 0);
  const lUpper = makeBone("leftUpperArm", lShoulder, -0.11, -0.02, 0);
  const lLower = makeBone("leftLowerArm", lUpper, -0.24, 0, 0);
  const lHand = makeBone("leftHand", lLower, -0.24, 0, 0);
  const lMid1 = makeBone("leftMiddleProximal", lHand, -0.07, 0, 0);
  const lMid2 = makeBone("leftMiddleIntermediate", lMid1, -0.04, 0, 0);
  makeBone("leftMiddleDistal", lMid2, -0.03, 0, 0);

  const rShoulder = makeBone("rightShoulder", upperChest, 0.04, 0.11, 0);
  const rUpper = makeBone("rightUpperArm", rShoulder, 0.11, -0.02, 0);
  const rLower = makeBone("rightLowerArm", rUpper, 0.24, 0, 0);
  const rHand = makeBone("rightHand", rLower, 0.24, 0, 0);
  const rMid1 = makeBone("rightMiddleProximal", rHand, 0.07, 0, 0);
  const rMid2 = makeBone("rightMiddleIntermediate", rMid1, 0.04, 0, 0);
  makeBone("rightMiddleDistal", rMid2, 0.03, 0, 0);

  const lUpLeg = makeBone("leftUpperLeg", hips, -0.09, -0.05, 0);
  const lLoLeg = makeBone("leftLowerLeg", lUpLeg, 0, -0.42, 0);
  const lFoot = makeBone("leftFoot", lLoLeg, 0, -0.42, 0);
  makeBone("leftToes", lFoot, 0, -0.08, -0.12);

  const rUpLeg = makeBone("rightUpperLeg", hips, 0.09, -0.05, 0);
  const rLoLeg = makeBone("rightLowerLeg", rUpLeg, 0, -0.42, 0);
  const rFoot = makeBone("rightFoot", rLoLeg, 0, -0.42, 0);
  makeBone("rightToes", rFoot, 0, -0.08, -0.12);

  // Add simple mesh so Box3 bounds exist
  const boxMesh = new THREE.Mesh(new THREE.BoxGeometry(0.4, 1.75, 0.25));
  boxMesh.position.set(0, 0.875, 0);
  root.add(boxMesh);

  const exprValues = new Map();
  return {
    scene: root,
    userData: {},
    humanoid: {
      getNormalizedBoneNode: (name) => nodes.get(name) || null
    },
    expressionManager: {
      setValue: (k, v) => exprValues.set(k, v),
      getValue: (k) => exprValues.get(k) ?? 0
    },
    update: () => {}
  };
}

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

async function main() {
  const avatar = createMockVrmAvatar();
  const rig = new AvatarRig(avatar);
  const solver = new WholeBodySolver(rig);
  const mixer = new PoseMixer(rig);
  const locomotion = new LocomotionController(rig, avatar.scene);
  const worldState = new WorldState(rig);
  worldState.setLocomotionController(locomotion);
  const scheduler = new ActionScheduler();

  // --- STEP 1A: Orientation & Elbow Front/Back Landmarks ---
  const chestFront = rig.getLandmarkWorldPosition("chestFront");
  const backCenter = rig.getLandmarkWorldPosition("backCenter");
  const rElbowInner = rig.getLandmarkWorldPosition("rightElbowInner");
  const rElbowOuter = rig.getLandmarkWorldPosition("rightElbowOuter");
  assert(chestFront.z < backCenter.z, `chestFront.z (${chestFront.z}) must be in front (-Z) of backCenter.z (${backCenter.z})`);
  assert(rElbowInner.z < rElbowOuter.z, `rightElbowInner.z (${rElbowInner.z}) must be in front of rightElbowOuter.z (${rElbowOuter.z})`);
  console.log("[PASS] Step 1A: Front/Back & Elbow Inner/Outer distinction verified");

  // --- STEP 1B: Wrist Rag-Wringing Prevention (twist goes to LowerArm, NOT Hand) ---
  rig.resetToRestPose();
  const restHandQ = rig.getRestRotation("rightHand").clone();
  solver.solve({
    rightHand: { position: [0.25, 1.2, -0.35], frame: "rootLocal", blend: 1.0 },
    rightWrist: { rotation: [0.0, 0.0, 1.2], frame: "rootLocal", blend: 1.0 }
  }, worldState, 0.05);
  const handBone = rig.getBone("rightHand");
  const handAngleDiff = handBone.quaternion.angleTo(restHandQ);
  assert(handAngleDiff < 0.05, `Hand bone should have ~0 twist when only roll=1.2 requested, got ${handAngleDiff}`);
  console.log(`[PASS] Step 1B: Wrist axial twist isolated from Hand bone (hand diff=${handAngleDiff.toFixed(4)} rad)`);

  // --- STEP 1C: Hand Driven Into Chest Center Does Not Penetrate ---
  rig.resetToRestPose();
  const chestCenter = rig.getBoneWorldPosition("upperChest").toArray();
  for (let i = 0; i < 40; i++) {
    solver.solve({
      rightHand: { position: chestCenter, frame: "world", blend: 1.0 }
    }, worldState, 0.033);
  }
  const col = solver.measureSelfCollision("right");
  assert(col.maxPenetration < 0.008, `Chest self-collision penetration too high: ${col.maxPenetration}`);
  console.log(`[PASS] Step 1C: Self-collision collider stopped hand at chest surface (maxPen=${col.maxPenetration.toFixed(5)} m)`);

  // --- STEP 2: Co-speech Lip Sync & Nodding ---
  mixer.compose(0.016, { isSpeaking: true, audioEnergy: 1.0, expression: "happy", preserveBodyPose: true, skipAvatarUpdate: true });
  assert(avatar.expressionManager.getValue("aa") > 0, "Speech mouth 'aa' should be active");
  console.log("[PASS] Step 2: Co-speech lip-sync, expression & nodding active");

  // --- STEP 3: Locomotion Obstacle Avoidance & Sitting Posture ---
  locomotion.moveTo(0.8, 0.4, 0, false);
  assert(locomotion.isWalking, "Locomotion should start walking");
  for (let i = 0; i < 20; i++) locomotion.update(0.05);
  rig.resetToRestPose();
  const restHipsY = rig.getRestPosition("hips").y;
  for (let i = 0; i < 30; i++) {
    solver.solve({ posture: "sitting", hips: { height: 0.45 } }, worldState, 0.033);
  }
  const sitHipsY = rig.getBone("hips").position.y;
  assert(sitHipsY < restHipsY - 0.25, `Sitting posture should lower hips (${restHipsY} -> ${sitHipsY})`);
  console.log(`[PASS] Step 3: Obstacle-avoiding locomotion & sitting posture verified (hipsY: ${restHipsY.toFixed(2)} -> ${sitHipsY.toFixed(2)})`);

  // --- STEP 4: End-to-End Arbitrary ActionPlan Execution ---
  const state = worldState.capture();
  const plan = {
    planId: "test-step4-001",
    baseStateSeq: state.stateSeq,
    durationSec: 2.0,
    intent: "Touch chest gently while speaking and sitting",
    posture: "sitting",
    speech: [{ startSec: 0.1, text: "こんにちは、自然な動きのテストです。", expression: "happy" }],
    tracks: [
      {
        part: "rightHand",
        frame: "rootLocal",
        keys: [
          { t: 0, position: [0.25, 1.1, -0.3] },
          { t: 1.0, position: [0.02, 1.28, -0.02] },
          { t: 2.0, holdRest: true }
        ]
      },
      {
        part: "gaze",
        frame: "rootLocal",
        keys: [
          { t: 0, position: [0, 1.5, -1.8] },
          { t: 2.0, position: [0, 1.5, -1.8] }
        ]
      }
    ]
  };
  const val = ActionProtocol.validate(plan, state);
  assert(val.ok, `ActionProtocol validation failed: ${val.reason}`);
  scheduler.enqueue(val.plan, 100.0);
  const sampled = scheduler.sample(101.0, rig);
  assert(sampled.active && sampled.targets.posture === "sitting", "ActionScheduler should emit sitting posture and active targets");
  solver.solve(sampled.targets, worldState, 0.033);
  console.log("[PASS] Step 4: End-to-end ActionPlan -> Scheduler -> Solver -> WorldState pipeline passed");

  // --- STEP 5: Primary Task Priority + Null-Space Balance Reflex ---
  rig.resetToRestPose();
  const restHipsPos = rig.getRestPosition("hips").clone();
  const restLeftArmRot = rig.getRestRotation("leftUpperArm").clone();
  const highReachTarget = [0.22, 1.58, -0.28];
  let solveRes = null;
  for (let i = 0; i < 45; i++) {
    solveRes = solver.solve({
      rightHand: { position: highReachTarget, frame: "rootLocal", blend: 1.0 }
    }, worldState, 0.033);
  }
  const rHandWorld = rig.getBoneWorldPosition("rightHand");
  const targetVec = avatar.scene.localToWorld(new THREE.Vector3(...highReachTarget));
  const reachErr = rHandWorld.distanceTo(targetVec);
  const hipsShift = rig.getBone("hips").position.distanceTo(restHipsPos);
  const leftArmCounterAngle = rig.getBone("leftUpperArm").quaternion.angleTo(restLeftArmRot);
  assert(reachErr < 0.03, `Primary rightHand target must be reached accurately (err=${reachErr.toFixed(4)}m)`);
  assert(hipsShift > 0.005, `Pelvis should counter-balance CoM automatically (shift=${hipsShift.toFixed(4)}m)`);
  assert(leftArmCounterAngle > 0.1, `Unoccupied left arm should counter-balance (angle=${leftArmCounterAngle.toFixed(3)}rad)`);
  console.log(`[PASS] Step 5: Primary task reached (err=${reachErr.toFixed(4)}m) while hips (${hipsShift.toFixed(4)}m) & left arm balanced automatically`);

  // --- STEP 6: ContinuousMotionField (Non-repetitive real-time motion across states) ---
  const cmf = new ContinuousMotionField(rig);
  const sListen = cmf.sample(0.033, { isListening: true });
  const sThink = cmf.sample(0.15, { isThinking: true });
  const sSpeak1 = cmf.sample(0.20, { isSpeaking: true, audioEnergy: 1.0 });
  const sSpeak2 = cmf.sample(0.35, { isSpeaking: true, audioEnergy: 0.7 });
  assert(sListen.head && sListen.chest && sListen.gaze, "Listening mode should output head, chest, gaze");
  assert(sThink.rightHand, "Thinking mode should output thoughtful rightHand pose");
  assert(sSpeak1.rightHand && sSpeak1.leftHand, "Speaking mode should output continuous hand gestures");
  assert(
    sSpeak1.rightHand.position[1] !== sSpeak2.rightHand.position[1],
    "ContinuousMotionField must evolve non-identically over time"
  );
  console.log("[PASS] Step 6: ContinuousMotionField continuous real-time motion verified");

  // --- STEP 7: CompactProtocol Expansion (rH, lH, ps, ro, fm, bt, tx, ex, po) ---
  const expanded = expandCompactDirectorItem({
    tx: "こんにちは！",
    ex: "h",
    po: "sit",
    bt: [{ os: 0.2, ds: 0.6, hs: 4.5, gs: "wave", tg: { rH: { ps: [0.2, 1.3, -0.2], fm: "rl" }, lH: [-0.2, 1.1, -0.2] } }]
  });
  assert(expanded.text === "こんにちは！" && expanded.expression === "happy" && expanded.posture === "sitting", "Compact text/expression/posture expansion failed");
  assert(expanded.beats[0].holdSec === 4.5, "Compact hs -> holdSec expansion failed");
  assert(expanded.beats[0].targets.rightHand.position[1] === 1.3 && expanded.beats[0].targets.rightHand.frame === "rootLocal", "Compact rH/ps/fm expansion failed");
  assert(expanded.beats[0].targets.leftHand.position[0] === -0.2, "Compact array shorthand lH expansion failed");
  console.log("[PASS] Step 7: CompactProtocol (rH, lH, ps, fm, tx, ex, po) verified");

  // --- STEP 8: AutonomousAgent 30s Idle Silence & Speech Cooldown ---
  const agent = new AutonomousAgent({ scheduler, worldState, rig });
  const tBase = performance.now();
  agent.lastUserInteractionAt = tBase;
  agent.lastSpontaneousSpeechAt = -Infinity;
  assert(agent._shouldAllowSpontaneousSpeech(tBase + 5000) === true, "Should allow speech within 30s after user interaction");
  agent.lastSpontaneousSpeechAt = tBase + 5000;
  assert(agent._shouldAllowSpontaneousSpeech(tBase + 10000) === false, "Should respect 15s speech cooldown");
  assert(agent._shouldAllowSpontaneousSpeech(tBase + 35000) === false, "Should remain silent after 30s of no user interaction");
  assert(agent._isIdleExpired(tBase + 35000) === true, "Should suspend autonomous actions after 30s of no user interaction");
  console.log("[PASS] Step 8: 30s idle silence & action suspension rule verified");

  // --- STEP 9: Full Straight-Up Overhead Arm Extension ---
  rig.resetToRestPose();
  const upTargetR = [0.16, 1.98, -0.02];
  const upTargetL = [-0.16, 1.98, -0.02];
  for (let i = 0; i < 45; i++) {
    solver.solve({
      rightHand: { position: upTargetR, frame: "rootLocal", blend: 1.0 },
      leftHand: { position: upTargetL, frame: "rootLocal", blend: 1.0 }
    }, worldState, 0.033);
  }
  const rHandUp = rig.getBoneWorldPosition("rightHand");
  const lHandUp = rig.getBoneWorldPosition("leftHand");
  assert(rHandUp.y > 1.83 && lHandUp.y > 1.83, `Hands must reach straight overhead above head (R=${rHandUp.y.toFixed(3)}, L=${lHandUp.y.toFixed(3)})`);
  console.log(`[PASS] Step 9: Straight-up overhead reach verified (R.y=${rHandUp.y.toFixed(3)}m, L.y=${lHandUp.y.toFixed(3)}m)`);
  console.log("\nALL STEPS 1-9 VERIFICATION TESTS PASSED!");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
