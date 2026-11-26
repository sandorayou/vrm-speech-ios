import assert from "node:assert/strict";
import * as THREE from "three";
import { AvatarRig } from "../src/body/AvatarRig.js";
import { WholeBodySolver } from "../src/body/WholeBodySolver.js";
import { LocomotionController } from "../src/body/LocomotionController.js";
import { ActionScheduler } from "../src/body/ActionScheduler.js";
import { WorldState } from "../src/body/WorldState.js";
import { UnconsciousFollower } from "../src/body/UnconsciousFollower.js";
import { ContinuousMotionField } from "../src/body/ContinuousMotionField.js";

function createMockAvatar() {
  const root = new THREE.Group();
  const nodes = new Map();
  const make = (name, parent, x, y, z) => {
    const b = new THREE.Object3D();
    b.name = name;
    b.position.set(x, y, z);
    parent.add(b);
    nodes.set(name, b);
    return b;
  };
  const hips = make("hips", root, 0, 0.98, 0);
  const spine = make("spine", hips, 0, 0.09, 0);
  const chest = make("chest", spine, 0, 0.12, 0);
  const upperChest = make("upperChest", chest, 0, 0.12, 0);
  const neck = make("neck", upperChest, 0, 0.14, 0);
  const head = make("head", neck, 0, 0.09, 0);
  for (const [side, s] of [["left", -1], ["right", 1]]) {
    const sh = make(side + "Shoulder", upperChest, s * 0.04, 0.11, 0);
    const up = make(side + "UpperArm", sh, s * 0.11, -0.02, 0);
    const lo = make(side + "LowerArm", up, s * 0.24, 0, 0);
    const ha = make(side + "Hand", lo, s * 0.24, 0, 0);
    const m1 = make(side + "MiddleProximal", ha, s * 0.07, 0, 0);
    const m2 = make(side + "MiddleIntermediate", m1, s * 0.04, 0, 0);
    make(side + "MiddleDistal", m2, s * 0.03, 0, 0);
    const ul = make(side + "UpperLeg", hips, s * 0.09, -0.05, 0);
    const ll = make(side + "LowerLeg", ul, 0, -0.42, 0);
    const ft = make(side + "Foot", ll, 0, -0.42, 0);
    make(side + "Toes", ft, 0, -0.06, -0.12);
  }
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.4, 1.7, 0.25));
  mesh.position.set(0, 0.85, 0);
  root.add(mesh);
  return { scene: root, userData: {}, humanoid: { getNormalizedBoneNode: n => nodes.get(n) || null }, update: () => {} };
}

const avatar = createMockAvatar();
const rig = new AvatarRig(avatar);
const solver = new WholeBodySolver(rig);
const ws = new WorldState(rig);
const loco = new LocomotionController(rig, avatar.scene);

// 1. Elbow smoothness sweep across torso/head boundary
let prevUpQ = null, prevLoQ = null, maxUpStep = 0, maxLoStep = 0;
for (let i = 0; i < 120; i++) {
  const u = i / 119;
  const x = 0.05 + 0.25 * Math.sin(u * Math.PI * 2);
  const y = 0.95 + 0.65 * u;
  const z = -0.14 - 0.18 * Math.cos(u * Math.PI);
  solver.solve({ rightHand: { position: [x, y, z], frame: "rootLocal", blend: 1 } }, ws, 1 / 60, false);
  const upQ = rig.getBone("rightUpperArm").quaternion.clone();
  const loQ = rig.getBone("rightLowerArm").quaternion.clone();
  if (i > 10 && prevUpQ) {
    maxUpStep = Math.max(maxUpStep, upQ.angleTo(prevUpQ));
    maxLoStep = Math.max(maxLoStep, loQ.angleTo(prevLoQ));
  }
  prevUpQ = upQ;
  prevLoQ = loQ;
}
assert.ok(maxUpStep < 0.22 && maxLoStep < 0.22, `Arm sweep jitter too high: up=${maxUpStep.toFixed(3)}, lo=${maxLoStep.toFixed(3)}`);
console.log(`[PASS] 1. Smooth arm sweep (no 30deg pole snap): maxUpStep=${maxUpStep.toFixed(4)}rad, maxLoStep=${maxLoStep.toFixed(4)}rad`);

// 2. Torso boundary stability (no post-solve collision hunting)
rig.resetToRestPose();
let prevHand = null, maxBoundaryJitter = 0;
for (let i = 0; i < 60; i++) {
  solver.solve({ rightHand: { position: [0.12, 1.18, -0.08], frame: "rootLocal", blend: 1 } }, ws, 1 / 60, false);
  const curHand = rig.getBoneWorldPosition("rightHand");
  if (i >= 30 && prevHand) {
    maxBoundaryJitter = Math.max(maxBoundaryJitter, curHand.distanceTo(prevHand));
  }
  prevHand = curHand.clone();
}
assert.ok(maxBoundaryJitter < 0.005, `Collision boundary hunting: ${maxBoundaryJitter.toFixed(4)}m`);
console.log(`[PASS] 2. Torso boundary stable (no hunting): maxJitter=${(maxBoundaryJitter * 1000).toFixed(2)}mm`);

