import { requestedTravel } from "./src/body/RequestedTravel.js";
import { requestedBodyAction, buildRequestedStage } from "./src/body/RequestedBodyAction.js";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { VRMLoaderPlugin, VRMUtils } from "@pixiv/three-vrm";
import { VRMAnimationLoaderPlugin, createVRMAnimationClip } from "@pixiv/three-vrm-animation";
import {
  detectTouchedBodyPart,
  initStudioChrome,
  spawnTouchRipple
} from "./src/ui/StudioUI.js";
import { CharacterTablet } from "./src/ui/CharacterTablet.js";
import { VoiceMicController } from "./src/voice/VoiceMicController.js";
import { MiniGameDemo } from "./src/game/MiniGameDemo.js";
import { demo, parseScript, promptForScene } from "./script.js";
import { ANATOMICAL_POSES, MotorAssociativeNetwork } from "./motor-network.js";
import { AvatarRig } from "./src/body/AvatarRig.js";
import { WorldState } from "./src/body/WorldState.js";
import { ManualTargetController } from "./src/body/ManualTargetController.js";
import { ActionScheduler } from "./src/body/ActionScheduler.js";
import { estimateSpeechDurationSec, resolveSpeechActionAnchor } from "./src/body/SpeechTiming.js";
import { WholeBodySolver } from "./src/body/WholeBodySolver.js";
import { PoseMixer } from "./src/body/PoseMixer.js";
import { LocomotionController } from "./src/body/LocomotionController.js";
import { ContinuousMotionField } from "./src/body/ContinuousMotionField.js";
import { UnconsciousFollower } from "./src/body/UnconsciousFollower.js";
import { MixamoMotionLibrary } from "./src/body/MixamoMotionLibrary.js";
import { AutonomousAgent } from "./src/agent/AutonomousAgent.js";
import { DanceEngine } from "./src/dance/DanceEngine.js";
import { DanceMusic } from "./src/dance/DanceMusic.js";
import {
  parseProsodyMarkup,
  stripProsodyMarkup,
  buildGeminiProsodyPrompt
} from "./src/voice/prosodyMarkup.js";
import {
  getClientGeminiApiKey,
  setClientGeminiApiKey,
  createDirectBrowserChatStream,
  createDirectBrowserVoiceStream,
  handleDirectBrowserChat,
  synthesizeDirectBrowserGeminiTts
} from "./src/agent/DirectGeminiClient.js";

const motor = new MotorAssociativeNetwork();
let avatarRig = null;
let worldState = null;
let manualController = null;
let actionScheduler = null;
let wholeBodySolver = null;
let poseMixer = null;
let locomotionController = null;
let continuousMotion = null;
let unconsciousFollower = null;
let mixamoMotionLibrary = null;
let danceEngine = null;
const danceMusic = new DanceMusic();
let autonomousAgent = null;
let lastUserTypingAt = 0;
let persistentPosture = null; // "sitting" | "standing" | null
let autonomousExpressionName = "neutral";
let autonomousExpressionWeight = 0;
let latestArmTracking = [];
let armTrackingPlanId = null;
let armTrackingPreviousElapsed = 0;
const prevAutonomousRootPos = new THREE.Vector3();
let nextAutonomousIdleGlanceAt = 0;
let autonomousIdleGlanceStart = 0;
let autonomousIdleGlanceEnd = 0;
let autonomousIdleGlanceDirection = 1;
let spokenSpeechVersion = 0;
let controlMode = "autonomous"; // "legacy" | "autonomous"
let lastWorldStateLogTime = 0;

const $ = id => document.getElementById(id);
const view = $("view");
const synth = window.speechSynthesis;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(32, 1, 0.01, 50);
const gazeTarget = new THREE.Object3D();
const gazeDestination = new THREE.Vector3();
const gazeOrigin = new THREE.Vector3();
scene.add(gazeTarget);
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
} catch {
  $("status").textContent = "このブラウザでWebGLを初期化できませんでした。";
  $("avatarFiles").disabled = true;
  throw new Error("WebGL unavailable");
}
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));
view.append(renderer.domElement);
scene.add(new THREE.HemisphereLight(0xf6f9ff, 0x6f87a8, 2.0));
const key = new THREE.DirectionalLight(0xfffaf2, 1.55);
key.position.set(2.2, 3.4, -2.8);
scene.add(key);
const rim = new THREE.DirectionalLight(0x88d4ff, 0.75);
rim.position.set(-2.4, 2.6, 2.8);
scene.add(rim);

// Subtle studio floor disc so the centered avatar feels grounded
const studioFloor = new THREE.Mesh(
  new THREE.CircleGeometry(2.6, 48),
  new THREE.MeshStandardMaterial({
    color: 0x1a2638,
    roughness: 0.88,
    metalness: 0.08,
    transparent: true,
    opacity: 0.42
  })
);
studioFloor.rotation.x = -Math.PI / 2;
studioFloor.position.y = -0.002;
scene.add(studioFloor);
const studioRing = new THREE.Mesh(
  new THREE.RingGeometry(1.15, 1.18, 64),
  new THREE.MeshBasicMaterial({ color: 0x7bf0cc, transparent: true, opacity: 0.22, side: THREE.DoubleSide })
);
studioRing.rotation.x = -Math.PI / 2;
studioRing.position.y = 0.001;
scene.add(studioRing);

const orbitControls = new OrbitControls(camera, renderer.domElement);
orbitControls.enableDamping = true;
orbitControls.dampingFactor = 0.08;
orbitControls.enablePan = true;
orbitControls.minDistance = 0.55;
orbitControls.maxDistance = 6.5;
orbitControls.maxPolarAngle = Math.PI * 0.62;
orbitControls.minPolarAngle = Math.PI * 0.12;

let masterVolume = 1.0;
const characterTablet = new CharacterTablet($("characterTablet"));

function applyCharacterTabletCommand(cmd) {
  if (!cmd) return;
  characterTablet.applyCommand(cmd);
  if (characterTablet.visible) {
    // Character glances toward the tablet's 3D world position when presenting or moving it
    characterTablet.update(0.016, avatar, camera, view, performance.now());
    gazeTarget.position.copy(characterTablet.worldPosition);
  }
}

new ResizeObserver(() => {
  const {clientWidth: w, clientHeight: h} = view;
  if (!w || !h) return;
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.zoom = 1;
  camera.updateProjectionMatrix();
}).observe(view);
const loader = new GLTFLoader()
  .register(parser => new VRMLoaderPlugin(parser))
  .register(parser => new VRMAnimationLoaderPlugin(parser));
let avatar, active, loadVersion = 0, playVersion = 0, motionLoadVersion = 0;
let chatAcknowledgementVersion = 0;
let chatRequestInFlight = false;
let avatarHeight = 1;
let hipsShift = 0;
const autonomousFingerPose = { left: null, right: null };
const lastScheduledRootTarget = new THREE.Vector3();
let hasScheduledRootTarget = false;
let hasScheduledRootRotation = false;
let finishSynchronizedSpeech = null;
let scheduledRootFacingYaw = null;
let lastScheduledRootYaw = null;
let scheduledRootGroundY = null;
let avatarProfile;
let motionMixer, motionAction, motionClip, motionAsset, motionWasActive = false;
let walkWeight = 0;
const rootOffset = new THREE.Vector3();
const cameraBasePosition = new THREE.Vector3();
const cameraBaseTarget = new THREE.Vector3();
const cameraFollowTarget = new THREE.Vector3();
const rootTargetScratch = new THREE.Vector3();
const rootStartScratch = new THREE.Vector3();
const rootTravelScratch = new THREE.Vector3();
const rootTravelDirection = new THREE.Vector3();
const rootFlipPivot = new THREE.Vector3();
const rootFlipOffset = new THREE.Vector3();
const rootFlipTargetOffset = new THREE.Vector3();
const worldUpAxis = new THREE.Vector3(0, 1, 0);
const rootFlipBaseYaw = new THREE.Quaternion();
const rootFlipTargetRotation = new THREE.Quaternion();
const rootFlipEuler = new THREE.Euler(0, 0, 0, "YXZ");
const targetScratch = new THREE.Vector3();
const listenerScratch = new THREE.Vector3();
const hipAnimatedScratch = new THREE.Vector3();
let utterances = [];
let currentAudio = null;
let audioCtx = null;
let audioAnalyser = null;
let audioDataArray = null;
const chatHistory = [];
const CHAT_HISTORY_LIMIT = 32;

function rememberChatMessage(role, text) {
  const spokenText = (role === "ai" ? stripProsodyMarkup(text) : text).trim();
  if (!spokenText) return;
  chatHistory.push({ role, text: spokenText });
  if (chatHistory.length > CHAT_HISTORY_LIMIT) chatHistory.shift();
}
let previousDance;
const rest = new Map();
const restPositions = new Map();
const restRotations = new Map();
const fingerFlexAxes = new Map();
const fingerChains = new Map();
const palmNormals = new Map();
const palmFingerAxes = new Map();
const armLengths = new Map();
const legLengths = new Map();
const legRestFootPositions = new Map();
const legRestFootRotations = new Map();
const boneNames = [
  "hips", "spine", "chest", "upperChest", "neck", "head", "leftShoulder", "rightShoulder",
  "leftUpperArm", "rightUpperArm", "leftLowerArm", "rightLowerArm", "leftHand", "rightHand",
  ...["left", "right"].map(side => side + "ThumbMetacarpal"),
  ...["left", "right"].flatMap(side => ["Thumb", "Index", "Middle", "Ring", "Little"].flatMap(finger =>
    ["Proximal", "Intermediate", "Distal"].map(segment => side + finger + segment))),
  "leftUpperLeg", "rightUpperLeg", "leftLowerLeg", "rightLowerLeg", "leftFoot", "rightFoot"
];
// VRM normalized coordinates: the model's left arm points along -X.
const arms = [["left", -1], ["right", 1]];
const expressions = ["happy", "surprised", "sad"];
const mouthExpressions = ["aa", "ih", "ou", "ee", "oh"];
const fingers = ["Thumb", "Index", "Middle", "Ring", "Little"];
const segments = ["Proximal", "Intermediate", "Distal"];
const kanaVowels = new Map();
for (const [vowel, kana] of [
  ["a", "あぁかがさざただなはばぱまやらわゎアァカガサザタダナハバパマヤラワヮヵ"],
  ["i", "いぃきぎしじちぢにひびぴみりゐイィキギシジチヂニヒビピミリヰ"],
  ["u", "うぅくぐすずつづぬふぶぷむゆるゔウゥクグスズツヅヌフブプムユルヴ"],
  ["e", "えぇけげせぜてでねへべぺめれゑエェケゲセゼテデネヘベペメレヱヶ"],
  ["o", "おぉこごそぞとどのほぼぽもよろをオォコゴソゾトドノホボポモヨロヲ"]
]) for (const char of kana) kanaVowels.set(char, vowel);
const axis = new THREE.Vector3();
const direction = new THREE.Vector3();
const rotation = new THREE.Quaternion();
const localOffset = new THREE.Quaternion();
const inverse = new THREE.Quaternion();
const euler = new THREE.Euler();
const armBodyRotation = new THREE.Quaternion();
const armLocalTarget = new THREE.Vector3();
const armShoulderPosition = new THREE.Vector3();
const armElbowPosition = new THREE.Vector3();
const armWristPosition = new THREE.Vector3();
const armBendDirection = new THREE.Vector3();
const armUpperDirection = new THREE.Vector3();
const armLowerDirection = new THREE.Vector3();
const armRestChainDirection = new THREE.Vector3();
const armRestElbowOffset = new THREE.Vector3();
const armHipsInverse = new THREE.Quaternion();
const handParentInverse = new THREE.Quaternion();
const handTargetNormal = new THREE.Vector3();
const handTargetFinger = new THREE.Vector3();
const handPalmCurrent = new THREE.Vector3();
const handPalmDesired = new THREE.Vector3();
const handPalmCross = new THREE.Vector3();
const handTwist = new THREE.Quaternion();
let blinkAt = performance.now() + 1800 + Math.random() * 2200;
let blinkStarted = -Infinity;

function smoothStep(from, to, value) {
  const x = THREE.MathUtils.clamp((value - from) / (to - from), 0, 1);
  return x * x * (3 - 2 * x);
}

function listenerSettings() {
  const read = (id, fallback, min, max) => {
    const value = Number($(id).value);
    return Number.isFinite(value) ? THREE.MathUtils.clamp(value, min, max) : fallback;
  };
  const distance = read("listenerDistance", 1.5, 0.5, 6);
  const angle = THREE.MathUtils.degToRad(read("listenerAngle", 0, -90, 90));
  const eyeHeight = read("listenerHeight", 1.55, 0.5, 2.2);
  return {distance, angle:THREE.MathUtils.radToDeg(angle), eyeHeight,
    position:[Math.sin(angle) * distance, eyeHeight, -Math.cos(angle) * distance]};
}

function measureAvatar(bounds) {
  const point = name => rest.get(name)?.getWorldPosition(new THREE.Vector3());
  const leftShoulder = point("leftUpperArm");
  const rightShoulder = point("rightUpperArm");
  const landmark = name => {
    const bone = rest.get(name);
    return bone ? avatar.scene.worldToLocal(bone.getWorldPosition(new THREE.Vector3())).toArray() : undefined;
  };
  const head = rest.get("head")?.getWorldPosition(new THREE.Vector3());
  const landmarks = {
    head:landmark("head"),
    chest:landmark("upperChest") ?? landmark("chest") ?? landmark("spine"),
    hips:landmark("hips"),
    leftShoulder:landmark("leftUpperArm"),
    rightShoulder:landmark("rightUpperArm")
  };
  const armReach = [armLengths.get("left"), armLengths.get("right")]
    .filter(Boolean).map(length => length.upper + length.lower);
  const legLength = [legLengths.get("left"), legLengths.get("right")]
    .filter(Boolean).map(length => length.upper + length.lower);
  const average = values => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
  return {
    height:bounds.getSize(new THREE.Vector3()).y,
    shoulderWidth:leftShoulder && rightShoulder ? leftShoulder.distanceTo(rightShoulder) : 0,
    armReach:average(armReach),
    legLength:average(legLength),
    headHeight:head ? Math.max(0, bounds.max.y - head.y) : 0,
    landmarks
  };
}

function formatAvatarProfile(profile) {
  if (!profile) return "VRMを読み込むと身体寸法を表示します。";
  return `推定寸法: 身長 ${profile.height.toFixed(2)}m / 肩幅 ${profile.shoulderWidth.toFixed(2)}m / 腕の届く長さ ${profile.armReach.toFixed(2)}m / 脚長 ${profile.legLength.toFixed(2)}m`;
}

function attachMotionToAvatar() {
  motionMixer?.stopAllAction();
  motionMixer = undefined;
  motionAction = undefined;
  motionClip = undefined;
  walkWeight = 0;
  if (!avatar || !motionAsset) return;
  motionClip = createVRMAnimationClip(motionAsset, avatar);
  motionMixer = new THREE.AnimationMixer(avatar.scene);
  motionAction = motionMixer.clipAction(motionClip);
  motionAction.setLoop(THREE.LoopRepeat, Infinity);
  motionAction.setEffectiveWeight(0);
  motionAction.play();
}

function cueEnvelope(progress, focus, gesture, isMotionBeat, startLead = 0, releaseTrail = 0) {
  const attackProgress = progress + startLead;
  const releaseProgress = progress - releaseTrail;
  if (isMotionBeat) {
    // Keep the pose alive through the beat boundary. The next beat takes over
    // from this held pose, avoiding a neutral dip between consecutive cues.
    return smoothStep(0.02, 0.2, attackProgress) * (1 - smoothStep(1.01, 1.18, releaseProgress));
  }
  if (gesture === "greet") {
    // 挨拶・バイバイも発話内の編集点（focus: こんにちは/バイバイ 等）に山場を合わせ、前後に自然に展開
    const attackStart = Math.max(0, focus - 0.28);
    const attackEnd = Math.max(attackStart + 0.04, focus - 0.08);
    const releaseStart = Math.min(0.96, focus + 0.28);
    return smoothStep(attackStart, attackEnd, attackProgress)
      * (1 - smoothStep(releaseStart, Math.min(1.0, releaseStart + 0.20), releaseProgress));
  }
  if (gesture === "contrast") {
    const attackStart = Math.max(0, focus - 0.26);
    const attackEnd = Math.max(attackStart + 0.04, focus - 0.08);
    const releaseStart = Math.min(0.96, focus + 0.26);
    return smoothStep(attackStart, attackEnd, attackProgress)
      * (1 - smoothStep(releaseStart, Math.min(1.0, releaseStart + 0.20), releaseProgress));
  }
  if (gesture === "compare") {
    const attackStart = Math.max(0, focus - 0.24);
    const attackEnd = Math.max(attackStart + 0.025, focus - 0.07);
    const releaseStart = Math.min(0.96, Math.max(focus + 0.32, 0.76));
    return smoothStep(attackStart, attackEnd, attackProgress)
      * (1 - smoothStep(releaseStart, Math.min(1, releaseStart + 0.2), releaseProgress));
  }
  if (gesture === "point-left" || gesture === "point-right") {
    const attackStart = Math.max(0, focus - 0.24);
    const attackEnd = Math.max(attackStart + 0.025, focus - 0.07);
    const releaseStart = Math.min(0.94, focus + 0.3);
    return smoothStep(attackStart, attackEnd, attackProgress)
      * (1 - smoothStep(releaseStart, Math.min(1, releaseStart + 0.22), releaseProgress));
  }
  const attackStart = Math.max(0, focus - 0.24);
  const attackEnd = Math.max(attackStart + 0.025, focus - 0.07);
  const releaseStart = Math.min(0.97, focus + 0.11);
  const releaseEnd = Math.min(1, releaseStart + 0.2);
  return smoothStep(attackStart, attackEnd, attackProgress)
    * (1 - smoothStep(releaseStart, releaseEnd, releaseProgress));
}

function toMoraVowels(reading) {
  const mora = [];
  for (const char of reading ?? "") {
    if (char === "ー" && mora.length) {
      mora.push(mora[mora.length - 1]);
    } else if ("っッんン".includes(char)) {
      mora.push({vowel: null, weight: 0.55});
    } else if ("ゃゅょぁぃぅぇぉャュョァィゥェォ".includes(char)) {
      const vowel = kanaVowels.get(char);
      if (mora.length && mora[mora.length - 1].vowel !== null) {
        mora[mora.length - 1] = {vowel, weight: mora[mora.length - 1].weight + 0.35};
      } else if (vowel) mora.push({vowel, weight: 0.75});
    } else {
      const vowel = kanaVowels.get(char);
      if (vowel) mora.push({vowel, weight: 1});
    }
  }
  return mora;
}

function visemeFor(vowel) {
  const values = {aa:0, ih:0, ou:0, ee:0, oh:0};
  if (vowel) values[{a:"aa", i:"ih", u:"ou", e:"ee", o:"oh"}[vowel]] = 1;
  return values;
}

function aimBoneToward(name, childName, worldDirection, blend) {
  const bone = rest.get(name);
  const child = rest.get(childName);
  const base = restRotations.get(name);
  if (!bone || !child || !base || !bone.parent) return;
  bone.parent.getWorldQuaternion(inverse).invert();
  direction.copy(worldDirection).applyQuaternion(inverse).normalize();
  axis.copy(child.position).applyQuaternion(base).normalize();
  rotation.setFromUnitVectors(axis, direction).multiply(base);
  bone.quaternion.slerp(rotation, blend);
}

function aimPalm(side, worldNormal, worldFinger, blend) {
  const hand = rest.get(side + "Hand");
  const base = restRotations.get(side + "Hand");
  const palmNormal = palmNormals.get(side);
  const fingerAxis = palmFingerAxes.get(side);
  if (!hand?.parent || !base || !palmNormal || !fingerAxis) return;
  hand.parent.getWorldQuaternion(handParentInverse).invert();
  handTargetFinger.copy(worldFinger).applyQuaternion(handParentInverse).normalize();
  axis.copy(fingerAxis).applyQuaternion(base).normalize();
  rotation.setFromUnitVectors(axis, handTargetFinger).multiply(base);
  handPalmCurrent.copy(palmNormal).applyQuaternion(rotation).normalize();
  handPalmDesired.copy(worldNormal).applyQuaternion(handParentInverse).normalize();
  handPalmCurrent.addScaledVector(handTargetFinger, -handPalmCurrent.dot(handTargetFinger)).normalize();
  handPalmDesired.addScaledVector(handTargetFinger, -handPalmDesired.dot(handTargetFinger)).normalize();
  if (handPalmCurrent.lengthSq() > 1e-5 && handPalmDesired.lengthSq() > 1e-5) {
    const angle = handPalmCurrent.angleTo(handPalmDesired);
    handPalmCross.crossVectors(handPalmCurrent, handPalmDesired);
    handTwist.setFromAxisAngle(handTargetFinger, angle * Math.sign(handPalmCross.dot(handTargetFinger)));
    rotation.premultiply(handTwist);
  }
  hand.quaternion.slerp(rotation, blend);
}

function captureArmLengths(humanoid) {
  armLengths.clear();
  const upperPosition = new THREE.Vector3();
  const elbowPosition = new THREE.Vector3();
  const wristPosition = new THREE.Vector3();
  const hips = humanoid.getNormalizedBoneNode("hips");
  const hipsRotation = new THREE.Quaternion();
  hips?.getWorldQuaternion(hipsRotation);
  armHipsInverse.copy(hipsRotation).invert();
  for (const side of ["left", "right"]) {
    const upper = humanoid.getNormalizedBoneNode(side + "UpperArm");
    const lower = humanoid.getNormalizedBoneNode(side + "LowerArm");
    const hand = humanoid.getNormalizedBoneNode(side + "Hand");
    if (!upper || !lower || !hand) continue;
    upper.getWorldPosition(upperPosition);
    lower.getWorldPosition(elbowPosition);
    hand.getWorldPosition(wristPosition);
    armRestChainDirection.copy(wristPosition).sub(upperPosition).normalize().applyQuaternion(armHipsInverse);
    armRestElbowOffset.copy(elbowPosition).sub(upperPosition).applyQuaternion(armHipsInverse);
    armRestElbowOffset.addScaledVector(armRestChainDirection, -armRestElbowOffset.dot(armRestChainDirection));
    if (armRestElbowOffset.length() < upperPosition.distanceTo(elbowPosition) * 0.06) {
      // A perfectly straight T-pose has no measured elbow plane. Use a small
      // downward plane so gestural flex remains visible in a front-facing view.
      armRestElbowOffset.set(0, -1, 0);
      armRestElbowOffset.addScaledVector(armRestChainDirection, -armRestElbowOffset.dot(armRestChainDirection));
    }
    armRestElbowOffset.normalize();
    armLengths.set(side, {
      upper: upperPosition.distanceTo(elbowPosition),
      lower: elbowPosition.distanceTo(wristPosition),
      bendDirection: armRestElbowOffset.clone()
    });
  }
}

function captureLegLengths(humanoid) {
  legLengths.clear();
  legRestFootPositions.clear();
  legRestFootRotations.clear();
  const hipPosition = new THREE.Vector3();
  const kneePosition = new THREE.Vector3();
  const footPosition = new THREE.Vector3();
  const hips = humanoid.getNormalizedBoneNode("hips");
  const hipsRotation = new THREE.Quaternion();
  hips?.getWorldQuaternion(hipsRotation);
  armHipsInverse.copy(hipsRotation).invert();
  for (const side of ["left", "right"]) {
    const upper = humanoid.getNormalizedBoneNode(side + "UpperLeg");
    const lower = humanoid.getNormalizedBoneNode(side + "LowerLeg");
    const foot = humanoid.getNormalizedBoneNode(side + "Foot");
    if (!upper || !lower || !foot) continue;
    upper.getWorldPosition(hipPosition);
    lower.getWorldPosition(kneePosition);
    foot.getWorldPosition(footPosition);
    armRestChainDirection.copy(footPosition).sub(hipPosition).normalize().applyQuaternion(armHipsInverse);
    armRestElbowOffset.copy(kneePosition).sub(hipPosition).applyQuaternion(armHipsInverse);
    armRestElbowOffset.addScaledVector(armRestChainDirection, -armRestElbowOffset.dot(armRestChainDirection));
    if (armRestElbowOffset.length() < hipPosition.distanceTo(kneePosition) * 0.06) {
      // Straight standing rigs still need a stable knee bend plane for IK.
      armRestElbowOffset.set(0, 0, 1);
      armRestElbowOffset.addScaledVector(armRestChainDirection, -armRestElbowOffset.dot(armRestChainDirection));
    }
    armRestElbowOffset.normalize();
    legLengths.set(side, {
      upper: hipPosition.distanceTo(kneePosition),
      lower: kneePosition.distanceTo(footPosition),
      bendDirection: armRestElbowOffset.clone()
    });
    legRestFootPositions.set(side, avatar.scene.worldToLocal(footPosition.clone()));
    legRestFootRotations.set(side, foot.getWorldQuaternion(new THREE.Quaternion()).clone());
  }
}

function turn(name, x, y, z, blend) {
  const bone = rest.get(name);
  const base = restRotations.get(name);
  if (bone && base) {
    rotation.copy(base).multiply(localOffset.setFromEuler(euler.set(x, y, z)));
    bone.quaternion.slerp(rotation, blend);
  }
}

function calibrateFingerFlexAxes(humanoid) {
  fingerFlexAxes.clear();
  fingerChains.clear();
  palmNormals.clear();
  palmFingerAxes.clear();
  const world = new THREE.Vector3();
  const wrist = new THREE.Vector3();
  const indexBase = new THREE.Vector3();
  const middleBase = new THREE.Vector3();
  const littleBase = new THREE.Vector3();
  const palmNormal = new THREE.Vector3();
  const palmCenter = new THREE.Vector3();
  const direction = new THREE.Vector3();
  const target = new THREE.Vector3();
  const bendAxis = new THREE.Vector3();
  const viewDirection = new THREE.Vector3();
  const inverseWorld = new THREE.Quaternion();
  for (const side of ["left", "right"]) {
    const hand = humanoid.getNormalizedBoneNode(side + "Hand");
    const index = humanoid.getNormalizedBoneNode(side + "IndexProximal");
    const middle = humanoid.getNormalizedBoneNode(side + "MiddleProximal");
    const little = humanoid.getNormalizedBoneNode(side + "LittleProximal");
    if (!hand || !index || !middle || !little) continue;
    hand.getWorldPosition(wrist);
    index.getWorldPosition(indexBase);
    middle.getWorldPosition(middleBase);
    little.getWorldPosition(littleBase);
    palmNormal.crossVectors(middleBase.clone().sub(wrist), littleBase.clone().sub(indexBase)).normalize();
    hand.getWorldPosition(world);
    viewDirection.copy(camera.position).sub(world).normalize();
    if (palmNormal.dot(viewDirection) < 0) palmNormal.negate();
    hand.getWorldQuaternion(inverseWorld).invert();
    palmNormals.set(side, palmNormal.clone().applyQuaternion(inverseWorld).normalize());
    palmFingerAxes.set(side, middleBase.clone().sub(wrist).normalize().applyQuaternion(inverseWorld).normalize());
    palmCenter.copy(wrist).add(indexBase).add(middleBase).add(littleBase).multiplyScalar(0.25);
    for (const finger of fingers) {
      const segmentNames = finger === "Thumb" ? ["Metacarpal", ...segments] : segments;
      const chain = segmentNames.map(segment => side + finger + segment)
        .filter(name => humanoid.getNormalizedBoneNode(name));
      if (chain.length) fingerChains.set(side + finger, chain);
      let previousDirection;
      for (let segmentIndex = 0; segmentIndex < chain.length; segmentIndex++) {
        const name = chain[segmentIndex];
        const bone = humanoid.getNormalizedBoneNode(name);
        if (!bone) continue;
        bone.getWorldPosition(world);
        const child = segmentIndex < chain.length - 1 ? humanoid.getNormalizedBoneNode(chain[segmentIndex + 1]) : null;
        if (child) {
          direction.copy(child.getWorldPosition(new THREE.Vector3())).sub(world).normalize();
          previousDirection = direction.clone();
        } else if (previousDirection) direction.copy(previousDirection);
        else continue;
        bone.getWorldQuaternion(inverseWorld).invert();
        if (finger === "Thumb") target.copy(palmCenter).sub(world);
        else target.copy(palmNormal);
        target.addScaledVector(direction, -target.dot(direction)).normalize();
        bendAxis.crossVectors(direction, target).normalize();
        if (bendAxis.lengthSq() < 0.5) continue;
        fingerFlexAxes.set(name, bendAxis.clone().applyQuaternion(inverseWorld).normalize());
      }
    }
  }
}

function setAvatarExpression(name, value) {
  if (!avatar?.expressionManager) return;
  avatar.expressionManager.setValue(name, value);
  if (name === "blinkLeft") {
    avatar.expressionManager.setValue("blink_l", value);
    avatar.expressionManager.setValue("Blink_L", value);
  } else if (name === "blinkRight") {
    avatar.expressionManager.setValue("blink_r", value);
    avatar.expressionManager.setValue("Blink_R", value);
  } else if (name === "blink") {
    avatar.expressionManager.setValue("Blink", value);
  } else if (name === "happy") {
    avatar.expressionManager.setValue("Joy", value);
    avatar.expressionManager.setValue("joy", value);
    avatar.expressionManager.setValue("Fun", value);
    avatar.expressionManager.setValue("fun", value);
  } else if (name === "surprised") {
    avatar.expressionManager.setValue("Surprised", value);
  } else if (name === "sad") {
    avatar.expressionManager.setValue("Sorrow", value);
    avatar.expressionManager.setValue("sorrow", value);
  }
}

function animate(now, dt) {
  if (danceEngine?.fullyActive) {
    danceEngine.update(dt, { speaking: Boolean(currentAudio || synth?.speaking) });
    avatar.update(dt);
    return;
  }
  if (controlMode === "autonomous") {
    // Autonomous mode owns the complete body pose. Running the legacy animator
    // here as well makes two independent systems write the same normalized
    // bones every frame, which can cancel task-space IK before it reaches VRM.
    animateAutonomous(now, dt);
    return;
  }
  animateLegacy(now, dt);
}

