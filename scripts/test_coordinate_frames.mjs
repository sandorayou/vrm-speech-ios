import assert from "node:assert/strict";
import * as THREE from "three";
import {
  characterAxesInWorld,
  rootLocalOffsetToWorld,
  rootLocalPointToWorld,
  worldOffsetToRootLocal,
  worldDirectionToYaw
} from "../src/body/CoordinateFrame.js";
import { requestedTravel } from "../src/body/RequestedTravel.js";
import { enforceLineCoordinateConsistency } from "../src/body/DirectorCoordinateGuard.js";
import { ActionScheduler } from "../src/body/ActionScheduler.js";

function assertVecNear(actual, expected, eps = 1e-3, label = "") {
  assert.equal(actual.length, 3, `${label}: length`);
  for (let i = 0; i < 3; i++) {
    assert.ok(
      Math.abs(actual[i] - expected[i]) <= eps,
      `${label}[${i}]: expected ${expected[i]}, got ${actual[i]}`
    );
  }
}

// 1. CoordinateFrame math checks across all 4 cardinal yaws
for (const [yaw, expFwd, expRight] of [
  [0, [0, 0, -1], [1, 0, 0]],
  [Math.PI / 2, [-1, 0, 0], [0, 0, -1]],
  [Math.PI, [0, 0, 1], [-1, 0, 0]],
  [-Math.PI / 2, [1, 0, 0], [0, 0, 1]]
]) {
  const axes = characterAxesInWorld(yaw);
  assertVecNear(axes.forward, expFwd, 1e-4, `forward yaw=${yaw}`);
  assertVecNear(axes.right, expRight, 1e-4, `right yaw=${yaw}`);
  assertVecNear(axes.back, expFwd.map(v => -v), 1e-4, `back yaw=${yaw}`);

  const worldOffset = rootLocalOffsetToWorld([0.2, 1.1, -0.35], yaw);
  const backLocal = worldOffsetToRootLocal(worldOffset, yaw);
  assertVecNear(backLocal, [0.2, 1.1, -0.35], 1e-4, `roundtrip yaw=${yaw}`);

  const recoveredYaw = worldDirectionToYaw(axes.forward[0], axes.forward[2]);
  const angleDiff = Math.abs(Math.atan2(Math.sin(recoveredYaw - yaw), Math.cos(recoveredYaw - yaw)));
  assert.ok(angleDiff < 1e-4, `worldDirectionToYaw yaw=${yaw}`);
}

// 2. RequestedTravel patterns (character-local: forward=-Z, back=+Z, right=+X, left=-X)
assertVecNear(requestedTravel("前に向かって歩いて"), [0, 0, -0.35], 1e-4, "前に向かって歩いて");
assertVecNear(requestedTravel("前方へ少し進んで"), [0, 0, -0.35], 1e-4, "前方へ少し進んで");
assertVecNear(requestedTravel("後ろに向かって歩いて"), [0, 0, 0.35], 1e-4, "後ろに向かって歩いて");
assertVecNear(requestedTravel("後ろに下がって"), [0, 0, 0.35], 1e-4, "後ろに下がって");
assertVecNear(requestedTravel("右に向かって歩いて"), [0.35, 0, 0], 1e-4, "右に向かって歩いて");
assertVecNear(requestedTravel("左に向かって歩いて"), [-0.35, 0, 0], 1e-4, "左に向かって歩いて");
assert.equal(requestedTravel("手を前に出して"), null, "hand-only should not trigger travel");

// 3. DirectorCoordinateGuard: inverted AI outputs get corrected cleanly
{
  // yaw=0: user asks to walk forward (-Z), AI wrongly outputs +Z and yaw=PI (back turned)
  const line = enforceLineCoordinateConsistency({
    positionDelta: [0, 0, 0.5],
    targets: { root: { position: [0, 0, 0.5], rotation: [0, Math.PI, 0] } },
    beats: [{ targets: { root: { position: [0, 0, 0.5] }, rootYaw: Math.PI } }]
  }, "前に向かって歩いて", 0, [0, 0, 0]);
  assertVecNear(line.positionDelta, [0, 0, -0.5], 1e-3, "guard forward delta");
  assertVecNear(line.targets.root.position, [0, 0, -0.5], 1e-3, "guard forward root.position");
  assert.equal(line.targets.root.rotation[1], 0, "guard forward keeps facing yaw");
  assertVecNear(line.beats[0].targets.root.position, [0, 0, -0.5], 1e-3, "guard beat forward");
  assert.equal(line.beats[0].targets.rootYaw, 0, "guard beat keeps facing yaw");
}