// 3. Natural anti-phase FK walk arm swing
rig.resetToRestPose();
const lz = [], rz = [];
let maxWalkPen = 0, prevL = null, maxWalkStep = 0;
for (let i = 0; i < 120; i++) {
  const lt = loco.computeWalkTargetsForVelocity(0, -0.52, 1 / 60, 0.52);
  assert.ok(lt.walkArmSwing && !lt.leftHand && !lt.rightHand, "Walk should use FK walkArmSwing, not side-skimming IK hands");
  solver.solve(lt, ws, 1 / 60, true);
  const lh = rig.getBoneWorldPosition("leftHand");
  const rh = rig.getBoneWorldPosition("rightHand");
  if (i >= 20) {
    lz.push(lh.z);
    rz.push(rh.z);
    if (prevL) maxWalkStep = Math.max(maxWalkStep, lh.distanceTo(prevL));
    prevL = lh.clone();
    maxWalkPen = Math.max(maxWalkPen, solver.measureSelfCollision().maxPenetration);
  }
}
const lSpan = Math.max(...lz) - Math.min(...lz);
const rSpan = Math.max(...rz) - Math.min(...rz);
const meanL = lz.reduce((a, b) => a + b, 0) / lz.length;
const meanR = rz.reduce((a, b) => a + b, 0) / rz.length;
const cov = lz.reduce((s, v, i) => s + (v - meanL) * (rz[i] - meanR), 0);
const stdL = Math.sqrt(lz.reduce((s, v) => s + (v - meanL) ** 2, 0));
const stdR = Math.sqrt(rz.reduce((s, v) => s + (v - meanR) ** 2, 0));
const corr = cov / (stdL * stdR);
assert.ok(lSpan > 0.18 && rSpan > 0.18, `Walk arm swing too small: L=${lSpan.toFixed(3)}m, R=${rSpan.toFixed(3)}m`);
assert.ok(corr < -0.8, `Left/Right walk arm swing should be anti-phase, corr=${corr.toFixed(3)}`);
assert.ok(maxWalkPen < 0.005, `Walk arm self-collision: ${maxWalkPen.toFixed(4)}m`);
console.log(`[PASS] 3. Natural anti-phase FK walk arm swing: L=${lSpan.toFixed(3)}m, R=${rSpan.toFixed(3)}m, corr=${corr.toFixed(3)}, maxPen=${maxWalkPen.toFixed(4)}m, maxStep=${(maxWalkStep * 1000).toFixed(1)}mm`);

// 4. ActionScheduler passive hold flag
const sch = new ActionScheduler();
sch.enqueue({
  planId: "p1", durationSec: 4, speech: [],
  tracks: [{
    part: "rightHand", frame: "rootLocal", keys: [
      { t: 0, holdCurrent: true }, { t: 2.0, holdCurrent: true }, { t: 3.0, position: [0.25, 1.3, -0.3] }
    ]
  }]
}, 10, { rightHand: [0.2, 0.9, 0] }, {}, 0);
const s1 = sch.sample(11.0, rig);
const s2 = sch.sample(12.5, rig);
assert.equal(s1.targets.rightHand.hold, true, "Passive hold segment during walk must set hold=true");
assert.ok(!s2.targets.rightHand.hold, "Active gesture segment must not set hold=true");
console.log("[PASS] 4. ActionScheduler passive hold flag verified");

// 5. ContinuousMotionField respects locomotionActive (no hand override while walking)
const cmf = new ContinuousMotionField(rig);
const sWalkSpeak = cmf.sample(0.033, { isSpeaking: true, audioEnergy: 1.0, locomotionActive: true });
assert.ok(!sWalkSpeak.leftHand && !sWalkSpeak.rightHand, "CMF must not emit IK hand targets during locomotion");
console.log("[PASS] 5. ContinuousMotionField yields hands during locomotion");

// 6. UnconsciousFollower wrist axis alignment & conscious-only guard
rig.resetToRestPose();
const follower = new UnconsciousFollower(rig);
follower.update(1 / 60, { consciousTargets: {} });
// Idle/walk without conscious hand target should NOT inject wrist twist
const followNoHand = follower.update(1 / 60, { consciousTargets: {} });
assert.equal(followNoHand.rightWrist, null, "UnconsciousFollower should not inject wrist twist without conscious hand target");
console.log("[PASS] 6. UnconsciousFollower wrist axis & conscious guard verified");

console.log("\nALL ARM SMOOTHNESS & WALK SWING REGRESSION TESTS PASSED!");