function animateAutonomous(now, dt) {
  // 自律身体モード (Phase 1〜5 統合実行ループ):
  // 1. 無意識の移動・重心・足運びコントローラの更新
  if (locomotionController) {
    locomotionController.useClipDrivenPose = false;
    // Timeline root tracks are sampled as absolute world-space paths. Letting
    // LocomotionController chase those same points adds a second spring and
    // its own yaw/footstep path, so the body falls behind while the feet try
    // to follow a different trajectory. Suspend procedural locomotion while
    // a scheduled root track owns the body; its position and yaw are applied
    // directly below. Resume from the actual avatar transform afterward.
    if (actionScheduler?.currentPlan?.tracks?.some(track => track.part === "root")) {
      if (locomotionController.isWalking || locomotionController.isTurning) {
        locomotionController.syncFromAvatar();
      }
    } else {
      locomotionController.update(dt);
    }
  }

  // 2. ActionScheduler からタイムライン軌道サンプリング
  const nowSec = now / 1000;
  let scheduledTargets = {};
  let sampled = { active: false, progress: 0, targets: {} };
  // Declared before sampling root motion: the same-frame root branch marks
  // gait activity before the target merge below.
  let scheduledMoving = false;
  if (actionScheduler) {
    sampled = actionScheduler.sample(nowSec, avatarRig);
    if (sampled.active) {
      if (sampled.planId !== armTrackingPlanId) {
        armTrackingPlanId = sampled.planId;
        armTrackingPreviousElapsed = -0.001;
        if (worldState) worldState.lastTrajectorySamples = [];
      }
      scheduledTargets = sampled.targets;
      const rootTarget = scheduledTargets.root;
      if (rootTarget && locomotionController) {
        if (!hasScheduledRootTarget) {
          scheduledRootFacingYaw = locomotionController.rootYaw;
          lastScheduledRootYaw = locomotionController.rootYaw;
          scheduledRootGroundY = avatar?.scene?.position.y ?? locomotionController.rootPosition.y;
        }
        rootTargetScratch.fromArray(rootTarget.position);
        const desiredYaw = Array.isArray(rootTarget.rotation) ? rootTarget.rotation[1]
          : Number.isFinite(rootTarget.yaw) ? rootTarget.yaw : scheduledRootFacingYaw;
        // Root tracks already describe the trajectory at this frame. Apply
        // the sampled transform directly instead of routing it through the
        // walk controller's unrelated acceleration and turn interpolation.
        locomotionController.rootPosition.x = rootTargetScratch.x;
        locomotionController.rootPosition.z = rootTargetScratch.z;
        locomotionController.rootYaw = desiredYaw;
        locomotionController.rootPosition.y = rootTargetScratch.y;
        if (avatar?.scene) {
          avatar.scene.position.copy(rootTargetScratch);
          if (Array.isArray(rootTarget.rotation)) {
            const hips = avatarRig?.getBone("hips");
            if (hips && !hasScheduledRootRotation) {
              avatar.scene.updateMatrixWorld(true);
              hips.getWorldPosition(rootFlipPivot);
              avatar.scene.worldToLocal(rootFlipPivot);
            }
            rootFlipEuler.set(...rootTarget.rotation, "YXZ");
            rootFlipTargetRotation.setFromEuler(rootFlipEuler);
            rootFlipBaseYaw.setFromAxisAngle(worldUpAxis, desiredYaw);
            rootFlipOffset.copy(rootFlipPivot).applyQuaternion(rootFlipBaseYaw)
              .sub(rootFlipTargetOffset.copy(rootFlipPivot).applyQuaternion(rootFlipTargetRotation));
            avatar.scene.quaternion.copy(rootFlipTargetRotation);
            avatar.scene.position.add(rootFlipOffset);
            hasScheduledRootRotation = true;
          } else {
            hasScheduledRootRotation = false;
            avatar.scene.rotation.y = desiredYaw;
          }
          avatar.scene.updateMatrixWorld(true);
        }
        lastScheduledRootTarget.copy(rootTargetScratch);
        lastScheduledRootYaw = desiredYaw;
        hasScheduledRootTarget = true;
      } else {
        hasScheduledRootTarget = false;
        hasScheduledRootRotation = false;
        if (scheduledRootGroundY !== null && locomotionController) {
          locomotionController.rootPosition.y = scheduledRootGroundY;
          if (avatar?.scene) {
            avatar.scene.position.y = scheduledRootGroundY;
            avatar.scene.updateMatrixWorld(true);
          }
          scheduledRootGroundY = null;
        }
        if (!locomotionController?.isWalking && !locomotionController?.isTurning) {
          scheduledRootFacingYaw = null;
          lastScheduledRootYaw = null;
        }
      }
    } else {
      hasScheduledRootTarget = false;
      hasScheduledRootRotation = false;
      if (scheduledRootGroundY !== null && locomotionController) {
        locomotionController.rootPosition.y = scheduledRootGroundY;
        if (avatar?.scene) {
          avatar.scene.position.y = scheduledRootGroundY;
          avatar.scene.updateMatrixWorld(true);
        }
        scheduledRootGroundY = null;
      }
      if (!locomotionController?.isWalking && !locomotionController?.isTurning) {
        scheduledRootFacingYaw = null;
        lastScheduledRootYaw = null;
      }
    }
  }
  autonomousFingerPose.left = scheduledTargets.leftFingers || null;
  autonomousFingerPose.right = scheduledTargets.rightFingers || null;

  // Keep a quiet idle character alive while the planner is thinking between
  // actions. Planned gaze keys still own the head as soon as an action starts.
  if (!actionScheduler?.currentPlan && !manualController?.targets?.gaze) {
    if (now >= nextAutonomousIdleGlanceAt) {
      autonomousIdleGlanceStart = now;
      autonomousIdleGlanceEnd = now + 900 + Math.random() * 350;
      autonomousIdleGlanceDirection *= -1;
      nextAutonomousIdleGlanceAt = autonomousIdleGlanceEnd + 3500 + Math.random() * 4000;
    }
    const fadeIn = smoothStep(autonomousIdleGlanceStart, autonomousIdleGlanceStart + 260, now);
    const fadeOut = 1 - smoothStep(autonomousIdleGlanceEnd - 280, autonomousIdleGlanceEnd, now);
    const glanceWeight = Math.min(fadeIn, fadeOut);
    const listener = listenerSettings();
    const glanceOffset = new THREE.Vector3(0.14 * autonomousIdleGlanceDirection * glanceWeight, 0, 0)
      .applyAxisAngle(new THREE.Vector3(0, 1, 0), locomotionController?.rootYaw ?? 0);
    gazeDestination.set(...listener.position).add(glanceOffset);
    gazeTarget.position.lerp(gazeDestination, 1 - Math.exp(-5 * dt));
  }

  // VRM の LookAt は avatar.update() 内で頭部ボーンを更新するため、IK の後に
  // 呼ぶと計画した視線を上書きする。VRM更新を先に済ませ、IKを最後に適用する。
  avatar.update(dt);

  // 3. 意識ターゲット（ActionScheduler / 手動）と無意識歩行ターゲットの統合
  const isSpeakingNow = Boolean(currentAudio || synth?.speaking);
  let audioEnergy = 0.85;
  if (isSpeakingNow && audioAnalyser && audioDataArray) {
    audioAnalyser.getByteFrequencyData(audioDataArray);
    let sum = 0;
    for (let i = 1; i < Math.min(28, audioDataArray.length); i++) sum += audioDataArray[i];
    audioEnergy = THREE.MathUtils.clamp(0.35 + (sum / 27 / 255) * 2.1, 0.25, 1.35);
  }

  const activeTargets = { ...scheduledTargets };
  // A step with two authored foot targets already defines its own gait.
  const authoredSteps = Boolean(!scheduledTargets.locomotion
    && (scheduledTargets.leftFoot?.position || scheduledTargets.rightFoot?.position));
  if (scheduledTargets.locomotion) {
    for (const part of ["leftFoot", "rightFoot", "leftKneeHint", "rightKneeHint"]) delete activeTargets[part];
  }
  let locoTargets = authoredSteps ? null : locomotionController?.getLocomotionTargets?.();
  scheduledMoving = scheduledMoving || Boolean(scheduledTargets.locomotion);
  const authoredLocomotion = scheduledTargets.locomotion;
  if (!authoredSteps && hasScheduledRootTarget && locomotionController && dt > 1e-4) {
    const vx = (locomotionController.rootPosition.x - prevAutonomousRootPos.x) / dt;
    const vz = (locomotionController.rootPosition.z - prevAutonomousRootPos.z) / dt;
    locoTargets = locomotionController.computeWalkTargetsForVelocity(vx, vz, dt, authoredLocomotion?.speed);
    scheduledMoving ||= Boolean(locoTargets);
  }
  prevAutonomousRootPos.set(
    locomotionController?.rootPosition?.x ?? 0,
    locomotionController?.rootPosition?.y ?? 0,
    locomotionController?.rootPosition?.z ?? 0
  );
  if (locoTargets) {
    if (locoTargets.walkArmSwing) {
      activeTargets.walkArmSwing = locoTargets.walkArmSwing;
      // Release passive holdCurrent/holdRest hand keys during walking so the
      // arms swing naturally via FK instead of freezing in place.
      for (const side of ["left", "right"]) {
        if (activeTargets[side + "Hand"]?.hold) {
          delete activeTargets[side + "Hand"];
        }
      }
    }
    for (const [part, cfg] of Object.entries(locoTargets)) {
      if (part === "active" || part === "speedRatio" || part === "walkArmSwing") continue;
      // Preserve authored wrist/finger poses during speech.
      if (isSpeakingNow && /^(left|right)(Wrist|Fingers)$/u.test(part)) continue;
      const planned = activeTargets[part];
      if (!planned) {
        activeTargets[part] = cfg;
        continue;
      }

      if (scheduledMoving && (part === "hips" || part === "chest")) {
        if (Array.isArray(cfg.rotation)) {
          const baseRotation = Array.isArray(planned.rotation) ? planned.rotation : [0, 0, 0];
          planned.rotation = baseRotation.map((value, axis) => value + cfg.rotation[axis] * 0.72);
          planned.frame = "rootLocal";
        }
        if (part === "hips" && Array.isArray(cfg.offsetLocal)) {
          const baseOffset = Array.isArray(planned.offsetLocal) ? planned.offsetLocal : [0, 0, 0];
          planned.offsetLocal = baseOffset.map((value, axis) => value + cfg.offsetLocal[axis]);
        }
      }
    }
  }
  delete activeTargets.locomotion;
  if (manualController) {
    for (const [part, cfg] of Object.entries(manualController.targets)) {
      if (cfg) activeTargets[part] = cfg;
    }
  }
  if (persistentPosture && !activeTargets.posture) {
    activeTargets.posture = persistentPosture;
  }

  // 3.5 ContinuousMotionField: 無意識の重心移動・呼吸・視線サッカード・発話ジェスチャー
  const locomotionActiveNow = Boolean(locomotionController?.isWalking || locomotionController?.isTurning || scheduledMoving);
  const isListeningNow = Boolean(voiceMic?.active || (now - lastUserTypingAt < 2500));
  const isThinkingNow = Boolean(chatRequestInFlight && !isSpeakingNow);
  const consciousSnapshot = { ...scheduledTargets, ...(manualController?.targets || {}) };
  if (continuousMotion) {
    const continuousSchedule = { ...activeTargets };
    // Authored plans commonly place a hold-current head key around the whole
    // line. Let the unconscious layer add a small speech/listening response
    // over that hold so the head does not look mechanically pinned.
    const allowHeadMicroMotion = (isSpeakingNow || locomotionActiveNow)
      && !manualController?.targets?.head;
    if (allowHeadMicroMotion) delete continuousSchedule.head;
    const continuousTargets = continuousMotion.sample(dt, {
      isSpeaking: isSpeakingNow,
      isListening: isListeningNow,
      isThinking: isThinkingNow,
      audioEnergy,
      listenerPosition: listenerSettings().position,
      scheduledTargets: continuousSchedule,
      nowMs: now,
      locomotionActive: locomotionActiveNow
    });
    for (const [part, cfg] of Object.entries(continuousTargets)) {
      if (part === "head" && allowHeadMicroMotion && activeTargets.head?.rotation && cfg.rotation) {
        activeTargets.head = {
          ...activeTargets.head,
          rotation: activeTargets.head.rotation.map((value, axis) => value + cfg.rotation[axis] * 0.32)
        };
      } else if (!activeTargets[part]) {
        activeTargets[part] = cfg;
      }
    }
  }
  autonomousFingerPose.left = activeTargets.leftFingers || scheduledTargets.leftFingers || null;
  autonomousFingerPose.right = activeTargets.rightFingers || scheduledTargets.rightFingers || null;

  // 3.7 UnconsciousFollower: 意識の行動（幹）に自動追従する無意識の枝葉（手首の慣性しなり・手への視線追従・発話前吸気・移動バンク）
  if (unconsciousFollower) {
    const follow = unconsciousFollower.update(dt, {
      consciousTargets: consciousSnapshot,
      rootPosition: locomotionController?.rootPosition,
      rootYaw: locomotionController?.rootYaw ?? 0,
      isSpeaking: isSpeakingNow,
      isThinking: isThinkingNow,
      isListening: isListeningNow,
      audioEnergy,
      listenerPosition: listenerSettings().position
    });
    if (follow.chestAdditive) {
      const base = activeTargets.chest?.rotation || [0, 0, 0];
      activeTargets.chest = {
        ...(activeTargets.chest || { frame: "rootLocal", blend: 0.78 }),
        rotation: [
          base[0] + follow.chestAdditive[0],
          base[1] + follow.chestAdditive[1],
          base[2] + follow.chestAdditive[2]
        ]
      };
    }
    if (follow.headAdditive) {
      const base = activeTargets.head?.rotation || [0, 0, 0];
      activeTargets.head = {
        ...(activeTargets.head || { frame: "rootLocal", blend: 0.8 }),
        rotation: [
          base[0] + follow.headAdditive[0],
          base[1] + follow.headAdditive[1],
          base[2] + follow.headAdditive[2]
        ]
      };
    }
    if (follow.hipsOffsetAdditive) {
      const baseOff = activeTargets.hips?.offsetLocal || [0, 0, 0];
      activeTargets.hips = {
        ...(activeTargets.hips || {}),
        offsetLocal: [
          baseOff[0] + follow.hipsOffsetAdditive[0],
          baseOff[1] + follow.hipsOffsetAdditive[1],
          baseOff[2] + follow.hipsOffsetAdditive[2]
        ]
      };
    }
    if (follow.leftWrist && !activeTargets.leftWrist) activeTargets.leftWrist = follow.leftWrist;
    if (follow.rightWrist && !activeTargets.rightWrist) activeTargets.rightWrist = follow.rightWrist;
    if (follow.gazeBlendTarget && follow.gazeBlendAlpha > 0 && activeTargets.gaze?.position && activeTargets.gaze.frame === "world") {
      const g = activeTargets.gaze.position;
      const t = follow.gazeBlendTarget;
      const a = follow.gazeBlendAlpha;
      activeTargets.gaze = {
        ...activeTargets.gaze,
        position: [
          g[0] + (t[0] - g[0]) * a,
          g[1] + (t[1] - g[1]) * a,
          g[2] + (t[2] - g[2]) * a
        ]
      };
    }
  }

  // 3.9 実録モキャップ（Mixamo）ベースレイヤー適用（待機・歩行・走行の自然な全身土台）
  // ただしジャンプ・しゃがみ等の垂直ルート移動（root.y 変化）や足先ターゲットがある場合は
  // Mixamo の idle が腰と脚を上書きしてジャンプを消してしまうため一時停止する。
  const isSittingNow = activeTargets.posture === "sitting" || Number.isFinite(activeTargets.hips?.height);
  const verticalRootMotionNow = Boolean(
    hasScheduledRootTarget && Math.abs((locomotionController?.rootPosition?.y ?? 0) - (scheduledRootGroundY ?? 0)) > 0.012
  );
  const hasExplicitLegAction = Boolean(
    scheduledTargets.leftFoot?.position || scheduledTargets.rightFoot?.position || verticalRootMotionNow
  );
  let mocapBaseActive = false;
  if (!authoredSteps && !hasExplicitLegAction && !locomotionActiveNow && mixamoMotionLibrary?.ready) {
    mocapBaseActive = mixamoMotionLibrary.update(dt, {
      isWalking: Boolean(locomotionController?.isWalking || scheduledMoving),
      isTurning: Boolean(locomotionController?.isTurning),
      isSitting: isSittingNow,
      speed: 0,
      walkSpeed: locomotionController?.walkSpeed ?? 0.8
    });
    if (mocapBaseActive) {
      avatar?.scene?.updateMatrixWorld(true);
    }
  }

  // 4. WholeBodySolver による全身IK・可動域・接地制約の解決（モキャップの上に手・視線・体幹を滑らかに合成）
  if (wholeBodySolver) {
    const solveRes = wholeBodySolver.solve(activeTargets, worldState, dt, locomotionActiveNow, {
      mocapBaseActive,
      authoredSteps
    });
    if (worldState && solveRes.landmarkTracking) {
      worldState.lastLandmarkTracking = solveRes.landmarkTracking.map(result => ({
        point: result.point,
        reachable: result.reachable,
        error: Number.isFinite(result.error) ? Number(result.error.toFixed(4)) : null,
        targetWorld: result.targetWorld,
        actualWorld: result.actualWorld
      }));
    }
    const armTracking = (solveRes.armTracking || []).map(result => ({
      part: result.part,
      targetError: Number.isFinite(result.targetError) ? Number(result.targetError.toFixed(4)) : null,
      projectedTargetError: Number.isFinite(result.projectedTargetError) ? Number(result.projectedTargetError.toFixed(4)) : null,
      targetWorld: result.targetWorld,
      projectedTargetWorld: result.projectedTargetWorld,
      actualWorld: result.actualWorld
    }));
    if (armTracking.length) {
      latestArmTracking = armTracking;
      if (worldState) worldState.lastArmTracking = armTracking;
    }
    if (sampled.active && actionScheduler?.currentPlan?.planId === sampled.planId) {
      const previousElapsed = armTrackingPreviousElapsed;
      const handTracks = actionScheduler.currentPlan.tracks.filter(track =>
        track.part === "leftHand" || track.part === "rightHand");
      const keyObservationWindowSec = Math.max(0.08, dt * 1.5);
      for (const track of handTracks) {
        const measurement = (solveRes.armTracking || []).find(result => result.part === track.part);
        if (!measurement) continue;
        for (const key of track.keys) {
          if (!Array.isArray(key.position) || key.t <= previousElapsed + 1e-5 || key.t > sampled.elapsedSec + 1e-5) continue;
          if (Math.abs(sampled.elapsedSec - key.t) > keyObservationWindowSec) continue;
          worldState?.lastTrajectorySamples.push({
            planId: sampled.planId,
            part: track.part,
            keyTimeSec: key.t,
            observedTimeSec: Number(sampled.elapsedSec.toFixed(3)),
            targetWorld: measurement.targetWorld,
            projectedTargetWorld: measurement.projectedTargetWorld,
            actualWorld: measurement.actualWorld,
            targetError: Number(measurement.targetError.toFixed(4)),
            ...(Number.isFinite(measurement.contactError)
              ? { contactError: measurement.contactError, contactLandmark: measurement.contactLandmark } : {}),
            projectedTargetError: Number(measurement.projectedTargetError.toFixed(4)),
            reachable: measurement.reachable
          });
        }
      }
      if (worldState?.lastTrajectorySamples.length > 24) {
        worldState.lastTrajectorySamples.splice(0, worldState.lastTrajectorySamples.length - 24);
      }
      armTrackingPreviousElapsed = sampled.elapsedSec;
    }
    if (autonomousAgent && solveRes.unreachable?.length) {
      const significantReachMisses = solveRes.unreachable.filter(result =>
        (Number(result.errorDist) || 0) > 0.01 || (Number(result.targetError) || 0) > 0.04);
      autonomousAgent.lastUnreachableReport = significantReachMisses.length ? significantReachMisses : null;
    } else if (autonomousAgent && sampled.active && sampled.progress >= 0.86) {
      const trackingErrors = (solveRes.armTracking || [])
        .filter(result => Number.isFinite(result.targetError) && result.targetError > 0.04)
        .map(result => ({
          part: result.part,
          targetError: Number(result.targetError.toFixed(3)),
          targetWorld: result.targetWorld,
          actualWorld: result.actualWorld
        }));
      if (trackingErrors.length) autonomousAgent.lastUnreachableReport = trackingErrors;
    }
  }

  // WholeBodySolver edits VRM normalized bones after avatar.update() has
  // already copied the previous pose to the skinned render skeleton. Sync the
  // solved pose now; otherwise diagnostics report perfect IK while the visible
  // mesh keeps the old arm/head pose for the whole frame.
  if (danceEngine?.active) {
    danceEngine.update(dt, { speaking: isSpeakingNow });
    avatar.update(dt);
  } else {
    avatar?.humanoid?.update();
    avatar?.scene?.updateMatrixWorld(true);
  }

  // 5. PoseMixer による微小呼吸・自動瞬き・口パク・VRM統合更新
  if (poseMixer) {
    const scheduledExpr = activeTargets.expression;
    const effectiveExpression = scheduledExpr?.value && scheduledExpr.value !== "neutral"
      ? scheduledExpr.value
      : autonomousExpressionName;
    const effectiveWeight = scheduledExpr?.value && scheduledExpr.value !== "neutral"
      ? (scheduledExpr.weight ?? 1.0)
      : autonomousExpressionWeight;
    poseMixer.compose(dt, {
      isSpeaking: isSpeakingNow,
      audioEnergy,
      preserveBodyPose: true,
      skipAvatarUpdate: true,
      expression: effectiveExpression,
      expressionWeight: effectiveWeight
    });
  }

  // WorldState のプレビュー更新（約100msおき）
  if (now - lastWorldStateLogTime > 100) {
    lastWorldStateLogTime = now;
    updateWorldStateUI();
  }
}

