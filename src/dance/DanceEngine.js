import * as THREE from "three";
import { ARM_PRESETS, LEG_PRESETS, FINGER_SHAPES, MOVES, expandMoveKeys } from "./DanceVocabulary.js";

/*
 * DanceEngine: MMD-style forward-kinematics dancer.
 *
 * The AI writes a choreography (move names + improvised keyframes). This
 * engine compiles it into one beat-indexed key timeline, evaluates it with
 * dance easing ("hit" = hold, then snap onto the beat; "flow" = Catmull-Rom),
 * layers a rhythmic groove (knee bounce, sway, delayed head nod), runs every
 * channel through second-order dynamics for overlap / follow-through, then
 * writes VRM normalized bone rotations directly (legs use 2-bone IK so the feet
 * stay planted while the hips bounce). Spring-bone hair and skirts react
 * naturally because the pose is applied before vrm.update().
 */

// ---- flat channel layout -------------------------------------------------
const CH = {};
let SIZE = 0;
const def = (name, len) => { CH[name] = SIZE; SIZE += len; };
def("hip", 3); def("hipRot", 3); def("spine", 3); def("chest", 3); def("head", 3);
def("root", 3); def("yaw", 1);
for (const S of ["L", "R"]) { def(`u${S}`, 3); def(`l${S}`, 3); def(`tw${S}`, 1); def(`h${S}`, 2); def(`sh${S}`, 1); def(`f${S}`, 5); }
for (const S of ["L", "R"]) { def(`p${S}`, 3); def(`fy${S}`, 1); def(`fp${S}`, 1); }

// Spring tuning per channel group: [frequency Hz, damping, response]
const SPRING_GROUPS = [
  ["hip", 3, [7, 0.8, 1]], ["hipRot", 3, [6, 0.7, 1]], ["spine", 3, [5.5, 0.65, 1]],
  ["chest", 3, [5, 0.6, 1]], ["head", 3, [3.8, 0.55, 0.6]],
  ["uL", 3, [6, 0.55, 1.15]], ["uR", 3, [6, 0.55, 1.15]],
  ["lL", 3, [5, 0.5, 0.9]], ["lR", 3, [5, 0.5, 0.9]],
  ["twL", 1, [5, 0.6, 1]], ["twR", 1, [5, 0.6, 1]], ["hL", 2, [4.2, 0.5, 0.7]], ["hR", 2, [4.2, 0.5, 0.7]],
  ["shL", 1, [6, 0.6, 1]], ["shR", 1, [6, 0.6, 1]], ["fL", 5, [9, 0.9, 1]], ["fR", 5, [9, 0.9, 1]],
  ["pL", 3, [16, 1, 1]], ["pR", 3, [16, 1, 1]], ["fyL", 1, [12, 1, 1]], ["fyR", 1, [12, 1, 1]],
  ["fpL", 1, [12, 1, 1]], ["fpR", 1, [12, 1, 1]]
];

const FINGERS = ["Thumb", "Index", "Middle", "Ring", "Little"];
const FINGER_SEGMENT_ANGLES = { Thumb: [0.3, 0.55, 0.7], other: [1.35, 1.55, 1.0] };

const clamp01 = x => Math.min(1, Math.max(0, x));
const smooth = x => x * x * (3 - 2 * x);
const TAU = Math.PI * 2;