{
  // yaw=PI/2 (character faces world -X): user asks to walk forward, AI outputs world +X
  const line = enforceLineCoordinateConsistency({
    positionDelta: [0.4, 0, 0],
    targets: { root: { position: [1.4, 0, 2.0] } }
  }, "前に向かって歩いて", Math.PI / 2, [1.0, 0, 2.0]);
  assertVecNear(line.positionDelta, [-0.4, 0, 0], 1e-3, "guard rotated forward delta");
  assertVecNear(line.targets.root.position, [0.6, 0, 2.0], 1e-3, "guard rotated forward pos");
}

{
  // yaw=0: user asks to walk backward (+Z), AI wrongly outputs -Z (toward camera)
  const line = enforceLineCoordinateConsistency({
    positionDelta: [0, 0, -0.45],
    targets: { root: { position: [0, 0, -0.45] } }
  }, "後ろに向かって歩いて", 0, [0, 0, 0]);
  assertVecNear(line.positionDelta, [0, 0, 0.45], 1e-3, "guard backward delta");
  assertVecNear(line.targets.root.position, [0, 0, 0.45], 1e-3, "guard backward pos");
}

{
  // Explicit turn around should NOT be stripped
  const line = enforceLineCoordinateConsistency({
    targets: { rootYaw: Math.PI }
  }, "後ろを向いて", 0, [0, 0, 0]);
  assert.equal(line.targets.rootYaw, Math.PI, "explicit turn preserved");
}

{
  // Hand front (chest side = -Z) vs back (spine side = +Z)
  const frontLine = enforceLineCoordinateConsistency({
    targets: { rightHand: { position: [0.2, 1.2, 0.25], frame: "rootLocal" } }
  }, "右手を胸の前に出して", 0, [0, 0, 0]);
  assertVecNear(frontLine.targets.rightHand.position, [0.2, 1.2, -0.25], 1e-3, "hand chest side (-Z)");

  const backLine = enforceLineCoordinateConsistency({
    targets: { rightHand: { position: [0.2, 1.1, -0.22], frame: "rootLocal" } }
  }, "右手を背中側に回して", 0, [0, 0, 0]);
  assertVecNear(backLine.targets.rightHand.position, [0.2, 1.1, 0.22], 1e-3, "hand back side (+Z)");
}

// 4. ActionScheduler: root track in rootLocal frame converts relative to initial root pose
{
  const scheduler = new ActionScheduler();
  const rootObj = new THREE.Object3D();
  rootObj.position.set(1, 0, 2);
  rootObj.rotation.y = Math.PI / 2; // facing world -X
  rootObj.updateMatrixWorld(true);
  const fakeRig = { avatar: { scene: rootObj } };

  scheduler.enqueue({
    planId: "test-root-local",
    durationSec: 2.0,
    tracks: [{
      part: "root",
      frame: "rootLocal",
      keys: [
        { t: 0, position: [0, 0, 0], yaw: 0 },
        { t: 1.0, position: [0, 0, -0.5], yaw: 0 }
      ]
    }]
  }, 0, { root: [1, 0, 2] }, {}, Math.PI / 2);

  const sampled = scheduler.sample(1.0, fakeRig);
  assertVecNear(sampled.targets.root.position, [0.5, 0, 2], 1e-3, "ActionScheduler rootLocal -> world");
  assert.ok(Math.abs(sampled.targets.root.yaw - Math.PI / 2) < 1e-4, "ActionScheduler rootLocal yaw offset");
}

console.log("ALL COORDINATE FRAME TESTS PASSED");