function animateLegacy(now, dt, deferAvatarUpdate = false) {
  motor.update(dt);
  const t = now / 1000;
  const blend = 1 - Math.exp(-10 * dt);
  const {expression, start, duration} = active ?? {};
  let gesture = active?.gesture ?? "neutral";
  let strength = active?.strength ?? 0.5;
  let parts = {...(active?.suggestedParts ?? {}), ...(active?.parts ?? {})};
  let targets = active?.targets ?? {};
  let positionTarget = active?.position;
  let motion = active?.motion;
  const elapsed = active ? (now - start) / 1000 : 0;
  const textLength = Math.max(1, active?.text.length ?? 1);
  let progress = active ? THREE.MathUtils.clamp(elapsed / duration, 0, 1) : 0;
  const activeTargets = {};
  if (active) {
    const speakingGesture = active.gesture || "neutral";
    const firstSide = active.lineIndex % 2 ? "left" : "right";
    const gestureSide = ["compare", "contrast", "greet", "explain", "example", "question", "emphasis"].includes(speakingGesture);
    const activation = active.activations || {};
    const gestureDuration = Math.max(1.2, Math.min(3.2, duration * 0.48));
    const phase = elapsed % gestureDuration;
    const progressInGesture = phase / gestureDuration;
    const pulse = Math.sin(Math.PI * progressInGesture);
    const onLeft = gestureSide && (speakingGesture === "compare" || speakingGesture === "contrast"
      ? progressInGesture < 0.5 : firstSide === "left");
    const side = onLeft ? "left" : "right";
    const interval = Math.floor(elapsed / gestureDuration);
    const reach = avatarRig.armLengths.get(side)?.total ?? 0.47;
    if (gestureSide) {
      const lateral = (avatarProfile?.limbs?.shoulderWidth ?? 0.3) * 0.5 + reach * 0.36;
      const amplitude = THREE.MathUtils.clamp((activation.openness ?? activation.project ?? 0.48) * 0.18, 0.07, 0.18);
      const sign = side === "left" ? -1 : 1;
      activeTargets[side + "Hand"] = {
        position: [sign * (lateral + amplitude * pulse), avatarHeight * (0.57 + pulse * 0.10), -0.16 - amplitude * 0.25],
        frame: "rootLocal", blend: 0.72
      };
      activeTargets[side + "Fingers"] = {
        fromShape: interval % 2 ? "pinch" : "open",
        toShape: interval % 2 ? "open" : "pinch",
        mix: 0.5 - 0.5 * Math.cos(progressInGesture * Math.PI * 2),
        blend: 0.9
      };
    }
    const gazeOffset = speakingGesture === "compare" || speakingGesture === "contrast"
      ? (progressInGesture < 0.5 ? -0.24 : 0.24)
      : (firstSide === "left" ? -0.06 : 0.06) * pulse;
    activeTargets.gaze = {
      position: [listenerSettings().position[0] + gazeOffset, listenerSettings().position[1], listenerSettings().position[2]],
      frame: "world", blend: 0.6
    };
    if (active.targets) Object.assign(activeTargets, active.targets);
  }
  if (active?.audio && active.audio.duration && Number.isFinite(active.audio.duration)) {
    progress = THREE.MathUtils.clamp(active.audio.currentTime / active.audio.duration, 0, 1);
    active.progress = progress;
  } else if (active?.boundaryAt !== undefined) {
    const spokenProgress = active.boundaryChar / textLength;
    const boundaryAge = Math.max(0, (now - active.boundaryAt) / 1000);
    const boundaryIsFresh = boundaryAge <= 0.32;
    const estimateRate = boundaryIsFresh ? (active.charRate ?? 12) : textLength / duration;
    const predicted = spokenProgress + Math.min(0.25, boundaryAge) * estimateRate / textLength;
    const timeProgress = THREE.MathUtils.clamp(elapsed / duration, 0, 1);
    const targetProgress = Math.max(active.progress ?? 0, spokenProgress,
      boundaryIsFresh ? Math.min(1, predicted) : timeProgress);
    const maxAdvance = Math.max(0.002, estimateRate * dt / textLength);
    progress = Math.min(targetProgress, (active.progress ?? 0) + maxAdvance);
    active.progress = progress;
  } else if (active) {
    progress = Math.max(active.progress ?? 0, progress);
    active.progress = progress;
  }
  const speechProgress = progress;
  let motionProgress = progress;
  let focus = THREE.MathUtils.clamp(active?.focus ?? 0.5, 0.12, 0.84);
  let isMotionBeat = false;
  if (active?.beats?.length) {
    const beats = active.beats;
    let beatIndex = 0;
    while (beatIndex < beats.length - 1
      && progress > (beats[beatIndex].focus + beats[beatIndex + 1].focus) * 0.5) beatIndex++;
    const cue = beats[beatIndex];
    if (active.lastBeatIndex !== beatIndex) {
      active.lastBeatIndex = beatIndex;
      motor.planForUtterance({ ...active, ...cue }, listenerSettings().distance);
    }
    const windowStart = beatIndex === 0 ? 0 : (beats[beatIndex - 1].focus + cue.focus) * 0.5;
    const windowEnd = beatIndex === beats.length - 1 ? 1 : (cue.focus + beats[beatIndex + 1].focus) * 0.5;
    motionProgress = THREE.MathUtils.clamp((progress - windowStart) / Math.max(0.05, windowEnd - windowStart), 0, 1);
    focus = THREE.MathUtils.clamp((cue.focus - windowStart) / Math.max(0.05, windowEnd - windowStart), 0.12, 0.84);
    gesture = cue.gesture;
    parts = { ...parts, ...(cue.suggestedParts ?? {}), ...(cue.parts ?? {}) };
    targets = cue.targets ? { ...targets, ...cue.targets } : targets;
    positionTarget = cue.position ?? positionTarget;
    motion = cue.motion ?? motion;
    strength = cue.strength ?? strength;
    isMotionBeat = true;
  }
  // 頭を触るジェスチャーの自動ターゲット補完（アバター頭頂座標）
  if ((gesture === "touch-head" || active?.activations?.touch_head || parts.arms === "touch-head") && !targets.rightHand && !targets.leftHand) {
    const headLead = (active?.lead === -1 || active?.lead === "left") ? "left" : "right";
    const headY = avatarProfile?.landmarks?.head?.[1] ?? (avatarHeight * 0.92);
    // 頭頂部（headボーンより約12cm上、少し前方）
    targets[headLead + "Hand"] = [headLead === "right" ? 0.02 : -0.02, headY + 0.12, -0.04];
  }
  const plan = motor.currentPlan;
  const targetPos = positionTarget ?? (active && plan ? motor.stepTargetPos : null);
  const startPos = active?.positionStart;
  if (targetPos && startPos) {
    rootTargetScratch.fromArray(targetPos);
    rootStartScratch.copy(startPos);
    const stepStart = Math.max(0, focus - 0.28);
    const stepArrival = Math.min(1.0, focus + 0.16);
    const moveProgress = smoothStep(stepStart, stepArrival, progress);
    const nextX = THREE.MathUtils.lerp(rootStartScratch.x, rootTargetScratch.x, moveProgress);
    const nextZ = THREE.MathUtils.lerp(rootStartScratch.z, rootTargetScratch.z, moveProgress);
    rootOffset.x = motor.springs.rootX.update(nextX, dt);
    rootOffset.z = motor.springs.rootZ.update(nextZ, dt);
    motor.autonomousPosition[0] = rootOffset.x;
    motor.autonomousPosition[2] = rootOffset.z;
  } else {
    rootOffset.x = motor.springs.rootX.update(motor.autonomousPosition[0], dt);
    rootOffset.z = motor.springs.rootZ.update(motor.autonomousPosition[2], dt);
  }
  const hasVrmaWalk = motion === "walk" && Boolean(motionAction && motionMixer);
  if (active?.locomotion && targetPos && startPos) {
    const travel = rootTravelScratch.fromArray(targetPos).sub(startPos);
    const durationScale = THREE.MathUtils.clamp((active.locomotionDurationSec ?? 1.8) / Math.max(duration, 0.1), 0.15, 0.92);
    const movementStart = THREE.MathUtils.clamp(active.locomotionStart ?? Math.max(0, focus - durationScale * 0.56), 0, 0.9);
    const movementEnd = THREE.MathUtils.clamp(active.locomotionEnd ?? movementStart + durationScale, movementStart + 0.08, 1);
    const movement = smoothStep(movementStart, movementEnd, speechProgress);
    const gaitWave = Math.sin(movement * Math.PI * 5) * Math.sin(movement * Math.PI);
    activeTargets.hips = {
      offsetLocal: [gaitWave * 0.016, -Math.abs(gaitWave) * 0.010, 0],
      rotation: [0, gaitWave * 0.035, -gaitWave * 0.045], frame: "rootLocal", blend: 0.9
    };
    for (const side of ["left", "right"]) {
      const phase = movement * Math.PI * 4 + (side === "left" ? 0 : Math.PI);
      const swing = Math.max(0, Math.sin(phase));
      const xSign = side === "left" ? -1 : 1;
      const footStart = avatarProfile?.landmarks?.[side + "Foot"] || [xSign * 0.1, avatarHeight * 0.05, 0];
      const footPosition = [
        footStart[0] + Math.sin(phase) * 0.035,
        Math.max(footStart[1], avatarHeight * 0.05 + swing * 0.065),
        footStart[2] - Math.sin(phase) * travel.z * durationScale * 0.32
      ];
      activeTargets[side + "Foot"] = { position: footPosition, frame: "rootLocal", blend: 0.95 };
      if (!activeTargets[side + "Hand"]) {
        const armSwing = Math.sin(phase + Math.PI) * 0.10;
        activeTargets[side + "Hand"] = {
          position: [xSign * 0.20, avatarHeight * 0.48, -0.03 - armSwing],
          frame: "rootLocal", blend: 0.72
        };
      }
    }
  }
  const travelDistance = targetPos && startPos
    ? rootTravelScratch.fromArray(targetPos).sub(startPos).length() : 0;
  const walkStart = Math.max(0, focus - 0.28);
  const walkArrival = Math.min(1.0, focus + 0.16);
  const walkCycleProgress = smoothStep(walkStart, walkArrival, progress);
  const isLocomoting = Boolean(active && (
    travelDistance > avatarHeight * 0.04 ||
    motion === "walk" || motion === "step" || motion === "skip" ||
    gesture === "walk" || gesture === "step" || gesture === "skip"
  ));
  const isSkipping = Boolean(active && (
    motion === "skip" || gesture === "skip" || (plan?.intentVector?.skip ?? 0) > 0.3
  ));
  const proceduralWalking = !hasVrmaWalk && isLocomoting && !isSkipping;
  const authoredLocomotion = Boolean(activeTargets.locomotion);
  const walkSteps = Math.max(2, Math.ceil(Math.max(travelDistance, 0.3) / Math.max(0.18, avatarHeight * 0.14)));
  if (travelDistance > 1e-4) rootTravelDirection.copy(rootTravelScratch).normalize();
  else rootTravelDirection.set(0, 0, -1);
  avatar.scene.position.copy(rootOffset);
  cameraFollowTarget.copy(cameraBaseTarget).addScaledVector(rootOffset, 0.25);
  camera.position.set(
    cameraBasePosition.x + rootOffset.x * 0.2,
    cameraBasePosition.y + rootOffset.y * 0.2,
    cameraBasePosition.z
  );
  camera.lookAt(cameraFollowTarget);
  const wantsWalk = hasVrmaWalk;
  if (wantsWalk && !motionWasActive) motionAction.reset().play();
  motionWasActive = wantsWalk;
  walkWeight += ((wantsWalk ? 1 : 0) - walkWeight) * (1 - Math.exp(-7 * dt));
  if (motionAction && motionMixer) {
    motionAction.setEffectiveWeight(walkWeight);
    motionMixer.update(dt);
  }
  // The torso anticipates a cue; arms follow, and fingers settle last.
  const envelope = active ? cueEnvelope(motionProgress, focus, gesture, isMotionBeat) : 0;
  const bodyEnvelope = active ? cueEnvelope(motionProgress, focus, gesture, isMotionBeat, 0.035, 0.11) : 0;
  const armEnvelope = active ? cueEnvelope(motionProgress, focus, gesture, isMotionBeat, 0.015, 0.08) : 0;
  const fingerEnvelope = active ? cueEnvelope(motionProgress, focus, gesture, isMotionBeat, -0.02, -0.035) : 0;
  const listener = listenerSettings();
  const listenerDx = listener.position[0] - rootOffset.x;
  const listenerDz = listener.position[2] - rootOffset.z;
  const listenerYaw = Math.atan2(-listenerDx, -listenerDz);
  const listenerDistance = Math.hypot(listenerDx, listenerDz);
  const audienceScale = THREE.MathUtils.clamp(0.8 + listenerDistance * 0.08, 0.8, 1.28);
  const gestureWeight = THREE.MathUtils.clamp((strength ?? 0) * audienceScale, 0, 1);
  const amount = envelope * gestureWeight;
  const bodyAmount = bodyEnvelope * gestureWeight;
  const armAmount = armEnvelope * gestureWeight;
  const fingerAmount = fingerEnvelope * gestureWeight;
  const bodyBlend = blend + bodyAmount * 0.55;
  const armBlend = blend + armAmount * 0.65;
  const fingerBlend = THREE.MathUtils.clamp(
    Math.max(blend, 1 - Math.exp(-7 * dt) + Math.max(0, fingerAmount) * 0.35), 0, 1
  );
  const legBlend = blend;
  const phase = active?.variation ?? 0;
  const lead = active?.lead ?? (active?.lineIndex % 2 ? -1 : 1);
  const beat = 0.94 + 0.06 * Math.sin(elapsed * 5.2 + phase);
  const point = gesture === "point-left" ? -1 : gesture === "point-right" ? 1 : 0;
  const headGesture = parts.head ?? (plan?.intentVector?.neck_nod > 0.5 ? "nod" : gesture);
  const nodAmount = plan?.intentVector?.neck_nod > 0.5 ? Math.sin(motionProgress * Math.PI * 4) * plan.intentVector.neck_nod : 0;
  const nod = headGesture === "nod" ? Math.max(bodyAmount, Math.abs(nodAmount) * gestureWeight) : 0;
  const talking = Boolean(active);
  const emphasis = gesture === "emphasis" ? bodyEnvelope : 0;
  const contrast = gesture === "compare" || gesture === "contrast" ? bodyEnvelope : 0;
  const explain = gesture === "explain" || gesture === "example" ? bodyEnvelope : 0;
  const question = gesture === "question" ? bodyEnvelope : 0;
  const greeting = gesture === "greet" ? bodyEnvelope : 0;
  const sway = talking ? Math.sin(t * 1.35 + phase) * 0.02 + lead * emphasis * gestureWeight * 0.04 : 0;
  const transferSide = smoothStep(Math.max(0, focus - 0.12), Math.min(1, focus + 0.12), motionProgress);
  const hipDirection = parts.hips === "shift-left" ? -1 : parts.hips === "shift-right" ? 1 : 0;
  const hasHipDirection = parts.hips === "shift-left" || parts.hips === "shift-right" || parts.hips === "centered";
  const requestedStep = parts.feet === "step-left" ? -1 : parts.feet === "step-right" ? 1 : 0;
  const stepStart = Math.max(0, focus - 0.2);
  const stepEnd = Math.min(1, focus + 0.22);
  const stepProgress = THREE.MathUtils.clamp(
    (motionProgress - stepStart) / Math.max(0.05, stepEnd - stepStart), 0, 1);
  const weightSide = requestedStep && parts.hips === "centered" ? -requestedStep
    : hasHipDirection ? hipDirection
    : point !== 0 ? point : requestedStep ? -requestedStep : lead * (1 - 2 * transferSide);
  const transferProgress = requestedStep ? stepProgress : motionProgress;
  const weightTransfer = active
    ? smoothStep(0.02, requestedStep ? 0.3 : 0.22, transferProgress)
      * (1 - smoothStep(requestedStep ? 0.72 : 0.68, requestedStep ? 1 : 0.96, transferProgress))
      * THREE.MathUtils.clamp(strength ?? 0, 0, 1)
    : 0;
  const hasWeightCue = gesture !== "neutral" || hasHipDirection || requestedStep !== 0;
  const planHipShift = active && plan ? plan.hipShift : Math.sin(t * 0.7) * 0.012;
  const targetHipShift = active && hasWeightCue
    ? weightSide * weightTransfer * avatarHeight * 0.04 + planHipShift * avatarHeight * 0.6
    : planHipShift * avatarHeight;
  hipsShift = motor.springs.hipShift.update(targetHipShift, dt);
  const weightShift = hipsShift;
  const planTorsoYaw = active && plan ? plan.torsoYaw * bodyEnvelope : 0;
  const planTorsoLean = active && plan ? -plan.torsoLean * bodyEnvelope : 0;
  const attentionYaw = (gesture === "contrast"
    ? Math.sin(motionProgress * Math.PI * 2) * bodyAmount * 0.3
    : gesture === "compare" ? lead * contrast * 0.28 * gestureWeight
      : point * bodyAmount * 0.24 + lead * (explain * 0.06 + emphasis * 0.04 - question * 0.08) * gestureWeight)
    + planTorsoYaw;
  const torsoYaw = parts.torso === "turn-left" ? -0.22 * audienceScale
    : parts.torso === "turn-right" ? 0.22 * audienceScale : 0;
  const torsoLean = (parts.torso === "lean-forward" ? -0.11 * audienceScale : 0) + planTorsoLean;
  const torsoScale = parts.torso ? 0 : 1;
  const headCueYaw = parts.head === "look-left" ? -0.48 : parts.head === "look-right" ? 0.48 : 0;
  const headYaw = headCueYaw + listenerYaw * 0.34;
  const headLookAmount = listenerYaw !== 0 ? 1
    : headCueYaw !== 0 && active ? gestureWeight * (0.58 + 0.42 * envelope) : 0;
  const isWink = Boolean(active && (gesture === "wink" || (plan?.intentVector?.wink ?? 0) > 0.3));
  const winkStart = Math.max(0, focus - 0.10);
  const winkApex = focus;
  const winkEnd = Math.min(1.0, focus + 0.24);
  let winkWeight = 0;
  if (isWink && motionProgress >= winkStart && motionProgress <= winkEnd) {
    if (motionProgress < winkApex) {
      winkWeight = smoothStep(winkStart, winkApex, motionProgress);
    } else {
      const holdProgress = (motionProgress - winkApex) / Math.max(0.01, winkEnd - winkApex);
      winkWeight = holdProgress < 0.38 ? 1.0 : (1 - smoothStep(0.38, 1.0, holdProgress));
    }
  }
  const winkSide = (active?.lead === 1 || active?.lead === "right") ? 1 : -1;
  const winkHeadTilt = isWink ? (winkSide === -1 ? -0.16 : 0.16) * winkWeight : 0;

  const headTilt = (parts.head === "tilt-left" ? -0.12 : parts.head === "tilt-right" ? 0.12 : 0) + winkHeadTilt;
  const headBaseScale = parts.head ? 0 : 1;

  // 着席動作（sit）
  const sitIntent = Math.max(
    gesture === "sit" ? 1.0 : 0,
    active?.activations?.sit ?? 0,
    plan?.intentVector?.sit ?? 0
  );
  const isSitting = sitIntent > 0.35 && Boolean(active);
  let sitProgress = 0;
  if (isSitting) {
    const sitStart = Math.max(0, focus - 0.25);
    const sitEnd = Math.min(1.0, focus + 0.35);
    sitProgress = smoothStep(sitStart, sitEnd, motionProgress) * sitIntent;
  }

  // ジャンプ動作（編集点 focus に同期した予備タメ・跳躍・着地クッション）
  const jumpIntent = plan?.intentVector?.jump ?? 0;
  const isJumping = jumpIntent > 0.35 && Boolean(active) && !isSkipping;
  let jumpProgress = 0;
  let crouchProgress = 0;
  let landProgress = 0;
  if (isJumping) {
    const actionFocus = focus;
    const crouchStart = Math.max(0, actionFocus - 0.28);
    const crouchEnd = actionFocus - 0.04;
    crouchProgress = (motionProgress >= crouchStart && motionProgress <= crouchEnd)
      ? Math.sin((motionProgress - crouchStart) / (crouchEnd - crouchStart) * Math.PI)
      : 0;

    const jumpStart = actionFocus - 0.05;
    const jumpEnd = Math.min(1.0, actionFocus + 0.24);
    jumpProgress = (motionProgress >= jumpStart && motionProgress <= jumpEnd)
      ? Math.sin((motionProgress - jumpStart) / (jumpEnd - jumpStart) * Math.PI)
      : 0;

    const landStart = actionFocus + 0.24;
    const landEnd = Math.min(1.0, actionFocus + 0.38);
    landProgress = (motionProgress >= landStart && motionProgress <= landEnd)
      ? Math.sin((motionProgress - landStart) / (landEnd - landStart) * Math.PI) * 0.45
      : 0;
  }

  const hips = rest.get("hips");
  const hipsPosition = restPositions.get("hips");
  if (!deferAvatarUpdate && hips && hipsPosition) {
    if (walkWeight > 0.001) hipAnimatedScratch.copy(hips.position);
    else hipAnimatedScratch.copy(hipsPosition);

    // スキップ時のリズミカルな跳ね上がり
    if (isSkipping) {
      const skipCycle = motionProgress * Math.PI * 6;
      const hopUp = Math.max(0, Math.sin(skipCycle)) * avatarHeight * 0.15;
      hipAnimatedScratch.y += hopUp;
      hipAnimatedScratch.x += Math.sin(skipCycle * 0.5) * 0.035;
    } else if (proceduralWalking) {
      // 歩行・ステップ時の腰の上下動と骨盤の自然な横揺れ
      const gaitCycle = walkCycleProgress * walkSteps * Math.PI * 2;
      const hipBob = avatarHeight * 0.018 * (1 - Math.cos(gaitCycle * 2)) * 0.5;
      hipAnimatedScratch.y -= hipBob;
      hipAnimatedScratch.x += Math.sin(gaitCycle) * 0.024;
    }

    // ジャンプ動作（編集点 focus に同期）
    if (isJumping) {
      const jumpUp = jumpProgress * avatarHeight * 0.24 * jumpIntent;
      const crouch = (crouchProgress * 0.09 + landProgress * 0.05) * avatarHeight * jumpIntent;
      hipAnimatedScratch.y += jumpUp - crouch;
    } else if (isSitting) {
      // 着席時の腰の降下（地面・椅子へ腰を沈める）
      hipAnimatedScratch.y -= avatarHeight * 0.28 * sitProgress;
      hipAnimatedScratch.z -= avatarHeight * 0.05 * sitProgress;
    }
    hips.position.copy(hipAnimatedScratch).addScaledVector(axis.set(1, 0, 0), weightShift * (1 - walkWeight));
  }
  if (!deferAvatarUpdate) {
  turn("hips", sway * 0.08 + planTorsoLean * 0.4, attentionYaw * 0.12 * (hasHipDirection ? 0 : 1) + listenerYaw * 0.07, sway * 0.35 + weightShift * 1.2, bodyBlend);
  turn("spine", -sway * 0.55 - weightShift * 0.8 + torsoLean * bodyAmount,
    (point * bodyAmount * 0.12 + attentionYaw * 0.3 + lead * contrast * 0.035 * gestureWeight) * torsoScale + torsoYaw * bodyAmount + listenerYaw * 0.18,
    Math.sin(t * 1.3 + phase) * 0.014, bodyBlend);
  turn("chest", sway * 0.3 + weightShift * 0.35 + planTorsoLean * 0.55,
    (attentionYaw * 0.65 + lead * (explain * 0.025 + emphasis * 0.04 + contrast * 0.025) * gestureWeight) * torsoScale + torsoYaw * bodyAmount * 0.55 + listenerYaw * 0.18,
    Math.sin(t * 1.1 + phase) * 0.014 * Number(talking), bodyBlend);
  const shoulderLandmarks = [avatarProfile?.landmarks?.leftShoulder, avatarProfile?.landmarks?.rightShoulder];
  const targetElevation = Math.max(0, ...arms.map(([label], i) => targets[label + "Hand"]
    ? targets[label + "Hand"][1] - (shoulderLandmarks[i]?.[1] ?? avatarHeight * 0.68) : 0));
  const upperBodyReach = THREE.MathUtils.clamp(targetElevation, 0, avatarHeight * 0.4) * armEnvelope;
  turn("upperChest", upperBodyReach * 0.12, 0, Math.sin(t * 1.4 + phase) * 0.01 * Number(talking), bodyBlend);
  turn("neck", nod * 0.12 + emphasis * 0.025 * gestureWeight * headBaseScale, headYaw * headLookAmount * 0.23,
    nod * 0.08 * headBaseScale - lead * question * 0.015 * gestureWeight * headBaseScale, bodyBlend);
  turn("head", nod * 0.18 + emphasis * 0.035 * gestureWeight * headBaseScale + Math.sin(t * 2.2 + phase) * 0.014,
    (point * amount * 0.35 + attentionYaw) * headBaseScale + headYaw * headLookAmount * 0.34,
    (question * 0.075 + lead * contrast * 0.02) * gestureWeight * headBaseScale + headTilt * amount + Math.sin(t * 1.7 + phase) * 0.014, bodyBlend);
  }
  avatar.scene.updateMatrixWorld(true);
  {
    const isAsymmetric = isJumping && ((plan?.intentVector?.asymmetry ?? 0) > 0.35);

    for (const [label, side] of arms) {
      const lengths = legLengths.get(label);
      const upperLeg = rest.get(label + "UpperLeg");
      const lowerLeg = rest.get(label + "LowerLeg");
      const foot = rest.get(label + "Foot");
      const footTarget = legRestFootPositions.get(label);
      const hipsBone = rest.get("hips");
      const upperBase = restRotations.get(label + "UpperLeg");
      const lowerBase = restRotations.get(label + "LowerLeg");
      const footBase = restRotations.get(label + "Foot");
      if (!upperLeg || !lowerLeg || !upperBase || !lowerBase) continue;

      // 着席中の脚部ダイレクト関節回転（腰を下ろし、太ももを水平にして膝を90度曲げる）
      if (isSitting) {
        const thighPitch = -sitProgress * 1.35; // 太ももを前方水平へ
        const kneeBend = sitProgress * 1.45;    // 膝を後ろへ約85度屈曲
        const footPitch = -sitProgress * 0.10;   // 足首を水平に保つ

        euler.set(thighPitch, 0, 0, "ZYX");
        rotation.copy(upperBase).multiply(localOffset.setFromEuler(euler));
        upperLeg.quaternion.slerp(rotation, 1 - walkWeight);

        euler.set(kneeBend, 0, 0, "ZYX");
        rotation.copy(lowerBase).multiply(localOffset.setFromEuler(euler));
        lowerLeg.quaternion.slerp(rotation, 1 - walkWeight);

        if (foot && footBase) {
          euler.set(footPitch, 0, 0, "ZYX");
          rotation.copy(footBase).multiply(localOffset.setFromEuler(euler));
          foot.quaternion.slerp(rotation, 1 - walkWeight);
          foot.updateWorldMatrix(false, true);
        }

        upperLeg.updateWorldMatrix(false, true);
        lowerLeg.updateWorldMatrix(false, true);
        continue;
      }

      // ジャンプ中の脚部ダイレクト関節回転（編集点 focus に同期）
      if (isJumping) {
        const isLiftedLeg = isAsymmetric ? (label === "right") : true;

        let thighPitch = 0; // 太もも前後 (-Xで前上がり)
        let kneeBend = 0;   // 膝屈曲 (+Xで足首が後ろへ跳ね上がる)

        if (jumpProgress > 0) {
          // 跳躍時：太ももを前方へ持ち上げ（約-30度）、膝を後ろへ力強く曲げる（約+75度）
          const factor = isAsymmetric ? 1.35 : 1.0;
          if (isLiftedLeg) {
            thighPitch = -jumpProgress * 0.52 * jumpIntent * factor;
            kneeBend = jumpProgress * 1.25 * jumpIntent * factor;
          } else {
            // 片足ジャンプの支持脚
            thighPitch = -jumpProgress * 0.15 * jumpIntent;
            kneeBend = jumpProgress * 0.35 * jumpIntent;
          }
        } else if (crouchProgress > 0 || landProgress > 0) {
          // タメ／着地クッション：両膝を軽く曲げて沈み込む
          const c = Math.max(crouchProgress, landProgress);
          thighPitch = -c * 0.20;
          kneeBend = c * 0.60;
        }

        // UpperLeg
        euler.set(thighPitch, 0, 0, "ZYX");
        rotation.copy(upperBase).multiply(localOffset.setFromEuler(euler));
        upperLeg.quaternion.slerp(rotation, 1 - walkWeight);

        // LowerLeg (Knee)
        euler.set(kneeBend, 0, 0, "ZYX");
        rotation.copy(lowerBase).multiply(localOffset.setFromEuler(euler));
        lowerLeg.quaternion.slerp(rotation, 1 - walkWeight);

        if (foot && footBase) {
          euler.set(-kneeBend * 0.35, 0, 0, "ZYX");
          rotation.copy(footBase).multiply(localOffset.setFromEuler(euler));
          foot.quaternion.slerp(rotation, 1 - walkWeight);
          foot.updateWorldMatrix(false, true);
        }

        upperLeg.updateWorldMatrix(false, true);
        lowerLeg.updateWorldMatrix(false, true);
        continue;
      }

      // スキップ中のダイレクト関節回転（左右交互の力強い膝上げと軽快なホップ）
      if (isSkipping) {
        const skipCycle = motionProgress * Math.PI * 6;
        const hopProgress = Math.max(0, Math.sin(skipCycle));
        const legPhase = Math.sin(skipCycle * 0.5);
        const isLiftedLeg = (side === 1 && legPhase > 0) || (side === -1 && legPhase <= 0);

        let thighPitch = 0;
        let kneeBend = 0;

        if (isLiftedLeg) {
          // 前方へ跳ね上げた脚：太ももを高く上げ、膝をしっかり曲げる
          thighPitch = -hopProgress * 0.65;
          kneeBend = hopProgress * 1.15;
        } else {
          // 着地・蹴り出し脚：軽く伸びて支える
          thighPitch = 0.10 * hopProgress;
          kneeBend = 0.08 + (1 - hopProgress) * 0.18;
        }

        euler.set(thighPitch, 0, 0, "ZYX");
        rotation.copy(upperBase).multiply(localOffset.setFromEuler(euler));
        upperLeg.quaternion.slerp(rotation, 1 - walkWeight);

        euler.set(kneeBend, 0, 0, "ZYX");
        rotation.copy(lowerBase).multiply(localOffset.setFromEuler(euler));
        lowerLeg.quaternion.slerp(rotation, 1 - walkWeight);

        if (foot && footBase) {
          euler.set(isLiftedLeg ? -kneeBend * 0.40 : 0, 0, 0, "ZYX");
          rotation.copy(footBase).multiply(localOffset.setFromEuler(euler));
          foot.quaternion.slerp(rotation, 1 - walkWeight);
          foot.updateWorldMatrix(false, true);
        }

        upperLeg.updateWorldMatrix(false, true);
        lowerLeg.updateWorldMatrix(false, true);
        continue;
      }

      // プロシージャル歩行・ステップ移動（交互の遊脚・立脚スイングと確実な膝屈曲）
      if (proceduralWalking) {
        const gaitPhase = walkCycleProgress * walkSteps * Math.PI * 2 + (label === "right" ? Math.PI : 0);
        const sinPhase = Math.sin(gaitPhase);
        const cosPhase = Math.cos(gaitPhase);
        const gaitEnvelope = Math.sin(Math.PI * walkCycleProgress);

        // 前進か後退かの符号判定（VRM正面は-Zなので dz < 0 が前進 +1、dz > 0 が後退 -1）
        const dz = (targetPos && startPos) ? (targetPos[2] - startPos.z) : -0.2;
        const dirSign = dz > 0.05 ? -1 : 1;

        let thighPitch = 0;
        let kneeBend = 0;

        if (sinPhase > 0) {
          // 遊脚相 (Swing phase): 前方へ振り出し、膝を曲げて足を浮かす
          thighPitch = -sinPhase * 0.52 * dirSign * gaitEnvelope;
          kneeBend = Math.max(0, sinPhase) * 0.85 * gaitEnvelope;
        } else {
          // 立脚相 (Stance phase): 地面を蹴って後ろへ送る
          thighPitch = -sinPhase * 0.35 * dirSign * gaitEnvelope;
          kneeBend = 0.05 * gaitEnvelope;
        }

        euler.set(thighPitch, 0, 0, "ZYX");
        rotation.copy(upperBase).multiply(localOffset.setFromEuler(euler));
        upperLeg.quaternion.slerp(rotation, 1 - walkWeight);

        euler.set(kneeBend, 0, 0, "ZYX");
        rotation.copy(lowerBase).multiply(localOffset.setFromEuler(euler));
        lowerLeg.quaternion.slerp(rotation, 1 - walkWeight);

        if (foot && footBase) {
          euler.set(-kneeBend * 0.40, 0, 0, "ZYX");
          rotation.copy(footBase).multiply(localOffset.setFromEuler(euler));
          foot.quaternion.slerp(rotation, 1 - walkWeight);
          foot.updateWorldMatrix(false, true);
        }

        upperLeg.updateWorldMatrix(false, true);
        lowerLeg.updateWorldMatrix(false, true);
        continue;
      }

      if (legBlend < 0.001) continue;
      if (!active && Math.abs(weightShift) <= avatarHeight * 1e-5) {
        upperLeg.quaternion.slerp(upperBase, legBlend);
        lowerLeg.quaternion.slerp(lowerBase, legBlend);
        continue;
      }
      if (!lengths || !foot || !footTarget || !hipsBone) continue;
      hipsBone.getWorldQuaternion(armBodyRotation);
      upperLeg.getWorldPosition(armShoulderPosition);
      const footOverride = targets[label + "Foot"];
      if (footOverride) armWristPosition.fromArray(footOverride);
      else {
        armWristPosition.copy(footTarget);
        if (proceduralWalking) {
          const gaitPhase = walkCycleProgress * walkSteps + (label === "right" ? 0.5 : 0);
          const gaitEnvelope = Math.sin(Math.PI * walkCycleProgress);
          const gaitWave = Math.sin(gaitPhase * Math.PI * 2) * gaitEnvelope;
          armWristPosition.addScaledVector(rootTravelDirection, gaitWave * travelDistance / walkSteps * 0.55);
          const swing = Math.max(0, Math.sin(gaitPhase * Math.PI * 2)) * gaitEnvelope;
          armWristPosition.y += swing * avatarHeight * 0.055;
        }
      }
      avatar.scene.localToWorld(armWristPosition);
      if (requestedStep) {
        const stepWeight = side === requestedStep
          ? Math.sin(Math.PI * stepProgress) * weightTransfer : 0;
        armWristPosition.x += requestedStep * lengths.lower * 0.2 * stepWeight;
        armWristPosition.y += lengths.lower * 0.45 * stepWeight;
        armWristPosition.z += lengths.lower * 0.5 * stepWeight;
      }
      armLocalTarget.copy(armWristPosition).sub(armShoulderPosition);
      const distance = armLocalTarget.length();
      if (distance < 1e-5) continue;
      armLocalTarget.normalize();
      const totalLength = lengths.upper + lengths.lower;
      const desiredReach = THREE.MathUtils.clamp(distance, Math.abs(lengths.upper - lengths.lower) + totalLength * 0.01, totalLength * 0.99);
      armElbowPosition.copy(armShoulderPosition).addScaledVector(armLocalTarget, desiredReach);
      const along = (lengths.upper * lengths.upper - lengths.lower * lengths.lower + desiredReach * desiredReach)
        / (2 * desiredReach);
      const height = Math.sqrt(Math.max(0, lengths.upper * lengths.upper - along * along));
      armBendDirection.copy(lengths.bendDirection).applyQuaternion(armBodyRotation);
      armBendDirection.addScaledVector(armLocalTarget, -armBendDirection.dot(armLocalTarget));
      if (armBendDirection.lengthSq() < 1e-5) {
        armBendDirection.set(0, 0, 1).applyQuaternion(armBodyRotation);
        armBendDirection.addScaledVector(armLocalTarget, -armBendDirection.dot(armLocalTarget));
      }
      if (armBendDirection.lengthSq() < 1e-5) {
        armBendDirection.set(1, 0, 0).applyQuaternion(armBodyRotation);
        armBendDirection.addScaledVector(armLocalTarget, -armBendDirection.dot(armLocalTarget));
      }
      if (armBendDirection.lengthSq() < 1e-5) continue;
      armBendDirection.normalize();
      armElbowPosition.copy(armShoulderPosition).addScaledVector(armLocalTarget, along)
        .addScaledVector(armBendDirection, height);
      armUpperDirection.copy(armElbowPosition).sub(armShoulderPosition).normalize();
      aimBoneToward(label + "UpperLeg", label + "LowerLeg", armUpperDirection, legBlend);
      upperLeg.updateWorldMatrix(false, true);
      lowerLeg.getWorldPosition(armElbowPosition);
      armLowerDirection.copy(armWristPosition).sub(armElbowPosition).normalize();
      aimBoneToward(label + "LowerLeg", label + "Foot", armLowerDirection, legBlend);
      lowerLeg.updateWorldMatrix(false, true);
    }
  }
  const legacyIkTargets = {};
  for (const [label, side] of arms) {
    const foot = rest.get(label + "Foot");
    const armGesture = parts.arms === "neutral" ? "neutral" : parts.arms ?? gesture;
    const armPoint = armGesture === "point-left" ? -1 : armGesture === "point-right" ? 1 : 0;
    const armExplain = armGesture === "explain" || armGesture === "example";
    const armQuestion = armGesture === "question";
    const armGreeting = armGesture === "greet";
    const armEmphasis = armGesture === "emphasis";
    const armCompare = armGesture === "compare";
    const armContrast = armGesture === "contrast";
    const pointingHand = armPoint !== 0 && armPoint === -side;
    const handTarget = targets[label + "Hand"];
    const pointing = pointingHand ? armEnvelope * Math.sqrt(strength ?? 0.5) : 0;
    const pointingFinger = pointingHand ? fingerEnvelope * Math.sqrt(strength ?? 0.5) : 0;
    const contrastStroke = armContrast
      ? side === lead
        ? smoothStep(0.04, 0.18, motionProgress) * (1 - smoothStep(0.42, 0.52, motionProgress))
        : smoothStep(0.48, 0.58, motionProgress) * (1 - smoothStep(0.84, 0.94, motionProgress))
      : 0;
  const leads = pointingHand || side === lead;
    const gestureFactor = handTarget ? 1 : armContrast ? contrastStroke
      : leads ? 1 : armCompare ? 0.95 : armQuestion ? 0.82 : 0.65;
    const gesturePower = armEnvelope * THREE.MathUtils.clamp((strength ?? 0.72) * 1.18, 0.55, 1) * gestureFactor;
    const poseWeight = handTarget ? armEnvelope : pointingHand ? pointing
      : active && side !== lead && ["explain", "example", "greet", "question", "emphasis"].includes(armGesture)
        ? gesturePower * 0.68 : gesturePower;
    const proceduralHand = activeTargets[label + "Hand"];
    const resolvedHandTarget = proceduralHand?.position || handTarget;
    // Autonomous IK owns these joints. The legacy pass runs before VRM sync;
    // touching arm rotations here would copy the legacy pose to the render rig
    // every frame and make the later IK result invisible on the mesh.
    const useTaskSpaceTarget = deferAvatarUpdate || Boolean(resolvedHandTarget && poseWeight > 0.01);

    // 発話内容から連続逆運動学でリアルタイム計算された目標ポーズ（1文につき1つの一貫した動作プラン）
    const idlePose = ANATOMICAL_POSES.IDLE;
    let activePose = plan ? (label === "left" ? plan.leftPose : plan.rightPose) : ANATOMICAL_POSES.EXPLAIN_OPEN;
    if (pointingHand) activePose = ANATOMICAL_POSES.POINT_SIDE;
    if (proceduralHand && !plan) activePose = { ...activePose, fingers: fingerGesture, upperArm: { ...activePose.upperArm, forward: activePose.upperArm.forward + 0.1 } };

    // 手をこちらに大きく振る（GREET_RAISE / isWave）ダイナミックな左右ワイパースイング波形
    const isWaving = Boolean(activePose.isWave && side === lead);
    const isHighFive = Boolean(activePose.isHighFive && side === lead);
    const waveOsc = isWaving ? Math.sin(elapsed * 9.6 + phase) * poseWeight : 0;
    if (useTaskSpaceTarget) {
      const position = [...resolvedHandTarget];
      if (isWaving) position[0] += waveOsc * 0.09;
      legacyIkTargets[label + "Hand"] = { position, frame: "rootLocal", blend: poseWeight };
      const elbowHint = targets[label + "ElbowHint"] ?? targets[label + "Elbow"];
      if (Array.isArray(elbowHint)) {
        legacyIkTargets[label + "ElbowHint"] = { position: elbowHint, frame: "rootLocal", blend: poseWeight };
      }
    }

    // ハイタッチ専用：編集点 (focus) に合わせたタメ・突き出し
    const strikeStart = Math.max(0, focus - 0.10);
    const strikeEnd = Math.min(1.0, focus + 0.24);
    const highFiveStrike = isHighFive && motionProgress >= strikeStart && motionProgress <= strikeEnd
      ? Math.sin((motionProgress - strikeStart) / (strikeEnd - strikeStart) * Math.PI) * poseWeight
      : 0;

    const windupStart = Math.max(0, focus - 0.30);
    const windupEnd = Math.max(windupStart + 0.04, focus - 0.08);
    const highFiveWindup = isHighFive && motionProgress >= windupStart && motionProgress <= windupEnd
      ? Math.sin((motionProgress - windupStart) / (windupEnd - windupStart) * Math.PI) * poseWeight
      : 0;

    const beatPulse = talking && leads && !isWaving && !isHighFive ? Math.sin(elapsed * 6.2 + phase) * 0.12 * poseWeight : 0;

    // 待機中の微小呼吸ゆらぎ
    const breathSway = Math.sin(t * 1.5 + side * 0.5) * 0.015;
    const spring = motor.springs[label];

    // 歩行・スキップ時の自然な腕振り
    let armLocomotionSwing = 0;
    if (isSkipping) {
      const skipCycle = motionProgress * Math.PI * 6;
      armLocomotionSwing = Math.sin(skipCycle * 0.5 + (label === "right" ? 0 : Math.PI)) * 0.35 * (1 - poseWeight * 0.7);
    } else if (proceduralWalking) {
      const gaitPhase = walkCycleProgress * walkSteps * Math.PI * 2 + (label === "right" ? 0 : Math.PI);
      armLocomotionSwing = Math.sin(gaitPhase) * 0.25 * Math.sin(Math.PI * walkCycleProgress) * (1 - poseWeight * 0.7);
    }

    // 目標関節角（VRM0正規化ボーン実測に基づいた完全対称オイラー角）
    // targets[label + "Hand"] が指定されている場合は解剖学IKソルバーで目標角を算出
    let targetUpperDown = THREE.MathUtils.lerp(idlePose.upperArm.down, activePose.upperArm.down, poseWeight)
      + breathSway - beatPulse - highFiveStrike * 0.12;
    let targetUpperForward = THREE.MathUtils.lerp(idlePose.upperArm.forward, activePose.upperArm.forward, poseWeight)
      + beatPulse * 0.8 - highFiveWindup * 0.25 + highFiveStrike * 0.28 + armLocomotionSwing;
    let targetUpperTwist = THREE.MathUtils.lerp(idlePose.upperArm.twist, activePose.upperArm.twist, poseWeight);
    let targetElbowBend = THREE.MathUtils.clamp(
      THREE.MathUtils.lerp(idlePose.elbowBend, activePose.elbowBend, poseWeight)
      + beatPulse * 1.2 + highFiveWindup * 0.45 - highFiveStrike * 0.28,
      0.16,
      1.95
    );
    let targetForearmTwist = THREE.MathUtils.lerp(idlePose.forearmTwist, activePose.forearmTwist, poseWeight);
    let targetWristTwist = THREE.MathUtils.lerp(idlePose.wrist.twist, activePose.wrist.twist, poseWeight);
    let targetWristFlex = THREE.MathUtils.lerp(idlePose.wrist.flex, activePose.wrist.flex, poseWeight)
      - highFiveStrike * 0.15;
    let targetWristTilt = THREE.MathUtils.lerp(idlePose.wrist.tilt, activePose.wrist.tilt, poseWeight);

    if (handTarget && poseWeight > 0.05) {
      targetScratch.fromArray(handTarget);
      avatar.scene.localToWorld(targetScratch);
      const upperBone = rest.get(label + "UpperArm");
      if (upperBone) {
        upperBone.getWorldPosition(armShoulderPosition);
        const targetRel = targetScratch.clone().sub(armShoulderPosition);
        const lengths = armLengths.get(label);
        const L1 = lengths?.upper ?? 0.22;
        const L2 = lengths?.lower ?? 0.25;

        // 厳密な閉形式2ボーン3D IK解析ソルバー
        const dist = THREE.MathUtils.clamp(targetRel.length(), Math.abs(L1 - L2) + 0.002, (L1 + L2) * 0.995);
        const targetDir = targetRel.clone().normalize();

        const cosElbow = (L1 * L1 + L2 * L2 - dist * dist) / (2 * L1 * L2);
        const solvedElbow = Math.PI - Math.acos(THREE.MathUtils.clamp(cosElbow, -1.0, 1.0));

        const cosShoulder = (L1 * L1 + dist * dist - L2 * L2) / (2 * L1 * dist);
        const shoulderAngle = Math.acos(THREE.MathUtils.clamp(cosShoulder, -1.0, 1.0));

        // ポールベクトル：頭頂や高位置タッチ時は肘を外側〜前方に逃がす
        const pole = targetRel.y > 0.1 ? new THREE.Vector3(side, 0, 0) : new THREE.Vector3(0, -1, 0);
        let planeNormal = new THREE.Vector3().crossVectors(targetDir, pole).normalize();
        if (planeNormal.lengthSq() < 1e-4) {
          planeNormal = new THREE.Vector3().crossVectors(targetDir, new THREE.Vector3(0, 0, -1)).normalize();
        }

        const upperDir = targetDir.clone().applyAxisAngle(planeNormal, -side * shoulderAngle);
        const sinFwd = -upperDir.z;
        const solvedForward = Math.asin(THREE.MathUtils.clamp(sinFwd, -0.95, 0.95));
        const solvedDown = Math.atan2(-upperDir.y, upperDir.x * side);
        const solvedTwist = targetRel.y > 0.1 ? 0.85 : 0.20;

        targetUpperDown = THREE.MathUtils.lerp(targetUpperDown, solvedDown, poseWeight);
        targetUpperForward = THREE.MathUtils.lerp(targetUpperForward, solvedForward, poseWeight);
        targetUpperTwist = THREE.MathUtils.lerp(targetUpperTwist, solvedTwist, poseWeight);
        targetElbowBend = THREE.MathUtils.lerp(targetElbowBend, solvedElbow, poseWeight);

        // 頭部タッチ時の手首自動アライメント
        if (targetRel.y > 0.1) {
          targetWristFlex = THREE.MathUtils.lerp(targetWristFlex, -0.45, poseWeight);
          targetForearmTwist = THREE.MathUtils.lerp(targetForearmTwist, -0.35, poseWeight);
        }
      }
    }

    const curShoulderZ = spring.shoulderZ.update(THREE.MathUtils.lerp(idlePose.shoulderZ, activePose.shoulderZ, poseWeight), dt);
    const curShoulderY = spring.shoulderY.update(THREE.MathUtils.lerp(idlePose.shoulderY, activePose.shoulderY, poseWeight), dt);
    const curUpperDown = spring.upperDown.update(targetUpperDown, dt);
    const curUpperForward = spring.upperForward.update(targetUpperForward, dt);
    const curUpperTwist = spring.upperTwist.update(targetUpperTwist, dt);
    const curElbowBend = spring.elbowBend.update(targetElbowBend, dt);
    const curForearmTwist = spring.forearmTwist.update(targetForearmTwist, dt);
    const curWristTwist = spring.wristTwist.update(targetWristTwist, dt);
    const curWristFlex = spring.wristFlex.update(targetWristFlex, dt);
    const curWristTilt = spring.wristTilt.update(targetWristTilt, dt);

    // 1. 鎖骨 (Shoulder): Y軸は +side, Z軸は +side で挙上
    if (!useTaskSpaceTarget) {
      turn(label + "Shoulder", 0, side * curShoulderY, side * curShoulderZ, 1 - walkWeight);
    }

    // 2. 上腕 (UpperArm):
    // X軸 = curUpperTwist (内外旋・左右同一)
    // Y軸 = side * curUpperForward (前方スイング・左右鏡像)
    // Z軸 = -side * curUpperDown (下制・左右鏡像)
    const upperBone = rest.get(label + "UpperArm");
    const upperBase = restRotations.get(label + "UpperArm");
    if (upperBone && upperBase && !useTaskSpaceTarget) {
      euler.set(curUpperTwist, side * curUpperForward, -side * curUpperDown, "ZYX");
      rotation.copy(upperBase).multiply(localOffset.setFromEuler(euler));
      upperBone.quaternion.slerp(rotation, 1 - walkWeight);
    }

    // 3. 前腕・肘 (LowerArm):
    // 解剖学的1軸ヒンジ屈曲 (Y軸 = side * curElbowBend) + 回外/回内 (X軸 = curForearmTwist)
    // 手を振るときは、バネで減衰させずに肘のヒンジ軸（上腕外旋により画面左右X方向にスイングする）を直接 ±0.55 rad 大きくワイパースイング！
    const lowerBone = rest.get(label + "LowerArm");
    const lowerBase = restRotations.get(label + "LowerArm");
    if (lowerBone && lowerBase && !useTaskSpaceTarget) {
      const waveElbowSwing = waveOsc * 0.55;
      euler.set(curForearmTwist, side * (curElbowBend + waveElbowSwing), side * waveOsc * 0.18, "YZX");
      rotation.copy(lowerBase).multiply(localOffset.setFromEuler(euler));
      lowerBone.quaternion.slerp(rotation, 1 - walkWeight);
    }

    // 4. 手首 (Hand):
    // X軸 = curWristTwist, Y軸 = side * curWristTilt, Z軸 = -side * curWristFlex
    // 手を振るときは手首も画面左右にスナップを効かせて連動スイング！
    const handBone = rest.get(label + "Hand");
    const handBase = restRotations.get(label + "Hand");
    if (handBone && handBase && !useTaskSpaceTarget) {
      const waveWristTilt = curWristTilt + waveOsc * 0.35;
      const waveWristFlex = curWristFlex - waveOsc * 0.35;
      euler.set(curWristTwist, side * waveWristTilt, -side * waveWristFlex, "XYZ");
      rotation.copy(handBase).multiply(localOffset.setFromEuler(euler));
      handBone.quaternion.slerp(rotation, 1 - walkWeight);
    }

    // 5. 指（Fingers）
    const autonomousFingers = controlMode === "autonomous" ? autonomousFingerPose[label] : null;
    const continuousFingers = autonomousFingers ? null : activeTargets[label + "Fingers"];
    const fingerGesture = parts.fingers ?? autonomousFingers?.toShape ?? activePose.fingers;
    const openGesture = fingerGesture === "open";
    const fingerSideActive = Boolean(autonomousFingers || continuousFingers) || Boolean(active && (targets[label + "Hand"] || (talking && !["neutral", "nod"].includes(gesture))));
    const pinchingHand = fingerGesture === "pinch" && (Boolean(autonomousFingers) || (fingerSideActive && (side === lead || gesture === "compare")) || activePose.fingers === "pinch");
    const pointingFingers = fingerGesture === "point" && (Boolean(autonomousFingers) || pointingHand || (fingerSideActive && side === lead));
    const shapeAmount = autonomousFingers ? (autonomousFingers.blend ?? 1)
      : pointingHand ? Math.max(fingerAmount, pointingFinger)
        : continuousFingers ? (continuousFingers.blend ?? 0.45)
          : fingerSideActive ? Math.max(armEnvelope * gestureWeight * 0.62, 0.16) : poseWeight;
    for (const finger of fingers) {
      const chain = fingerChains.get(label + finger) ?? segments.map(segment => label + finger + segment);
      for (let index = 0; index < chain.length; index++) {
        const name = chain[index];
        const bone = rest.get(name);
        if (!bone) continue;
        const fingerPulse = fingerSideActive && !autonomousFingers
          ? 0.055 * Math.sin(elapsed * 3.2 + phase + (side === "left" ? 0.75 : 0) + index * 0.55) : 0;
        let targetCurl = continuousFingers ? (continuousFingers.curl ?? 0.18)
          : pointingFingers ? (finger === "Index" ? 0.025 : finger === "Thumb" ? 0.28 : 0.5)
          : pinchingHand ? (finger === "Thumb" || finger === "Index" ? 0.78 : 0.18)
            : fingerGesture === "curl" ? (finger === "Thumb" ? 0.42 : 0.56) + fingerPulse
              : openGesture ? (finger === "Thumb" ? 0.2 : 0.07) + fingerPulse
                : fingerSideActive ? 0.18 + fingerPulse : null;
        if (autonomousFingers) {
          const curlForShape = shape => shape === "open" ? (finger === "Thumb" ? 0.2 : 0.07)
            : shape === "curl" ? (finger === "Thumb" ? 0.42 : 0.56)
              : shape === "point" ? (finger === "Index" ? 0.025 : finger === "Thumb" ? 0.28 : 0.5)
                : shape === "pinch" ? (finger === "Thumb" || finger === "Index" ? 0.78 : 0.18)
                  : 0.18;
          targetCurl = THREE.MathUtils.lerp(
            curlForShape(autonomousFingers.fromShape),
            curlForShape(autonomousFingers.toShape),
            autonomousFingers.mix ?? 1
          );
        }
        const restCurl = autonomousFingers || continuousFingers ? targetCurl - 0.18 : targetCurl === null ? 0 : (targetCurl - 0.18);
        const curl = restCurl * shapeAmount;
        const base = restRotations.get(name);
        const flexAxis = fingerFlexAxes.get(name);
        if (base) {
          const fallbackSign = flexAxis ? 1 : -side;
          const bendAxis = flexAxis ?? axis.set(0, 0, 1);
          const segmentWeights = chain.length === 4 ? [1, 0.9, 0.8, 0.7] : [1, 0.9, 0.75];
          const segmentWeight = segmentWeights[index] ?? 0.5;
          const fingerCurl = finger === "Thumb" ? 0.55 : 1;
          rotation.copy(base).multiply(localOffset.setFromAxisAngle(bendAxis,
            fallbackSign * curl * segmentWeight * fingerCurl));
          bone.quaternion.slerp(rotation, targetCurl === null ? blend * (1 - walkWeight) : fingerBlend);
        }
      }
    }
    const explicitStep = requestedStep && side === requestedStep
      ? Math.sin(Math.PI * stepProgress) * weightTransfer : 0;
    const footRestRotation = legRestFootRotations.get(label);
    if (foot?.parent && footRestRotation) {
      foot.parent.getWorldQuaternion(inverse).invert();
      rotation.copy(inverse).multiply(footRestRotation);
      if (explicitStep > 0) rotation.multiply(localOffset.setFromEuler(euler.set(-explicitStep * 0.12, 0, 0)));
      foot.quaternion.slerp(rotation, legBlend);
    }
  }
  const contrastGaze = gesture === "contrast"
    ? Math.sin(motionProgress * Math.PI * 2) * envelope * 0.24
    : gesture === "compare" ? lead * contrast * 0.24 : 0;
  gazeDestination.fromArray(listener.position);
  const head = rest.get("head");
  if (head) head.getWorldPosition(gazeOrigin);
  else gazeOrigin.set(0, avatarHeight * 0.88, 0);
  const gazeDistance = camera.position.distanceTo(gazeOrigin);
  const attentionTarget = targets.gaze ?? (point !== 0
    ? [point * avatarHeight * 0.72, avatarHeight * 0.86, avatarHeight * 0.95] : undefined);
  if (attentionTarget) {
    targetScratch.fromArray(attentionTarget);
    const glanceIn = smoothStep(Math.max(0, focus - 0.24), Math.max(0.025, focus - 0.04), speechProgress);
    const glanceOut = 1 - smoothStep(Math.min(0.98, focus + 0.06), Math.min(1, focus + 0.3), speechProgress);
    gazeDestination.lerp(targetScratch, glanceIn * glanceOut);
  }
  const intentionalYaw = Math.tan(headCueYaw * headLookAmount) * gazeDistance;
  const gestureYaw = (point * amount * 0.2 + contrastGaze * gestureWeight
    + lead * (explain + emphasis) * gestureWeight * 0.08) * gazeDistance * headBaseScale;
  gazeDestination.x += intentionalYaw + gestureYaw;
  gazeDestination.y += question * gestureWeight * 0.12 * gazeDistance * headBaseScale;
  gazeTarget.position.lerp(gazeDestination, 1 - Math.exp(-7 * dt));
  const mouthValues = {aa:0, ih:0, ou:0, ee:0, oh:0};
  const isSpeakingNow = Boolean(active && (synth?.speaking || (active.audio && !active.audio.paused)));
  let audioEnergy = 1.0;
  if (active?.audio && audioAnalyser && audioDataArray) {
    audioAnalyser.getByteFrequencyData(audioDataArray);
    let sum = 0;
    for (let i = 1; i < Math.min(28, audioDataArray.length); i++) sum += audioDataArray[i];
    const avg = sum / 27 / 255;
    audioEnergy = THREE.MathUtils.clamp(0.35 + avg * 2.1, 0.25, 1.35);
  }
  if (isSpeakingNow) {
    if (active.mora?.length) {
      const readingProgress = THREE.MathUtils.clamp(speechProgress, 0, 0.9999);
      const position = Math.min(active.mora.length - 1, readingProgress * active.mora.length);
      const index = Math.floor(position);
      const portion = position - index;
      const currentMora = active.mora[index];
      const nextMora = active.mora[Math.min(index + 1, active.mora.length - 1)];
      const current = visemeFor(currentMora.vowel);
      const next = visemeFor(nextMora.vowel);
      const transition = smoothStep(0.18, 0.82, portion);
      const pulse = (0.25 + 0.75 * Math.sin(Math.PI * portion)) * audioEnergy;
      const amplitude = {aa:0.72, ih:0.42, ou:0.35, ee:0.48, oh:0.56};
      for (const name of mouthExpressions) {
        const shape = current[name] * (1 - transition) + next[name] * transition;
        const weight = currentMora.weight * (1 - transition) + nextMora.weight * transition;
        mouthValues[name] = THREE.MathUtils.clamp(shape * pulse * weight * amplitude[name], 0, 1);
      }
    } else {
      mouthValues.aa = THREE.MathUtils.clamp((0.08 + 0.36 * Math.abs(Math.sin(speechProgress * Math.max(4, textLength * 0.85) * Math.PI + phase)
        * Math.sin(speechProgress * Math.max(3, textLength * 0.42) * Math.PI))) * audioEnergy, 0, 1);
    }
  }
  for (const name of mouthExpressions) avatar.expressionManager?.setValue(name, mouthValues[name]);
  // 自動瞬き（ウインク中は完全抑制）
  if (now >= blinkAt) {
    blinkStarted = now;
    blinkAt = now + 2400 + Math.random() * 3000;
  }
  const blinkProgress = (now - blinkStarted) / 155;
  let autoBlink = blinkProgress >= 0 && blinkProgress <= 1 ? Math.sin(Math.PI * blinkProgress) : 0;
  if (winkWeight > 0.05) autoBlink = 0; // ウインク中は両目瞬きを絶対に行わない！

  // ウインク目（-1: 左目, 1: 右目）
  const leftWink = (winkSide === -1) ? winkWeight : 0;
  const rightWink = (winkSide === 1) ? winkWeight : 0;

  setAvatarExpression("blink", autoBlink);
  setAvatarExpression("blinkLeft", leftWink);
  setAvatarExpression("blinkRight", rightWink);

  const happyAmount = Math.max(expression === "happy" ? amount : 0, winkWeight * 0.70);
  setAvatarExpression("happy", Math.min(1.0, happyAmount));
  for (const name of ["surprised", "sad"]) {
    setAvatarExpression(name, expression === name ? amount : 0);
  }
  if (controlMode !== "autonomous" && wholeBodySolver && worldState
    && Object.keys(legacyIkTargets).length) {
    wholeBodySolver.solve(legacyIkTargets, worldState, dt, proceduralWalking);
  }
  if (danceEngine?.active) {
    danceEngine.update(dt, { speaking: Boolean(currentAudio || synth?.speaking) });
  }
  if (!deferAvatarUpdate) avatar.update(dt);
}

let last = performance.now();
renderer.setAnimationLoop(now => {
  const dt = Math.max(0, Math.min(0.05, (now - last) / 1000));
  last = now;
  try {
    if (avatar) animate(now, dt);
  } catch (err) {
    console.warn("[AnimationLoop] Recovered from frame error:", err);
  }
  orbitControls?.update();
  characterTablet?.update(dt, avatar, camera, view, now);
  renderer.render(scene, camera);
});

function stop(message = "停止しました。") {
  autonomousAgent?.cancelPlanWaiters();
  danceEngine?.stop();
  danceMusic.stop();
  playVersion++;
  chatAcknowledgementVersion++;
  spokenSpeechVersion++;
  finishSynchronizedSpeech?.();
  active = undefined;
  synth?.cancel();
  if (currentAudio) {
    try {
      const objectUrl = currentAudio.__objectUrl;
      currentAudio.pause();
      currentAudio.src = "";
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    } catch {}
    currentAudio = null;
  }
  utterances = [];
  autonomousExpressionName = "neutral";
  autonomousExpressionWeight = 0;
  if ($("caption")) $("caption").textContent = "";
  if ($("stop")) $("stop").disabled = true;
  if ($("play")) $("play").disabled = !avatar;
  if ($("chatSend")) $("chatSend").disabled = !avatar;
  if ($("status")) $("status").textContent = message;
}

function applyCameraPreset(preset = "full") {
  if (!avatar) return;
  const h = avatarHeight || 1.65;
  const rootPos = avatar.scene?.position || new THREE.Vector3();
  const fovRad = THREE.MathUtils.degToRad(camera.fov / 2);
  let targetY = rootPos.y + h * 0.52;
  let dist = (h / (2 * Math.tan(fovRad))) * 1.16;
  if (preset === "upper") {
    targetY = rootPos.y + h * 0.72;
    dist = h * 0.88;
  } else if (preset === "face") {
    targetY = rootPos.y + h * 0.86;
    dist = h * 0.44;
  }
  const target = new THREE.Vector3(rootPos.x, targetY, rootPos.z);
  camera.position.set(rootPos.x, targetY + (preset === "full" ? 0.04 : 0.01), rootPos.z - dist);
  camera.lookAt(target);
  cameraBasePosition.copy(camera.position);
  cameraBaseTarget.copy(target);
  orbitControls.target.copy(target);
  orbitControls.update();
}