function norm3(v) {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

// Enforce human shoulder & 1-DOF elbow hinge biomechanics in [out, up, fwd] frame.
// Prevents shoulder dislocation behind back, chest clipping, and backwards elbow hyperextension.
function clampArmBiomechanics(uRaw, lRaw) {
  // 1. Shoulder ROM clamp
  let uOut = uRaw[0], uUp = uRaw[1], uFwd = uRaw[2];
  // Behind the body: human shoulder extension maxes out around ~35-40 deg and shrinks when raised
  const minFwd = uUp > 0.25 ? -0.15 : -0.45;
  if (uFwd < minFwd) uFwd = minFwd;
  // Prevent upper arm from crossing through the ribcage/spine
  const minOut = uFwd > 0.25 ? -0.35 : 0.08;
  if (uOut < minOut) uOut = minOut;
  const u = norm3([uOut, uUp, uFwd]);

  // 2. Elbow hinge ROM clamp (flexion 5°..132°, strictly in anatomical anterior/medial cone)
  const l0 = norm3(lRaw);
  const dotUL = Math.max(-1, Math.min(1, u[0] * l0[0] + u[1] * l0[1] + u[2] * l0[2]));
  // Perpendicular bend component of forearm relative to upper arm
  let bx = l0[0] - u[0] * dotUL;
  let by = l0[1] - u[1] * dotUL;
  let bz = l0[2] - u[2] * dotUL;
  let bLen = Math.hypot(bx, by, bz);

  // Preferred anatomical flexion direction (forward + inward; inward + slightly forward when overhead)
  const fx0 = u[1] > 0.55 ? -0.82 : -0.38;
  const fy0 = u[1] > 0.55 ? -0.20 : 0.25;
  const fz0 = u[1] > 0.55 ? 0.54 : 0.89;
  // Orthogonalize preferred flexion direction against u
  const fDot = fx0 * u[0] + fy0 * u[1] + fz0 * u[2];
  let fx = fx0 - u[0] * fDot;
  let fy = fy0 - u[1] * fDot;
  let fz = fz0 - u[2] * fDot;
  const fLen = Math.hypot(fx, fy, fz) || 1;
  fx /= fLen; fy /= fLen; fz /= fLen;

  if (bLen < 1e-4) {
    bx = fx; by = fy; bz = fz;
  } else {
    bx /= bLen; by /= bLen; bz /= bLen;
    // Reject backward elbow hyperextension: keep bend direction in the forward/inward hemisphere (dot >= 0.15)
    const align = bx * fx + by * fy + bz * fz;
    if (align < 0.15) {
      const push = 0.15 - align;
      bx += fx * push;
      by += fy * push;
      bz += fz * push;
      const nLen = Math.hypot(bx, by, bz) || 1;
      bx /= nLen; by /= nLen; bz /= nLen;
    }
  }

  // Clamp elbow flexion angle between 6° (nearly straight) and 130° (natural deep bend)
  const theta = Math.max(0.10, Math.min(2.27, Math.acos(dotUL)));
  const c = Math.cos(theta), s = Math.sin(theta);
  const l = norm3([
    u[0] * c + bx * s,
    u[1] * c + by * s,
    u[2] * c + bz * s
  ]);
  return [u, l];
}

// Compact key (shared vocabulary) -> full numeric pose in character units.
function keyToPose(key, intensity = 1) {
  const p = new Float32Array(SIZE);
  const k = intensity;
  const n = name => Number(key[name]) || 0;
  const lean = n("lean") * k, twist = n("twist") * k, bow = n("bow") * k, shift = n("shift") * k;
  const drop = Math.min(1, n("drop") * Math.max(0.8, k)), nod = n("nod") * k, tilt = n("tilt") * k, turn = n("turn");
  p.set([shift * 0.07, -drop * 0.13, -bow * 0.035], CH.hip);
  p.set([bow * 0.12, twist * 0.22, lean * 0.06 - shift * 0.08], CH.hipRot);
  p.set([bow * 0.18, twist * 0.25, lean * 0.12 + shift * 0.05], CH.spine);
  p.set([bow * 0.22, twist * 0.32, lean * 0.18 + shift * 0.06], CH.chest);
  p.set([nod * 0.35 - bow * 0.32, turn * 0.7 - twist * 0.5, tilt * 0.32 - lean * 0.12], CH.head);
  p.set([n("mx"), n("jump") * 0.22 * k, n("mz")], CH.root);
  p[CH.yaw] = Math.max(-1, Math.min(1, n("spin"))) * TAU;
  for (const [S, field, fingerField, shField] of [["L", "la", "lf", "lsh"], ["R", "ra", "rf", "rsh"]]) {
    const rawArm = key[field];
    const arm = (rawArm && typeof rawArm === "object" && Array.isArray(rawArm.u) && Array.isArray(rawArm.l))
      ? rawArm
      : (ARM_PRESETS[rawArm] || ARM_PRESETS.down);
    const [uClamped, lClamped] = clampArmBiomechanics(arm.u, arm.l);
    p.set(uClamped, CH[`u${S}`]);
    p.set(lClamped, CH[`l${S}`]);
    p[CH[`tw${S}`]] = Math.max(-1.1, Math.min(1.1, arm.tw || 0));
    p.set([
      Math.max(-0.65, Math.min(0.65, arm.h?.[0] || 0)),
      Math.max(-0.35, Math.min(0.35, arm.h?.[1] || 0))
    ], CH[`h${S}`]);
    p[CH[`sh${S}`]] = Math.max(-0.28, Math.min(0.32, n(shField) * 0.45));
    p.set(FINGER_SHAPES[key[fingerField]] || FINGER_SHAPES[arm.f] || FINGER_SHAPES.relaxed, CH[`f${S}`]);
  }
  for (const [S, field] of [["L", "ll"], ["R", "rl"]]) {
    const rawLeg = key[field];
    const leg = (rawLeg && typeof rawLeg === "object" && Array.isArray(rawLeg.p))
      ? rawLeg
      : (LEG_PRESETS[rawLeg] || LEG_PRESETS.stand);
    p.set(leg.p, CH[`p${S}`]);
    p[CH[`fy${S}`]] = leg.yaw || 0;
    p[CH[`fp${S}`]] = leg.pitch || 0;
  }
  return p;
}

function easeValue(ease, u) {
  switch (ease) {
    case "linear": return u;
    case "smooth": return smooth(u);
    case "in": return u * u;
    case "out": return 1 - (1 - u) * (1 - u);
    case "hold": return u < 0.92 ? 0 : smooth((u - 0.92) / 0.08);
    case "hit": default: {
      // Hold the previous pose briefly, then accelerate onto the beat.
      const x = clamp01((u - 0.22) / 0.78);
      return x * x * (2 - x);
    }
  }
}

export function compileChoreography(choreo, customMoves = {}) {
  const keys = [];
  const segments = [];
  let t = 0;
  let turns = 0;
  const add = (name, move, mirror, intensity, faceOverride) => {
    const expanded = expandMoveKeys(move, mirror);
    for (const key of expanded) {
      const pose = keyToPose(key, intensity);
      pose[CH.yaw] += turns * TAU;
      keys.push({ t: t + key.b, pose, ease: key.ease || "hit", face: faceOverride || key.face || "neutral" });
    }
    turns += Number(expanded[expanded.length - 1]?.spin) || 0;
    segments.push({ start: t, end: t + move.beats, groove: move.groove || "bounce", intensity, name });
    t += move.beats;
  };
  // Start directly with the AI's own choreography (no hardcoded arm-swinging "ready" intro)
  for (const item of choreo.seq || []) {
    const move = customMoves[item.m] || choreo.custom?.[item.m] || MOVES[item.m];
    if (!move) continue;
    for (let i = 0; i < (item.n || 1); i++) {
      const mirror = Boolean(item.mir) !== Boolean(item.alt && i % 2 === 1);
      add(item.m, move, mirror, item.int ?? 1, item.face);
    }
  }
  // Settle: return to a neutral stance facing the original direction.
  const end = keyToPose({ la: "down", ra: "down", ll: "stand", rl: "stand", drop: 0.1 });
  end[CH.yaw] = Math.round(turns) * TAU;
  keys.push({ t: t + 1, pose: end, ease: "smooth", face: "neutral" });
  return { keys, segments, totalBeats: t + 1 };
}

class ChannelSprings {
  constructor() {
    this.f = new Float32Array(SIZE).fill(6);
    this.z = new Float32Array(SIZE).fill(0.7);
    this.r = new Float32Array(SIZE).fill(1);
    for (const [name, len, [f, z, r]] of SPRING_GROUPS) {
      for (let i = 0; i < len; i++) { this.f[CH[name] + i] = f; this.z[CH[name] + i] = z; this.r[CH[name] + i] = r; }
    }
    this.y = new Float32Array(SIZE);
    this.yd = new Float32Array(SIZE);
    this.xp = new Float32Array(SIZE);
    this.ready = false;
  }
  reset(x) { this.y.set(x); this.xp.set(x); this.yd.fill(0); this.ready = true; }
  step(x, dt) {
    if (!this.ready) this.reset(x);
    if (dt <= 1e-5) return this.y;
    const steps = Math.max(1, Math.ceil(dt / (1 / 120)));
    const h = dt / steps;
    for (let i = 0; i < SIZE; i++) {
      // Root channels are evaluated exactly (jump arcs, spins).
      if (i >= CH.root && i < CH.yaw + 1) { this.y[i] = x[i]; this.xp[i] = x[i]; continue; }
      const w = TAU * this.f[i];
      const k1 = this.z[i] / (Math.PI * this.f[i]);
      const k2 = 1 / (w * w);
      const k3 = this.r[i] * this.z[i] / w;
      const xd = (x[i] - this.xp[i]) / dt;
      this.xp[i] = x[i];
      for (let s = 0; s < steps; s++) {
        const k2s = Math.max(k2, h * h / 2 + h * k1 / 2, h * k1);
        this.y[i] += h * this.yd[i];
        this.yd[i] += h * (x[i] + k3 * xd - this.y[i] - k1 * this.yd[i]) / k2s;
      }
    }
    return this.y;
  }
}

const ARM_BONES = side => [`${side}Shoulder`, `${side}UpperArm`, `${side}LowerArm`, `${side}Hand`];
const LEG_BONES = side => [`${side}UpperLeg`, `${side}LowerLeg`, `${side}Foot`];
const TORSO_BONES = ["hips", "spine", "chest", "upperChest", "neck", "head"];

export class DanceEngine {
  constructor(vrm) {
    this.vrm = vrm;
    this.humanoid = vrm.humanoid;
    this.scene = vrm.scene;
    this.bones = new Map();
    this.restLocalQ = new Map();
    this.restLocalP = new Map();
    this.restModelQ = new Map();
    this.restModelP = new Map();
    this.fingerAxes = new Map();
    this.springs = new ChannelSprings();
    this.weight = 0;
    this.state = "idle";
    this.timeline = null;
    this.frozenBeat = null;
    this.prevElbowRef = { left: null, right: null };
    this.expressionValues = {};
    this.nextBlinkAt = 2;
    this.blinkT = -1;
    this.clockSec = 0;
    this._captureRest();
  }

  _captureRest() {
    const scene = this.scene;
    scene.updateMatrixWorld(true);
    const sceneQInv = scene.getWorldQuaternion(new THREE.Quaternion()).invert();
    const names = [...TORSO_BONES, ...ARM_BONES("left"), ...ARM_BONES("right"), ...LEG_BONES("left"), ...LEG_BONES("right")];
    for (const side of ["left", "right"]) {
      for (const finger of FINGERS) {
        const segs = finger === "Thumb" ? ["Metacarpal", "Proximal", "Distal"] : ["Proximal", "Intermediate", "Distal"];
        for (const seg of segs) names.push(`${side}${finger}${seg}`);
      }
    }
    for (const name of names) {
      const node = this.humanoid.getNormalizedBoneNode(name);
      if (!node) continue;
      this.bones.set(name, node);
      this.restLocalQ.set(name, node.quaternion.clone());
      this.restLocalP.set(name, node.position.clone());
      this.restModelQ.set(name, node.getWorldQuaternion(new THREE.Quaternion()).premultiply(sceneQInv));
      this.restModelP.set(name, scene.worldToLocal(node.getWorldPosition(new THREE.Vector3())));
    }
    this.nodeToName = new Map([...this.bones].map(([name, node]) => [node, name]));
    const hipsParent = this.bones.get("hips")?.parent;
    this.hipsParentQ = hipsParent ? hipsParent.getWorldQuaternion(new THREE.Quaternion()).premultiply(sceneQInv) : new THREE.Quaternion();
    this.hipsParentP = hipsParent ? scene.worldToLocal(hipsParent.getWorldPosition(new THREE.Vector3())) : new THREE.Vector3();
    this.hipsParentQInv = this.hipsParentQ.clone().invert();

    const P = name => this.restModelP.get(name);
    const left = P("leftUpperArm").clone().sub(P("rightUpperArm")).setY(0).normalize();
    this.U = new THREE.Vector3(0, 1, 0);
    this.L = left;
    this.F = new THREE.Vector3().crossVectors(left, this.U).normalize();
    this.scale = Math.max(0.3, (P("hips")?.y ?? 0.93) / 0.93);
    this.out = { left: this.L.clone(), right: this.L.clone().negate() };

    this.arm = {};
    this.leg = {};
    for (const side of ["left", "right"]) {
      const up = P(`${side}UpperArm`), lo = P(`${side}LowerArm`), ha = P(`${side}Hand`);
      this.arm[side] = {
        dirU0: lo.clone().sub(up).normalize(),
        dirL0: ha.clone().sub(lo).normalize()
      };
      const hip = P(`${side}UpperLeg`), knee = P(`${side}LowerLeg`), foot = P(`${side}Foot`);
      this.leg[side] = {
        dirU0: knee.clone().sub(hip).normalize(),
        dirL0: foot.clone().sub(knee).normalize(),
        a: hip.distanceTo(knee),
        b: knee.distanceTo(foot)
      };
      // Curl / wrist-flex axis: rotates the T-pose fingertips down toward the palm.
      const curlAxis = new THREE.Vector3().crossVectors(this.out[side], this.U.clone().negate()).normalize();
      for (const name of [`${side}Hand`, ...[...this.bones.keys()].filter(n => n.startsWith(side) && FINGERS.some(f => n.includes(f)))]) {
        let axis = curlAxis.clone();
        if (name.includes("Thumb")) {
          const thumbBase = P(`${side}ThumbProximal`) || P(name);
          const thumbTip = P(`${side}ThumbDistal`) || thumbBase;
          const dir = thumbTip.clone().sub(thumbBase);
          if (dir.lengthSq() > 1e-8) {
            dir.normalize();
            axis = new THREE.Vector3().crossVectors(dir, this.U.clone().negate()).normalize()
              .addScaledVector(curlAxis, 0.4).normalize();
          }
        }
        const restQInv = this.restModelQ.get(name).clone().invert();
        this.fingerAxes.set(name, axis.applyQuaternion(restQInv).normalize());
      }
      const handQInv = this.restModelQ.get(`${side}Hand`).clone().invert();
      this.arm[side].devAxisLocal = this.U.clone().applyQuaternion(handQInv).normalize();
      this.arm[side].twistAxisLocal = this.arm[side].dirL0.clone()
        .applyQuaternion(this.restModelQ.get(`${side}LowerArm`).clone().invert()).normalize();
    }
  }

  // --- public API ---------------------------------------------------------
  get active() { return this.state !== "idle"; }
  get fullyActive() { return this.state !== "idle" && this.weight >= 0.999; }

  start(choreo, { getBeat = null, bpm = 128, onEnd = null } = {}) {
    this.timeline = compileChoreography(choreo);
    this.bpm = bpm;
    this.getBeat = getBeat;
    this.onEnd = onEnd;
    this.startClock = performance.now();
    this.state = "dancing";
    this.springs.ready = false;
    this.baseRoot = { position: this.scene.position.clone(), yaw: this.scene.rotation.y };
    this.prevElbowRef = { left: null, right: null };
    this.phys = {
      rootX: 0, rootY: 0, rootZ: 0,
      velX: 0, velY: 0, velZ: 0,
      yaw: 0, yawVel: 0,
      prevAirborne: false,
      landingSquash: 0
    };
    return this.timeline;
  }

  stop() {
    if (this.state === "idle") return;
    this.state = "fading";
  }

  currentBeat() {
    if (Number.isFinite(this.frozenBeat)) return this.frozenBeat;
    if (this.getBeat) {
      const beat = this.getBeat();
      if (Number.isFinite(beat)) return beat;
    }
    return (performance.now() - this.startClock) / 1000 * this.bpm / 60;
  }

  // Called every frame after the regular animation has written its pose.
  update(dt, { speaking = false } = {}) {
    if (this.state === "idle" || !this.timeline) return false;
    this.clockSec += dt;
    const beat = this.currentBeat();
    if (this.state === "dancing" && beat >= this.timeline.totalBeats && !Number.isFinite(this.frozenBeat)) {
      this.state = "fading";
    }
    const targetWeight = this.state === "dancing" ? 1 : 0;
    const rate = this.state === "dancing" ? 3.2 : 1.8;
    this.weight += Math.sign(targetWeight - this.weight) * Math.min(Math.abs(targetWeight - this.weight), rate * dt);
    if (this.state === "fading" && this.weight <= 0.001) {
      this._finish();
      return false;
    }
    const target = this._evaluate(beat);
    this._applyGroove(target, beat);
    const pose = this.springs.step(target, dt);
    this._enforcePhysics(pose, dt);
    this._applyPose(pose, this.weight);
    this._applyFace(beat, dt, speaking);
    return true;
  }

  // Real biomechanical constraints: gravity, landing absorption, floor contact,
  // center-of-mass weight shift over supporting foot, and root/spin inertia.
  _enforcePhysics(p, dt) {
    const stepDt = Math.max(1 / 240, Math.min(0.05, dt));
    const ph = this.phys || (this.phys = {
      rootX: 0, rootY: 0, rootZ: 0, velX: 0, velY: 0, velZ: 0, yaw: 0, yawVel: 0, prevAirborne: false, landingSquash: 0
    });

    // 1. Horizontal root travel with physical inertia & max walking/stepping speed (1.5 m/s)
    const maxHorizSpeed = 1.5;
    const smoothPos = (cur, target, vel) => {
      const desiredVel = THREE.MathUtils.clamp((target - cur) * 6.5, -maxHorizSpeed, maxHorizSpeed);
      const nextVel = vel + (desiredVel - vel) * (1 - Math.exp(-12 * stepDt));
      return [cur + nextVel * stepDt, nextVel];
    };
    [ph.rootX, ph.velX] = smoothPos(ph.rootX, p[CH.root], ph.velX);
    [ph.rootZ, ph.velZ] = smoothPos(ph.rootZ, p[CH.root + 2], ph.velZ);
    p[CH.root] = ph.rootX;
    p[CH.root + 2] = ph.rootZ;

    // 2. Angular spin inertia (cap realistic human spin speed at ~4.6 rad/s)
    const maxYawSpeed = 4.6;
    const desiredYawVel = THREE.MathUtils.clamp((p[CH.yaw] - ph.yaw) * 6.0, -maxYawSpeed, maxYawSpeed);
    ph.yawVel += (desiredYawVel - ph.yawVel) * (1 - Math.exp(-10 * stepDt));
    ph.yaw += ph.yawVel * stepDt;
    p[CH.yaw] = ph.yaw;

    // 3. Parabolic gravity jump & landing knee absorption
    const targetJump = Math.max(0, Math.min(0.22, p[CH.root + 1]));
    if (targetJump > 0.015 || ph.rootY > 0.002) {
      // Shape upward takeoff & gravity-driven descent
      const grav = 9.81;
      if (targetJump > ph.rootY) {
        ph.velY = Math.min(2.1, (targetJump - ph.rootY) * 10.0);
        ph.rootY += ph.velY * stepDt;
      } else {
        ph.velY -= grav * stepDt;
        ph.rootY += ph.velY * stepDt;
        if (ph.rootY < targetJump) ph.rootY = targetJump;
      }
      if (ph.rootY <= 0) {
        ph.rootY = 0;
        if (ph.prevAirborne) {
          // Trigger realistic landing knee bend proportional to downward impact speed
          ph.landingSquash = Math.min(0.11, Math.max(ph.landingSquash, Math.abs(ph.velY) * 0.045));
        }
        ph.velY = 0;
      }
    } else {
      ph.rootY = 0;
      ph.velY = 0;
    }
    const isAirborne = ph.rootY > 0.02;
    ph.prevAirborne = isAirborne;
    p[CH.root + 1] = ph.rootY;

    // Decay landing absorption smoothly and apply knee compression + slight counter-bow
    if (ph.landingSquash > 0.0005) {
      p[CH.hip + 1] -= ph.landingSquash;
      p[CH.spine] += ph.landingSquash * 1.4;
      ph.landingSquash *= Math.exp(-11 * stepDt);
    } else {
      ph.landingSquash = 0;
    }

    // 4. Floor contact enforcement: feet can NEVER sink below floor (y >= 0)
    p[CH.pL + 1] = Math.max(0, p[CH.pL + 1]);
    p[CH.pR + 1] = Math.max(0, p[CH.pR + 1]);

    // When grounded, at least one foot must remain planted on the floor
    if (!isAirborne && p[CH.pL + 1] > 0.015 && p[CH.pR + 1] > 0.015) {
      if (p[CH.pL + 1] <= p[CH.pR + 1]) p[CH.pL + 1] = 0;
      else p[CH.pR + 1] = 0;
    }

    // 5. Center-of-Mass (CoM) weight shift over supporting stance foot when one leg is raised
    if (!isAirborne) {
      const leftLift = p[CH.pL + 1];
      const rightLift = p[CH.pR + 1];
      if (leftLift > 0.04 && rightLift <= 0.02) {
        // Standing on RIGHT foot (-L direction): shift hips toward right support foot
        const w = clamp01((leftLift - 0.04) / 0.16);
        const minShiftRight = -0.055 * w;
        if (p[CH.hip] > minShiftRight) p[CH.hip] = p[CH.hip] * (1 - w * 0.65) + minShiftRight * (w * 0.65);
        // Subtle counter-lean so upper body stays balanced over stance foot
        p[CH.chest + 2] += 0.05 * w;
      } else if (rightLift > 0.04 && leftLift <= 0.02) {
        // Standing on LEFT foot (+L direction): shift hips toward left support foot
        const w = clamp01((rightLift - 0.04) / 0.16);
        const minShiftLeft = 0.055 * w;
        if (p[CH.hip] < minShiftLeft) p[CH.hip] = p[CH.hip] * (1 - w * 0.65) + minShiftLeft * (w * 0.65);
        p[CH.chest + 2] -= 0.05 * w;
      }
      // Subtle centripetal lean into lateral root acceleration
      p[CH.chest + 2] -= THREE.MathUtils.clamp(ph.velX * 0.06, -0.08, 0.08);
    }

    // 6. Prevent leg hyper-extension when hips shift wide: lower hips slightly so planted foot stays glued
    if (!isAirborne) {
      const maxHipSpread = Math.abs(p[CH.hip]) + Math.max(Math.abs(p[CH.pL]), Math.abs(p[CH.pR])) * 0.5;
      const minNaturalDrop = Math.min(0.14, maxHipSpread * maxHipSpread * 0.45);
      if (-p[CH.hip + 1] < minNaturalDrop) {
        p[CH.hip + 1] = -minNaturalDrop;
      }
    }

    // 7. Continuous per-frame arm biomechanics & torso/neck anatomical ROM clamps
    for (const S of ["L", "R"]) {
      const ui = CH[`u${S}`], li = CH[`l${S}`];
      const [uC, lC] = clampArmBiomechanics([p[ui], p[ui + 1], p[ui + 2]], [p[li], p[li + 1], p[li + 2]]);
      p[ui] = uC[0]; p[ui + 1] = uC[1]; p[ui + 2] = uC[2];
      p[li] = lC[0]; p[li + 1] = lC[1]; p[li + 2] = lC[2];
    }
    // Clamp torso & head Euler angles so spine/neck never over-twist or snap unnaturally
    p[CH.spine] = THREE.MathUtils.clamp(p[CH.spine], -0.22, 0.30);
    p[CH.spine + 1] = THREE.MathUtils.clamp(p[CH.spine + 1], -0.32, 0.32);
    p[CH.spine + 2] = THREE.MathUtils.clamp(p[CH.spine + 2], -0.22, 0.22);
    p[CH.chest] = THREE.MathUtils.clamp(p[CH.chest], -0.22, 0.30);
    p[CH.chest + 1] = THREE.MathUtils.clamp(p[CH.chest + 1], -0.35, 0.35);
    p[CH.chest + 2] = THREE.MathUtils.clamp(p[CH.chest + 2], -0.24, 0.24);
    p[CH.head] = THREE.MathUtils.clamp(p[CH.head], -0.38, 0.42);
    p[CH.head + 1] = THREE.MathUtils.clamp(p[CH.head + 1], -0.72, 0.72);
    p[CH.head + 2] = THREE.MathUtils.clamp(p[CH.head + 2], -0.32, 0.32);
  }

  _finish() {
    this.weight = 0;
    this.state = "idle";
    if (this.baseRoot) {
      this.scene.position.copy(this.baseRoot.position);
      this.scene.rotation.y = this.baseRoot.yaw;
    }
    const em = this.vrm.expressionManager;
    for (const name of Object.keys(this.expressionValues)) em?.setValue(name, 0);
    this.expressionValues = {};
    const onEnd = this.onEnd;
    this.onEnd = null;
    onEnd?.();
  }

  // --- evaluation ---------------------------------------------------------
  _evaluate(beat) {
    const keys = this.timeline.keys;
    const out = new Float32Array(SIZE);
    if (beat <= keys[0].t) { out.set(keys[0].pose); return out; }
    const last = keys[keys.length - 1];
    if (beat >= last.t) { out.set(last.pose); return out; }
    let i = 0;
    while (i < keys.length - 2 && keys[i + 1].t <= beat) i++;
    const k1 = keys[i], k2 = keys[i + 1];
    const u = clamp01((beat - k1.t) / Math.max(1e-4, k2.t - k1.t));
    if (k2.ease === "flow") {
      const k0 = keys[i - 1] || k1, k3 = keys[i + 2] || k2;
      const u2 = u * u, u3 = u2 * u;
      for (let c = 0; c < SIZE; c++) {
        const p0 = k0.pose[c], p1 = k1.pose[c], p2 = k2.pose[c], p3 = k3.pose[c];
        out[c] = 0.5 * ((2 * p1) + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 + (-p0 + 3 * p1 - 3 * p2 + p3) * u3);
      }
      // Keep yaw/root monotonic between keys (no Catmull overshoot on spins).
      for (let c = CH.root; c <= CH.yaw; c++) out[c] = k1.pose[c] + (k2.pose[c] - k1.pose[c]) * smooth(u);
    } else {
      const e = easeValue(k2.ease, u);
      for (let c = 0; c < SIZE; c++) out[c] = k1.pose[c] + (k2.pose[c] - k1.pose[c]) * e;
    }
    this._face = u > 0.75 ? k2.face : k1.face;
    return out;
  }

  _segmentAt(beat) {
    const segs = this.timeline.segments;
    for (const seg of segs) if (beat >= seg.start && beat < seg.end) return seg;
    return null;
  }

  _applyGroove(p, beat) {
    const seg = this._segmentAt(beat);
    if (!seg || seg.groove === "none") return;
    const amp = seg.intensity ?? 1;
    const phase = beat - Math.floor(beat);
    const pulse = ph => { const v = 0.5 + 0.5 * Math.cos(TAU * ph); return v * v; };
    let down = 0;
    if (seg.groove === "bounce") down = pulse(phase);
    else if (seg.groove === "up") down = pulse(phase - 0.5);
    else if (seg.groove === "sway") down = 0.55 * pulse(phase);
    p[CH.hip + 1] -= 0.034 * amp * down;
    p[CH.spine] += 0.025 * amp * down;
    p[CH.chest] += 0.045 * amp * down;
    p[CH.head] += 0.07 * amp * pulse(phase - 0.12);
    p[CH.shL] += 0.05 * amp * down;
    p[CH.shR] += 0.05 * amp * down;
    if (seg.groove === "sway" || seg.groove === "bounce") {
      const s = Math.cos(Math.PI * beat) * (seg.groove === "sway" ? 1 : 0.35);
      p[CH.hip] += 0.028 * amp * s;
      p[CH.hipRot + 2] -= 0.05 * amp * s;
      p[CH.chest + 2] += 0.07 * amp * s;
      p[CH.head + 2] += 0.05 * amp * s;
    }
  }

  // --- pose application ---------------------------------------------------
  _toModel(v, out, outDir) {
    return out.set(0, 0, 0)
      .addScaledVector(outDir || this.L, v[0])
      .addScaledVector(this.U, v[1])
      .addScaledVector(this.F, v[2]);
  }

  _rot(pitch, yaw, roll) {
    const q = new THREE.Quaternion().setFromAxisAngle(this.U, yaw);
    q.multiply(new THREE.Quaternion().setFromAxisAngle(this.L, pitch));
    q.multiply(new THREE.Quaternion().setFromAxisAngle(this.F, -roll));
    return q;
  }

  static lookRotation(dir0, ref0, dir, ref) {
    const basis = (d, r) => {
      const x = d.clone().normalize();
      const y = r.clone().addScaledVector(x, -r.dot(x));
      if (y.lengthSq() < 1e-8) y.set(x.y, -x.x, 0.3);
      y.addScaledVector(x, -y.dot(x)).normalize();
      const z = new THREE.Vector3().crossVectors(x, y);
      return new THREE.Matrix4().makeBasis(x, y, z);
    };
    const a = basis(dir0, ref0);
    const b = basis(dir, ref);
    return new THREE.Quaternion().setFromRotationMatrix(b.multiply(a.transpose()));
  }

  _applyPose(p, w) {
    const model = new Map();
    const v3 = i => [p[i], p[i + 1], p[i + 2]];
    const restQ = name => this.restModelQ.get(name);
    const setModel = (name, q) => { if (this.bones.has(name)) model.set(name, q); };
    const s = this.scale;

    // Torso chain
    const Rh = this._rot(p[CH.hipRot], p[CH.hipRot + 1], p[CH.hipRot + 2]);
    const Rs = Rh.clone().multiply(this._rot(p[CH.spine], p[CH.spine + 1], p[CH.spine + 2]));
    const Rc = Rs.clone().multiply(this._rot(p[CH.chest], p[CH.chest + 1], p[CH.chest + 2]));
    const Rn = Rc.clone().multiply(this._rot(p[CH.head] * 0.4, p[CH.head + 1] * 0.4, p[CH.head + 2] * 0.4));
    const Rhd = Rn.clone().multiply(this._rot(p[CH.head] * 0.6, p[CH.head + 1] * 0.6, p[CH.head + 2] * 0.6));
    setModel("hips", Rh.clone().multiply(restQ("hips")));
    setModel("spine", Rs.clone().multiply(restQ("spine")));
    setModel("chest", Rc.clone().multiply(restQ("chest")));
    if (this.bones.has("upperChest")) setModel("upperChest", Rc.clone().multiply(restQ("upperChest")));
    if (this.bones.has("neck")) setModel("neck", Rn.clone().multiply(restQ("neck")));
    setModel("head", Rhd.clone().multiply(restQ("head")));

    const hipsPos = this.restModelP.get("hips").clone().add(this._toModel(v3(CH.hip), new THREE.Vector3()).multiplyScalar(s));

    // Arms (directions are relative to the upper chest)
    for (const [side, S] of [["left", "L"], ["right", "R"]]) {
      const out = this.out[side];
      const sideSign = side === "left" ? 1 : -1;
      const shoulder = `${side}Shoulder`;
      if (this.bones.has(shoulder)) {
        const axis = new THREE.Vector3().crossVectors(out, this.U).normalize();
        const Rsh = Rc.clone().multiply(new THREE.Quaternion().setFromAxisAngle(axis, p[CH[`sh${S}`]]));
        setModel(shoulder, Rsh.multiply(restQ(shoulder)));
      }
      const uDir = this._toModel(v3(CH[`u${S}`]), new THREE.Vector3(), out).normalize().applyQuaternion(Rc);
      const lDir = this._toModel(v3(CH[`l${S}`]), new THREE.Vector3(), out).normalize().applyQuaternion(Rc);
      let ref = lDir.clone().addScaledVector(uDir, -lDir.dot(uDir));
      const prev = this.prevElbowRef[side];
      if (ref.length() < 0.2) {
        const fallback = prev ? prev.clone() : this.F.clone().applyQuaternion(Rc);
        const blend = ref.length() / 0.2;
        ref = fallback.addScaledVector(uDir, -fallback.dot(uDir)).normalize().multiplyScalar(1 - blend)
          .add(ref.clone().normalize().multiplyScalar(ref.lengthSq() > 1e-8 ? blend : 0));
      }
      ref.addScaledVector(uDir, -ref.dot(uDir)).normalize();
      this.prevElbowRef[side] = ref.clone();
      const arm = this.arm[side];
      const Rup = DanceEngine.lookRotation(arm.dirU0, this.F, uDir, ref);
      setModel(`${side}UpperArm`, Rup.clone().multiply(restQ(`${side}UpperArm`)));
      const inherited = arm.dirL0.clone().applyQuaternion(Rup);
      const Rm = new THREE.Quaternion().setFromUnitVectors(inherited, lDir);
      const lowerQ = Rm.multiply(Rup).multiply(restQ(`${side}LowerArm`));
      lowerQ.multiply(new THREE.Quaternion().setFromAxisAngle(arm.twistAxisLocal, p[CH[`tw${S}`]] * sideSign));
      setModel(`${side}LowerArm`, lowerQ);
      // Hand: local wrist flex/deviation on top of the rest relation.
      const hand = `${side}Hand`;
      if (this.bones.has(hand)) {
        const local = this.restLocalQ.get(hand).clone()
          .multiply(new THREE.Quaternion().setFromAxisAngle(this.fingerAxes.get(hand), p[CH[`h${S}`]]))
          .multiply(new THREE.Quaternion().setFromAxisAngle(arm.devAxisLocal, p[CH[`h${S}`] + 1] * sideSign));
        model.set(hand, { local });
      }
      // Fingers
      for (let fi = 0; fi < FINGERS.length; fi++) {
        const finger = FINGERS[fi];
        const curl = clamp01(p[CH[`f${S}`] + fi]);
        const segs = finger === "Thumb" ? ["Metacarpal", "Proximal", "Distal"] : ["Proximal", "Intermediate", "Distal"];
        const angles = finger === "Thumb" ? FINGER_SEGMENT_ANGLES.Thumb : FINGER_SEGMENT_ANGLES.other;
        segs.forEach((seg, si) => {
          const name = `${side}${finger}${seg}`;
          if (!this.bones.has(name)) return;
          const local = this.restLocalQ.get(name).clone()
            .multiply(new THREE.Quaternion().setFromAxisAngle(this.fingerAxes.get(name), curl * angles[si]));
          model.set(name, { local });
        });
      }
    }

    // Legs: 2-bone IK toward planted / authored foot targets.
    for (const [side, S] of [["left", "L"], ["right", "R"]]) {
      const out = this.out[side];
      const sideSign = side === "left" ? 1 : -1;
      const leg = this.leg[side];
      const hipJoint = hipsPos.clone().add(
        this.restModelP.get(`${side}UpperLeg`).clone().sub(this.restModelP.get("hips")).applyQuaternion(Rh));
      const target = this.restModelP.get(`${side}Foot`).clone()
        .add(this._toModel(v3(CH[`p${S}`]), new THREE.Vector3(), out).multiplyScalar(s));
      const t = target.clone().sub(hipJoint);
      const dist = Math.min(Math.max(t.length(), 0.05), (leg.a + leg.b) * 0.9995);
      const tn = t.normalize();
      const yaw = p[CH[`fy${S}`]] * sideSign;
      const pole = this.F.clone().applyAxisAngle(this.U, yaw + 0.12 * sideSign).addScaledVector(out, 0.12);
      pole.addScaledVector(tn, -pole.dot(tn)).normalize();
      const cosA = Math.min(1, Math.max(-1, (leg.a * leg.a + dist * dist - leg.b * leg.b) / (2 * leg.a * dist)));
      const sinA = Math.sqrt(1 - cosA * cosA);
      const knee = hipJoint.clone().addScaledVector(tn, leg.a * cosA).addScaledVector(pole, leg.a * sinA);
      const kneeDir = knee.clone().sub(hipJoint).normalize();
      const Rul = DanceEngine.lookRotation(leg.dirU0, this.F, kneeDir, pole);
      setModel(`${side}UpperLeg`, Rul.clone().multiply(restQ(`${side}UpperLeg`)));
      const footPoint = hipJoint.clone().addScaledVector(tn, dist);
      const inherited = leg.dirL0.clone().applyQuaternion(Rul);
      const Rm = new THREE.Quaternion().setFromUnitVectors(inherited, footPoint.sub(knee).normalize());
      setModel(`${side}LowerLeg`, Rm.multiply(Rul).multiply(restQ(`${side}LowerLeg`)));
      const footQ = new THREE.Quaternion().setFromAxisAngle(this.U, yaw)
        .multiply(new THREE.Quaternion().setFromAxisAngle(this.L, p[CH[`fp${S}`]]))
        .multiply(restQ(`${side}Foot`));
      setModel(`${side}Foot`, footQ);
    }

    // Convert model-space orientations to local and blend into the bones.
    const modelOf = node => {
      const name = this.nodeToName.get(node);
      const entry = name ? model.get(name) : null;
      if (entry && !(entry.local)) return entry;
      if (name) return this.restModelQ.get(name);
      return this.hipsParentQ;
    };
    const tmp = new THREE.Quaternion();
    for (const [name, entry] of model) {
      const node = this.bones.get(name);
      let local;
      if (entry.local) local = entry.local;
      else local = tmp.copy(modelOf(node.parent)).invert().multiply(entry);
      if (w >= 0.999) node.quaternion.copy(local);
      else node.quaternion.slerp(local, w);
    }
    const hips = this.bones.get("hips");
    const hipLocal = hipsPos.clone().sub(this.hipsParentP).applyQuaternion(this.hipsParentQInv);
    if (w >= 0.999) hips.position.copy(hipLocal);
    else hips.position.lerp(hipLocal, w);

    // Root travel / jump / spin around the dance origin.
    if (this.baseRoot) {
      const base = this.baseRoot;
      const rootOffset = this._toModel(v3(CH.root), new THREE.Vector3()).multiplyScalar(s)
        .applyAxisAngle(this.U, base.yaw);
      let yaw = p[CH.yaw];
      if (this.state === "fading") yaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));
      this.scene.position.copy(base.position).addScaledVector(rootOffset, w);
      this.scene.rotation.y = base.yaw + yaw * w;
    }
  }

  _applyFace(beat, dt, speaking) {
    const em = this.vrm.expressionManager;
    if (!em) return;
    const face = this._face || "neutral";
    const target = { happy: 0, relaxed: 0, surprised: 0, blinkLeft: 0, blink: 0, aa: 0 };
    if (face === "smile") target.happy = 0.26;
    else if (face === "happy") target.happy = 0.42;
    else if (face === "wink") { target.happy = 0.18; target.blinkLeft = 0.92; }
    else if (face === "cool") target.relaxed = 0.28;
    else if (face === "surprised") target.surprised = 0.38;
    else if (face === "calm") target.relaxed = 0.20;
    // Natural blinks while not winking.
    if (this.clockSec >= this.nextBlinkAt && face !== "wink") { this.blinkT = 0; this.nextBlinkAt = this.clockSec + 2.2 + Math.random() * 2.5; }
    if (this.blinkT >= 0) {
      this.blinkT += dt;
      target.blink = Math.max(0, 1 - Math.abs(this.blinkT - 0.07) / 0.07);
      if (this.blinkT > 0.16) this.blinkT = -1;
    }
    if (speaking) target.aa = 0.25 + 0.3 * Math.abs(Math.sin(this.clockSec * 17));
    const k = 1 - Math.exp(-14 * dt);
    for (const [name, value] of Object.entries(target)) {
      const fast = name === "blink" || name === "aa";
      const prev = this.expressionValues[name] ?? 0;
      const next = fast ? value : prev + (value - prev) * k;
      this.expressionValues[name] = next;
      em.setValue(name, next * this.weight);
    }
  }
}