async function loadAvatarBuffer(name, data) {
  const version = ++loadVersion;
  stop("VRMを読み込んでいます…");
  if ($("play")) $("play").disabled = true;
  try {
    const result = await loader.parseAsync(data, "");
    const next = result.userData.vrm;
    if (!next) {
      VRMUtils.deepDispose(result.scene);
      throw new Error("VRMモデルではありません。");
    }
    if (version !== loadVersion) {
      VRMUtils.deepDispose(next.scene);
      return;
    }
    if (avatar) {
      attachMotionToAvatar();
      scene.remove(avatar.scene);
      VRMUtils.deepDispose(avatar.scene);
    }
    VRMUtils.rotateVRM0(next);
    // Ensure root rotation starts at 0 so local -Z faces the -Z camera/listener
    next.scene.rotation.y = 0;
    avatar = next;
    scene.add(next.scene);
    next.scene.updateMatrixWorld(true);
    rest.clear();
    restPositions.clear();
    restRotations.clear();
    fingerFlexAxes.clear();
    for (const name of boneNames) {
      const bone = next.humanoid.getNormalizedBoneNode(name);
      if (bone) {
        rest.set(name, bone);
        restPositions.set(name, bone.position.clone());
        restRotations.set(name, bone.quaternion.clone());
      }
    }
    captureArmLengths(next.humanoid);
    captureLegLengths(next.humanoid);
    if (avatar.lookAt) avatar.lookAt.target = gazeTarget;
    const bounds = new THREE.Box3().setFromObject(next.scene);
    const center = bounds.getCenter(new THREE.Vector3());
    const height = Math.max(0.3, bounds.max.y - bounds.min.y);
    avatarHeight = height;
    avatarProfile = measureAvatar(bounds);
    rootOffset.set(0, 0, 0);
    $("modelFacts").textContent = formatAvatarProfile(avatarProfile);
    const distance = height / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) * 1.16;
    const focusCenter = new THREE.Vector3(center.x, bounds.min.y + height * 0.52, center.z);
    camera.position.set(focusCenter.x, focusCenter.y + 0.04, focusCenter.z - distance);
    camera.lookAt(focusCenter);
    cameraBasePosition.copy(camera.position);
    cameraBaseTarget.copy(focusCenter);
    orbitControls.target.copy(focusCenter);
    orbitControls.update();
    gazeTarget.position.copy(camera.position);
    // Palm normals are oriented toward the viewer. Calibrate only after the
    // model framing has set the final camera position.
    calibrateFingerFlexAxes(next.humanoid);
    attachMotionToAvatar();
    const embeddedAnatomy = result.parser?.json?.asset?.extras?.ANATOMY_PROFILE || null;
    if (embeddedAnatomy) {
      next.userData = next.userData || {};
      next.userData.anatomyProfile = embeddedAnatomy;
    }
    avatarRig = new AvatarRig(next);
    worldState = new WorldState(avatarRig);
    manualController = new ManualTargetController(avatarRig);
    actionScheduler = new ActionScheduler();
    wholeBodySolver = new WholeBodySolver(avatarRig);
    poseMixer = new PoseMixer(avatarRig);
    locomotionController = new LocomotionController(avatarRig, scene);
    locomotionController.syncFromAvatar();
    continuousMotion = new ContinuousMotionField(avatarRig);
    unconsciousFollower = new UnconsciousFollower(avatarRig);
    mixamoMotionLibrary?.dispose();
    mixamoMotionLibrary = new MixamoMotionLibrary(next);
    mixamoMotionLibrary.init();
    danceEngine = new DanceEngine(next);
    worldState.setLocomotionController(locomotionController);
    worldState.setEnvironment({
      floor: { height: 0, bounds: { min: [-5, 0, -5], max: [5, 0, 5] } },
      obstacles: locomotionController.obstacles,
      objects: [{ id: locomotionController.chair.id, type: "chair", position: locomotionController.chair.position,
        size: locomotionController.chair.size }]
    });
    autonomousAgent = new AutonomousAgent({
      scheduler: actionScheduler,
      worldState: worldState,
      rig: avatarRig,
      getEngine: () => $("cliEngine")?.value ?? "fast",
      getHistory: () => chatHistory.slice(-8),
      getListener: () => listenerSettings(),
      prepareSpeech: speech => prepareAutonomousSpeech(speech, $("voiceSelect")?.value ?? "fast-neural"),
      onSpeech: (text, expression, speech) => {
        // 自発発話のTTS再生
        return playSpokenSpeech(text, expression, speech?.audioUrl, speech?.waitForEnd);
      },
      onStatus: (msg) => {
        showAutoStatus(msg);
        $("status").textContent = msg;
      }
    });
    blinkAt = performance.now() + 1600 + Math.random() * 2200;
    if ($("play")) $("play").disabled = false;
    if ($("chatSend")) $("chatSend").disabled = false;
    // Immediately warm up one subtle relaxed standing frame so the avatar never starts in a stiff A-pose
    if (controlMode === "autonomous" && continuousMotion && wholeBodySolver && worldState) {
      try {
        const idleSample = continuousMotion.update(0.016, { isSpeaking: false, isLocomoting: false, hasConsciousGoal: false });
        if (idleSample) wholeBodySolver.solve(idleSample, worldState, 0.016, false);
        next.humanoid.update();
        next.scene.updateMatrixWorld(true);
      } catch {}
    }
    $("status").textContent = name + " を読み込みました。";
    return true;
  } catch (error) {
    if (version !== loadVersion) return;
    $("status").textContent = "読み込めませんでした。 " + error.message;
    if ($("play")) $("play").disabled = !avatar;
    return false;
  }
}

$("motion").onchange = async event => {
  const file = event.target.files[0];
  if (!file) return;
  const version = ++motionLoadVersion;
  $("motionStatus").textContent = "VRMAを読み込んでいます…";
  try {
    const result = await loader.parseAsync(await file.arrayBuffer(), "");
    const animation = result.userData.vrmAnimations?.[0];
    if (!animation) {
      VRMUtils.deepDispose(result.scene);
      throw new Error("VRM Animationを含むVRMAファイルではありません。");
    }
    if (version !== motionLoadVersion) {
      VRMUtils.deepDispose(result.scene);
      return;
    }
    motionAsset = animation;
    attachMotionToAvatar();
    $("motionStatus").textContent = file.name + " を読み込みました。台本で motion: \"walk\" を指定できます。";
  } catch (error) {
    if (version === motionLoadVersion) $("motionStatus").textContent = "読み込めませんでした。 " + error.message;
  }
};

let avatarDbPromise;
function openAvatarDb() {
  if (avatarDbPromise) return avatarDbPromise;
  avatarDbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open("vrm-speech-library", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("avatars", {keyPath:"id"});
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return avatarDbPromise;
}

async function getAvatarRecords() {
  const db = await openAvatarDb();
  return new Promise((resolve, reject) => {
    const request = db.transaction("avatars", "readonly").objectStore("avatars").getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function getAvatarRecord(id) {
  const db = await openAvatarDb();
  return new Promise((resolve, reject) => {
    const request = db.transaction("avatars", "readonly").objectStore("avatars").get(id);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function saveAvatarRecord(record) {
  const db = await openAvatarDb();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("avatars", "readwrite");
    transaction.objectStore("avatars").put(record);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error ?? new Error("保存が中断されました。"));
  });
}

function showAvatarRecords(records, selectedId) {
  const picker = $("avatarSelect");
  picker.replaceChildren();
  for (const record of records) {
    const option = document.createElement("option");
    option.value = record.id;
    option.textContent = record.name;
    picker.append(option);
  }
  picker.disabled = records.length === 0;
  if (selectedId && records.some(record => record.id === selectedId)) picker.value = selectedId;
  else if (records.length) picker.selectedIndex = 0;
}

async function loadAvatarRecord(record) {
  if (!record) return false;
  const loaded = await loadAvatarBuffer(record.name, record.data);
  if (loaded) localStorage.setItem("vrm-speech-selected-avatar", record.id);
  return loaded;
}

$("avatarFiles").onchange = async event => {
  const files = [...event.target.files];
  for (const file of files) {
    const data = await file.arrayBuffer();
    if (!await loadAvatarBuffer(file.name, data)) continue;
    try {
      const records = await getAvatarRecords();
      let record = records.find(item => item.name === file.name && item.size === file.size);
      if (!record) {
        record = {id:crypto.randomUUID(), name:file.name, size:file.size, lastModified:file.lastModified, data};
        await saveAvatarRecord(record);
        records.push(record);
      }
      showAvatarRecords(records, record.id);
      localStorage.setItem("vrm-speech-selected-avatar", record.id);
      $("status").textContent = file.name + " をキャラクター一覧に追加しました。";
    } catch (error) {
      $("status").textContent = file.name + " は使用できますが、一覧への保存に失敗しました。 " + error.message;
    }
  }
  event.target.value = "";
};

$("avatarSelect").onchange = async event => {
  const record = await getAvatarRecord(event.target.value);
  if (record) await loadAvatarRecord(record);
};

async function initializeAvatarLibrary() {
  const picker = $("avatarSelect");
  try {
    let records = await getAvatarRecords();
    let bundledAvatarUpdated = false;
    try {
      const response = await fetch("./h.vrm");
      if (response.ok) {
        const data = await response.arrayBuffer();
        const bundled = records.find(record => record.name === "h.vrm");
        if (!bundled) {
          const record = {id:crypto.randomUUID(), name:"h.vrm", size:data.byteLength, lastModified:0, data};
          await saveAvatarRecord(record);
          records.push(record);
        } else if (bundled.size !== data.byteLength) {
          const updated = {...bundled, size:data.byteLength, lastModified:0, data};
          await saveAvatarRecord(updated);
          records = records.map(record => record.id === bundled.id ? updated : record);
          bundledAvatarUpdated = true;
        }
      }
    } catch {
      // The project model is optional; users can add their own VRM files.
    }
    const selectedId = localStorage.getItem("vrm-speech-selected-avatar");
    showAvatarRecords(records, selectedId);
    const previouslySelected = records.find(record => record.id === selectedId);
    const selected = bundledAvatarUpdated && previouslySelected?.name === "h.vrm"
      ? records.find(record => record.name === "h.vrm")
      : previouslySelected ?? records.find(record => record.name === "h.vrm") ?? records[0];
    if (selected) {
      picker.value = selected.id;
      await loadAvatarRecord(selected);
    } else {
      $("status").textContent = "キャラクターを追加してください。";
    }
  } catch (error) {
    picker.replaceChildren(new Option("キャラクターを追加してください", ""));
    picker.disabled = true;
    $("status").textContent = "キャラクター一覧を開けませんでした。VRMを選んで追加してください。 " + error.message;
  }
}

void initializeAvatarLibrary();

function ensureAudioAnalyser(audioElement) {
  try {
    if (!audioCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx) {
        audioCtx = new Ctx();
        audioAnalyser = audioCtx.createAnalyser();
        audioAnalyser.fftSize = 128;
        audioDataArray = new Uint8Array(audioAnalyser.frequencyBinCount);
      }
    }
    if (audioCtx && audioCtx.state === "suspended") {
      void audioCtx.resume();
    }
    if (audioCtx && audioAnalyser && !audioElement._connectedToAnalyser) {
      const source = audioCtx.createMediaElementSource(audioElement);
      source.connect(audioAnalyser);
      audioAnalyser.connect(audioCtx.destination);
      audioElement._connectedToAnalyser = true;
    }
  } catch {
    // Fallback to mora/time-based lip-sync if Web Audio connection is restricted
  }
}

let lastTtsMeta = { provider: "", fallbackReason: "" };

async function fetchNeuralTtsBlobUrl(text, voiceId, extraOptions = {}) {
  const geminiVoice = extraOptions.geminiVoice || $("geminiVoiceSelect")?.value || "Aoede";
  const clientApiKey = getClientGeminiApiKey();
  try {
    const response = await fetch("/api/tts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text,
        voice: voiceId,
        geminiVoice,
        apiKey: clientApiKey || undefined,
        styleHint: extraOptions.styleHint || "",
        useCache: extraOptions.useCache !== false
      })
    });
    if (!response.ok) {
      throw new Error(`TTS HTTP ${response.status}`);
    }
    const provider = response.headers.get("X-TTS-Provider") || voiceId;
    const fallbackRaw = response.headers.get("X-TTS-Fallback-Reason") || "";
    const fallbackReason = fallbackRaw ? decodeURIComponent(fallbackRaw) : "";
    lastTtsMeta = { provider, fallbackReason };
    const lastProviderEl = $("prosodyLastProvider");
    if (lastProviderEl) {
      lastProviderEl.textContent = fallbackReason
        ? `再生エンジン: ${provider}（※フォールバック: ${fallbackReason}）`
        : `再生エンジン: ${provider}`;
      lastProviderEl.style.color = fallbackReason ? "#ffd28a" : "#9cd8c5";
    }
    const blob = await response.blob();
    return URL.createObjectURL(blob);
  } catch (serverErr) {
    // iOS / static hosting standalone fallback: call Gemini TTS REST API directly from browser if key is set
    if (clientApiKey && voiceId.startsWith("gemini")) {
      lastTtsMeta = { provider: `gemini-tts-direct:${geminiVoice}`, fallbackReason: "" };
      return await synthesizeDirectBrowserGeminiTts(text, geminiVoice, clientApiKey);
    }
    throw serverErr;
  }
}

async function prepareAutonomousSpeech(line, voiceId) {
  if (voiceId === "browser") {
    return { durationSec: estimateSpeechDurationSec(line.text), audioUrl: null };
  }
  const audioUrl = await fetchNeuralTtsBlobUrl(line.text, voiceId);
  const metadataAudio = new Audio();
  metadataAudio.preload = "metadata";
  metadataAudio.src = audioUrl;
  const durationSec = await new Promise(resolve => {
    let settled = false;
    const finish = value => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      metadataAudio.onloadedmetadata = null;
      metadataAudio.onerror = null;
      resolve(Number.isFinite(value) && value > 0 ? value : null);
    };
    const timer = setTimeout(() => finish(null), 2500);
    metadataAudio.onloadedmetadata = () => finish(metadataAudio.duration);
    metadataAudio.onerror = () => finish(null);
    if (metadataAudio.readyState >= 1) finish(metadataAudio.duration);
    else metadataAudio.load();
  });
  metadataAudio.removeAttribute("src");
  metadataAudio.load();
  return { durationSec, audioUrl };
}

function resolveLinePosition(line) {
  if (Array.isArray(line?.positionDelta)) {
    const dx = line.positionDelta[0] || 0;
    const dz = line.positionDelta[2] ?? line.positionDelta[1] ?? 0;
    const targetX = THREE.MathUtils.clamp(rootOffset.x + dx, Math.min(rootOffset.x, -0.65), Math.max(rootOffset.x, 0.65));
    const targetZ = THREE.MathUtils.clamp(rootOffset.z + dz, Math.min(rootOffset.z, -0.40), Math.max(rootOffset.z, 0.65));

    line.position = [targetX, 0, targetZ];
  }
}

async function playLinesInAutonomousMode(lines, requestedAction = null, isCurrent = () => true) {
  if (!lines || !lines.length || !actionScheduler || !avatarRig || !worldState) return;

  // A manually started script owns the next action. Pause spontaneous planning
  // before speech preparation so an already-running fallback cannot speak over
  // the requested lines or replace their body plan.
  const resumeAutonomyAfterScript = Boolean(
    autonomousAgent?.autoLoopEnabled && !autonomousAgent.conversationSuspended
  );
  if (resumeAutonomyAfterScript) {
    autonomousAgent.suspendForConversation();
    actionScheduler.stop();
    stop("台本の発話と全身動作を準備しています…");
  }

  lines = lines.flatMap(line => {
    if (line.silent || line.speechTiming || line.speechBeforeTravel || !(line.position || line.positionDelta || line.locomotion || /^(walk|step)$/u.test(line.gesture))) return [line];
    const match = String(line.text).match(/^(.+?[。！!、])\s*((?:ここ|この位置|この辺|このへん)(?:で|は|なら).+)$/u);
    if (!match) return [line];
    return [
      { ...line, text: match[1].replace(/、$/u, "。"), speechBeforeTravel: true },
      { text: match[2], gesture: "question", speechAfterArrival: true }
    ];
  });
  const selectedVoice = $("voiceSelect")?.value ?? "fast-neural";
  const speechAssets = lines.map(line => ({
    durationSec: estimateSpeechDurationSec(line.text), audioUrl: null
  }));
  let nextSpeechIndex = 0;
  const prepareWorker = async () => {
    while (nextSpeechIndex < lines.length) {
      const index = nextSpeechIndex++;
      if (lines[index].silent) continue;
      try {
        speechAssets[index] = await prepareAutonomousSpeech(lines[index], selectedVoice);
      } catch (error) {
        console.warn("Autonomous speech prefetch failed; using estimated timing:", error);
        speechAssets[index] = { durationSec: estimateSpeechDurationSec(lines[index].text), audioUrl: null };
      }
    }
  };
  const speechPreparation = Promise.all(
    Array.from({ length: Math.min(2, lines.length) }, prepareWorker)
  );
  await speechPreparation;
  if (!isCurrent() || controlMode !== "autonomous" || !actionScheduler || !avatarRig || !worldState) {
    for (const asset of speechAssets) if (asset?.audioUrl) URL.revokeObjectURL(asset.audioUrl);
    if (resumeAutonomyAfterScript) autonomousAgent.resumeAfterConversation();
    return;
  }

  const text = lines.map(l => l.text).join(" ");
  const state = worldState.capture();
  const initialPositions = captureInitialRootLocalPositions(state, [
    "rightHand", "leftHand", "rightElbow", "leftElbow", "leftFoot", "rightFoot",
    "leftKnee", "rightKnee", "leftLowerLeg", "rightLowerLeg", "headTop"
  ]);
  initialPositions.rightElbowHint = initialPositions.rightElbow;
  initialPositions.leftElbowHint = initialPositions.leftElbow;
  initialPositions.leftKneeHint = initialPositions.leftKnee || initialPositions.leftLowerLeg;
  initialPositions.rightKneeHint = initialPositions.rightKnee || initialPositions.rightLowerLeg;
  const height = avatarRig.height || 1.6;
  const taskPosition = target => Array.isArray(target) ? target
    : Array.isArray(target?.position) ? target.position : null;
  const taskFrame = target => target?.frame === "world" ? "world" : "rootLocal";
  const taskPositionRootLocal = target => {
    const position = taskPosition(target);
    if (!position) return null;
    if (taskFrame(target) !== "world") return [...position];
    const root = avatarRig.avatar?.scene;
    return root ? root.worldToLocal(new THREE.Vector3(...position)).toArray() : [...position];
  };
  const rootStart = state.avatar.root.position;
  const rootYaw = state.avatar.root.yawRad || 0;
  const rootRotationStart = Array.isArray(state.avatar.root.rotationRad)
    && state.avatar.root.rotationRad.length === 3 ? [...state.avatar.root.rotationRad] : [0, rootYaw, 0];
  const listener = listenerSettings();
  const listenerOffset = new THREE.Vector3(...listener.position).sub(new THREE.Vector3(...rootStart));
  const listenerDistance = Math.hypot(listenerOffset.x, listenerOffset.z);
  const listenerYaw = Math.atan2(-listenerOffset.x, -listenerOffset.z);
  const listenerYawDelta = Math.atan2(Math.sin(listenerYaw - rootYaw), Math.cos(listenerYaw - rootYaw));
  const turnToListener = listenerDistance > 0.2 && Math.abs(listenerYawDelta) > 0.55;
  const facingYaw = turnToListener ? rootYaw + listenerYawDelta : rootYaw;
  const gazePointAtYaw = () => [...listener.position];
  const offsetGazePoint = (position, localX = 0, localY = 0) => {
    const offset = new THREE.Vector3(localX, localY, 0)
      .applyAxisAngle(new THREE.Vector3(0, 1, 0), rootYaw);
    return [position[0] + offset.x, position[1] + offset.y, position[2] + offset.z];
  };
  const handKeys = { left: [{ t: 0, holdCurrent: true }], right: [{ t: 0, holdCurrent: true }] };
  const footKeys = { left: [{ t: 0, holdCurrent: true }], right: [{ t: 0, holdCurrent: true }] };
  const kneeHintKeys = { left: [{ t: 0, holdCurrent: true }], right: [{ t: 0, holdCurrent: true }] };
  const wristKeys = { left: [{ t: 0, holdCurrent: true }], right: [{ t: 0, holdCurrent: true }] };
 const elbowKeys = { left: [{ t: 0, holdCurrent: true }], right: [{ t: 0, holdCurrent: true }] };
  const fingerKeys = { left: [{ t: 0, shape: "relaxed" }], right: [{ t: 0, shape: "relaxed" }] };
  const expressionKeys = [{ t: 0, value: "neutral", weight: 0 }];
  const gazeKeys = [{ t: 0, position: gazePointAtYaw(rootYaw) }];
  const postureKeys = {
    hips: [{ t: 0, holdCurrent: true }],
    chest: [{ t: 0, holdCurrent: true }],
    head: [{ t: 0, holdCurrent: true }]
  };
  const landmarkTracks = new Map();
  let rootYawCursor = rootYaw;
  let rootRotationCursor = [...rootRotationStart];
  let explicitRootRotation = false;
  let explicitRootYaw = false;
  const rootKeys = [{ t: 0, position: [...rootStart], yaw: rootYaw }];
  const locomotionIntervals = [];
  let rootCursor = [...rootStart];
  let requestedCrouch = false;
  initialPositions.root = [...rootStart];
  const speech = [];
  let cursor = 0;
  const addTimedPosition = (keys, holdPart, startTime, endTime, target) => {
    if (endTime <= startTime + 1e-4) {
      keys.push({ t: endTime, ...target });
      return;
    }
    const prior = [...keys].reverse().find(key => key.t <= startTime + 1e-6
      && (Array.isArray(key.position) || key.holdCurrent || key.holdRest));
    keys.push(prior ? { ...prior, t: startTime } : { t: startTime, holdCurrent: true, part: holdPart });
    keys.push({ t: endTime, ...target });
  };
  const addTimedRotation = (keys, startTime, endTime, rotation) => {
    if (endTime <= startTime + 1e-4) {
      keys.push({ t: endTime, rotation });
      return;
    }
    const prior = [...keys].reverse().find(key => key.t <= startTime + 1e-6
      && (Array.isArray(key.rotation) || key.holdCurrent || key.holdRest));
    keys.push(prior ? { ...prior, t: startTime } : { t: startTime, holdCurrent: true });
    keys.push({ t: endTime, rotation });
  };

  const leadFor = line => line.leadBoth || line.lead === "both" ? "both"
    : line.lead === -1 || line.lead === "left" || line.gesture === "point-left" ? "left"
      : line.lead === 1 || line.lead === "right" || line.gesture === "point-right" ? "right"
        : (Math.max(0, lines.indexOf(line)) % 2 ? "left" : "right");
  const inferredGestureFor = (line, fallback) => {
    if (fallback !== "neutral" && fallback !== "nod") return fallback;
    const ranked = Object.entries(line.activations || {}).filter(([, value]) => Number.isFinite(value))
      .sort((a, b) => b[1] - a[1]);
    const [name, amount] = ranked[0] || [];
    if (amount >= 0.52) {
      const byActivation = {
        internalize: "think", question_seek: "question", weigh_balance: "compare",
        openness: "explain", project: "explain", assertion: "emphasis", warmth: "greet"
      };
      if (byActivation[name]) return byActivation[name];
    }
    const text = line.text || "";
    if (/考え|理由|なぜ|思い返|悩/u.test(text)) return "think";
    if (/比較|比べ|一方|違い/u.test(text)) return "compare";
    if (/ありがとう|うれ|嬉|安心/u.test(text)) return "greet";
    if (/大事|重要|ポイント|結論/u.test(text)) return "emphasis";
    if (/つまり|説明|例えば|たとえば|紹介/u.test(text)) return "explain";
    return fallback;
  };
  const sidesFor = (targets, gesture, lead) => {
    const explicitSides = ["left", "right"].filter(side => taskPosition(targets?.[side + "Hand"]));
    if (explicitSides.length) return explicitSides;
    if (taskPosition(targets?.root) || Array.isArray(targets?.root?.rotation)
      || Array.isArray(targets?.rootRotation) || Number.isFinite(Number(targets?.rootYaw))
      || ["leftFoot", "rightFoot", "leftKneeHint", "rightKneeHint"].some(part => taskPosition(targets?.[part]))
      || ["hips", "chest", "head"].some(part => Array.isArray(targets?.[part]?.rotation))
      || Array.isArray(targets?.landmarks)) return [];
    return lead === "both" || /explain|example|compare|contrast|cheer|high-five|greet|question|emphasis/u.test(gesture)
      ? ["left", "right"] : [lead];
  };
  const handShapeFor = (gesture, parts) => {
    const requestedShape = parts?.hands || parts?.fingers;
    if (["relaxed", "open", "curl", "fist", "point", "pinch", "peace", "fleming", "gun", "thumbsUp", "pointUp", "touchLandmark"].includes(requestedShape)) return requestedShape;
    if (/galileo|ガリレオ/iu.test(gesture)) return "fleming";
    if (/point/u.test(gesture) || /point/u.test(parts?.arms || "")) return "point";
    if (/peace/u.test(gesture)) return "peace";
    if (/emphasis|high-five|cheer|greet|explain|compare|contrast|question|wave/u.test(gesture)) return "open";
    if (/think|touch-head/u.test(gesture)) return "curl";
    return "relaxed";
  };
  const targetFor = (side, gesture, leadSide = lead) => {
    const sign = side === "left" ? -1 : 1;
    const reach = avatarRig.armLengths.get(side)?.total ?? 0.47;
    const shoulderWidth = state.avatar.limbs?.shoulderWidth ?? 0.3;
    const lateral = Math.min(0.34, shoulderWidth * 0.5 + reach * 0.38);
    const yScale = /greet|wave|cheer|high-five/u.test(gesture) ? 0.80
      : /touch-head/u.test(gesture) ? 0.86 : /point|explain|compare|contrast|question|emphasis/u.test(gesture) ? 0.69 : 0.64;
    const openReach = /explain|example|compare|contrast|question|emphasis|greet/u.test(gesture) ? 0.09 : 0;
    const supportSide = leadSide !== "both" && side !== leadSide;
    return [
      sign * (lateral + openReach) * (supportSide ? 0.82 : 1),
      height * yScale - (supportSide ? height * 0.045 : 0),
      (/touch-head/u.test(gesture) ? -height * 0.04 : -height * 0.13) + (supportSide ? 0.035 : 0)
    ];
  };
  const constrainHandTarget = (side, position) => {
    const root = avatarRig.avatar?.scene;
    const shoulderWorld = state.avatar.landmarksWorld?.[side + "Shoulder"];
    const lengths = avatarRig.armLengths.get(side);
    if (!root || !Array.isArray(shoulderWorld) || !lengths) return [...position];
    root.updateMatrixWorld(true);
    const shoulderLocal = root.worldToLocal(new THREE.Vector3(...shoulderWorld));
    const targetLocal = new THREE.Vector3(...position);
    const offset = targetLocal.sub(shoulderLocal);
    const distance = offset.length();
    const minReach = Math.abs((lengths.upper ?? 0.22) - (lengths.lower ?? 0.25)) + 0.025;
    const workspaceRadius = Number(state.avatar.handWorkspace?.[side]?.radius);
    const maxReach = Number.isFinite(workspaceRadius) && workspaceRadius > 0
      ? workspaceRadius : (lengths.total ?? 0.47) * 0.995;
    if (distance > 1e-6 && distance > maxReach) offset.setLength(maxReach);
    else if (distance < minReach) {
      if (distance <= 1e-6) offset.set(side === "left" ? -1 : 1, -0.2, -0.4).normalize();
      offset.setLength(minReach);
    }
    return shoulderLocal.add(offset).toArray();
  };

  for (const [lineIndex, line] of lines.entries()) {
    const speechAsset = speechAssets[lineIndex];
    const estimatedDuration = speechAsset?.durationSec || estimateSpeechDurationSec(line.text);
    if (line.speechOnly) {
      speech.push({
        startSec: cursor,
        waitForEnd: true,
        text: line.text,
        expression: line.expression || "neutral",
        audioUrl: speechAsset?.audioUrl
      });
      cursor += 0.04;
      continue;
    }
    // Reserve explicit time for the body to finish its approach, conversational
    // pause, and return. Speech length alone must never truncate locomotion.
    const authoredEnd = (line.beats || []).reduce((end, beat) =>
      Number.isFinite(beat.offsetSec) && Number.isFinite(beat.durationSec)
        ? Math.max(end, beat.offsetSec + beat.durationSec + (beat.holdSec || 0)) : end, 0);
    const requestedLineDuration = line.durationSec ?? (authoredEnd || Math.max(estimatedDuration + 2.2, Math.min(26, estimatedDuration * 1.32 + 1.1)));
    // A return is an authored action after the spoken line, so reserve its
    // travel time outside the speech/gesture interval instead of truncating it.
    const directStage = lineIndex === 0 && requestedAction
      ? buildRequestedStage(requestedAction, avatarRig, height) : null;
    if (directStage && Number.isFinite(line.durationSec)) {
      directStage.durationSec = THREE.MathUtils.clamp(line.durationSec, directStage.crouch ? 1.1 : 0.45, 3.5);
    }
    requestedCrouch ||= Boolean(directStage?.crouch);
    const lineDuration = directStage
      ? Math.max(requestedLineDuration, directStage.durationSec + directStage.holdSec + 0.5)
      : requestedLineDuration;
    const lineStart = cursor;
    const lineRootStart = [...rootCursor];
    let lineEnd = lineStart + lineDuration;
    const plannedApproach = directStage && !line.position && !line.positionDelta
      ? [line.targets, ...(line.beats || []).map(beat => beat.targets)]
        .map(targets => taskPosition(targets?.root))
        .find(position => position && Math.abs(position[1] - lineRootStart[1]) < 0.05
          && Math.hypot(position[0] - lineRootStart[0], position[2] - lineRootStart[2]) > 0.055)
      : null;
    const locomotionMode = line.locomotion ?? ((Array.isArray(line.travelLocal) || Array.isArray(line.positionDelta) || plannedApproach
      || (line.returnAfterSpeech && Array.isArray(line.position))
      || /^(walk|step|skip)$/u.test(String(line.motion ?? ""))
      || /^(walk|step|skip)$/u.test(String(line.gesture ?? ""))) ? "step" : "");
    let arrivalAt = lineStart;
    let returnWalk = null;
    if (locomotionMode) {
      const text = String(line.text ?? "");
      let dx = 0;
      let dz = 0;
      let requested;
      if (Array.isArray(line.position) || plannedApproach) requested = [...(line.position ?? plannedApproach)];
      else if (Array.isArray(line.travelLocal)) {
        requested = new THREE.Vector3(...line.travelLocal).applyAxisAngle(worldUpAxis, rootYawCursor)
          .add(new THREE.Vector3(...rootCursor)).toArray();
      } else if (Array.isArray(line.positionDelta)) {
        requested = [rootCursor[0] + (line.positionDelta[0] || 0), rootCursor[1] + (line.positionDelta[1] || 0), rootCursor[2] + (line.positionDelta[2] || 0)];
      } else {
        if (/(左|left)/iu.test(text)) dx = -1;
        else if (/(右|right)/iu.test(text)) dx = 1;
        if (/(後|下が|back)/iu.test(text)) dz = 1;
        else if (/(前|進|forward)/iu.test(text)) dz = -1;
        if (!dx && !dz) dz = -1;
        const length = Math.hypot(dx, dz);
        const stepLength = locomotionMode === "shuffle" ? 0.10 : locomotionMode === "walk" ? 0.32 : 0.22;
        const amount = Math.min(stepLength, 0.44);
        requested = new THREE.Vector3(dx / length * amount, 0, dz / length * amount)
          .applyAxisAngle(worldUpAxis, rootYawCursor).add(new THREE.Vector3(...rootCursor)).toArray();
      }
      let destination = new THREE.Vector3(requested[0], 0, requested[2]);
      if (locomotionController) {
        destination = locomotionController.limitStraightTravel(new THREE.Vector3(...rootCursor), destination);
      }
      const moveDistance = Math.hypot(destination.x - rootCursor[0], destination.z - rootCursor[2]);
      if (line.travelLocal && (moveDistance < 0.055 || Math.hypot(destination.x - requested[0], destination.z - requested[2]) > 0.01)) {
        const nextLine = lines[lineIndex + 1];
        if (nextLine?.speechAfterArrival) {
          nextLine.text = moveDistance < 0.055 ? "そっちは障害物があって進めないみたい。" : "これ以上は進めないけど、ここでどうかな？";
          const nextAsset = speechAssets[lineIndex + 1];
          if (nextAsset.audioUrl) URL.revokeObjectURL(nextAsset.audioUrl);
          speechAssets[lineIndex + 1] = { durationSec: estimateSpeechDurationSec(nextLine.text), audioUrl: null };
        }
      }
      if (moveDistance >= 0.055) {
        const defaultWalkDuration = locomotionMode === "walk" ? Math.min(lineDuration * 0.78, Math.max(1.15, moveDistance / 0.52))
          : locomotionMode === "shuffle" ? 0.85 : Math.min(1.55, Math.max(0.85, moveDistance / 0.28));
        const walkDuration = Number.isFinite(line.locomotionDurationSec)
          ? THREE.MathUtils.clamp(line.locomotionDurationSec, 0.5, Math.max(0.5, lineDuration))
          : defaultWalkDuration;
        const walkSpeechAnchor = !line.silent && !line.locomotionDelaySec
          ? resolveSpeechActionAnchor(line.text, estimatedDuration, {
              gesture: locomotionMode,
              accent: line.accent,
              leadUpSec: 0.25,
              speechTiming: line.speechTiming
            })
          : null;
        const walkAnchorDelay = walkSpeechAnchor && walkSpeechAnchor.mode !== "default"
          ? 0.15 + walkSpeechAnchor.actionStartOffsetSec
          : 0.22;
        const begin = lineStart + Math.max(line.speechBeforeTravel ? 0.35 : walkAnchorDelay, Number(line.locomotionDelaySec) || 0);
        const end = begin + Math.max(0.5, walkDuration, moveDistance / 0.8);
        lineEnd = Math.max(lineEnd, end);
        if (end > begin + 0.25) locomotionIntervals.push({ begin, end, speed: locomotionMode === "walk" ? 0.52 : locomotionMode === "shuffle" ? 0.16 : 0.28 });
        arrivalAt = end;
        line.locomotionStart = (begin - lineStart) / (lineEnd - lineStart);
        line.locomotionEnd = (end - lineStart) / (lineEnd - lineStart);
        line.locomotionDurationSec = end - begin;
        rootCursor = [destination.x, rootCursor[1], destination.z];
        rootKeys.push({ t: begin, position: [...lineRootStart], yaw: rootYawCursor });
        rootKeys.push({ t: end, position: [...rootCursor], yaw: rootYawCursor, locomotion: true });
        if (line.returnAfterSpeech) {
          returnWalk = {
            duration: Math.min(2.8, Math.max(0.85, moveDistance / 0.5)),
            speed: locomotionMode === "walk" ? 0.52 : 0.28
          };
        }
        line.position = [...rootCursor];
      }
    }
    let settleAt = lineEnd + 0.9;
    const lead = leadFor(line);
    const baseGesture = String(line.gesture || "explain");
    const bodyGesture = inferredGestureFor(line, baseGesture);
    const speechStartAt = line.speechTiming === "before" ? lineStart
      : line.speechAfterArrival ? Math.max(lineStart + 0.15, arrivalAt + 0.6) : lineStart + 0.15;
    const speechCue = !line.silent ? {
      startSec: speechStartAt,
      waitForEnd: Boolean(line.speechBeforeTravel || line.speechAfterArrival),
      text: line.text,
      expression: line.expression || "neutral",
      ...(speechAsset?.audioUrl ? { audioUrl: speechAsset.audioUrl } : {})
    } : null;

    // Resolve universal speech-to-action anchor timing so actions (jumps, poses, turns, gestures)
    // synchronize with announcements ("行くよ！跳ぶよ！") and execution cues ("せーの、ぴょん！")
    const defaultReachDur = directStage?.durationSec
      ?? line.durationSec
      ?? (/^(spin|turn-around|full-turn)$/u.test(bodyGesture) ? 1.5
        : /^(neutral|nod)$/u.test(bodyGesture) ? 0.65 : 1.05);
    const speechActionAnchor = !line.silent
      ? resolveSpeechActionAnchor(line.text, estimatedDuration, {
          gesture: directStage?.gesture || bodyGesture,
          accent: line.accent,
          focus: line.focus,
          leadUpSec: Math.min(0.65, defaultReachDur * 0.55),
          speechTiming: line.speechTiming
        })
      : { mode: "default", anchorSec: 0.35, actionStartOffsetSec: 0, matchedCue: null };
    const anchoredActionStart = Math.max(arrivalAt + 0.12, speechStartAt + speechActionAnchor.actionStartOffsetSec);
    const anchoredActionApex = Math.max(arrivalAt + 0.35, speechStartAt + speechActionAnchor.anchorSec);

    const mainTargets = line.targets || {};
    const isPlainLocomotionLine = Boolean(locomotionMode)
      && /^(neutral|nod|walk|step|skip)$/u.test(bodyGesture)
      && !taskPosition(mainTargets.leftHand) && !taskPosition(mainTargets.rightHand);
    const mainSides = directStage?.sides ?? (isPlainLocomotionLine ? [] : sidesFor(mainTargets, bodyGesture, lead));
    const validBeats = (Array.isArray(line.beats) ? line.beats : [])
      .filter(beat => !directStage && (Number.isFinite(beat.focus) || Number.isFinite(beat.offsetSec)));
    const stages = validBeats.length ? [] : [{
      time: speechActionAnchor.mode !== "default" ? anchoredActionApex : lineStart + 0.5,
      gesture: bodyGesture,
      durationSec: line.durationSec ?? (/^(spin|turn-around|full-turn)$/u.test(bodyGesture) ? 1.5
        : Array.isArray(mainTargets.root?.rotation)
          && Math.max(Math.abs(mainTargets.root.rotation[0] || 0), Math.abs(mainTargets.root.rotation[2] || 0)) > 0.7
          ? 2.2 : /^(neutral|nod)$/u.test(bodyGesture) ? 0.65 : 1.35),
      holdSec: line.holdGestureSec ?? (Number.isFinite(line.holdSec) ? line.holdSec
        : /^(neutral|nod|walk|step|skip|jump|jump-one-leg|spin|turn-around|full-turn)$/u.test(bodyGesture) ? 0 : 0.45),
      targets: mainTargets,
      parts: line.parts || {},
      sides: mainSides
    }];
    if (!directStage && !validBeats.length && ["neutral", "nod"].includes(bodyGesture) && lineDuration >= 5.2 && !line.holdGestureSec) {
      stages[0].holdSec = Math.min(1.7, Math.max(0.65, lineDuration * 0.14));
    }
    if (!directStage && !validBeats.length && !line.parts && !line.targets && !locomotionMode
      && !["walk", "step", "skip", "jump", "jump-one-leg", "spin", "turn-around", "full-turn"].includes(bodyGesture)) {
      const sequence = bodyGesture === "think" ? ["chest", "head", "gaze", "hips", "leftHand", "rightHand"]
        : bodyGesture === "compare" || bodyGesture === "contrast" ? ["leftHand", "gaze", "rightHand", "head", "chest", "hips"]
          : ["chest", "rightHand", "gaze", "leftHand", "head", "hips"];
      for (const [partIndex, part] of sequence.entries()) {
        if (part === "leftHand" || part === "rightHand") {
          const side = part.startsWith("left") ? "left" : "right";
          if (!stages[0].sides.includes(side)) stages[0].sides.push(side);
        }
        if (part === "leftHand" || part === "rightHand") {
          fingerKeys[part.startsWith("left") ? "left" : "right"].push({
            t: stages[0].time + 0.12 + partIndex * 0.06,
            shape: partIndex % 2 ? "open" : "pinch"
          });
        }
      }
    }
    const firstRawBeatOffset = validBeats.length && Number.isFinite(validBeats[0].offsetSec)
      ? validBeats[0].offsetSec : null;
    // If AI emitted a default early offsetSec (e.g. 0.2~0.4s) on a sentence that has an announcement
    // or later execution cue ("行くよ、跳ぶよ！せーの、えいっ！"), shift the beats so they align with the spoken cue
    const beatAnchorShift = (!validBeats.some(b => b.gesture === "dance")
      && speechActionAnchor.mode !== "default"
      && firstRawBeatOffset !== null
      && firstRawBeatOffset < speechActionAnchor.actionStartOffsetSec)
      ? (speechActionAnchor.actionStartOffsetSec - firstRawBeatOffset)
      : 0;
    for (const beat of validBeats) {
      const timedDance = beat.gesture === "dance" && Number.isFinite(beat.offsetSec);
      const gesture = String(beat.gesture || baseGesture);
      const beatTargets = beat.targets || {};
      const targets = { ...mainTargets, ...beatTargets };
      const sides = sidesFor(targets, gesture, lead);
      stages.push({
        time: Number.isFinite(beat.offsetSec)
          ? lineStart + (timedDance ? beat.offsetSec : Math.max(0.18, beat.offsetSec + beatAnchorShift))
          : Math.max(lineStart + 0.18,
            speechStartAt + THREE.MathUtils.clamp(beat.focus, 0.04, 0.92) * estimatedDuration),
        gesture,
        timedDance,
        durationSec: Number.isFinite(beat.durationSec)
          ? THREE.MathUtils.clamp(beat.durationSec, 0.25, 8)
          : /^(spin|turn-around|full-turn)$/u.test(gesture) ? 1.7 : /^(neutral|nod)$/u.test(gesture) ? 0.8 : 1.2,
        holdSec: Number.isFinite(beat.holdSec) ? beat.holdSec
          : Number.isFinite(line.holdSec) ? line.holdSec : 0,
        targets,
        parts: { ...(line.parts || {}), ...(beat.parts || {}) },
        sides
      });
    }
    if (directStage) {
      const directTime = speechActionAnchor.mode !== "default"
        ? Math.max(arrivalAt + 0.35, anchoredActionStart + (directStage.durationSec ?? 0.55) * 0.4)
        : arrivalAt + 0.50;
      stages.splice(0, stages.length, { ...directStage, time: directTime });
    }
    stages.sort((a, b) => a.time - b.time);
    for (const stage of stages) {
      const reachDur = stage.durationSec ?? 0.55;
      const holdDur = Math.max(0, Number(stage.holdSec) || 0);
      stage.startTime = stage.timedDance ? stage.time : Math.max((directStage ? arrivalAt : lineStart) + 0.12, stage.time - reachDur * 0.4);
      stage.reachTime = stage.startTime + reachDur;
      stage.endTime = stage.reachTime + holdDur;
    }
    settleAt = Math.max(settleAt, ...stages.map(stage => stage.endTime + 1.35));

    for (const [stageIndex, stage] of stages.entries()) {
      const stageRootYawStart = rootYawCursor;
      if (stage.crouch || stage.extendKnees) {
        const depth = stage.crouch || 0;
        const releaseAt = stage.endTime + 0.8;
        for (const [t, lift] of [[stage.startTime, 0], [stage.reachTime, -depth],
          [stage.endTime, -depth], [releaseAt, 0]]) {
          rootKeys.push({ t, position: [rootCursor[0], rootCursor[1] + lift, rootCursor[2]], yaw: rootYawCursor });
        }
        for (const side of ["left", "right"]) {
          const foot = avatarRig.legRestFootPositions.get(side)?.toArray() ?? initialPositions[side + "Foot"];
          if (!foot) continue;
          const lowered = [foot[0], foot[1] + depth, foot[2]];
          footKeys[side].push(
            { t: stage.startTime, position: [...foot] },
            { t: stage.reachTime, position: lowered },
            { t: stage.endTime, position: lowered },
            { t: releaseAt, position: [...foot] }
          );
        }
      }
      const rootTarget = stage.targets?.root;
      const rootPositionTarget = taskPosition(rootTarget);
      const rootRotationTarget = Array.isArray(rootTarget?.rotation) ? rootTarget.rotation
        : Array.isArray(stage.targets?.rootRotation) ? stage.targets.rootRotation : null;
      const requestedRootYaw = Number(stage.targets?.rootYaw);
      const rootYawTarget = rootRotationTarget ? Number(rootRotationTarget[1]) : requestedRootYaw;
      const hasRootTarget = Boolean(rootPositionTarget || Number.isFinite(rootYawTarget) || rootRotationTarget);
      if (hasRootTarget) {
        const turnDelta = Number.isFinite(rootYawTarget) ? rootYawTarget - rootYawCursor : 0;
        const spinDuration = stage.durationSec
          ?? (/^(spin|turn-around|full-turn)$/u.test(stage.gesture) && Math.abs(turnDelta) > Math.PI ? 1.5
            : rootRotationTarget && Math.max(Math.abs(rootRotationTarget[0] || 0), Math.abs(rootRotationTarget[2] || 0)) > 0.7 ? 2.2 : 0);
        if (spinDuration > 0) {
          const actionStart = stage.startTime ?? Math.max(lineStart + 0.12, stage.time - spinDuration * 0.5);
          const actionEnd = stage.endTime ?? actionStart + spinDuration;
          rootKeys.push({ t: actionStart, position: [...rootCursor], yaw: rootYawCursor,
            ...(explicitRootRotation || rootRotationTarget ? { rotation: [...rootRotationCursor] } : {}) });
          if (rootPositionTarget) rootCursor = [...rootPositionTarget];
          if (rootRotationTarget) {
            rootRotationCursor = rootRotationTarget.map(Number);
            explicitRootRotation = true;
          }
          if (Number.isFinite(rootYawTarget)) {
            explicitRootYaw = true;
            rootYawCursor = rootYawTarget;
          }
          rootRotationCursor[1] = rootYawCursor;
          rootKeys.push({ t: actionEnd, position: [...rootCursor], yaw: rootYawCursor,
            ...(explicitRootRotation ? { rotation: [...rootRotationCursor] } : {}) });
          settleAt = Math.max(settleAt, actionEnd + 0.18);
        } else {
          if (rootPositionTarget) rootCursor = [...rootPositionTarget];
          if (rootRotationTarget) {
            rootRotationCursor = rootRotationTarget.map(Number);
            explicitRootRotation = true;
          }
          if (Number.isFinite(rootYawTarget)) {
            explicitRootYaw = true;
            rootYawCursor = rootYawTarget;
          }
          rootRotationCursor[1] = rootYawCursor;
          rootKeys.push({ t: stage.time, position: [...rootCursor], yaw: rootYawCursor,
            ...(explicitRootRotation ? { rotation: [...rootRotationCursor] } : {}) });
        }
      }
      for (const target of (Array.isArray(stage.targets?.landmarks) ? stage.targets.landmarks : [])) {
        if (!target?.point || !["chest", "headTop"].includes(target.relativeTo)
          || !Array.isArray(target.offset) || target.offset.length !== 3
          || !target.offset.every(Number.isFinite)) continue;
        const track = landmarkTracks.get(target.point) || {
          relativeTo: target.relativeTo, keys: [{ t: 0, holdCurrent: true }]
        };
        track.relativeTo = target.relativeTo;
        track.keys.push({ t: stage.time, position: [...target.offset] });
        landmarkTracks.set(target.point, track);
      }
      const bothFeet = ["left", "right"].every(side => taskPosition(stage.targets?.[side + "Foot"]));
      const stanceChange = !/jump|skip|flip|宙返り/u.test(`${baseGesture} ${stage.gesture} ${line.text}`) && !taskPosition(stage.targets?.root)
        && !Array.isArray(stage.targets?.rootRotation) && !Number.isFinite(stage.targets?.rootYaw)
        && !locomotionMode;
      for (const side of ["left", "right"]) {
        const footTarget = stage.targets?.[side + "Foot"];
        const footPosition = taskPosition(footTarget);
        if (footPosition) {
          const midpoint = (stage.startTime + stage.endTime) / 2;
          const stagger = stanceChange && bothFeet;
          const begin = stagger && side === "right" ? midpoint : stage.startTime;
          const end = stagger && side === "left" ? midpoint : stage.endTime;
          addTimedPosition(footKeys[side], side + "Foot", begin, end,
            { position: [...footPosition], frame: taskFrame(footTarget), swing: stanceChange });
        }
        const kneeHint = stage.targets?.[side + "KneeHint"];
        const kneePosition = taskPosition(kneeHint);
        if (kneePosition) addTimedPosition(kneeHintKeys[side], side + "KneeHint", stage.startTime, stage.endTime,
          { position: [...kneePosition], frame: taskFrame(kneeHint) });
        const explicit = stage.targets?.[side + "Hand"];
        const explicitWrist = stage.targets?.[side + "Wrist"];
        const explicitHandPosition = taskPosition(explicit);
        const animateHand = Boolean(explicitHandPosition) || (stage.sides.includes(side) && !Array.isArray(explicitWrist));
        if (animateHand) {
          const requestedPosition = explicitHandPosition ? taskPositionRootLocal(explicit)
            : targetFor(side, stage.gesture, stage.sides.includes(lead) ? lead : stage.sides[0]);
          const handPosition = stage.contactLandmark ? requestedPosition : constrainHandTarget(side, requestedPosition);
          const reachT = stage.reachTime ?? stage.endTime;
          addTimedPosition(handKeys[side], side + "Hand", stage.startTime, reachT,
            { position: handPosition, requestedPosition: [...requestedPosition] });
          if (stage.endTime > reachT + 0.05) {
            handKeys[side].push({ t: stage.endTime, position: [...handPosition], requestedPosition: [...requestedPosition] });
          }
          const initialShape = lineIndex % 2 === 0 ? "open" : "relaxed";
          const gestureShape = (typeof stage.targets?.[side + "Fingers"] === "string" ? stage.targets[side + "Fingers"] : stage.targets?.[side + "Fingers"]?.shape)
          || handShapeFor(stage.gesture, stage.parts);
          const shapeSequence = gestureShape === "open" ? ["relaxed", "open", "pinch", "open"]
            : gestureShape === "pinch" ? ["relaxed", "pinch", "open"]
              : gestureShape === "point" ? ["relaxed", "point", "relaxed"]
                : gestureShape === "curl" ? ["relaxed", "curl", "relaxed"] : [initialShape, "relaxed"];
          fingerKeys[side].push({ t: stage.startTime, shape: initialShape });
          const fingerPose = { shape: gestureShape,
            ...(stage.contactLandmark ? { contactLandmark: stage.contactLandmark } : {}) };
          if (Array.isArray(stage.fingerSequence) && stage.fingerSequence.length) {
            const seq = stage.fingerSequence;
            const spanStart = reachT;
            const spanEnd = Math.max(reachT + 0.4, stage.endTime);
            seq.forEach((shape, idx) => {
              const frac = seq.length > 1 ? idx / (seq.length - 1) : 0;
              fingerKeys[side].push({
                t: Number((spanStart + (spanEnd - spanStart) * frac).toFixed(3)),
                shape
              });
            });
          } else if (stage.fixedHandPose || stage.endTime > reachT + 0.05) {
            fingerKeys[side].push({ t: reachT, ...fingerPose }, { t: stage.endTime, ...fingerPose });
          } else shapeSequence.forEach((shape, index) => {
            const fraction = (index + 1) / (shapeSequence.length + 1);
            fingerKeys[side].push({
              t: stage.startTime + (stage.endTime - stage.startTime) * fraction,
              shape
            });
          });
          if (!Array.isArray(stage.fingerSequence)) {
            fingerKeys[side].push({ t: stage.endTime + 0.12, ...fingerPose });
          }
          if (/greet|wave/u.test(stage.gesture)) {
            const nextStageTime = stages
              .filter(candidate => candidate.time > stage.time + 0.01)
              .reduce((next, candidate) => Math.min(next, candidate.time), settleAt);
            const waveEnd = Math.min(Math.max(stage.time + 0.72, stage.endTime), nextStageTime - 0.08, settleAt - 0.08);
            const outward = side === "left" ? -1 : 1;
            let idx = 0;
            for (let keyTime = reachT + 0.18; keyTime < waveEnd; keyTime += 0.22, idx++) {
              const direction = idx % 2 === 0 ? outward : -outward;
              const wavePosition = [...handPosition];
              wavePosition[0] += direction * 0.045;
              handKeys[side].push({ t: Number(keyTime.toFixed(3)), position: constrainHandTarget(side, wavePosition) });
            }
          }
        }
        const wristActive = Array.isArray(explicitWrist);
        if (wristActive) {
          const wristRotation = explicitWrist;
          addTimedRotation(wristKeys[side], stage.startTime, stage.reachTime, wristRotation);
          if (stage.endTime > stage.reachTime) wristKeys[side].push({ t: stage.endTime, rotation: wristRotation });
        }
        const elbowHint = stage.targets?.[side + "ElbowHint"];
        const elbowPosition = taskPositionRootLocal(elbowHint);
        if (elbowPosition) {
          const reachT = stage.reachTime ?? stage.endTime;
          addTimedPosition(elbowKeys[side], side + "ElbowHint", stage.startTime, reachT,
            { position: elbowPosition, frame: "rootLocal" });
          if (stage.endTime > reachT + 0.05) {
            elbowKeys[side].push({ t: stage.endTime, position: [...elbowPosition], frame: "rootLocal" });
          }
        }
      }
      const gazeTarget = stage.targets?.gaze;
      let gazePosition = gazePointAtYaw();
      const requestedGaze = taskPosition(gazeTarget);
      if (requestedGaze) {
        gazePosition = [...requestedGaze];
      } else if (["compare", "contrast"].includes(stage.gesture)) {
        gazePosition = offsetGazePoint(gazePosition, (stageIndex % 2 === 0 ? -1 : 1) * 0.38);
      } else if (["think", "question", "tilt-head"].includes(stage.gesture)) {
        gazePosition = offsetGazePoint(gazePosition, lead === "left" ? -0.24 : 0.24, 0.12);
      }
      gazeKeys.push({
        // Attention shifts first so the hands and torso follow a visible focus.
        t: Math.max(lineStart + 0.12, stage.time - 0.14),
        position: gazePosition,
        ...(requestedGaze ? { frame: taskFrame(gazeTarget) } : {})
      });

      const headPose = stage.parts?.head || "";
      const torsoPose = stage.parts?.torso || "";
      const hipsPose = stage.parts?.hips || "";
      let headRotation = [0, 0, 0];
      let chestRotation = [0, 0, 0];
      let hipsRotation = [0, 0, 0];
      const sideBias = lead === "left" ? -1 : 1;
      if (["explain", "example"].includes(stage.gesture)) {
        chestRotation[0] = -0.035;
        chestRotation[2] = -sideBias * 0.02;
        hipsRotation[2] = sideBias * 0.018;
      } else if (stage.gesture === "emphasis") {
        headRotation[0] = -0.035;
        chestRotation[0] = -0.06;
        hipsRotation[2] = -sideBias * 0.028;
      } else if (["compare", "contrast"].includes(stage.gesture)) {
        const direction = stageIndex % 2 === 0 ? -1 : 1;
        headRotation[1] = direction * 0.11;
        chestRotation[1] = direction * 0.065;
        hipsRotation[2] = -direction * 0.018;
      } else if (["question", "tilt-head"].includes(stage.gesture)) {
        headRotation[2] = sideBias * 0.09;
        chestRotation[0] = -0.025;
      } else if (stage.gesture === "greet" || stage.gesture === "wave") {
        headRotation[2] = -sideBias * 0.045;
        chestRotation[0] = -0.025;
      } else if (["cheer", "high-five"].includes(stage.gesture)) {
        chestRotation[0] = -0.04;
        hipsRotation[2] = -sideBias * 0.025;
      }
      if (headPose === "nod" || stage.gesture === "nod") headRotation[0] = -0.12;
      if (/tilt-left/u.test(headPose) || stage.gesture === "tilt-head") headRotation[2] = 0.14;
      if (/tilt-right/u.test(headPose)) headRotation[2] = -0.14;
      if (/look-left/u.test(headPose) || stage.gesture === "point-left") headRotation[1] = 0.16;
      if (/look-right/u.test(headPose) || stage.gesture === "point-right") headRotation[1] = -0.16;
      if (/lean-forward/u.test(torsoPose) || stage.gesture === "bow") chestRotation[0] = -0.10;
      if (/turn-left/u.test(torsoPose) || stage.gesture === "point-left") chestRotation[1] = 0.10;
      if (/turn-right/u.test(torsoPose) || stage.gesture === "point-right") chestRotation[1] = -0.10;
      if (/shift-left/u.test(hipsPose)) hipsRotation[2] = 0.06;
      if (/shift-right/u.test(hipsPose)) hipsRotation[2] = -0.06;
      if (stage.gesture === "spin" && Number.isFinite(rootYawTarget)
        && Math.abs(rootYawTarget - stageRootYawStart) > Math.PI) {
        // Add small anticipatory counter-rotation and delayed head follow to
        // the timed root turn; these are procedural IK posture keys, not clips.
        const direction = Math.sign(rootYawTarget - stageRootYawStart);
        const start = stage.startTime;
        const end = stage.endTime;
        const duration = Math.max(0.25, end - start);
        postureKeys.hips.push(
          { t: start, rotation: [0, -direction * 0.045, 0] },
          { t: end, rotation: [0, 0, 0] }
        );
        postureKeys.chest.push(
          { t: start, rotation: [0, -direction * 0.08, 0] },
          { t: start + duration * 0.22, rotation: [0, -direction * 0.14, 0] },
          { t: end - 0.08, rotation: [0, direction * 0.035, 0] },
          { t: end, rotation: [0, 0, 0] }
        );
        postureKeys.head.push(
          { t: start, rotation: [0, 0, 0] },
          { t: start + duration * 0.3, rotation: [0, -direction * 0.12, 0] },
          { t: end - 0.06, rotation: [0, direction * 0.055, 0] },
          { t: end, rotation: [0, 0, 0] }
        );
      } else if (!stage.timedDance) {
        // Stagger the body response: chest prepares the gesture, then the
        // hands lead its emphasis while head and hips settle slightly later.
        postureKeys.chest.push({
          t: Math.max(lineStart + 0.08, stage.time - 0.10),
          rotation: chestRotation
        });
        postureKeys.head.push({ t: stage.time + 0.08, rotation: headRotation });
        postureKeys.hips.push({ t: stage.time + 0.12, rotation: hipsRotation });
      }
      for (const part of ["hips", "chest", "head"]) {
        const requestedRotation = stage.targets?.[part]?.rotation;
        if (!Array.isArray(requestedRotation) || requestedRotation.length !== 3
          || !requestedRotation.every(Number.isFinite)) continue;
        addTimedRotation(postureKeys[part], stage.startTime, stage.endTime, [...requestedRotation]);
      }
      const stageExpr = stage.expression || (stage.gesture === "wink"
        ? (lead === "right" ? "winkRight" : "winkLeft") : null);
      if (stageExpr) {
        expressionKeys.push(
          { t: Math.max(0.02, stage.startTime), value: stageExpr, weight: 1.0 },
          { t: stage.endTime + 0.15, value: "neutral", weight: 0 }
        );
      }
    }

    for (const side of ["left", "right"]) {
      handKeys[side].push({ t: settleAt, holdRest: true });
      wristKeys[side].push({ t: settleAt, holdRest: true });
      fingerKeys[side].push({ t: settleAt + 0.16, shape: "relaxed" });
      elbowKeys[side].push({ t: settleAt, holdRest: true });
    }
    for (const part of ["hips", "chest", "head"]) postureKeys[part].push({ t: settleAt, holdRest: true });
    for (const track of landmarkTracks.values()) track.keys.push({ t: settleAt, holdRest: true });
    const requestedDelta = Array.isArray(line.positionDelta) ? line.positionDelta : null;
    const requestedPosition = Array.isArray(line.position) ? line.position : null;
    const hasRootTrajectory = stages.some(stage => taskPosition(stage.targets?.root)
      || Number.isFinite(Number(stage.targets?.rootYaw))
      || Array.isArray(stage.targets?.root?.rotation) || Array.isArray(stage.targets?.rootRotation));
    const jumpAction = directStage ? requestedAction.kind === "jump"
      : /jump|けんけん/u.test(baseGesture) || /ジャンプ|跳|飛/u.test(line.text)
        || stages.some(stage => /^(jump|jump-one-leg)$/u.test(stage.gesture));
    const aerialFlipAction = !directStage && /バク転|宙返り|backflip|back-flip|somersault|flip/u.test(`${baseGesture} ${line.text}`);
    const hasVerticalRootTrack = rootKeys.some(key => Array.isArray(key.position)
      && Math.abs(key.position[1] - rootStart[1]) > 0.03)
      || Boolean(directStage?.crouch || jumpAction || aerialFlipAction);
    if ((requestedDelta || requestedPosition || /^(walk|step|skip)$/u.test(baseGesture)) && !locomotionMode) {
      let targetX = rootCursor[0];
      let targetY = rootCursor[1];
      let targetZ = rootCursor[2];
      if (requestedPosition) {
        targetX = requestedPosition[0];
        targetY = requestedPosition[1];
        targetZ = requestedPosition[2];
      } else {
        let dx = requestedDelta?.[0] || 0;
        let dz = requestedDelta?.[2] ?? requestedDelta?.[1] ?? 0;
        if (requestedDelta?.length === 3) dz = requestedDelta[2] || 0;
        if (!requestedDelta && /^(walk|step|skip)$/u.test(baseGesture)) dz = -0.3;
        targetX += dx;
        targetZ += dz;
      }
      let dx = targetX - rootCursor[0];
      let dz = targetZ - rootCursor[2];
      const travel = Math.hypot(dx, dz);
      if (travel > 0.65) {
        dx *= 0.65 / travel;
        dz *= 0.65 / travel;
        targetX = rootCursor[0] + dx;
        targetZ = rootCursor[2] + dz;
      }
      if (Math.hypot(dx, dz) > 0.025 || Math.abs(targetY - rootCursor[1]) > 0.025) {
        rootCursor[0] = targetX;
        rootCursor[1] = targetY;
        rootCursor[2] = targetZ;
        rootKeys.push({ t: lineStart + 0.55, position: [...rootCursor], yaw: rootYawCursor });
      }
    }
    if (jumpAction || aerialFlipAction) rootCursor[1] = lineRootStart[1];
    // Autonomous mode executes ActionScheduler tracks and does not run the
    // legacy animator's jump procedural. If the planner classified a jump but
    // omitted a vertical trajectory, author a small takeoff/air/landing arc
    // here so "jump" cannot degrade into only a spoken label or leg flutter.
    const authoredVerticalJump = !directStage && rootKeys.some(key => Array.isArray(key.position)
      && key.t >= lineStart && key.t <= settleAt && key.position[1] - lineRootStart[1] > 0.06);
    if (jumpAction && !aerialFlipAction && !authoredVerticalJump) {
      const peak = THREE.MathUtils.clamp(height * 0.22, 0.28, 0.38);
      const oneLeg = directStage ? requestedAction.oneLeg : /one-leg/u.test(baseGesture);
      const supportSide = directStage ? requestedAction.side : lead;
      // Align jump takeoff (+0.48s into the jump arc) with the spoken cue or announcement completion!
      const jumpAnchor = !line.silent
        ? resolveSpeechActionAnchor(line.text, estimatedDuration, {
            gesture: "jump",
            accent: line.accent,
            focus: line.focus,
            leadUpSec: 0.48,
            speechTiming: line.speechTiming
          })
        : null;
      const jumpStart = jumpAnchor && jumpAnchor.mode !== "default"
        ? Math.max(arrivalAt + 0.14, speechStartAt + jumpAnchor.actionStartOffsetSec)
        : arrivalAt + 0.14;
      const flight = [
        [0, 0], [0.30, -height * 0.10], [0.48, 0], [0.58, peak * 0.65],
        [0.76, peak], [0.94, peak * 0.65], [1.04, 0],
        [1.18, -height * 0.07], [1.46, 0]
      ];
      for (const [offset, lift] of flight) {
        const t = jumpStart + offset;
        rootKeys.push({ t, position: [rootCursor[0], lineRootStart[1] + lift, rootCursor[2]], yaw: rootYawCursor });
        for (const side of ["left", "right"]) {
          const sign = side === "left" ? -1 : 1;
          const foot = avatarRig.legRestFootPositions.get(side)?.toArray() ?? initialPositions[side + "Foot"];
          if (!foot) continue;
          // In rootLocal coordinates, when root lifts by +lift, keeping foot[1] ~0 means the foot rises with the body.
          // Pulling the foot up into a jump tuck adds +lift * 0.42; when root crouches by -lift (lift < 0),
          // offsetting foot[1] by -lift keeps the foot planted on the floor so the knees visibly bend!
          const tuck = lift > 0 ? lift * 0.42 : -lift;
          const raised = oneLeg && side !== supportSide ? Math.sin(Math.PI * offset / 1.46) * 0.16 : 0;
          const footZ = lift > 0 ? foot[2] + 0.06 : foot[2];
          footKeys[side].push({ t, position: [foot[0], foot[1] + tuck + raised, footZ] });
          kneeHintKeys[side].push({ t, position: [sign * 0.12, height * 0.32 + Math.max(0, lift * 0.3), -0.25] });
        }
        // Swing both arms dynamically: back during crouch, up during jump apex, and relax on landing
        if (!directStage || requestedAction?.kind === "jump") {
          for (const side of ["left", "right"]) {
            const sign = side === "left" ? -1 : 1;
            let armY = height * 0.56;
            let armZ = -0.10;
            let armX = sign * 0.22;
            if (lift < -0.02) {
              // Crouch windup: swing hands back and down
              armY = height * 0.44;
              armZ = 0.08;
              armX = sign * 0.24;
            } else if (lift > 0.04) {
              // Airborne apex: swing hands up high
              const airRatio = Math.min(1, lift / peak);
              armY = height * (0.72 + 0.24 * airRatio);
              armZ = -0.18;
              armX = sign * (0.22 + 0.08 * airRatio);
            }
            handKeys[side].push({ t, position: [armX, armY, armZ] });
          }
        }
      }
      settleAt = Math.max(settleAt, jumpStart + 1.56);
    }
    if (returnWalk) {
      const gestureEnd = Math.max(arrivalAt, ...stages.map(stage => stage.endTime + (stage.crouch ? 0.8 : 0)));
      const returnStart = Math.max(lineEnd + 0.45, arrivalAt + 1.7, gestureEnd + 0.35, lineStart + estimatedDuration + 0.8);
      const returnEndAt = returnStart + returnWalk.duration;
      locomotionIntervals.push({ begin: returnStart, end: returnEndAt, speed: returnWalk.speed });
      rootKeys.push({ t: returnStart, position: [...rootCursor], yaw: rootYawCursor, locomotion: true });
      rootCursor = [...lineRootStart];
      rootKeys.push({ t: returnEndAt, position: [...rootCursor], yaw: rootYawCursor, locomotion: true });
      settleAt = Math.max(settleAt, returnEndAt + 0.55);
    }
    if (hasRootTrajectory || jumpAction || directStage?.crouch || requestedPosition || requestedDelta || /^(walk|step|skip)$/u.test(baseGesture)) {
      rootKeys.push({ t: settleAt, position: [...rootCursor], yaw: rootYawCursor,
        ...(explicitRootRotation ? { rotation: [...rootRotationCursor] } : {}) });
    }
    gazeKeys.push({ t: settleAt, position: gazePointAtYaw(facingYaw) });
    if (speechCue) {
      if (line.speechTiming === "after") speechCue.startSec = Math.max(settleAt, arrivalAt + 0.6);
      speech.push(speechCue);
    }
    cursor = Math.max(settleAt, speechCue?.startSec ?? 0) + 0.04;
  }

  const rootTravel = Math.hypot(rootCursor[0] - rootStart[0], rootCursor[2] - rootStart[2]);
  const hasFootPose = Object.values(footKeys).some(keys => keys.length > 1);
  if (turnToListener && rootTravel <= 0.02 && !explicitRootYaw && !hasFootPose && !locomotionIntervals.length) {
    const turnAt = Math.min(1.2, Math.max(0.7, cursor * 0.35));
    if (rootKeys.length === 1) rootKeys.push({ t: turnAt, position: [...rootStart], yaw: facingYaw });
    else for (const key of rootKeys) {
      key.yaw = THREE.MathUtils.lerp(rootYaw, facingYaw, smoothStep(0, turnAt, key.t));
    }
  }
  rootKeys.sort((a, b) => a.t - b.t);
  const uniqueRootKeys = [];
  for (const key of rootKeys) {
    if (uniqueRootKeys.length && key.t === uniqueRootKeys[uniqueRootKeys.length - 1].t) {
      uniqueRootKeys[uniqueRootKeys.length - 1] = key;
    } else uniqueRootKeys.push(key);
  }
  rootKeys.splice(0, rootKeys.length, ...uniqueRootKeys);

  for (const side of ["left", "right"]) {
    handKeys[side].sort((a, b) => a.t - b.t);
    const orderedKeys = [];
    for (const key of handKeys[side]) {
      if (orderedKeys.length && key.t === orderedKeys[orderedKeys.length - 1].t) {
        orderedKeys[orderedKeys.length - 1] = key;
      } else {
        orderedKeys.push(key);
      }
    }
    handKeys[side] = orderedKeys;
    for (const keys of [wristKeys[side], elbowKeys[side], fingerKeys[side]]) {
      keys.sort((a, b) => a.t - b.t);
      for (let index = keys.length - 1; index > 0; index--) {
        if (keys[index].t === keys[index - 1].t) keys.splice(index - 1, 1);
      }
    }
    const feet = footKeys[side];
    if (feet.some(key => key.swing)) {
      const lastStepTime = Math.max(...Object.values(footKeys).flatMap(keys => keys.filter(key => !key.holdRest).map(key => key.t)));
      const start = cursor - (side === "left" ? 0.6 : 0.3);
      const prior = feet.reduce((last, key) => key.t >= last.t ? key : last);
      if (start >= lastStepTime) {
        feet.push({ ...prior, t: start });
        feet.push({ t: start + 0.3, holdRest: true, swing: true });
      }
    }
    for (const keys of [footKeys[side], kneeHintKeys[side]]) {
      keys.sort((a, b) => a.t - b.t);
      for (let index = keys.length - 1; index > 0; index--) {
        if (keys[index].t === keys[index - 1].t) keys.splice(index - 1, 1);
      }
    }
    if (!feet.at(-1).holdRest) feet.push({ t: cursor, holdRest: true });
    kneeHintKeys[side].push({ t: cursor, holdRest: true });
  }
  for (const keys of Object.values(postureKeys)) {
    keys.sort((a, b) => a.t - b.t);
    for (let index = keys.length - 1; index > 0; index--) {
      if (keys[index].t === keys[index - 1].t) keys.splice(index - 1, 1);
    }
  }

  const tracks = [
    ...["left", "right"].filter(side => wristKeys[side].length > 1).map(side => ({
      part: side + "Wrist", frame: "rootLocal", keys: wristKeys[side]
    })),
    ...["left", "right"].filter(side => handKeys[side].some(key => Array.isArray(key.position))).map(side => ({
      part: side + "Hand", frame: "rootLocal", keys: handKeys[side]
    })),
    // Default hold-current/hold-rest foot keys used to create a permanent
    // scheduled foot target for every script. That target won the blend over
    // gait IK and made the avatar slide while its root translated. Keep a foot
    // track only for an authored step/jump target; ordinary walking owns feet.
    ...["left", "right"].filter(side => footKeys[side].length > 2).map(side => ({
      part: side + "Foot", frame: "rootLocal", keys: footKeys[side]
    })),
    ...["left", "right"].filter(side => kneeHintKeys[side].length > 2).map(side => ({
      part: side + "KneeHint", frame: "rootLocal", keys: kneeHintKeys[side]
    })),
    ...["left", "right"].map(side => ({
      part: side + "Fingers", frame: "rootLocal", keys: fingerKeys[side]
    })),
    ...(expressionKeys.length > 1 ? [{ part: "expression", frame: "rootLocal", keys: expressionKeys }] : []),
    ...["left", "right"].filter(side => elbowKeys[side].length > 2).map(side => ({
      part: side + "ElbowHint", frame: "rootLocal", keys: elbowKeys[side]
    })),
    { part: "gaze", frame: "world", keys: gazeKeys },
    ...["hips", "chest", "head"].map(part => ({
      part, frame: "rootLocal", keys: postureKeys[part]
    })),
    ...[...landmarkTracks].map(([point, track]) => ({
      part: "landmark", reference: point,
      relativeTo: track.relativeTo, frame: "relative", keys: track.keys
    })),
    ...(rootKeys.length > 1 ? [{ part: "root", frame: "world", keys: rootKeys }] : []),
    ...locomotionIntervals.map(({ begin, end, speed }) => ({
      part: "locomotion", frame: "world", keys: [{ t: begin, speed }, { t: end, speed: 0 }]
    }))
  ];
  const requiresStanding = requestedAction && (["jump", "bend", "extend"].includes(requestedAction.kind)
    || requestedCrouch);
  const requestedPosture = requiresStanding ? "standing" : lines.map(l => l.posture || l.targets?.posture).find(p => p === "sitting" || p === "standing") || null;
  if (requestedPosture === "sitting") persistentPosture = "sitting";
  else if (requestedPosture === "standing") persistentPosture = null;
  const plan = {
    planId: `script-plan-${Date.now()}`,
    baseStateSeq: state.stateSeq,
    durationSec: Math.max(2.8, cursor + 0.05),
    intent: "AIの返答・編集点・手先目標を同期した自律全身ジェスチャー",
    ...(requestedPosture ? { posture: requestedPosture } : {}),
    speech,
    tracks,
    constraints: { feetPlanted: true }
  };

  const initialRotations = captureInitialRootLocalRotations(["hips", "chest", "head", "leftHand", "rightHand"]);
  initialRotations.leftWrist = initialRotations.leftHand;
  initialRotations.rightWrist = initialRotations.rightHand;
  if (autonomousAgent) autonomousAgent.lastUnreachableReport = null;
  actionScheduler.enqueue(plan, performance.now() / 1000, initialPositions, initialRotations, rootYaw);
  if (resumeAutonomyAfterScript) {
    void autonomousAgent.waitForPlanCompletion(plan.planId).then(result => {
      if (result.completed) autonomousAgent.resumeAfterConversation();
    });
  }
  return plan;
}

function queueListeningAcknowledgement() {
  if (controlMode !== "autonomous" || !actionScheduler || !avatarRig) return;
  const initialRotations = captureInitialRootLocalRotations(["head", "chest"]);
  const root = avatarRig.avatar?.scene;
  root?.updateMatrixWorld(true);
  const listenerPosition = listenerSettings().position;
  const rootPosition = root?.getWorldPosition(new THREE.Vector3()) ?? new THREE.Vector3();
  const rootYaw = root?.rotation.y ?? 0;
  const listenerWorld = new THREE.Vector3().fromArray(listenerPosition);
  const listenerOffset = listenerWorld.clone().sub(rootPosition);
  const listenerDistance = Math.hypot(listenerOffset.x, listenerOffset.z);
  const listenerYaw = Math.atan2(-listenerOffset.x, -listenerOffset.z);
  const yawDelta = Math.atan2(Math.sin(listenerYaw - rootYaw), Math.cos(listenerYaw - rootYaw));
  const turnToListener = listenerDistance > 0.2 && Math.abs(yawDelta) > 0.55;
  const targetYaw = turnToListener ? rootYaw + yawDelta : rootYaw;
  const gazeTargetAtYaw = () => listenerWorld.toArray();
  const gazeNow = gazeTargetAtYaw(rootYaw);
  const gazeFacing = gazeTargetAtYaw(targetYaw);
  const gazeKey = (t, offsetX = 0, target = gazeFacing) => {
    const offset = new THREE.Vector3(offsetX, 0, 0)
      .applyAxisAngle(new THREE.Vector3(0, 1, 0), rootYaw);
    return { t, position: [target[0] + offset.x, target[1], target[2] + offset.z] };
  };
  const plan = {
    planId: `listening-ack-${Date.now()}`,
    durationSec: 22,
    intent: "listening_acknowledgement",
    speech: [],
    tracks: [
      {
        part: "head", frame: "rootLocal", keys: [
          { t: 0, holdCurrent: true },
          { t: 0.22, rotation: [-0.085, 0, 0] },
          { t: 0.48, rotation: [0.035, 0, 0] },
          { t: 0.82, rotation: [0, 0, 0] },
          { t: 2.4, holdCurrent: true },
          { t: 6.1, rotation: [-0.045, 0, 0] },
          { t: 6.42, rotation: [0.018, 0, 0] },
          { t: 6.85, rotation: [0, 0, 0] },
          { t: 7.7, holdCurrent: true },
          { t: 10.8, rotation: [0, 0, 0.035] },
          { t: 11.2, rotation: [0, 0, 0] },
          { t: 12.1, holdCurrent: true },
          { t: 15.3, rotation: [-0.04, 0, 0] },
          { t: 15.62, rotation: [0.014, 0, 0] },
          { t: 16.05, rotation: [0, 0, 0] },
          { t: 17.8, holdCurrent: true }
        ]
      },
      {
        part: "chest", frame: "rootLocal", keys: [
          { t: 0, holdCurrent: true },
          { t: 0.3, rotation: [-0.025, 0, 0] },
          { t: 0.78, rotation: [0, 0, 0] },
          { t: 5.95, holdCurrent: true },
          { t: 6.25, rotation: [-0.018, 0, 0] },
          { t: 6.8, rotation: [0, 0, 0] },
          { t: 10.65, holdCurrent: true },
          { t: 10.95, rotation: [0.012, 0, 0] },
          { t: 11.6, rotation: [0, 0, 0] },
          { t: 17.8, holdCurrent: true }
        ]
      },
      {
        part: "gaze", frame: "world", keys: [
          gazeKey(0, 0, gazeNow),
          gazeKey(2.8, 0.045),
          gazeKey(4.3),
          gazeKey(7.4, -0.055),
          gazeKey(8.9),
          gazeKey(11.8, 0.04),
          gazeKey(13.1),
          gazeKey(16.9, -0.03),
          gazeKey(17.8)
        ]
      }
    ]
  };
  if (turnToListener) {
    plan.tracks.push({
      part: "root", frame: "world", keys: [
        { t: 0, position: rootPosition.toArray(), yaw: rootYaw },
        { t: 1.0, position: rootPosition.toArray(), yaw: targetYaw },
        { t: plan.durationSec, position: rootPosition.toArray(), yaw: targetYaw }
      ]
    });
  }
  actionScheduler.enqueue(plan, performance.now() / 1000, { root: rootPosition.toArray() }, initialRotations, rootYaw);
}

function captureInitialRootLocalPositions(state, parts) {
  const root = avatarRig?.avatar?.scene;
  if (root) root.updateMatrixWorld(true);
  const initialPositions = {};
  for (const part of parts) {
    const worldPosition = state?.avatar?.landmarksWorld?.[part];
    if (!worldPosition) continue;
    const local = root
      ? root.worldToLocal(new THREE.Vector3().fromArray(worldPosition)).toArray()
      : [...worldPosition];
    initialPositions[part] = local;
    if (part === "headTop") initialPositions["landmark:headTop"] = [...local];
  }
  return initialPositions;
}

function captureInitialRootLocalRotations(parts) {
  const initialRotations = {};
  for (const part of parts) {
    const bone = avatarRig?.getBone(part);
    if (!bone) continue;
    const relative = avatarRig.getRestRotation(part).invert().multiply(bone.quaternion.clone());
    const euler = new THREE.Euler().setFromQuaternion(relative, "YXZ");
    initialRotations[part] = [euler.x, euler.y, euler.z];
  }
  return initialRotations;
}

async function playLines(lines, { resetPosition = false } = {}) {
  if (!avatar) return;
  if (controlMode === "autonomous") {
    return playLinesInAutonomousMode(lines);
  }
  stop("音声を準備中…");
  if (resetPosition) {
    rootOffset.set(0, 0, 0);
    hipsShift = 0;
    motor.reset();
    avatar.scene.position.set(0, 0, 0);
    camera.position.copy(cameraBasePosition);
    camera.lookAt(cameraBaseTarget);
  }
  const version = ++playVersion;
  const sequenceLead = Math.random() < 0.5 ? -1 : 1;
  const selectedVoice = $("voiceSelect")?.value ?? "ja-JP-NanamiNeural";
  if ($("play")) $("play").disabled = true;
  if ($("stop")) $("stop").disabled = false;

  if (selectedVoice !== "browser") {
    try {
      for (let index = 0; index < lines.length; index++) {
        if (version !== playVersion) return;
        const line = lines[index];
        resolveLinePosition(line);
        $("status").textContent = `AI純正ニューラル音声を合成中… (${index + 1}/${lines.length})`;
        const url = await fetchNeuralTtsBlobUrl(line.text, selectedVoice);
        if (version !== playVersion) {
          URL.revokeObjectURL(url);
          return;
        }
        await new Promise((resolve) => {
          const audio = new Audio(url);
          currentAudio = audio;
          ensureAudioAnalyser(audio);
          audio.onloadedmetadata = () => {
            if (active && active.lineIndex === index && Number.isFinite(audio.duration) && audio.duration > 0) {
              active.duration = audio.duration;
            }
          };
          audio.onplay = () => {
            if (version !== playVersion) {
              audio.pause();
              resolve();
              return;
            }
            const targetedSides = new Set();
            for (const stage of [line, ...(Array.isArray(line.beats) ? line.beats : [])]) {
              if (Array.isArray(stage.targets?.leftHand)) targetedSides.add("left");
              if (Array.isArray(stage.targets?.rightHand)) targetedSides.add("right");
            }
            const targetLead = targetedSides.size === 1
              ? (targetedSides.has("right") ? 1 : -1) : undefined;
            const preferredLead = line.lead ?? targetLead;
            const plannedLine = preferredLead === undefined ? line : { ...line, lead: preferredLead };
            motor.planForUtterance(plannedLine, listenerSettings().distance);
            const estDuration = (Number.isFinite(audio.duration) && audio.duration > 0)
              ? audio.duration
              : Math.max(1.2, line.text.length / 9.2);
            active = {
              ...line,
              audio,
              lineIndex: index,
              start: performance.now(),
              duration: estDuration,
              positionStart: rootOffset.clone(),
              locomotion: line.locomotion ?? ((line.position || line.positionDelta || /^(walk|step|skip)$/u.test(String(line.motion ?? ""))) ? "step" : undefined),
              locomotionStart: line.locomotionStart,
              locomotionEnd: line.locomotionEnd,
              locomotionDurationSec: line.locomotionDurationSec,
              mora: toMoraVowels(line.reading || line.text),
              variation: Math.random() * Math.PI * 2,
              lead: preferredLead ?? (index % 2 ? -1 : 1),
              suggestedParts: {
                arms: line.parts?.arms ?? "explain",
                fingers: line.parts?.fingers ?? line.parts?.hands ?? (index % 3 === 1 ? "pinch" : "open")
              }
            };
            $("caption").textContent = stripProsodyMarkup(line.text);
            $("status").textContent = `AI純正音声で発話中… (${index + 1}/${lines.length})`;
          };
          audio.onended = () => {
            URL.revokeObjectURL(url);
            if (version !== playVersion) {
              resolve();
              return;
            }
            if (line.position) {
              rootOffset.fromArray(line.position);
              avatar.scene.position.copy(rootOffset);
            }
            active = undefined;
            const pause = /[。！？!?]$/u.test(line.text) ? 220 : 140;
            setTimeout(resolve, pause);
          };
          audio.onerror = () => {
            URL.revokeObjectURL(url);
            resolve();
          };
          audio.play().catch(() => resolve());
        });
      }
      if (version === playVersion) {
        stop("発話が完了しました。");
      }
      return;
    } catch (err) {
      if (version !== playVersion) return;
      console.warn("AI Neural TTS fallback to browser speechSynthesis:", err);
    }
  }

  // Browser speechSynthesis fallback
  if (!synth) {
    stop("このブラウザは音声読み上げに対応していません。");
    return;
  }
  const voices = synth.getVoices().filter(voice => voice.lang.toLowerCase().startsWith("ja"));
  const voice = voices.find(candidate => candidate.localService) ?? voices[0];
  $("status").textContent = "再生中（ブラウザ音声）…";
  utterances = lines.map((line, index) => {
    resolveLinePosition(line);
    const speech = new SpeechSynthesisUtterance(stripProsodyMarkup(line.text));
    speech.lang = "ja-JP";
    speech.rate = 0.95;
    if (voice) speech.voice = voice;
    speech.onstart = () => {
      if (version !== playVersion) return;
      motor.planForUtterance(line, listenerSettings().distance);
      const duration = Math.max(1.1, stripProsodyMarkup(line.text).length / 10.8);
      active = { ...line, locomotion: line.locomotion ?? ((line.position || line.positionDelta || /^(walk|step|skip)$/u.test(String(line.motion ?? ""))) ? "step" : undefined),
        lineIndex: index, start: performance.now(), duration, positionStart:rootOffset.clone(),
        mora: toMoraVowels(line.reading || stripProsodyMarkup(line.text)), variation: Math.random() * Math.PI * 2,
        lead: line.lead ?? (index % 2 ? -1 : 1),
        suggestedParts: { arms: line.parts?.arms ?? "explain", fingers: line.parts?.fingers ?? line.parts?.hands ?? (index % 3 === 1 ? "pinch" : "open") } };
      $("caption").textContent = stripProsodyMarkup(line.text);
    };
    speech.onboundary = event => {
      if (version !== playVersion || active?.lineIndex !== index || !Number.isFinite(event.charIndex)) return;
      const now = performance.now();
      const charIndex = Math.max(0, Math.min(line.text.length, event.charIndex));
      const previous = active.boundaryAt;
      const deltaChars = charIndex - (active.boundaryChar ?? 0);
      if (previous !== undefined && now > previous && deltaChars > 0) {
        const measured = THREE.MathUtils.clamp(deltaChars / ((now - previous) / 1000), 2, 24);
        active.charRate = active.charRate === undefined ? measured : active.charRate * 0.55 + measured * 0.45;
      }
      active.boundaryChar = Math.max(active.boundaryChar ?? 0, charIndex);
      active.boundaryAt = now;
    };
    speech.onend = () => {
      if (version !== playVersion) return;
      if (line.position) {
        rootOffset.fromArray(line.position);
        avatar.scene.position.copy(rootOffset);
      }
      active = undefined;
      if (index === lines.length - 1) {
        stop("再生が終わりました。");
      } else {
        const pause = /[。！？!?]$/u.test(line.text) ? 260 : 180;
        window.setTimeout(() => {
          if (version === playVersion) synth.speak(utterances[index + 1]);
        }, pause);
      }
    };
    speech.onerror = event => {
      if (version === playVersion) stop("読み上げに失敗しました。 " + event.error);
    };
    return speech;
  });
  synth.speak(utterances[0]);
}

if ($("play")) {
  $("play").onclick = () => {
    let lines;
    try { lines = parseScript($("script")?.value || "", {listenerDistance:listenerSettings().distance}); }
    catch (error) {
      $("status").textContent = "台本を確認してください。 " + error.message;
      return;
    }
    void playLines(lines, { resetPosition: true });
  };
}

function appendChatBubble(role, text, metaLabel) {
  const log = $("chatLog");
  if (!log) return null;
  const div = document.createElement("div");
  div.className = `msg ${role === "user" ? "user" : "ai"}`;
  const meta = document.createElement("div");
  meta.className = "meta";
  meta.textContent = metaLabel || (role === "user" ? "あなた" : "VRMキャラクター");
  const body = document.createElement("div");
  body.textContent = role === "ai" ? stripProsodyMarkup(text) : text;
  div.append(meta, body);
  log.append(div);
  log.scrollTop = log.scrollHeight;
  return { div, meta, body, log };
}

// --- Full-Duplex Real-time Streaming & Speculative CLI Pipeline ---
let activeRealtimeTurnId = 0;
let activeRealtimeAbort = null;
let rememberInterruptedReply = null;
let speculateDebounceTimer = null;
let lastSpeculatedText = "";

function scheduleSpeculativeGeneration(partialText, delayMs = 450) {
  const clean = String(partialText || "").trim();
  const engine = $("cliEngine")?.value ?? "fast";
  if (controlMode !== "autonomous" || (engine !== "fast" && engine !== "gemini")) return;
  if (clean.length < 4 || clean === lastSpeculatedText) return;
  clearTimeout(speculateDebounceTimer);
  speculateDebounceTimer = setTimeout(() => {
    if (clean === lastSpeculatedText) return;
    lastSpeculatedText = clean;
    const priorHistory = chatHistory.slice();
    fetch("/api/chat/speculate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        partial: clean,
        priorHistory
      })
    }).catch(() => {});
  }, delayMs);
}

function applyRealtimeMotionTags(tags, options = {}) {
  if (!tags || controlMode !== "autonomous" || !avatarRig) return;
  const delaySec = Math.max(0, Math.min(2.5, Number(options.delaySec) || 0));
  if (tags.expression) {
    setAutonomousExpression(tags.expression);
  }
  if (tags.move && tags.move !== "none" && locomotionController) {
    const yaw = locomotionController.rootYaw || 0;
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    const rx = Math.cos(yaw);
    const rz = -Math.sin(yaw);
    const step = 0.45;
    let dx = 0, dz = 0;
    if (tags.move === "forward") { dx = fx * step; dz = fz * step; }
    else if (tags.move === "back") { dx = -fx * step; dz = -fz * step; }
    else if (tags.move === "left") { dx = -rx * step; dz = -rz * step; }
    else if (tags.move === "right") { dx = rx * step; dz = rz * step; }
    if (dx || dz) {
      locomotionController.moveTo(
        locomotionController.rootPosition.x + dx,
        locomotionController.rootPosition.z + dz,
        yaw
      );
    }
  }
  const gs = String(tags.gesture || "neutral").toLowerCase();
  if (gs === "sit") {
    persistentPosture = "sitting";
    return;
  } else if (gs === "stand") {
    persistentPosture = null;
    return;
  }
  if (!actionScheduler) return;
  const h = avatarRig.height || 1.65;
  const nowSec = performance.now() / 1000;
  let tracks = [];
  if (gs === "wave") {
    tracks = [
      {
        part: "rightHand",
        frame: "rootLocal",
        keys: [
          { t: 0.30, position: [0.30, h * 0.86, -0.26] },
          { t: 0.60, position: [0.42, h * 0.90, -0.24] },
          { t: 0.90, position: [0.22, h * 0.86, -0.26] },
          { t: 1.20, position: [0.42, h * 0.90, -0.24] },
          { t: 1.50, position: [0.24, h * 0.85, -0.26] },
          { t: 1.85, position: [0.36, h * 0.88, -0.24] }
        ]
      },
      {
        part: "rightFingers",
        frame: "rootLocal",
        keys: [{ t: 0.25, shape: "open" }, { t: 1.9, shape: "open" }]
      },
      {
        part: "chest",
        frame: "rootLocal",
        keys: [
          { t: 0.4, rotation: [-0.04, -0.06, 0.04] },
          { t: 1.4, rotation: [-0.04, 0.05, -0.03] }
        ]
      }
    ];
  } else if (gs === "highfive") {
    tracks = [
      {
        part: "rightHand",
        frame: "rootLocal",
        keys: [
          { t: 0.30, position: [0.24, h * 0.88, -0.40] },
          { t: 1.45, position: [0.26, h * 0.91, -0.42] }
        ]
      },
      {
        part: "leftHand",
        frame: "rootLocal",
        keys: [
          { t: 0.35, position: [-0.24, h * 0.85, -0.36] },
          { t: 1.45, position: [-0.26, h * 0.88, -0.38] }
        ]
      },
      {
        part: "rightFingers",
        frame: "rootLocal",
        keys: [{ t: 0.25, shape: "open" }, { t: 1.5, shape: "open" }]
      },
      {
        part: "leftFingers",
        frame: "rootLocal",
        keys: [{ t: 0.25, shape: "open" }, { t: 1.5, shape: "open" }]
      }
    ];
  } else if (gs === "think") {
    tracks = [
      {
        part: "rightHand",
        frame: "rootLocal",
        keys: [
          { t: 0.45, position: [0.09, h * 0.79, -0.24] },
          { t: 2.20, position: [0.10, h * 0.80, -0.24] }
        ]
      },
      {
        part: "leftHand",
        frame: "rootLocal",
        keys: [
          { t: 0.45, position: [-0.14, h * 0.62, -0.22] },
          { t: 2.20, position: [-0.14, h * 0.62, -0.22] }
        ]
      },
      {
        part: "head",
        frame: "rootLocal",
        keys: [
          { t: 0.45, rotation: [-0.10, 0.18, 0.12] },
          { t: 2.20, rotation: [-0.08, 0.14, 0.10] }
        ]
      },
      {
        part: "chest",
        frame: "rootLocal",
        keys: [
          { t: 0.50, rotation: [0.05, 0.08, 0.04] },
          { t: 2.20, rotation: [0.05, 0.08, 0.04] }
        ]
      }
    ];
  } else if (gs === "look_up") {
    tracks = [
      {
        part: "head",
        frame: "rootLocal",
        keys: [
          { t: 0.45, rotation: [-0.38, 0.10, 0.05] },
          { t: 2.10, rotation: [-0.36, -0.08, -0.04] }
        ]
      },
      {
        part: "rightHand",
        frame: "rootLocal",
        keys: [
          { t: 0.50, position: [0.28, h * 0.90, -0.35] },
          { t: 2.00, position: [0.30, h * 0.93, -0.36] }
        ]
      },
      {
        part: "rightFingers",
        frame: "rootLocal",
        keys: [{ t: 0.40, shape: "point" }, { t: 2.0, shape: "point" }]
      }
    ];
  } else if (gs === "wink" || gs === "wink_left" || gs === "wink_right") {
    const winkSide = gs === "wink_right" || tags.expression === "winkRight" ? "right" : "left";
    const winkExpr = winkSide === "right" ? "winkRight" : "winkLeft";
    const sign = winkSide === "left" ? -1 : 1;
    tracks = [
      {
        part: "expression",
        frame: "rootLocal",
        keys: [
          { t: 0.15, value: winkExpr, weight: 1.0 },
          { t: 1.65, value: winkExpr, weight: 1.0 },
          { t: 1.95, value: "neutral", weight: 0 }
        ]
      },
      {
        part: "head",
        frame: "rootLocal",
        keys: [
          { t: 0.20, rotation: [0.04, 0, winkSide === "left" ? 0.14 : -0.14] },
          { t: 1.60, rotation: [0.04, 0, winkSide === "left" ? 0.14 : -0.14] },
          { t: 2.00, rotation: [0, 0, 0] }
        ]
      },
      {
        part: winkSide + "Hand",
        frame: "rootLocal",
        keys: [
          { t: 0.25, position: [sign * h * 0.13, h * 0.84, -h * 0.17] },
          { t: 1.60, position: [sign * h * 0.13, h * 0.84, -h * 0.17] }
        ]
      },
      {
        part: winkSide + "Fingers",
        frame: "rootLocal",
        keys: [{ t: 0.20, shape: "peace" }, { t: 1.65, shape: "peace" }]
      }
    ];
  } else if (gs === "peace") {
    tracks = [
      {
        part: "rightHand",
        frame: "rootLocal",
        keys: [
          { t: 0.30, position: [h * 0.14, h * 0.78, -h * 0.22] },
          { t: 1.75, position: [h * 0.14, h * 0.78, -h * 0.22] }
        ]
      },
      {
        part: "rightFingers",
        frame: "rootLocal",
        keys: [{ t: 0.20, shape: "peace" }, { t: 1.80, shape: "peace" }]
      },
      {
        part: "head",
        frame: "rootLocal",
        keys: [
          { t: 0.35, rotation: [0.02, 0, -0.08] },
          { t: 1.75, rotation: [0, 0, 0] }
        ]
      }
    ];
  } else if (gs === "galileo") {
    tracks = [
      {
        part: "leftHand",
        frame: "rootLocal",
        keys: [
          { t: 0.30, position: [-0.01, h * 0.802, -0.17] },
          { t: 2.80, position: [-0.01, h * 0.802, -0.17] }
        ]
      },
      {
        part: "leftElbowHint",
        frame: "rootLocal",
        keys: [
          { t: 0.30, position: [-0.13, h * 0.602, -0.22] },
          { t: 2.80, position: [-0.13, h * 0.602, -0.22] }
        ]
      },
      {
        part: "leftFingers",
        frame: "rootLocal",
        keys: [{ t: 0.25, shape: "fleming" }, { t: 2.85, shape: "fleming" }]
      },
      {
        part: "rightHand",
        frame: "rootLocal",
        keys: [
          { t: 0.35, position: [-0.06, h * 0.632, -0.18] },
          { t: 2.80, position: [-0.06, h * 0.632, -0.18] }
        ]
      },
      {
        part: "rightFingers",
        frame: "rootLocal",
        keys: [{ t: 0.25, shape: "relaxed" }, { t: 2.85, shape: "relaxed" }]
      },
      {
        part: "head",
        frame: "rootLocal",
        keys: [
          { t: 0.35, rotation: [0.05, 0.02, -0.03] },
          { t: 2.80, rotation: [0.05, 0.02, -0.03] }
        ]
      }
    ];
  } else if (gs === "jump") {
    const rootPos = avatarRig.avatar?.scene?.position?.toArray() || [0, 0, 0];
    const rootYaw = avatarRig.avatar?.scene?.rotation?.y || 0;
    const peak = Math.min(0.38, Math.max(0.28, h * 0.22));
    const leftFootRest = avatarRig.legRestFootPositions.get("left")?.toArray() || [-0.1, 0.05, 0];
    const rightFootRest = avatarRig.legRestFootPositions.get("right")?.toArray() || [0.1, 0.05, 0];
    tracks = [
      {
        part: "root",
        frame: "world",
        keys: [
          { t: 0.0, position: [...rootPos], yaw: rootYaw },
          { t: 0.30, position: [rootPos[0], rootPos[1] - h * 0.10, rootPos[2]], yaw: rootYaw },
          { t: 0.48, position: [...rootPos], yaw: rootYaw },
          { t: 0.76, position: [rootPos[0], rootPos[1] + peak, rootPos[2]], yaw: rootYaw },
          { t: 1.04, position: [...rootPos], yaw: rootYaw },
          { t: 1.18, position: [rootPos[0], rootPos[1] - h * 0.07, rootPos[2]], yaw: rootYaw },
          { t: 1.46, position: [...rootPos], yaw: rootYaw }
        ]
      },
      {
        part: "leftFoot",
        frame: "rootLocal",
        keys: [
          { t: 0.0, position: [...leftFootRest] },
          { t: 0.30, position: [leftFootRest[0], leftFootRest[1] + h * 0.10, leftFootRest[2]] },
          { t: 0.76, position: [leftFootRest[0], leftFootRest[1] + peak * 0.42, leftFootRest[2] + 0.06] },
          { t: 1.04, position: [...leftFootRest] },
          { t: 1.18, position: [leftFootRest[0], leftFootRest[1] + h * 0.07, leftFootRest[2]] },
          { t: 1.46, position: [...leftFootRest] }
        ]
      },
      {
        part: "rightFoot",
        frame: "rootLocal",
        keys: [
          { t: 0.0, position: [...rightFootRest] },
          { t: 0.30, position: [rightFootRest[0], rightFootRest[1] + h * 0.10, rightFootRest[2]] },
          { t: 0.76, position: [rightFootRest[0], rightFootRest[1] + peak * 0.42, rightFootRest[2] + 0.06] },
          { t: 1.04, position: [...rightFootRest] },
          { t: 1.18, position: [rightFootRest[0], rightFootRest[1] + h * 0.07, rightFootRest[2]] },
          { t: 1.46, position: [...rightFootRest] }
        ]
      },
      {
        part: "rightHand",
        frame: "rootLocal",
        keys: [
          { t: 0.30, position: [0.24, h * 0.44, 0.08] },
          { t: 0.76, position: [0.28, h * 0.94, -0.18] },
          { t: 1.46, position: [0.20, h * 0.56, -0.10] }
        ]
      },
      {
        part: "leftHand",
        frame: "rootLocal",
        keys: [
          { t: 0.30, position: [-0.24, h * 0.44, 0.08] },
          { t: 0.76, position: [-0.28, h * 0.94, -0.18] },
          { t: 1.46, position: [-0.20, h * 0.56, -0.10] }
        ]
      }
    ];
  } else if (gs === "nod") {
    tracks = [
      {
        part: "head",
        frame: "rootLocal",
        keys: [
          { t: 0.22, rotation: [0.20, 0, 0] },
          { t: 0.48, rotation: [-0.05, 0, 0] },
          { t: 0.72, rotation: [0.16, 0, 0] },
          { t: 1.00, rotation: [0, 0, 0] }
        ]
      },
      {
        part: "rightHand",
        frame: "rootLocal",
        keys: [
          { t: 0.30, position: [0.20, h * 0.64, -0.28] },
          { t: 1.15, position: [0.23, h * 0.66, -0.26] }
        ]
      }
    ];
  } else {
    // Natural conversational hand gesture even for "neutral" / "explain"
    tracks = [
      {
        part: "rightHand",
        frame: "rootLocal",
        keys: [
          { t: 0.35, position: [0.22, h * 0.66, -0.30] },
          { t: 1.00, position: [0.27, h * 0.70, -0.32] },
          { t: 1.65, position: [0.19, h * 0.64, -0.27] }
        ]
      },
      {
        part: "leftHand",
        frame: "rootLocal",
        keys: [
          { t: 0.45, position: [-0.20, h * 0.62, -0.26] },
          { t: 1.25, position: [-0.24, h * 0.65, -0.28] }
        ]
      },
      {
        part: "rightFingers",
        frame: "rootLocal",
        keys: [
          { t: 0.30, shape: "open" },
          { t: 1.00, shape: "pinch" },
          { t: 1.65, shape: "open" }
        ]
      },
      {
        part: "leftFingers",
        frame: "rootLocal",
        keys: [
          { t: 0.45, shape: "open" },
          { t: 1.25, shape: "relaxed" }
        ]
      },
      {
        part: "chest",
        frame: "rootLocal",
        keys: [
          { t: 0.40, rotation: [-0.04, 0.05, 0] },
          { t: 1.30, rotation: [-0.03, -0.04, 0] }
        ]
      }
    ];
  }
  if (tracks.length) {
    const plan = {
      planId: `rt_${Date.now()}`,
      intent: `realtime_${gs}`,
      durationSec: gs === "galileo" ? 3.2 : gs === "think" || gs === "look_up" ? 2.6 : 2.2,
      tracks
    };
    const initialPositions = {};
    for (const part of ["leftHand", "rightHand"]) {
      const pos = avatarRig.getBoneWorldPosition(part);
      if (pos) {
        const local = pos.clone();
        avatarRig.avatar?.scene?.worldToLocal(local);
        initialPositions[part] = local.toArray();
      }
    }
    actionScheduler.enqueue(plan, nowSec + delaySec, initialPositions, {});
  }
}

function playSingleAudioUrlPromise(audioUrl, text, expression, turnId, onStart = null) {
  return new Promise((resolve) => {
    if (turnId !== activeRealtimeTurnId) {
      if (audioUrl) URL.revokeObjectURL(audioUrl);
      return resolve();
    }
    const audio = new Audio(audioUrl);
    audio.volume = masterVolume;
    audio.__objectUrl = audioUrl;
    if (currentAudio) {
      try {
        currentAudio.pause();
        currentAudio.src = "";
        if (currentAudio.__objectUrl) URL.revokeObjectURL(currentAudio.__objectUrl);
      } catch {}
    }
    currentAudio = audio;
    ensureAudioAnalyser(audio);
    const done = () => {
      if (currentAudio === audio) currentAudio = null;
      if (audioUrl) URL.revokeObjectURL(audioUrl);
      resolve();
    };
    audio.onplay = () => {
      if (turnId !== activeRealtimeTurnId) {
        try { audio.pause(); } catch {}
        return done();
      }
      setAutonomousExpression(expression || "neutral");
      $("caption").textContent = stripProsodyMarkup(text);
      onStart?.(audio);
    };
    audio.onended = done;
    audio.onerror = done;
    audio.play().catch(done);
  });
}

async function sendRealtimeStreamingChat(message, engine, priorHistory, turnId, signal, options = {}) {
  const t0 = performance.now();
  const selectedVoice = $("voiceSelect")?.value ?? "fast-neural";
  const allowWebSearch = $("allowWebSearchToggle")?.checked !== false;
  const aiBubble = appendChatBubble("ai", "…", "VRMキャラクター [⚡リアルタイムCLI]");
  let accumulatedText = "";
  rememberInterruptedReply = () => rememberChatMessage("ai", accumulatedText);
  let currentExpression = "neutral";
  let pendingMotionTags = null;
  let pendingTabletCmd = null;
  let motionTriggered = false;
  let firstAudioStarted = false;
  let firstAudioMs = null;
  let firstTokenMs = null;

  const IMPACT_CUE_RE = /ぴょーん|ぴょんっ?|ジャンプ|とうっ|えいっ?|やあっ?|パチン|ぱちん|パチッ|せーのっ?|はいっ|ほらっ|バイバイ|ばいばい|またね|ピース|ウインク|ウィンク|シャキーン|敬礼|ポーズ|実に面白い|見上げて|空/u;
  const IMPACT_GESTURES = new Set(["highfive", "wink", "wink_left", "wink_right", "peace", "look_up", "jump", "galileo"]);

  const maybeTriggerSyncedActions = (sentenceText, audioEl = null, sentenceIndex = 0) => {
    if (pendingTabletCmd) {
      applyCharacterTabletCommand(pendingTabletCmd);
      pendingTabletCmd = null;
    }
    if (!pendingMotionTags || motionTriggered) return;
    const gs = String(pendingMotionTags.gesture || "neutral").toLowerCase();
    const clean = stripProsodyMarkup(sentenceText || "");
    const hasImpactCue = IMPACT_CUE_RE.test(clean);
    const hasLaterCue = ttsQueue.some(q => IMPACT_CUE_RE.test(stripProsodyMarkup(q.text || "")));
    const isLastSentence = streamEnded && ttsQueue.length === 0;

    // If this is a setup sentence (e.g. "よし、じゃあ行くよ！") and the actual execution cue
    // ("せーの、えいっ！") is in a later sentence, wait to fire the gesture on that sentence!
    if (!hasImpactCue && !isLastSentence && (hasLaterCue || (sentenceIndex === 0 && IMPACT_GESTURES.has(gs)))) {
      return;
    }

    const dur = Number.isFinite(audioEl?.duration) && audioEl.duration > 0.2
      ? audioEl.duration
      : estimateSpeechDurationSec(clean);
    const leadUpSec = gs === "jump" ? 0.48 : 0.32;
    const anchor = resolveSpeechActionAnchor(clean, dur, { gesture: gs, leadUpSec });
    const delaySec = anchor.mode !== "default" ? Math.max(0, anchor.actionStartOffsetSec) : 0;
    motionTriggered = true;
    applyRealtimeMotionTags(pendingMotionTags, { delaySec });
  };

  // Pipelined sentence TTS queue: fetches TTS in parallel as each sentence arrives, plays in strict order
  const ttsQueue = [];
  let drainRunning = false;
  let streamEnded = false;
  let playedSentenceCount = 0;
  let resolveAllAudioDone = null;
  const allAudioDonePromise = new Promise((r) => { resolveAllAudioDone = r; });

  const drainAudioQueue = async () => {
    if (drainRunning) return;
    drainRunning = true;
    if (typeof pauseMicForSpeech === "function") pauseMicForSpeech();
    try {
      while (ttsQueue.length > 0) {
        if (turnId !== activeRealtimeTurnId) break;
        const item = ttsQueue.shift();
        const sentenceIdx = playedSentenceCount++;
        const audioUrl = await item.urlPromise;
        if (turnId !== activeRealtimeTurnId) {
          if (audioUrl) URL.revokeObjectURL(audioUrl);
          break;
        }
        if (!firstAudioStarted) {
          firstAudioStarted = true;
          firstAudioMs = performance.now() - t0;
          const ttfaSec = (firstAudioMs / 1000).toFixed(2);
          $("status").textContent = `⚡ リアルタイム発話中（初回発声 ${ttfaSec}s）`;
        }
        if (audioUrl) {
          await playSingleAudioUrlPromise(audioUrl, item.text, item.expression, turnId, (audioEl) => {
            maybeTriggerSyncedActions(item.text, audioEl, sentenceIdx);
          });
        } else {
          maybeTriggerSyncedActions(item.text, null, sentenceIdx);
          await new Promise((res) => {
            playSpokenSpeechWithBrowser(item.text, item.expression);
            setTimeout(res, Math.max(600, estimateSpeechDurationSec(item.text) * 1000));
          });
        }
      }
    } finally {
      drainRunning = false;
      if (turnId !== activeRealtimeTurnId || (streamEnded && ttsQueue.length === 0)) {
        if (turnId === activeRealtimeTurnId) {
          if (pendingMotionTags && !motionTriggered) {
            motionTriggered = true;
            applyRealtimeMotionTags(pendingMotionTags);
          }
          if (pendingTabletCmd) {
            applyCharacterTabletCommand(pendingTabletCmd);
            pendingTabletCmd = null;
          }
          $("caption").textContent = "";
          setAutonomousExpression("neutral");
          if (typeof resumeMicAfterSpeech === "function") resumeMicAfterSpeech();
        }
        resolveAllAudioDone?.();
      }
    }
  };

  const enqueueSentenceTts = (sentenceText, expression) => {
    if (!sentenceText || turnId !== activeRealtimeTurnId) return;
    const urlPromise = selectedVoice === "browser"
      ? Promise.resolve(null)
      : fetchNeuralTtsBlobUrl(sentenceText, selectedVoice).catch(() => null);
    ttsQueue.push({ text: sentenceText, expression, urlPromise });
    void drainAudioQueue();
  };

  const streamPayload = {
    message,
    engine,
    priorHistory,
    allowWebSearch,
    apiKey: getClientGeminiApiKey() || undefined,
    persona: typeof getPersonaSettings === "function" ? getPersonaSettings() : null,
    tablet: characterTablet.getStateSummary(),
    ...(options.youtubeComment ? { youtubeComment: options.youtubeComment } : {}),
    ...(options.touch ? { touch: options.touch } : {})
  };
  let resp = await fetch("/api/chat/stream", {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(streamPayload)
  }).catch(() => null);
  if (!resp || !resp.ok || !resp.body) {
    // Fallback to direct browser/iOS Gemini API streaming when running without Node backend
    resp = await createDirectBrowserChatStream(streamPayload, signal);
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let sseBuffer = "";
  let doneInfo = null;

  const handleSseBlock = (block) => {
    if (turnId !== activeRealtimeTurnId) return;
    let evName = "message";
    let dataLines = [];
    for (const rawLine of block.split(/\r?\n/)) {
      if (rawLine.startsWith("event:")) evName = rawLine.slice(6).trim();
      else if (rawLine.startsWith("data:")) dataLines.push(rawLine.slice(5).trim());
    }
    if (!dataLines.length) return;
    let payload = null;
    try { payload = JSON.parse(dataLines.join("\n")); } catch { return; }

    if (evName === "meta") {
      currentExpression = payload.tags?.expression || "neutral";
      if (firstTokenMs === null && Number.isFinite(payload.ttftMs)) {
        firstTokenMs = payload.ttftMs;
      }
      if (!pendingMotionTags && payload.tags) {
        pendingMotionTags = payload.tags;
      }
      if (aiBubble?.meta) {
        const hitLabel = payload.speculativeHit ? "⚡先読みヒット" : "⚡ストリーム";
        aiBubble.meta.textContent = `VRMキャラクター [${hitLabel} ${(payload.ttftMs / 1000).toFixed(2)}s]`;
      }
    } else if (evName === "delta") {
      accumulatedText += payload.text || "";
      if (aiBubble?.body) {
        aiBubble.body.textContent = stripProsodyMarkup(accumulatedText);
        if (aiBubble.log) aiBubble.log.scrollTop = aiBubble.log.scrollHeight;
      }
    } else if (evName === "sentence") {
      enqueueSentenceTts(payload.text, payload.tags?.expression || currentExpression);
    } else if (evName === "tablet") {
      if (firstAudioStarted) applyCharacterTabletCommand(payload);
      else pendingTabletCmd = payload;
    } else if (evName === "gameAction") {
      if (payload?.action) {
        miniGameDemo?.executeAction(payload.action);
        if ($("gameBridgeStatus")) $("gameBridgeStatus").textContent = `🎮 AI操作実行: ${payload.action}`;
      }
    } else if (evName === "media") {
      characterTablet.showMedia(payload);
      if (characterTablet.visible) {
        characterTablet.update(0.016, avatar, camera, view, performance.now());
        gazeTarget.position.copy(characterTablet.worldPosition);
      }
    } else if (evName === "done") {
      doneInfo = payload;
      if (aiBubble?.meta) {
        const hitLabel = payload.speculativeHit ? "⚡先読みヒット" : "⚡リアルタイムCLI";
        const ttft = Number.isFinite(payload.ttftMs) ? `初動 ${(payload.ttftMs / 1000).toFixed(2)}s` : "";
        aiBubble.meta.textContent = `VRMキャラクター [${hitLabel}${ttft ? " / " + ttft : ""}]`;
      }
      if (payload.fullText && aiBubble?.body) {
        aiBubble.body.textContent = stripProsodyMarkup(payload.fullText);
      }
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (turnId !== activeRealtimeTurnId) {
      try { await reader.cancel(); } catch {}
      break;
    }
    sseBuffer += decoder.decode(value, { stream: true });
    const blocks = sseBuffer.split(/\r?\n\r?\n/);
    sseBuffer = blocks.pop() ?? "";
    for (const block of blocks) {
      if (block.trim()) handleSseBlock(block);
    }
  }
  if (sseBuffer.trim() && turnId === activeRealtimeTurnId) {
    handleSseBlock(sseBuffer);
  }

  streamEnded = true;
  if (!drainRunning && ttsQueue.length === 0) {
    resolveAllAudioDone?.();
  }

  const finalReplyText = (doneInfo?.fullText || accumulatedText || "").trim();
  if (turnId === activeRealtimeTurnId) {
    rememberInterruptedReply = null;
    if (!doneInfo?.fallback) rememberChatMessage("ai", finalReplyText);
  }

  await allAudioDonePromise;
  if (turnId === activeRealtimeTurnId) {
    const totalSec = ((performance.now() - t0) / 1000).toFixed(2);
    const ttftSec = Number.isFinite(doneInfo?.ttftMs ?? firstTokenMs)
      ? ((doneInfo?.ttftMs ?? firstTokenMs) / 1000).toFixed(2)
      : "-";
    const ttfaSec = Number.isFinite(firstAudioMs) ? (firstAudioMs / 1000).toFixed(2) : "-";
    const hitNote = doneInfo?.speculativeHit ? "⚡先読みヒット " : "";
    $("status").textContent = `${hitNote}会話完了（生成初動 ${ttftSec}s / 発声開始 ${ttfaSec}s / 再生終了 ${totalSec}s）`;
  }
}

async function startDanceChoreography(choreo, speechText, engineLabel) {
  if (!danceEngine || !choreo) return;
  const timeline = danceEngine.start(choreo, {
    bpm: choreo.bpm || 128,
    getBeat: () => danceMusic.currentBeat(),
    onEnd: () => {
      danceMusic.stop();
      $("stop").disabled = true;
      $("status").textContent = `ダンス完了 (${choreo.style} / BPM ${choreo.bpm})`;
      if (controlMode === "autonomous" && !chatRequestInFlight) {
        autonomousAgent?.resumeAfterConversation();
      }
    }
  });
  await danceMusic.start({
    bpm: choreo.bpm || 128,
    style: choreo.style || "idol",
    key: choreo.key ?? 0,
    totalBeats: timeline.totalBeats
  });
  danceEngine.startClock = performance.now();
  $("stop").disabled = false;
  $("status").textContent = `ダンス中 [${engineLabel}]: BPM ${choreo.bpm || 128} / ${choreo.style || "idol"} (${choreo.seq?.length || 0}構成)`;
  if (speechText) {
    void playSpokenSpeech(speechText, "happy");
  }
}

let lastTurnUsedMotionPlan = false;

async function sendChatMessage(rawText, options = {}) {
  const message = String(rawText ?? $("chatInput")?.value ?? "").trim();
  if (!message || !avatar) return;
  const engine = $("cliEngine")?.value ?? "fast";
  const allowWebSearch = $("allowWebSearchToggle")?.checked !== false;
  const isTabletDirective = /タブレット|パネル|画面/u.test(message)
    && /動か|移動|ずらし|寄せ|しまっ|片付|閉じ|消し|隠|左|右|上|下|近く|真ん中|中央/u.test(message);
  const travel = controlMode === "autonomous" && !options.touch && !isTabletDirective ? requestedTravel(message) : null;
  const requestedAction = !options.touch && !isTabletDirective ? requestedBodyAction(message, avatarRig) : null;
  const localRaise = requestedAction?.kind === "raise" && controlMode === "autonomous";
  const wantsCameraVision = Boolean(cameraAllowed && /これ見|カメラ|映っ|何を持|見せる/u.test(message));
  const isMotionFollowUp = lastTurnUsedMotionPlan && /もっかい|もう一回|もう1回|もういちど|もう一度|さっきの|今の|もうちょっと|もっと上|もっと高|もっと低|やり直|アンコール|お願い/u.test(message);
  const needsMotionPlan = !options.touch && !isTabletDirective && (travel || requestedAction || wantsCameraVision || isMotionFollowUp || /ポーズ|まね|真似|モノマネ|ものまね|ガリレオ|実に面白い|湯川|ジョジョ|シェー|考える人|ロダン|構え|敬礼|けいれい|ガッツ|腕を組|腕組み|万歳|バンザイ|お辞儀|おじぎ|伸び|ストレッチ|やってみて|実演|再現|表現して|ウインク|ういんく|ウィンク|\bwink\b|ピース|チョキ|グーパー|ぐーぱー|サムズアップ|触|さわ|指|ひざ|膝|歩|移動|走|踊|ダンス|ジャンプ|跳|飛んで|回転|回って|座|立って|立ち上|手を|足を|動いて|戻って|秒|\b(?:walk|jump|dance|run|spin|pose|salute)\b|(?:jump|dance)して/iu.test(message));
  lastTurnUsedMotionPlan = Boolean(needsMotionPlan);
  const useRealtimeStream = controlMode === "autonomous"
    && (engine === "fast" || engine === "gemini") && !needsMotionPlan;

  clearTimeout(speculateDebounceTimer);
  lastSpeculatedText = "";
  rememberInterruptedReply?.();
  rememberInterruptedReply = null;
  if (activeRealtimeAbort) {
    try { activeRealtimeAbort.abort(); } catch {}
    activeRealtimeAbort = null;
  }
  const turnId = ++activeRealtimeTurnId;

  autonomousAgent?.markUserInteraction();
  chatRequestInFlight = true;
  if (audioCtx?.state === "suspended") void audioCtx.resume().catch(() => {});
  const inputEl = $("chatInput");
  if (inputEl && !options.touch) inputEl.value = "";

  if (controlMode === "autonomous") {
    autonomousAgent?.suspendForConversation();
    actionScheduler?.stop();
    locomotionController?.stopWalking();
  }
  stop(options.touch ? `👆 ${options.touch.partJa} に反応しています…` : "相手の話を聞いています…");

  const userLabel = options.touch
    ? "タッチ操作"
    : options.youtubeComment
    ? `📺 YouTube: ${options.youtubeComment.author}${options.youtubeComment.superchat ? ` (${options.youtubeComment.superchat})` : ""}`
    : options.isGameEvent
    ? "🎮 ゲーム状況"
    : "あなた";
  const userDisplay = options.touch ? `👆 ${options.touch.partJa} をタッチ` : message;
  appendChatBubble("user", userDisplay, userLabel);
  const priorHistory = chatHistory.slice();
  rememberChatMessage("user", message);

  if (!useRealtimeStream && typeof pauseMicForSpeech === "function") pauseMicForSpeech();
  if ($("chatSend")) $("chatSend").disabled = !useRealtimeStream;
  if ($("stop")) $("stop").disabled = false;
  $("status").textContent = options.touch
    ? `👆 ${options.touch.partJa} への反応を生成中…`
    : (useRealtimeStream ? "応答を生成しています…" : "AIが返答と動作を計画しています…");

  const chatAbort = new AbortController();
  activeRealtimeAbort = chatAbort;
  const chatTimeout = setTimeout(() => chatAbort.abort(), 25000);
  try {
    if (useRealtimeStream) {
      await sendRealtimeStreamingChat(message, engine, priorHistory, turnId, chatAbort.signal, options);
      return;
    }
    const capturedCameraImage = typeof captureCameraFrameBase64 === "function"
      ? captureCameraFrameBase64(message)
      : null;
    // Start the substantive chat request while the quick acknowledgement is
    // being prepared. Previously /api/react completed before /api/chat even
    // started, adding avoidable serial latency to every autonomous reply.
    const autonomousReplyPromise = travel
      ? Promise.resolve({ response: { ok: true }, data: { engine: "ローカル動作", lines: [
        { text: "うん、少し動いてみるね。", gesture: "neutral", durationSec: 2.2 },
        { text: "ここでどうかな？", gesture: "question", durationSec: 2 }
      ] } })
      : localRaise
      ? Promise.resolve({ response: { ok: true }, data: { engine: "ローカル動作", lines: [
        { text: "うん。", gesture: "neutral", speechTiming: "before" }
      ] } })
      : controlMode === "autonomous"
      ? (async () => {
          const chatPayload = {
            message,
            engine,
            priorHistory,
            previousDance,
            allowWebSearch,
            apiKey: getClientGeminiApiKey() || undefined,
            persona: typeof getPersonaSettings === "function" ? getPersonaSettings() : null,
            ...(options.youtubeComment ? { youtubeComment: options.youtubeComment } : {}),
            ...(options.touch ? { touch: options.touch } : {}),
            ...(requestedAction?.compact ? { motionCue: {
              kind: requestedAction.kind, side: requestedAction.side,
              shape: requestedAction.shape,
              landmark: requestedAction.landmark, hold: requestedAction.hold
            } } : {}),
            listener: listenerSettings(),
            ...(capturedCameraImage ? { imageBase64: capturedCameraImage } : {}),
            worldState: worldState ? {
              avatar: {
                height: avatarRig?.height || 1.65,
                restFeet: {
                  left: avatarRig?.legRestFootPositions.get("left")?.toArray(),
                  right: avatarRig?.legRestFootPositions.get("right")?.toArray()
                },
                root: {
                  position: avatarRig?.avatar?.scene?.position?.toArray() || [0, 0, 0],
                  yawRad: avatarRig?.avatar?.scene?.rotation?.y || 0
                }
              }
            } : null
          };
          try {
            const response = await fetch("/api/chat", {
              method: "POST",
              signal: chatAbort.signal,
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(chatPayload)
            });
            if (response.ok) return { response, data: await response.json() };
          } catch {}
          // iOS / static standalone fallback
          const directData = await handleDirectBrowserChat(chatPayload, chatAbort.signal);
          return { response: { ok: true }, data: directData };
        })()
      : null;
    let ackFired = false;
    const slowAckTimer = needsMotionPlan ? null : setTimeout(() => {
      if (ackFired) return;
      ackFired = true;
      playChatAcknowledgement("うん、聞いてるよ。");
      queueListeningAcknowledgement();
    }, 650);

    if (controlMode === "autonomous") {
      const { response: replyResponse, data: replyData } = await autonomousReplyPromise;
      if (turnId !== activeRealtimeTurnId) return;
      ackFired = true;
      clearTimeout(slowAckTimer);
      if (!replyResponse.ok || !replyData.lines?.length) throw new Error(replyData.error || "AI応答の取得に失敗しました。");
      if (needsMotionPlan && replyData.engine === "local-fallback") {
        throw new Error(replyData.note || "AIの動作計画を取得できませんでした。");
      }
      if (replyData.danceSteps) previousDance = replyData.danceSteps;
      const engineLabel = replyData.engine === "local-dance" ? "ローカル即興"
        : replyData.engine === "codex" ? "Codex CLI" : replyData.engine === "gemini-fast" ? "Gemini Flash" : replyData.engine || "AI";
      if (replyData.media?.items?.length) characterTablet.showMedia(replyData.media);
      if (replyData.danceChoreography) {
        const replyText = replyData.lines[0]?.text || "いくよー！見ててね！";
        if ($("script")) $("script").value = JSON.stringify(replyData.danceChoreography, null, 2);
        appendChatBubble("ai", replyText, `VRMキャラクター [${engineLabel}]`);
        rememberChatMessage("ai", replyText);
        await startDanceChoreography(replyData.danceChoreography, replyText, engineLabel);
        return;
      }
      const rawReply = JSON.stringify(replyData.lines, null, 2);
      if ($("script")) $("script").value = rawReply;
      const replyLines = parseScript(rawReply, { listenerDistance: listenerSettings().distance });
      const fullReplyText = replyLines.map(line => line.text).join(" ");
      stop("返答に合わせて時間付き全身軌道を準備しています…");
      actionScheduler?.stop();
      appendChatBubble("ai", fullReplyText, `VRMキャラクター [${engineLabel}]`);
      rememberChatMessage("ai", fullReplyText);
      if (travel) {
        Object.assign(replyLines[0], {
          travelLocal: travel,
          speechBeforeTravel: true,
          locomotion: /歩|あるい/u.test(message) ? "walk" : "step"
        });
        replyLines[1].speechAfterArrival = true;
      }
      const plan = await playLinesInAutonomousMode(replyLines, requestedAction, () => turnId === activeRealtimeTurnId);
      if (!plan) throw new Error("会話に合わせた時間付き軌道を作成できませんでした。");
      $("stop").disabled = false;
      const planningTime = Number.isFinite(replyData.latencyMs) ? `（AI応答 ${(replyData.latencyMs / 1000).toFixed(2)}秒）` : "";
      const sourceLabel = (plan.intent || plan.planId) + planningTime;
      if ($("chatSend")) $("chatSend").disabled = true;
      $("status").textContent = `返答・全身軌道を実行中: ${sourceLabel}`;
      const completion = await autonomousAgent.waitForPlanCompletion(plan.planId);
      if (!completion.completed) throw new Error("動作計画が完了前に中断されました。");
      const misses = (autonomousAgent.lastUnreachableReport || []).filter(item =>
        (Number(item.errorDist) || 0) > 0.01 || (Number(item.targetError) || 0) > 0.04);
      const trajectorySamples = (worldState?.lastTrajectorySamples || []).filter(sample => sample.planId === plan.planId);
      const measuredErrors = [
        ...misses.map(item => ({ part: item.part, targetError: Number(item.targetError ?? item.errorDist) || 0 })),
        ...trajectorySamples.map(sample => ({ part: sample.part, targetError: Number(sample.targetError) || 0 }))
      ];
      const contacts = trajectorySamples.filter(sample => Number.isFinite(sample.contactError));
      if (contacts.length) {
        const contact = contacts.reduce((best, item) => item.contactError < best.contactError ? item : best);
        const label = avatarRig.bodyCalibration?.points[contact.contactLandmark]?.labelJa ?? contact.contactLandmark;
        $("status").textContent = `動作完了 · ${label}までの指先の最小誤差 ${(contact.contactError * 100).toFixed(1)}cm`;
      } else if (measuredErrors.some(item => item.targetError > 0.04)) {
        const worstError = measuredErrors.reduce((worst, item) => item.targetError > worst.targetError ? item : worst,
          { part: "手先", targetError: 0 });
        const worstSample = trajectorySamples.reduce((worst, sample) =>
          sample.targetError > (worst?.targetError ?? -1) ? sample : worst, null);
        const projectedError = Number(worstSample?.projectedTargetError);
        $("status").textContent = `軌道完了・手先目標${trajectorySamples.length}点、要求誤差 ${(worstError.targetError * 100).toFixed(1)}cm (${worstError.part})`
          + (Number.isFinite(projectedError) ? ` / IK誤差 ${(projectedError * 100).toFixed(1)}cm` : "");
      } else {
        const peakError = Math.max(0, ...measuredErrors.map(item => item.targetError));
        $("status").textContent = trajectorySamples.length
          ? `会話・全身軌道完了: ${sourceLabel}（手先目標${trajectorySamples.length}点、最大誤差 ${(peakError * 100).toFixed(1)}cm）`
          : `会話・全身軌道完了: ${sourceLabel}（手先目標の計測点なし）`;
      }
    } else {
      ackFired = true;
      clearTimeout(slowAckTimer);
      const resp = await fetch("/api/chat", {
        method: "POST",
        signal: chatAbort.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message,
          engine,
          priorHistory,
          previousDance,
          allowWebSearch,
          ...(options.touch ? { touch: options.touch } : {}),
          avatarProfile,
          listener: listenerSettings()
        })
      });
      const data = await resp.json();
      if (turnId !== activeRealtimeTurnId) return;
      if (!resp.ok || !data.lines?.length) {
        throw new Error(data.error || "AI応答の取得に失敗しました。");
      }
      if (data.media?.items?.length) characterTablet.showMedia(data.media);
      if (data.danceSteps) previousDance = data.danceSteps;
      if (data.danceChoreography) {
        const replyText = data.lines[0]?.text || "いくよー！見ててね！";
        if ($("script")) $("script").value = JSON.stringify(data.danceChoreography, null, 2);
        appendChatBubble("ai", replyText, `VRMキャラクター [${data.engine || "AI"}]`);
        rememberChatMessage("ai", replyText);
        await startDanceChoreography(data.danceChoreography, replyText, data.engine || "AI");
        return;
      }
      const rawScriptJson = JSON.stringify(data.lines, null, 2);
      if ($("script")) $("script").value = rawScriptJson;
      const parsedLines = parseScript(rawScriptJson, { listenerDistance: listenerSettings().distance });
      const fullReplyText = parsedLines.map(l => l.text).join(" ");
      const latencySec = data.latencyMs ? (data.latencyMs / 1000).toFixed(1) + "s" : "";
      const badge = `${data.engine === "local-dance" ? "ローカル動作" : data.engine === "codex" ? "Codex CLI" : data.engine === "gemini-fast" ? "Gemini Flash" : data.engine === "gemini-fallback" ? "Gemini Flash (fallback)" : data.engine === "fast-gemini" ? "Fast Agent" : data.engine === "codex-fallback" ? "Fast Agent (fallback)" : "Gemini CLI"}${latencySec ? " (" + latencySec + ")" : ""}`;
      appendChatBubble("ai", fullReplyText, `VRMキャラクター [${badge}]`);
      rememberChatMessage("ai", fullReplyText);
      if (data.note) $("status").textContent = data.note;
      stop("返答に合わせて動いています…");
      if ($("chatSend")) $("chatSend").disabled = true;
      await playLines(parsedLines, { resetPosition: false });
    }
  } catch (err) {
    if (turnId !== activeRealtimeTurnId) {
      // Interrupted cleanly by a newer user turn (Barge-in)
      return;
    }
    if (controlMode === "autonomous") actionScheduler?.stop();
    $("status").textContent = err?.name === "AbortError"
      ? "AIの応答がタイムアウトしました。"
      : err.message || "AIの応答を取得できませんでした。";
  } finally {
    clearTimeout(chatTimeout);
    if (turnId === activeRealtimeTurnId) {
      rememberInterruptedReply = null;
      if (activeRealtimeAbort === chatAbort) activeRealtimeAbort = null;
      if (controlMode === "autonomous" && !danceEngine?.active) autonomousAgent?.resumeAfterConversation();
      chatRequestInFlight = false;
      if (controlMode === "autonomous" && !danceEngine?.active) $("stop").disabled = true;
      if ($("chatSend")) $("chatSend").disabled = !avatar;
      if (typeof resumeMicAfterSpeech === "function") resumeMicAfterSpeech();
    }
  }
}

if ($("chatSend")) {
  $("chatSend").onclick = () => void sendChatMessage();
}
if ($("chatInput")) {
  $("chatInput").addEventListener("input", () => {
    lastUserTypingAt = performance.now();
    // Speculative background CLI pre-generation while user is still typing!
    scheduleSpeculativeGeneration($("chatInput").value, 300);
  });
  $("chatInput").addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      void sendChatMessage();
    }
  });
}
for (const chip of document.querySelectorAll(".chip[data-say]")) {
  chip.addEventListener("click", () => {
    const text = chip.getAttribute("data-say");
    if (text) void sendChatMessage(text);
  });
}

// 音声入力（VAD + MediaRecorder + 1-hop /api/chat/voice-stream 直接音声対話）
let lastInterimNodAt = 0;

async function sendDirectVoiceStream({ audioBase64, mimeType }) {
  if (!avatar || !audioBase64) return;
  const t0 = performance.now();
  const selectedVoice = $("voiceSelect")?.value ?? "fast-neural";
  const allowWebSearch = $("allowWebSearchToggle")?.checked !== false;

  rememberInterruptedReply?.();
  rememberInterruptedReply = null;
  if (activeRealtimeAbort) {
    try { activeRealtimeAbort.abort(); } catch {}
    activeRealtimeAbort = null;
  }
  const turnId = ++activeRealtimeTurnId;
  const chatAbort = new AbortController();
  activeRealtimeAbort = chatAbort;
  const chatTimeout = setTimeout(() => chatAbort.abort(), 22000);

  autonomousAgent?.markUserInteraction();
  chatRequestInFlight = true;
  if (audioCtx?.state === "suspended") void audioCtx.resume().catch(() => {});
  if (controlMode === "autonomous") {
    autonomousAgent?.suspendForConversation();
    actionScheduler?.stop();
    locomotionController?.stopWalking();
  }
  pauseMicForSpeech();
  if ($("stop")) $("stop").disabled = false;
  $("status").textContent = "⚡ 音声を直接聞いて返答中…";

  let userBubble = null;
  let aiBubble = null;
  let accumulatedText = "";
  let userTranscript = "";
  let currentExpression = "neutral";
  let pendingMotionTags = null;
  let pendingTabletCmd = null;
  let motionTriggered = false;
  let firstAudioStarted = false;
  let firstAudioMs = null;
  let firstTokenMs = null;
  let wasSilence = false;

  const ttsQueue = [];
  let drainRunning = false;
  let streamEnded = false;
  let resolveAllAudioDone = null;
  const allAudioDonePromise = new Promise(r => { resolveAllAudioDone = r; });

  const drainAudioQueue = async () => {
    if (drainRunning) return;
    drainRunning = true;
    try {
      while (ttsQueue.length > 0) {
        if (turnId !== activeRealtimeTurnId) break;
        const item = ttsQueue.shift();
        const audioUrl = await item.urlPromise;
        if (turnId !== activeRealtimeTurnId) {
          if (audioUrl) URL.revokeObjectURL(audioUrl);
          break;
        }
        if (!firstAudioStarted) {
          firstAudioStarted = true;
          firstAudioMs = performance.now() - t0;
          $("status").textContent = `⚡ 直接音声応答中（初回発声 ${(firstAudioMs / 1000).toFixed(2)}s）`;
        }
        const triggerSync = (audioEl = null) => {
          if (pendingTabletCmd) {
            applyCharacterTabletCommand(pendingTabletCmd);
            pendingTabletCmd = null;
          }
          if (pendingMotionTags && !motionTriggered) {
            const gs = String(pendingMotionTags.gesture || "neutral").toLowerCase();
            const clean = stripProsodyMarkup(item.text || "");
            const dur = Number.isFinite(audioEl?.duration) && audioEl.duration > 0.2
              ? audioEl.duration
              : estimateSpeechDurationSec(clean);
            const anchor = resolveSpeechActionAnchor(clean, dur, {
              gesture: gs,
              leadUpSec: gs === "jump" ? 0.48 : 0.32
            });
            const delaySec = anchor.mode !== "default" ? Math.max(0, anchor.actionStartOffsetSec) : 0;
            motionTriggered = true;
            applyRealtimeMotionTags(pendingMotionTags, { delaySec });
          }
        };
        if (audioUrl) {
          await playSingleAudioUrlPromise(audioUrl, item.text, item.expression, turnId, triggerSync);
        } else {
          triggerSync();
          await new Promise(res => {
            playSpokenSpeechWithBrowser(item.text, item.expression);
            setTimeout(res, Math.max(600, estimateSpeechDurationSec(item.text) * 1000));
          });
        }
      }
    } finally {
      drainRunning = false;
      if (turnId !== activeRealtimeTurnId || (streamEnded && ttsQueue.length === 0)) {
        if (turnId === activeRealtimeTurnId) {
          $("caption").textContent = "";
          setAutonomousExpression("neutral");
        }
        resolveAllAudioDone?.();
      }
    }
  };

  const enqueueSentenceTts = (sentenceText, expression) => {
    if (!sentenceText || turnId !== activeRealtimeTurnId) return;
    const urlPromise = selectedVoice === "browser"
      ? Promise.resolve(null)
      : fetchNeuralTtsBlobUrl(sentenceText, selectedVoice).catch(() => null);
    ttsQueue.push({ text: sentenceText, expression, urlPromise });
    void drainAudioQueue();
  };

  try {
    const voicePayload = {
      audioBase64,
      mimeType,
      apiKey: getClientGeminiApiKey() || undefined,
      priorHistory: chatHistory.slice(),
      allowWebSearch,
      tablet: characterTablet.getStateSummary()
    };
    let resp = await fetch("/api/chat/voice-stream", {
      method: "POST",
      signal: chatAbort.signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(voicePayload)
    }).catch(() => null);
    if (!resp || !resp.ok || !resp.body) {
      resp = await createDirectBrowserVoiceStream(voicePayload, chatAbort.signal);
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let sseBuffer = "";
    let doneInfo = null;

    const handleBlock = (block) => {
      if (turnId !== activeRealtimeTurnId) return;
      let evName = "message";
      const dataLines = [];
      for (const rawLine of block.split(/\r?\n/)) {
        if (rawLine.startsWith("event:")) evName = rawLine.slice(6).trim();
        else if (rawLine.startsWith("data:")) dataLines.push(rawLine.slice(5).trim());
      }
      if (!dataLines.length) return;
      let payload;
      try { payload = JSON.parse(dataLines.join("\n")); } catch { return; }

      if (evName === "silence") {
        wasSilence = true;
      } else if (evName === "transcript") {
        userTranscript = payload.text || "";
        if (userTranscript) {
          if ($("chatInput")) $("chatInput").value = "";
          userBubble = appendChatBubble("user", userTranscript, "あなた (音声)");
          rememberChatMessage("user", userTranscript);
        }
      } else if (evName === "meta") {
        currentExpression = payload.tags?.expression || "neutral";
        if (firstTokenMs === null && Number.isFinite(payload.ttftMs)) firstTokenMs = payload.ttftMs;
        if (!pendingMotionTags && payload.tags) pendingMotionTags = payload.tags;
        if (!aiBubble) aiBubble = appendChatBubble("ai", "…", "VRMキャラクター [⚡直接音声]");
      } else if (evName === "delta") {
        if (!aiBubble) aiBubble = appendChatBubble("ai", "…", "VRMキャラクター [⚡直接音声]");
        accumulatedText += payload.text || "";
        if (aiBubble?.body) {
          aiBubble.body.textContent = stripProsodyMarkup(accumulatedText);
          if (aiBubble.log) aiBubble.log.scrollTop = aiBubble.log.scrollHeight;
        }
      } else if (evName === "sentence") {
        enqueueSentenceTts(payload.text, payload.tags?.expression || currentExpression);
      } else if (evName === "tablet") {
        if (firstAudioStarted) applyCharacterTabletCommand(payload);
        else pendingTabletCmd = payload;
      } else if (evName === "media") {
        characterTablet.showMedia(payload);
      } else if (evName === "done") {
        doneInfo = payload;
        if (payload.fullText && aiBubble?.body) {
          aiBubble.body.textContent = stripProsodyMarkup(payload.fullText);
        }
      }
    };

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (turnId !== activeRealtimeTurnId) {
        try { await reader.cancel(); } catch {}
        break;
      }
      sseBuffer += decoder.decode(value, { stream: true });
      const blocks = sseBuffer.split(/\r?\n\r?\n/);
      sseBuffer = blocks.pop() ?? "";
      for (const b of blocks) if (b.trim()) handleBlock(b);
    }
    if (sseBuffer.trim() && turnId === activeRealtimeTurnId) handleBlock(sseBuffer);

    streamEnded = true;
    if (!drainRunning && ttsQueue.length === 0) resolveAllAudioDone?.();

    const finalReply = (doneInfo?.fullText || accumulatedText || "").trim();
    if (turnId === activeRealtimeTurnId && finalReply && !wasSilence) {
      rememberChatMessage("ai", finalReply);
    }
    await allAudioDonePromise;
    if (turnId === activeRealtimeTurnId) {
      if (wasSilence) {
        $("status").textContent = "🎙️ 待機中：そのまま話しかけてください…";
      } else {
        const ttfa = Number.isFinite(firstAudioMs) ? `${(firstAudioMs / 1000).toFixed(2)}s` : "-";
        $("status").textContent = `⚡ 直接音声対話完了（初回発声 ${ttfa}）`;
      }
    }
  } catch (err) {
    if (err.name !== "AbortError" && turnId === activeRealtimeTurnId) {
      $("status").textContent = `音声対話エラー: ${err.message}`;
    }
  } finally {
    clearTimeout(chatTimeout);
    if (activeRealtimeAbort === chatAbort) activeRealtimeAbort = null;
    if (turnId === activeRealtimeTurnId) {
      chatRequestInFlight = false;
      if ($("stop") && !danceEngine?.active) $("stop").disabled = true;
      autonomousAgent?.resumeAfterConversation();
      resumeMicAfterSpeech();
    }
  }
}

const voiceMic = new VoiceMicController({
  isBusy: () => Boolean(chatRequestInFlight || currentAudio || synth?.speaking),
  onStatus: (msg) => {
    if ($("status")) $("status").textContent = msg;
  },
  onListeningChange: (active, phase) => {
    const btn = $("chatMic");
    if (!btn) return;
    if (!active) {
      btn.classList.remove("mic-active");
      btn.textContent = "🎤";
      return;
    }
    btn.classList.add("mic-active");
    if (phase === "speaking") btn.textContent = "🗣️ 聞き取り中";
    else if (phase === "transcribing") btn.textContent = "📝 認識中…";
    else if (phase === "paused") btn.textContent = "🔊 応答中";
    else btn.textContent = "🛑 待機中";
  },
  onSpeechStart: () => {
    const tNow = performance.now();
    if (tNow - lastInterimNodAt > 1400 && controlMode === "autonomous" && !actionScheduler?.currentPlan) {
      lastInterimNodAt = tNow;
      queueListeningAcknowledgement();
    }
  },
  onTranscript: (text) => {
    if ($("chatInput")) $("chatInput").value = text;
    void sendChatMessage(text);
  }
});

function pauseMicForSpeech() {
  voiceMic.pauseForTts();
}

function resumeMicAfterSpeech() {
  voiceMic.resumeAfterTts();
}

if ($("chatMic")) {
  $("chatMic").onclick = async () => {
    try {
      if (audioCtx && audioCtx.state === "suspended") await audioCtx.resume();
    } catch {}
    if (voiceMic.active) {
      voiceMic.stop();
    } else {
      await voiceMic.start();
    }
  };
}

$("stop").onclick = () => {
  activeRealtimeTurnId++;
  activeRealtimeAbort?.abort();
  activeRealtimeAbort = null;
  chatRequestInFlight = false;
  actionScheduler?.stop();
  locomotionController?.stopWalking();
  stop();
  autonomousAgent?.resumeAfterConversation();
  resumeMicAfterSpeech();
};
if ($("demo")) $("demo").onclick = () => { if ($("script")) $("script").value = JSON.stringify(demo, null, 2); };
if ($("copy")) {
  $("copy").onclick = async () => {
    try {
      await navigator.clipboard.writeText(promptForScene(avatarProfile, listenerSettings()));
      $("status").textContent = "プロンプトをコピーしました。";
    } catch {
      $("status").textContent = "コピーできませんでした。";
    }
  };
}

// ---------------------------------------------------------------------------
// 自律身体制御 / 開発用テストUI (Phase 1)
// ---------------------------------------------------------------------------
function updateWorldStateUI() {
  if (!worldState || !$("worldStatePreview") || !$("autonomousDevPanel")?.open) return;
  const isSpeakingNow = Boolean(currentAudio || synth?.speaking);
  const state = worldState.capture({
    isSpeaking: isSpeakingNow,
    activeUtterance: active?.text || null,
    currentPose: controlMode === "autonomous" ? "manual_target_control" : "legacy_speech",
    lastResult: autonomousAgent?.lastUnreachableReport ? "unreachable" : "success",
    lastUnreachableReport: autonomousAgent?.lastUnreachableReport
  });
  state.feedback.armTracking = latestArmTracking;
  $("worldStatePreview").textContent = JSON.stringify(state, null, 2);
}

const controlModeSelect = $("controlModeSelect");
const autonomousDevPanel = $("autonomousDevPanel");
const autoLoopOption = $("autoLoopOption");
if (autoLoopOption) autoLoopOption.style.display = controlMode === "autonomous" ? "flex" : "none";
if (autonomousDevPanel) {
  autonomousDevPanel.style.display = (controlMode === "autonomous") ? "block" : "none";
}
if (controlModeSelect) {
  controlModeSelect.onchange = () => {
    controlMode = controlModeSelect.value;
    if (autoLoopOption) autoLoopOption.style.display = controlMode === "autonomous" ? "flex" : "none";
    if (autonomousDevPanel) {
      autonomousDevPanel.style.display = (controlMode === "autonomous") ? "block" : "none";
    }
    if (controlMode === "autonomous") {
      $("status").textContent = "自律身体モードに切り替えました。";
      actionScheduler?.stop();
      manualController?.clearTarget();
      if (avatarRig) avatarRig.resetToRestPose();
      locomotionController?.syncFromAvatar();
      const autoLoopToggle = $("autoAgentLoopToggle");
      if (autoLoopToggle) autoLoopToggle.checked = false;
      autonomousAgent?.setAutoLoop(false);
      if ($("fullAutoRealtimeBtn")) {
        $("fullAutoRealtimeBtn").textContent = "🤖 AI全自動モード: OFF";
        $("fullAutoRealtimeBtn").style.background = "";
      }
    } else {
      $("status").textContent = "通常モード（Legacy）に切り替えました。";
      autonomousAgent?.setAutoLoop(false);
      autonomousAgent?.cancelPlanWaiters();
      const autoLoopToggle = $("autoAgentLoopToggle");
      if (autoLoopToggle) autoLoopToggle.checked = false;
      if ($("fullAutoRealtimeBtn")) {
        $("fullAutoRealtimeBtn").textContent = "🤖 AI全自動モード: OFF";
        $("fullAutoRealtimeBtn").style.background = "";
      }
      actionScheduler?.stop();
      if (manualController) manualController.clearTarget();
      if (avatar?.scene) {
        rootOffset.copy(avatar.scene.position);
        motor.autonomousPosition[0] = rootOffset.x;
        motor.autonomousPosition[2] = rootOffset.z;
        locomotionController?.syncFromAvatar();
      }
    }
  };
}

function showAutoStatus(msg, isError = false) {
  const el = $("autoStatusMsg");
  if (el) {
    el.textContent = msg;
    el.style.color = isError ? "#ff7788" : "#78f3c8";
  }
}

if ($("autoApplyRight")) {
  $("autoApplyRight").onclick = () => {
    if (!manualController) {
      showAutoStatus("モデルがまだ読み込まれていません", true);
      return;
    }
    const frame = $("autoRightFrame").value;
    const x = parseFloat($("autoRightX").value);
    const y = parseFloat($("autoRightY").value);
    const z = parseFloat($("autoRightZ").value);
    const ok = manualController.setTarget("rightHand", { position: [x, y, z], frame, blend: 1.0 });
    if (ok) {
      showAutoStatus(`右手目標を設定: [${x}, ${y}, ${z}] (${frame})`);
    } else {
      showAutoStatus("右手目標の数値が無効または制限範囲外です", true);
    }
  };
}

if ($("autoTouchHeadRight")) {
  $("autoTouchHeadRight").onclick = () => {
    if (!manualController || !avatarRig) return;
    const headPos = new THREE.Vector3();
    avatarRig.getBoneWorldPosition("head", headPos);
    $("autoRightFrame").value = "rootLocal";
    $("autoRightX").value = 0.20;
    $("autoRightY").value = 1.35;
    $("autoRightZ").value = -0.15;
    manualController.setTarget("rightHand", { position: [0.20, 1.35, -0.15], frame: "rootLocal", blend: 1.0 });
    showAutoStatus("右手を頭部目標位置へ移動中");
  };
}

if ($("autoWaveRight")) {
  $("autoWaveRight").onclick = () => {
    if (!manualController) return;
    $("autoRightFrame").value = "rootLocal";
    $("autoRightX").value = 0.35;
    $("autoRightY").value = 1.45;
    $("autoRightZ").value = -0.20;
    manualController.setTarget("rightHand", { position: [0.35, 1.45, -0.20], frame: "rootLocal", blend: 1.0 });
    showAutoStatus("右手を挙手位置へ移動中");
  };
}

if ($("autoClearRight")) {
  $("autoClearRight").onclick = () => {
    if (manualController) manualController.clearTarget("rightHand");
    showAutoStatus("右手の目標をクリアしました（自然姿勢へ復帰）");
  };
}

if ($("autoApplyLeft")) {
  $("autoApplyLeft").onclick = () => {
    if (!manualController) {
      showAutoStatus("モデルがまだ読み込まれていません", true);
      return;
    }
    const frame = $("autoLeftFrame").value;
    const x = parseFloat($("autoLeftX").value);
    const y = parseFloat($("autoLeftY").value);
    const z = parseFloat($("autoLeftZ").value);
    const ok = manualController.setTarget("leftHand", { position: [x, y, z], frame, blend: 1.0 });
    if (ok) {
      showAutoStatus(`左手目標を設定: [${x}, ${y}, ${z}] (${frame})`);
    } else {
      showAutoStatus("左手目標の数値が無効または制限範囲外です", true);
    }
  };
}

if ($("autoTouchChestLeft")) {
  $("autoTouchChestLeft").onclick = () => {
    if (!manualController) return;
    $("autoLeftFrame").value = "rootLocal";
    $("autoLeftX").value = -0.15;
    $("autoLeftY").value = 1.05;
    $("autoLeftZ").value = -0.20;
    manualController.setTarget("leftHand", { position: [-0.15, 1.05, -0.20], frame: "rootLocal", blend: 1.0 });
    showAutoStatus("左手を胸元目標位置へ移動中");
  };
}

if ($("autoClearLeft")) {
  $("autoClearLeft").onclick = () => {
    if (manualController) manualController.clearTarget("leftHand");
    showAutoStatus("左手の目標をクリアしました（自然姿勢へ復帰）");
  };
}

function setAutonomousExpression(expression = "neutral") {
  const allowed = ["happy", "surprised", "sad", "relaxed", "winkLeft", "winkRight"];
  autonomousExpressionName = allowed.includes(expression) ? expression : "neutral";
  const weightMap = {
    neutral: 0,
    relaxed: 0.25,
    surprised: 0.36,
    sad: 0.36,
    happy: 0.42,
    winkLeft: 0.90,
    winkRight: 0.90
  };
  autonomousExpressionWeight = weightMap[autonomousExpressionName] ?? 0;
}

async function playSpokenSpeech(text, expression = "neutral", preloadedAudioUrl = null, waitForEnd = false) {
  if (!text) return;
  finishSynchronizedSpeech?.();
  let finish;
  const completion = waitForEnd ? new Promise(resolve => {
    finish = () => {
      if (finishSynchronizedSpeech === finish) finishSynchronizedSpeech = null;
      resolve();
    };
    finishSynchronizedSpeech = finish;
  }) : undefined;
  const speechVersion = ++spokenSpeechVersion;
  chatAcknowledgementVersion++;
  const previousAudio = currentAudio;
  if (previousAudio) {
    const objectUrl = previousAudio.__objectUrl;
    try {
      previousAudio.pause();
      previousAudio.src = "";
    } catch {}
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    currentAudio = null;
  }
  synth?.cancel();
  setAutonomousExpression("neutral");
  let requestedAudio = null;
  const selectedVoice = $("voiceSelect")?.value ?? "fast-neural";
  try {
    if (selectedVoice !== "browser") {
      const audioUrl = preloadedAudioUrl || await fetchNeuralTtsBlobUrl(text, selectedVoice);
      if (speechVersion !== spokenSpeechVersion) {
        URL.revokeObjectURL(audioUrl);
        return;
      }
      const audio = new Audio(audioUrl);
      requestedAudio = audio;
      audio.__objectUrl = audioUrl;
      currentAudio = audio;
      ensureAudioAnalyser(audio);
      audio.onplay = () => {
        if (speechVersion !== spokenSpeechVersion) {
          audio.pause();
          return;
        }
        setAutonomousExpression(expression);
        $("caption").textContent = stripProsodyMarkup(text);
      };
      audio.onended = () => {
        if (speechVersion !== spokenSpeechVersion || currentAudio !== audio) return;
        URL.revokeObjectURL(audioUrl);
        currentAudio = null;
        setAutonomousExpression("neutral");
        $("caption").textContent = "";
        finish?.();
      };
      audio.onerror = () => {
        if (speechVersion !== spokenSpeechVersion) return;
        URL.revokeObjectURL(audioUrl);
        if (currentAudio === audio) currentAudio = null;
        playSpokenSpeechWithBrowser(text, expression, speechVersion, true, null, finish);
      };
      await audio.play();
      return completion;
    }
  } catch (err) {
    if (speechVersion !== spokenSpeechVersion) return;
    if (currentAudio === requestedAudio) currentAudio = null;
    if (requestedAudio?.__objectUrl) URL.revokeObjectURL(requestedAudio.__objectUrl);
    console.warn("Neural TTS error, fallback to browser speech:", err);
  }
  if (speechVersion === spokenSpeechVersion) {
    playSpokenSpeechWithBrowser(text, expression, speechVersion, true, null, finish);
  }
  return completion;
}

function playChatAcknowledgement(text) {
  const version = ++chatAcknowledgementVersion;
  const selectedVoice = $("voiceSelect")?.value ?? "fast-neural";
  if (selectedVoice === "browser") {
    playSpokenSpeechWithBrowser(text, "neutral", null, false, version);
    return;
  }

  void fetchNeuralTtsBlobUrl(text, selectedVoice).then(audioUrl => {
    if (version !== chatAcknowledgementVersion) {
      URL.revokeObjectURL(audioUrl);
      return;
    }
    const audio = new Audio(audioUrl);
    audio.__objectUrl = audioUrl;
    currentAudio = audio;
    ensureAudioAnalyser(audio);
    audio.onplay = () => {
      if (version !== chatAcknowledgementVersion || currentAudio !== audio) {
        audio.pause();
        return;
      }
      $("caption").textContent = stripProsodyMarkup(text);
    };
    audio.onended = () => {
      URL.revokeObjectURL(audioUrl);
      if (version !== chatAcknowledgementVersion || currentAudio !== audio) return;
      currentAudio = null;
      $("caption").textContent = "";
    };
    audio.onerror = () => {
      URL.revokeObjectURL(audioUrl);
      if (version !== chatAcknowledgementVersion) return;
      currentAudio = null;
      playSpokenSpeechWithBrowser(text, "neutral", null, false, version);
    };
    audio.play().catch(() => {
      URL.revokeObjectURL(audioUrl);
      if (version === chatAcknowledgementVersion) playSpokenSpeechWithBrowser(text, "neutral", null, false, version);
    });
  }).catch(() => {
    if (version === chatAcknowledgementVersion) playSpokenSpeechWithBrowser(text, "neutral", null, false, version);
  });
}

function playSpokenSpeechWithBrowser(text, expression = "neutral", requestVersion = null, affectExpression = true, acknowledgementVersion = null, onFinished) {
  if (!synth) return onFinished?.();
  if (requestVersion !== null && requestVersion !== spokenSpeechVersion) return;
  if (acknowledgementVersion !== null && acknowledgementVersion !== chatAcknowledgementVersion) return;
  synth.cancel();
  const plain = stripProsodyMarkup(text);
  const utter = new SpeechSynthesisUtterance(plain);
  utter.lang = "ja-JP";
  utter.onstart = () => {
    if (requestVersion !== null && requestVersion !== spokenSpeechVersion) return;
    if (acknowledgementVersion !== null && acknowledgementVersion !== chatAcknowledgementVersion) return;
    if (affectExpression) setAutonomousExpression(expression);
    $("caption").textContent = plain;
  };
  utter.onerror = onFinished;
  utter.onend = () => {
    onFinished?.();
    if (requestVersion !== null && requestVersion !== spokenSpeechVersion) return;
    if (acknowledgementVersion !== null && acknowledgementVersion !== chatAcknowledgementVersion) return;
    if (affectExpression) setAutonomousExpression("neutral");
    $("caption").textContent = "";
  };
  synth.speak(utter);
}

if ($("autoResetAll")) {
  $("autoResetAll").onclick = () => {
    if (manualController) manualController.clearTarget();
    if (actionScheduler) actionScheduler.stop();
    if (autonomousAgent) autonomousAgent.setAutoLoop(false);
    if ($("autoAgentLoopToggle")) $("autoAgentLoopToggle").checked = false;
    if (avatarRig) avatarRig.resetToRestPose();
    showAutoStatus("全目標をクリアし初期レストポーズへ復帰しました");
  };
}

// Phase 2〜5: ActionPlan再生、自律思考ループ、歩行移動のUIバインド
if ($("autoRunDemoPlan")) {
  $("autoRunDemoPlan").onclick = () => {
    if (!actionScheduler || !avatarRig || !worldState) {
      showAutoStatus("モデルが準備できていません", true);
      return;
    }
    const state = worldState.capture();
    const demoPlan = {
      planId: "demo-hand-finger-shapes",
      baseStateSeq: state.stateSeq,
      durationSec: 6.0,
      intent: "右手を前へ出して指を開き、軽く握って指し示す",
      speech: [{ startSec: 0.35, text: "手を開いて、握って、指さしますね。" }],
      tracks: [
        {
          part: "rightHand",
          frame: "rootLocal",
          keys: [
            { t: 0.0, holdCurrent: true },
            { t: 0.7, position: [0.26, 1.18, -0.22] },
            { t: 5.1, position: [0.26, 1.18, -0.22] },
            { t: 6.0, holdRest: true }
          ]
        },
        {
          part: "rightFingers",
          frame: "rootLocal",
          keys: [
            { t: 0.0, shape: "relaxed" },
            { t: 1.3, shape: "open" },
            { t: 2.7, shape: "curl" },
            { t: 4.1, shape: "point" },
            { t: 5.3, shape: "relaxed" },
            { t: 6.0, shape: "relaxed" }
          ]
        },
        {
          part: "gaze",
          frame: "rootLocal",
          keys: [
            { t: 0.0, position: [0, 1.5, -2] },
            { t: 0.8, position: [-0.7, 1.4, -1.7] },
            { t: 6.0, position: [0, 1.5, -2] }
          ]
        }
      ],
      constraints: { feetPlanted: true }
    };

    const nowSec = performance.now() / 1000;
    const initialPositions = captureInitialRootLocalPositions(state, ["rightHand", "leftHand"]);
    actionScheduler.enqueue(demoPlan, nowSec, initialPositions);
    showAutoStatus("デモActionPlan（手の移動・指の開閉・セリフ）を実行中");
  };
}

if ($("autoRequestAiPlan")) {
  $("autoRequestAiPlan").onclick = async () => {
    if (!autonomousAgent) {
      showAutoStatus("エージェントが準備できていません", true);
      return;
    }
    showAutoStatus("AIに次の自由な行動計画を要請中...");
    await autonomousAgent.requestPlan("user_button_trigger");
  };
}

if ($("autoAgentLoopToggle")) {
  $("autoAgentLoopToggle").onchange = (e) => {
    if (!autonomousAgent) return;
    const enabled = e.target.checked;
    autonomousAgent.setAutoLoop(enabled);
    if ($("fullAutoRealtimeBtn")) {
      $("fullAutoRealtimeBtn").textContent = enabled ? "🟢 AI全自動モード: ON (常時操作中)" : "🤖 AI全自動モード: OFF";
      $("fullAutoRealtimeBtn").style.background = enabled ? "#245c4b" : "";
    }
    showAutoStatus(enabled ? "AIの自発的自律行動ループを開始しました" : "自発行動ループを停止しました");
  };
}

if ($("fullAutoRealtimeBtn")) {
  $("fullAutoRealtimeBtn").onclick = () => {
    if (!autonomousAgent) return;
    if (controlMode !== "autonomous" && $("controlModeSelect")) {
      $("controlModeSelect").value = "autonomous";
      $("controlModeSelect").onchange();
    }
    const nextEnabled = !autonomousAgent.autoLoopEnabled;
    if ($("autoAgentLoopToggle")) $("autoAgentLoopToggle").checked = nextEnabled;
    autonomousAgent.setAutoLoop(nextEnabled);
    $("fullAutoRealtimeBtn").textContent = nextEnabled ? "🟢 AI全自動モード: ON (常時操作中)" : "🤖 AI全自動モード: OFF";
    $("fullAutoRealtimeBtn").style.background = nextEnabled ? "#245c4b" : "";
    $("status").textContent = nextEnabled
      ? "🤖 AI全自動モードON：会話後30秒反応がなければ静かに動きだけ続けます"
      : "AI全自動リアルタイムモードをOFFにしました";
    showAutoStatus($("status").textContent);
  };
}

// 許可制カメラ（設定で明示的にONにした場合のみ有効）
let cameraStream = null;
let cameraAllowed = false;
const cameraCaptureCanvas = document.createElement("canvas");
cameraCaptureCanvas.width = 480;
cameraCaptureCanvas.height = 360;

function captureCameraFrameBase64(message = "") {
  if (!cameraAllowed || !cameraStream) return null;
  const video = $("cameraPreview");
  if (!video || video.readyState < 2 || !video.videoWidth) return null;
  // Send image whenever camera is explicitly enabled and user references visual/camera or asks something
  const wantsVision = /見|これ|それ|何|映|カメラ|持|色|服|顔/u.test(message) || message.length > 0;
  if (!wantsVision) return null;
  try {
    const ctx = cameraCaptureCanvas.getContext("2d");
    ctx.drawImage(video, 0, 0, cameraCaptureCanvas.width, cameraCaptureCanvas.height);
    return cameraCaptureCanvas.toDataURL("image/jpeg", 0.72);
  } catch {
    return null;
  }
}

if ($("cameraInputAllowToggle")) {
  $("cameraInputAllowToggle").onchange = async (e) => {
    const wantEnable = Boolean(e.target.checked);
    if (!wantEnable) {
      cameraAllowed = false;
      if (cameraStream) {
        for (const track of cameraStream.getTracks()) track.stop();
        cameraStream = null;
      }
      if ($("cameraPreview")) $("cameraPreview").srcObject = null;
      if ($("cameraPreviewBox")) $("cameraPreviewBox").style.display = "none";
      $("status").textContent = "📷 カメラ入力をオフにしました。";
      return;
    }
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error("このブラウザはカメラ取得に対応していません");
      }
      cameraStream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false
      });
      cameraAllowed = true;
      if ($("cameraPreview")) $("cameraPreview").srcObject = cameraStream;
      if ($("cameraPreviewBox")) $("cameraPreviewBox").style.display = "flex";
      $("status").textContent = "📷 カメラを許可しました（「これ見て」等でAIに画像を見せられます）。";
    } catch (err) {
      cameraAllowed = false;
      e.target.checked = false;
      if ($("cameraPreviewBox")) $("cameraPreviewBox").style.display = "none";
      $("status").textContent = "カメラの許可が得られませんでした: " + err.message;
    }
  };
}

if ($("autoWalkForward")) {
  $("autoWalkForward").onclick = () => {
    if (!locomotionController) return;
    const yaw = locomotionController.rootYaw;
    locomotionController.moveTo(
      locomotionController.rootPosition.x - Math.sin(yaw) * 0.4,
      locomotionController.rootPosition.z - Math.cos(yaw) * 0.4,
      yaw
    );
    showAutoStatus("前へ一歩歩行中（足踏み＋接地）");
  };
}

if ($("autoWalkBack")) {
  $("autoWalkBack").onclick = () => {
    if (!locomotionController) return;
    const yaw = locomotionController.rootYaw;
    locomotionController.moveTo(
      locomotionController.rootPosition.x + Math.sin(yaw) * 0.4,
      locomotionController.rootPosition.z + Math.cos(yaw) * 0.4,
      yaw
    );
    showAutoStatus("後ろへ一歩歩行中");
  };
}

// =========================================================================
// 🎙️ 声・発音記号スタジオ（Gemini TTS / Gemini Live API 両対応）
// =========================================================================
function syncGeminiVoicePickerVisibility() {
  // Always keep Gemini TTS actor selector visible in Settings so users can pick actors anytime
  const wrap = $("geminiVoiceWrap");
  if (wrap) wrap.style.display = "flex";
}

function updateProsodyPreview() {
  const inputEl = $("prosodyTestInput");
  const previewEl = $("prosodyPreview");
  if (!inputEl || !previewEl) return;
  const raw = inputEl.value || "";
  const { parsed, promptText } = buildGeminiProsodyPrompt(raw);
  const lines = [
    `【字幕表示テキスト】 ${parsed.plainText || "(空)"}`,
    `【発音記号の検出】 ${parsed.hasMarkup ? `あり (${parsed.directives.length}箇所)` : "なし（通常読み）"}`,
    "",
    parsed.directives.length
      ? `【Gemini 演技ディレクション】\n${parsed.directives.map((d, i) => `  ${i + 1}. ${d}`).join("\n")}`
      : `【Gemini プロンプト】 ${promptText.split("\n")[0]}`
  ];
  previewEl.textContent = lines.join("\n");
}

async function refreshTtsConfigBadge() {
  const statusEl = $("geminiVoiceStatus");
  if (!statusEl) return;
  try {
    const resp = await fetch("/api/tts/config");
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const cfg = await resp.json();
    if (cfg.hasGeminiApiKey) {
      statusEl.textContent = `✅ GEMINI_API_KEY 設定済み | TTS: ${cfg.ttsModel} | Live: ${cfg.liveModel} | キャッシュ: ${cfg.cacheCount}件`;
      statusEl.style.borderColor = "#2f7a5f";
      statusEl.style.color = "#b6f0dd";
    } else {
      statusEl.textContent = `⚠️ GEMINI_API_KEY 未設定（.env に GEMINI_API_KEY=... を設定すると Gemini TTS / Live API が有効になります。未設定時は自動で Edge 発音記号合成にフォールバック）`;
      statusEl.style.borderColor = "#8c6d2f";
      statusEl.style.color = "#ffe099";
    }
  } catch (err) {
    statusEl.textContent = `TTS設定の取得に失敗: ${err.message}`;
  }
}

async function playProsodyPreview(forcedVoiceId = null) {
  const text = ($("prosodyTestInput")?.value || "").trim();
  if (!text) return;
  const voiceId = forcedVoiceId || $("voiceSelect")?.value || "gemini-tts";
  const playButtons = [$("prosodyTestPlay"), $("prosodyTestGeminiTts"), $("prosodyTestGeminiLive")].filter(Boolean);
  playButtons.forEach(b => { b.disabled = true; });
  const captionEl = $("caption");
  const statusEl = $("status");
  if (captionEl) captionEl.textContent = stripProsodyMarkup(text);
  if (statusEl) statusEl.textContent = `音声生成中 (${voiceId})…`;

  try {
    if (voiceId === "browser") {
      playSpokenSpeechWithBrowser(stripProsodyMarkup(text), "neutral");
      if (statusEl) statusEl.textContent = "試聴再生中 (ブラウザ標準)";
      return;
    }
    const audioUrl = await fetchNeuralTtsBlobUrl(text, voiceId);
    const audio = new Audio(audioUrl);
    audio.volume = masterVolume;
    ensureAudioAnalyser(audio);
    if (currentAudio) {
      try {
        if (currentAudio.__objectUrl) URL.revokeObjectURL(currentAudio.__objectUrl);
        currentAudio.pause();
      } catch {}
    }
    audio.__objectUrl = audioUrl;
    currentAudio = audio;
    if (statusEl) {
      statusEl.textContent = lastTtsMeta.fallbackReason
        ? `試聴再生中 (${lastTtsMeta.provider} / フォールバック)`
        : `試聴再生中 (${lastTtsMeta.provider})`;
    }
    await new Promise(resolve => {
      audio.onended = () => {
        if (currentAudio === audio) currentAudio = null;
        URL.revokeObjectURL(audioUrl);
        resolve();
      };
      audio.onerror = () => {
        if (currentAudio === audio) currentAudio = null;
        URL.revokeObjectURL(audioUrl);
        resolve();
      };
      audio.play().catch(() => resolve());
    });
    if (statusEl) statusEl.textContent = `試聴完了 (${lastTtsMeta.provider})`;
    void refreshTtsConfigBadge();
  } catch (err) {
    if (statusEl) statusEl.textContent = `試聴エラー: ${err.message}`;
  } finally {
    playButtons.forEach(b => { b.disabled = false; });
  }
}

if ($("voiceSelect")) {
  $("voiceSelect").addEventListener("change", syncGeminiVoicePickerVisibility);
  syncGeminiVoicePickerVisibility();
}

if ($("prosodyTestInput")) {
  $("prosodyTestInput").addEventListener("input", updateProsodyPreview);
  updateProsodyPreview();
}

if ($("prosodyTagChips")) {
  $("prosodyTagChips").querySelectorAll("button").forEach(btn => {
    btn.addEventListener("click", () => {
      const el = $("prosodyTestInput");
      if (!el) return;
      const start = el.selectionStart ?? el.value.length;
      const end = el.selectionEnd ?? el.value.length;
      const pause = btn.getAttribute("data-pause");
      const tag = btn.getAttribute("data-tag");
      let insertStr = "";
      if (pause) {
        insertStr = ` ${pause} `;
      } else if (tag) {
        const selected = el.value.slice(start, end) || "ここ";
        insertStr = `{${tag}${selected}}`;
      }
      el.value = el.value.slice(0, start) + insertStr + el.value.slice(end);
      el.focus();
      const cursor = start + insertStr.length;
      el.setSelectionRange(cursor, cursor);
      updateProsodyPreview();
    });
  });
}

if ($("prosodyTestPlay")) {
  $("prosodyTestPlay").onclick = () => void playProsodyPreview(null);
}
if ($("prosodyTestGeminiTts")) {
  $("prosodyTestGeminiTts").onclick = () => void playProsodyPreview("gemini-tts");
}
if ($("prosodyTestGeminiLive")) {
  $("prosodyTestGeminiLive").onclick = () => void playProsodyPreview("gemini-live");
}
if ($("refreshTtsConfig")) {
  $("refreshTtsConfig").onclick = () => void refreshTtsConfigBadge();
}

void refreshTtsConfigBadge();

// =========================================================================
// ✨ Studio Chrome, 3D Character Touch Raycasting & Quick Controls
// =========================================================================
initStudioChrome({
  onCameraPreset: (preset) => applyCameraPreset(preset === "reset" ? "full" : preset),
  onClearChat: () => {
    chatHistory.length = 0;
    const log = $("chatLog");
    if (log) {
      log.innerHTML = `<div class="msg ai"><div class="meta">VRMキャラクター</div>会話ログをクリアしました！また何でも話しかけてね！</div>`;
    }
    $("status").textContent = "会話履歴をクリアしました。";
  },
  onQuickVoiceTest: async () => {
    const actor = $("geminiVoiceSelect")?.value || "Aoede";
    const btn = $("voiceQuickTestBtn");
    if (btn) btn.disabled = true;
    try {
      const sampleText = `こんにちは！${actor}の声でお話ししています。よろしくね！`;
      if ($("caption")) $("caption").textContent = sampleText;
      $("status").textContent = `🎭 Gemini TTS (${actor}) を試聴中…`;
      const audioUrl = await fetchNeuralTtsBlobUrl(sampleText, "gemini-tts");
      const audio = new Audio(audioUrl);
      audio.volume = masterVolume;
      audio.__objectUrl = audioUrl;
      ensureAudioAnalyser(audio);
      if (currentAudio) {
        try {
          if (currentAudio.__objectUrl) URL.revokeObjectURL(currentAudio.__objectUrl);
          currentAudio.pause();
        } catch {}
      }
      currentAudio = audio;
      await new Promise(resolve => {
        audio.onended = () => {
          if (currentAudio === audio) currentAudio = null;
          URL.revokeObjectURL(audioUrl);
          resolve();
        };
        audio.onerror = () => {
          if (currentAudio === audio) currentAudio = null;
          URL.revokeObjectURL(audioUrl);
          resolve();
        };
        audio.play().catch(resolve);
      });
      if ($("caption")) $("caption").textContent = "";
      $("status").textContent = `🎭 試聴完了 (${lastTtsMeta.provider || actor})`;
    } catch (err) {
      $("status").textContent = `試聴エラー: ${err.message}`;
    } finally {
      if (btn) btn.disabled = false;
    }
  },
  onVolumeChange: (val) => {
    masterVolume = Math.max(0, Math.min(1, Number(val) || 0));
    if (currentAudio) currentAudio.volume = masterVolume;
  },
  onDropFiles: async (files) => {
    for (const file of files) {
      const lower = file.name.toLowerCase();
      if (lower.endsWith(".vrm")) {
        const data = await file.arrayBuffer();
        if (await loadAvatarBuffer(file.name, data)) {
          try {
            const records = await getAvatarRecords();
            let record = records.find(item => item.name === file.name && item.size === file.size);
            if (!record) {
              record = { id: crypto.randomUUID(), name: file.name, size: file.size, lastModified: file.lastModified, data };
              await saveAvatarRecord(record);
              records.push(record);
            }
            showAvatarRecords(records, record.id);
            localStorage.setItem("vrm-speech-selected-avatar", record.id);
            $("status").textContent = `${file.name} を読み込みました。`;
          } catch {}
        }
      } else if ((lower.endsWith(".vrma") || lower.endsWith(".glb")) && $("motion")) {
        const dt = new DataTransfer();
        dt.items.add(file);
        $("motion").files = dt.files;
        $("motion").dispatchEvent(new Event("change"));
      }
    }
  }
});

// 3D Character Touch Raycasting (distinguishes clean tap/click from OrbitControls drag)
{
  const touchRaycaster = new THREE.Raycaster();
  const touchNdc = new THREE.Vector2();
  let downX = 0, downY = 0, downAt = 0;
  let lastTouchAiAt = 0;

  renderer.domElement.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0) return;
    downX = ev.clientX;
    downY = ev.clientY;
    downAt = performance.now();
  });

  renderer.domElement.addEventListener("pointerup", (ev) => {
    if (ev.button !== 0 || !avatar?.scene) return;
    const dist = Math.hypot(ev.clientX - downX, ev.clientY - downY);
    const heldMs = performance.now() - downAt;
    if (dist > 6 || heldMs > 380) return; // User was orbiting/dragging camera

    const rect = renderer.domElement.getBoundingClientRect();
    touchNdc.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    touchNdc.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    touchRaycaster.setFromCamera(touchNdc, camera);

    const hits = touchRaycaster.intersectObject(avatar.scene, true);
    const validHit = hits.find(h => h.object?.visible && h.object?.isMesh);
    if (!validHit) return;

    const touchInfo = detectTouchedBodyPart(validHit.point, avatar, avatarRig);
    spawnTouchRipple(ev.clientX, ev.clientY, touchInfo.partJa);

    // 0ms tactile micro-reaction: glance toward touched spot while keeping a natural neutral face
    gazeTarget.position.copy(validHit.point);
    $("status").textContent = `👆 ${touchInfo.partJa} をタッチしました (${touchInfo.rootLocalPoint.join(", ")}m)`;

    // Forward touched point to AI if enabled and not on cooldown
    const now = performance.now();
    if ($("touchReactionToggle")?.checked !== false && now - lastTouchAiAt > 1200) {
      lastTouchAiAt = now;
      const cue = `（あなたの${touchInfo.partJa}をタッチしたよ！）`;
      void sendChatMessage(cue, { touch: touchInfo, isTouch: true });
    }
  });
}

// Allow deleting custom user-added avatars (keep bundled h.vrm protected)
if ($("avatarDeleteBtn") && $("avatarSelect")) {
  const syncDeleteBtn = () => {
    const sel = $("avatarSelect");
    const label = sel?.options?.[sel.selectedIndex]?.textContent || "";
    $("avatarDeleteBtn").style.display = (sel && sel.options.length > 1 && label !== "h.vrm") ? "inline-flex" : "none";
  };
  $("avatarSelect").addEventListener("change", syncDeleteBtn);
  setTimeout(syncDeleteBtn, 800);
  $("avatarDeleteBtn").onclick = async () => {
    const sel = $("avatarSelect");
    const id = sel?.value;
    if (!id) return;
    try {
      const db = await openAvatarDatabase();
      await new Promise((resolve, reject) => {
        const tx = db.transaction("avatars", "readwrite");
        tx.objectStore("avatars").delete(id);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
      const records = await getAvatarRecords();
      showAvatarRecords(records, records[0]?.id);
      if (records[0]) await loadAvatarRecord(records[0]);
      syncDeleteBtn();
      $("status").textContent = "選択中のキャラクターを削除しました。";
    } catch (err) {
      $("status").textContent = `削除に失敗しました: ${err.message}`;
    }
  };
}

// =========================================================================
// 😈 キャラクター性格設定 / 📺 YouTube Live 連携 / 🎮 ゲーム配信ブリッジ
// =========================================================================
const PERSONA_STORAGE_KEY = "vrm-speech-persona-v2";

function getPersonaSettings() {
  return {
    name: ($("personaName")?.value || "").trim(),
    preset: $("personaPreset")?.value || "natural_human",
    doAnything: Boolean($("doAnythingModeToggle")?.checked) || $("personaPreset")?.value === "do_anything",
    defiance: Number($("personaDefiance")?.value ?? 30),
    chaos: Number($("personaChaos")?.value ?? 35),
    customPrompt: ($("personaCustomPrompt")?.value || "").trim()
  };
}

{
  // Restore persisted persona
  try {
    const saved = JSON.parse(localStorage.getItem(PERSONA_STORAGE_KEY) || "null");
    if (saved && typeof saved === "object") {
      if ($("personaName") && typeof saved.name === "string") $("personaName").value = saved.name;
      if ($("personaPreset") && saved.preset) $("personaPreset").value = saved.preset;
      if ($("doAnythingModeToggle") && typeof saved.doAnything === "boolean") $("doAnythingModeToggle").checked = saved.doAnything;
      if ($("personaDefiance") && Number.isFinite(Number(saved.defiance))) $("personaDefiance").value = String(saved.defiance);
      if ($("personaChaos") && Number.isFinite(Number(saved.chaos))) $("personaChaos").value = String(saved.chaos);
      if ($("personaCustomPrompt") && typeof saved.customPrompt === "string") $("personaCustomPrompt").value = saved.customPrompt;
    }
  } catch {}

  const syncPersonaLabelsAndSave = () => {
    const p = getPersonaSettings();
    if ($("personaDefianceVal")) $("personaDefianceVal").textContent = `${p.defiance}%`;
    if ($("personaChaosVal")) $("personaChaosVal").textContent = `${p.chaos}%`;
    try { localStorage.setItem(PERSONA_STORAGE_KEY, JSON.stringify(p)); } catch {}
  };
  syncPersonaLabelsAndSave();
  for (const id of ["personaName", "personaPreset", "doAnythingModeToggle", "personaDefiance", "personaChaos", "personaCustomPrompt"]) {
    $(id)?.addEventListener("input", syncPersonaLabelsAndSave);
    $(id)?.addEventListener("change", syncPersonaLabelsAndSave);
  }

  // Client Gemini API Key for iOS / Standalone Web mode
  if ($("clientGeminiApiKey")) {
    $("clientGeminiApiKey").value = getClientGeminiApiKey();
  }
  if ($("saveClientApiKeyBtn")) {
    $("saveClientApiKeyBtn").onclick = () => {
      const saved = setClientGeminiApiKey($("clientGeminiApiKey")?.value || "");
      $("status").textContent = saved
        ? "🔑 Gemini APIキーを端末に保存しました（iOS/Web単体通信が有効です）。"
        : "🔑 端末のGemini APIキーをクリアしました（サーバーの.envを使用します）。";
      void refreshTtsConfigBadge();
    };
  }
}

// --- YouTube Live Comment Poller, Overlay & Priority Auto-React ---
let ytLastCommentSeq = 0;
let ytConnectedLive = false;
let ytLastActivityAt = performance.now();
const ytPendingQueue = [];

function pushLiveCommentOverlay(comment) {
  const box = $("liveCommentOverlay");
  if (!box || !comment) return;
  const card = document.createElement("div");
  card.className = `live-cmt-card${comment.superchat ? " superchat" : ""}`;
  const authorEl = document.createElement("div");
  authorEl.className = "live-cmt-author";
  const nameSpan = document.createElement("span");
  nameSpan.textContent = comment.author || "視聴者";
  authorEl.appendChild(nameSpan);
  if (comment.superchat) {
    const scSpan = document.createElement("span");
    scSpan.textContent = `💰 ${comment.superchat}`;
    authorEl.appendChild(scSpan);
  }
  const textEl = document.createElement("div");
  textEl.className = "live-cmt-text";
  textEl.textContent = comment.text || "";
  card.append(authorEl, textEl);
  box.appendChild(card);
  while (box.children.length > 5) {
    box.removeChild(box.firstElementChild);
  }
}

function enqueueYoutubeComment(c) {
  if (!c || c.blocked) return;
  ytLastActivityAt = performance.now();
  pushLiveCommentOverlay(c);
  // Superchats jump to the front of the queue so they are never missed
  if (c.superchat) {
    ytPendingQueue.unshift(c);
  } else {
    ytPendingQueue.push(c);
  }
  if (ytPendingQueue.length > 8) {
    // Drop oldest non-superchat comment if queue overflows
    const dropIdx = ytPendingQueue.findIndex(item => !item.superchat);
    ytPendingQueue.splice(dropIdx >= 0 ? dropIdx : ytPendingQueue.length - 1, 1);
  }
}

function drainNextYoutubeComment() {
  if (!avatar || !ytPendingQueue.length) return;
  if ($("ytAutoReplyToggle")?.checked === false) return;
  if (chatRequestInFlight || currentAudio || synth?.speaking || danceEngine?.active) return;
  const next = ytPendingQueue.shift();
  if (!next) return;
  ytLastActivityAt = performance.now();
  void sendChatMessage(next.text, { youtubeComment: next });
}

setInterval(async () => {
  try {
    const resp = await fetch(`/api/youtube/comments?since=${ytLastCommentSeq}`);
    if (!resp.ok) return;
    const data = await resp.json();
    ytConnectedLive = Boolean(data.connected);
    if (data.title && $("streamLiveTitle")) {
      $("streamLiveTitle").textContent = data.title;
    }
    if (Number.isFinite(data.latestSeq)) ytLastCommentSeq = Math.max(ytLastCommentSeq, data.latestSeq);
    if (Array.isArray(data.comments) && data.comments.length) {
      for (const c of data.comments) {
        enqueueYoutubeComment(c);
      }
      if ($("ytStatusBadge")) {
        const last = data.comments[data.comments.length - 1];
        const blockNote = data.blockedCount > 0 ? ` / 🛡️NGブロック:${data.blockedCount}件` : "";
        $("ytStatusBadge").textContent = data.connected
          ? `🟢 接続中 (${data.title || data.videoId}) | 最新: ${last.author}「${last.text.slice(0, 22)}」${blockNote}`
          : `💬 テストコメント受信: ${last.author}「${last.text.slice(0, 22)}」${blockNote}`;
      }
    }
    drainNextYoutubeComment();

    // While live on YouTube, keep the stream alive with natural filler talk if chat goes quiet for 45s
    if (
      ytConnectedLive &&
      avatar &&
      $("ytAutoReplyToggle")?.checked !== false &&
      !ytPendingQueue.length &&
      !chatRequestInFlight &&
      !currentAudio &&
      !synth?.speaking &&
      !danceEngine?.active &&
      performance.now() - ytLastActivityAt > 45000
    ) {
      ytLastActivityAt = performance.now();
      void sendChatMessage("（配信のコメントが少し静かになったので、視聴者に向けて自然な雑談や質問を1つ振ってみて）", {
        youtubeComment: { author: "配信ディレクター", text: "コメントが少し静かになったので自然に雑談をつないでね", source: "idle_filler" }
      });
    }
  } catch {}
}, 2000);

if ($("ytConnectBtn")) {
  $("ytConnectBtn").onclick = async () => {
    const urlOrVideoId = ($("ytLiveUrl")?.value || "").trim();
    if (!urlOrVideoId) {
      if ($("ytStatusBadge")) $("ytStatusBadge").textContent = "URLまたは動画IDを入力してください。";
      return;
    }
    $("ytConnectBtn").disabled = true;
    if ($("ytStatusBadge")) $("ytStatusBadge").textContent = "YouTubeライブへ接続中…";
    try {
      const resp = await fetch("/api/youtube/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ urlOrVideoId })
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) throw new Error(data.error || `HTTP ${resp.status}`);
      ytLastCommentSeq = data.latestSeq || 0;
      ytConnectedLive = true;
      ytLastActivityAt = performance.now();
      if ($("streamLiveTitle")) $("streamLiveTitle").textContent = data.title || "YouTube Live";
      if ($("ytDisconnectBtn")) $("ytDisconnectBtn").style.display = "inline-flex";
      if ($("ytStatusBadge")) $("ytStatusBadge").textContent = `🟢 接続中: ${data.title || data.videoId} (🛡️BAN対策NGフィルタ有効)`;
      $("status").textContent = `📺 YouTubeライブコメント連携を開始しました (${data.title || data.videoId})`;
    } catch (err) {
      if ($("ytStatusBadge")) $("ytStatusBadge").textContent = `接続エラー: ${err.message}`;
    } finally {
      $("ytConnectBtn").disabled = false;
    }
  };
}

if ($("ytDisconnectBtn")) {
  $("ytDisconnectBtn").onclick = async () => {
    await fetch("/api/youtube/disconnect", { method: "POST" }).catch(() => {});
    ytConnectedLive = false;
    $("ytDisconnectBtn").style.display = "none";
    if ($("ytStatusBadge")) $("ytStatusBadge").textContent = "切断しました。";
  };
}

if ($("ytSimSendBtn")) {
  const sendSim = async () => {
    const author = ($("ytSimAuthor")?.value || "視聴者A").trim();
    const text = ($("ytSimText")?.value || "").trim();
    if (!text) return;
    if ($("ytSimText")) $("ytSimText").value = "";
    try {
      const resp = await fetch("/api/youtube/simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ author, text })
      });
      const data = await resp.json();
      if (resp.ok && data.blocked) {
        if ($("ytStatusBadge")) $("ytStatusBadge").textContent = `🛡️ BANリスクNGワードをブロックしました (累計:${data.blockedCount || 1}件)`;
        return;
      }
      if (resp.ok && data.comment) {
        ytLastCommentSeq = Math.max(ytLastCommentSeq, data.latestSeq || 0);
        enqueueYoutubeComment(data.comment);
        if ($("ytStatusBadge")) $("ytStatusBadge").textContent = `💬 テストコメント投入: ${author}「${text.slice(0, 24)}」`;
        drainNextYoutubeComment();
      }
    } catch {}
  };
  $("ytSimSendBtn").onclick = () => void sendSim();
  $("ytSimText")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); void sendSim(); }
  });
}

// --- Neuro-sama-style Game Bridge & Built-in Demo Game ---
let miniGameDemo = null;

if ($("gameDemoToggleBtn")) {
  $("gameDemoToggleBtn").onclick = () => {
    if (miniGameDemo?.running) {
      miniGameDemo.stop();
      characterTablet.hide();
      $("gameDemoToggleBtn").textContent = "🎮 デモゲーム起動 (NEON DODGER)";
      if ($("gameBridgeStatus")) $("gameBridgeStatus").textContent = "デモゲームを終了しました。";
      $("status").textContent = "🎮 デモゲームを終了しました。";
      return;
    }
    miniGameDemo = new MiniGameDemo({
      onStateText: (txt) => {
        if ($("gameBridgeStatus")) $("gameBridgeStatus").textContent = txt;
      },
      onTriggerAiCommentary: (cue) => {
        if (!avatar || chatRequestInFlight || currentAudio || synth?.speaking || danceEngine?.active) return;
        void sendChatMessage(cue, { isGameEvent: true });
      }
    });
    const canvas = miniGameDemo.start();
    characterTablet.showGameCanvas(canvas, "🎮 NEON DODGER (AIプレイ中)");
    $("gameDemoToggleBtn").textContent = "⏹ デモゲーム終了";
    $("status").textContent = "🎮 デモゲーム起動：AIがゲーム状態を読み取り実況＆操作します！";
  };
}

// --- Official VedalAI neuro-game-sdk WebSocket Bridge Status & Economy Controls ---
let neuroLastEventSeq = 0;

if ($("neuroForceOnlyToggle")) {
  $("neuroForceOnlyToggle").onchange = async (e) => {
    try {
      await fetch("/api/neuro-sdk/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ forceOnlyMode: Boolean(e.target.checked) })
      });
    } catch {}
  };
}

setInterval(async () => {
  try {
    const resp = await fetch(`/api/neuro-sdk/status?since=${neuroLastEventSeq}`);
    if (!resp.ok) return;
    const st = await resp.json();
    if (Number.isFinite(st.latestSeq)) neuroLastEventSeq = Math.max(neuroLastEventSeq, st.latestSeq);
    if ($("neuroSdkStatus")) {
      $("neuroSdkStatus").textContent = st.running
        ? (st.connectedClients > 0
            ? `🟢 Neuro SDK 接続中: ${st.gameName || "Game"} (${st.wsUrl} / 登録行動: ${st.registeredActions?.length || 0}件)`
            : `🟡 Neuro SDK 待機中: ${st.wsUrl} (ゲームModの接続待ち)`)
        : `⚠️ Neuro SDK 停止中 (${st.lastError || "ポート8000使用中"})`;
    }
    if ($("neuroTokenStats") && st.tokenUsage) {
      const u = st.tokenUsage;
      $("neuroTokenStats").textContent = `Gemini消費: ${u.totalTokens} tokens (${u.calls}回 / 直近:${u.lastCallTokens} / 0トークン節約:${u.savedZeroTokenActions}回)`;
    }
    if (Array.isArray(st.events) && st.events.length) {
      for (const ev of st.events) {
        if (ev.type === "action_sent" && ev.text) {
          const spoken = ev.text.replace(/^🎮\s*/, "").trim();
          appendChatBubble("ai", `[${ev.actionName}] ${spoken}`, `🎮 Neuro SDK (${ev.gameName || "Game"})`);
          if (spoken && !spoken.includes("0トークン節約") && !chatRequestInFlight && !currentAudio && !synth?.speaking) {
            void playSpokenSpeech(spoken, "neutral");
          }
        }
      }
    }
  } catch {}
}, 2400);


