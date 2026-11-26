import * as THREE from "three";

// VRM 1.0 Humanoid bones, kept in sync with VRMHumanBoneList from
// @pixiv/three-vrm-core. The thumb has metacarpal/proximal/distal segments;
// it does not have an intermediate segment.
export const BONE_NAMES = [
  "hips", "spine", "chest", "upperChest", "neck", "head", "leftEye", "rightEye", "jaw",
  "leftUpperLeg", "leftLowerLeg", "leftFoot", "leftToes",
  "rightUpperLeg", "rightLowerLeg", "rightFoot", "rightToes",
  "leftShoulder", "leftUpperArm", "leftLowerArm", "leftHand",
  "rightShoulder", "rightUpperArm", "rightLowerArm", "rightHand",
  ...["left", "right"].flatMap(side => [
    side + "ThumbMetacarpal", side + "ThumbProximal", side + "ThumbDistal",
    ...["Index", "Middle", "Ring", "Little"].flatMap(finger =>
      ["Proximal", "Intermediate", "Distal"].map(segment => side + finger + segment))
  ])
];

// Semantic landmarks give the planner readable joint names without implying
// that the mesh surface itself has named anatomical points.
const ANATOMICAL_POINTS = [
  ["pelvisCenter", "骨盤中央", "hips", "骨盤の中心（VRM hipsボーン）"],
  ["spineBase", "腰椎", "spine", "腰から胸へつながる脊柱の下部"],
  ["chestCenter", "胸部中央", "chest", "胸郭中央"],
  ["upperChestCenter", "上胸部中央", "upperChest", "上胸郭中央（ボーンがある場合）"],
  ["neckBase", "首の付け根", "neck", "首と胴体の接続部"],
  ["headCenter", "頭部中央", "head", "頭部ボーンの原点"],
  ["headTop", "頭頂", "headTop", "頭部ボーンに結び付けたモデル外形からの推定点"],
  ["leftEye", "左目", "leftEye", "左眼ボーン（存在する場合）"],
  ["rightEye", "右目", "rightEye", "右眼ボーン（存在する場合）"],
  ["jaw", "顎", "jaw", "顎ボーン（存在する場合）"],
  ...["left", "right"].flatMap(side => [
    [side + "Shoulder", side === "left" ? "左肩" : "右肩", side + "UpperArm", "上腕ボーン原点を肩関節の近似として使用"],
    [side + "Elbow", side === "left" ? "左肘" : "右肘", side + "LowerArm", "下腕ボーン原点を肘関節の近似として使用"],
    [side + "Wrist", side === "left" ? "左手首" : "右手首", side + "Hand", "手ボーン原点を手首関節の近似として使用"],
    [side + "Palm", side === "left" ? "左手のひら" : "右手のひら", side + "Hand", "手ボーン原点。手のひら表面中心ではない"],
    [side + "Hip", side === "left" ? "左股関節" : "右股関節", side + "UpperLeg", "上脚ボーン原点を股関節の近似として使用"],
    [side + "Knee", side === "left" ? "左膝" : "右膝", side + "LowerLeg", "下脚ボーン原点を膝関節の近似として使用"],
    [side + "Ankle", side === "left" ? "左足首" : "右足首", side + "Foot", "足ボーン原点を足首の近似として使用"],
    [side + "Toe", side === "left" ? "左つま先" : "右つま先", side + "Toes", "つま先ボーン（存在する場合）"],
    ...["Thumb", "Index", "Middle", "Ring", "Little"].flatMap(finger =>
      ["Metacarpal", "Proximal", "Intermediate", "Distal"].map(segment => {
        const bone = side + finger + segment;
        return [bone, `${side === "left" ? "左" : "右"}${finger}指${segment}`, bone,
          "指節ボーン（VRMで定義されている場合）"];
      }))
  ])
];

export class AvatarRig {
  constructor(avatar) {
    this.avatar = avatar;
    this.humanoid = avatar?.humanoid;
    this.bones = new Map();
    this.restPositions = new Map();
    this.restRotations = new Map();
    this.armLengths = new Map(); // side -> { upper, lower, total }
    this.legLengths = new Map(); // side -> { upper, lower, total, bendDirection }
    this.legRestFootPositions = new Map();
    this.legRestFootRotations = new Map();
    this.legRestFootRootRotations = new Map();
    this.fingerFlexAxes = new Map();
    this.virtualLandmarks = new Map();
    this.bodyCalibration = null;
    this.anatomyProfile = avatar?.userData?.anatomyProfile || null;
    this.bodyColliders = [];
    this.height = 1.6;

    if (this.humanoid) {
      this.init();
    }
  }

  init() {
    this.bones.clear();
    this.restPositions.clear();
    this.restRotations.clear();
    this.armLengths.clear();
    this.legLengths.clear();
    this.legRestFootPositions.clear();
    this.legRestFootRotations.clear();
    this.legRestFootRootRotations.clear();
    this.fingerFlexAxes.clear();

    if (this.avatar?.scene) {
      this.avatar.scene.updateMatrixWorld(true);
    }

    for (const name of BONE_NAMES) {
      const bone = this.humanoid.getNormalizedBoneNode(name);
      if (bone) {
        this.bones.set(name, bone);
        this.restPositions.set(name, bone.position.clone());
        this.restRotations.set(name, bone.quaternion.clone());
      }
    }

    this._measureDimensions();
    this._captureArmLengths();
    this._captureLegLengths();
    this._captureFingerFlexAxes();
    this._captureVirtualLandmarks();
    this._buildBodyColliders();
    this._buildBodyCalibration();
  }

  _captureVirtualLandmarks() {
    const scene = this.avatar?.scene;
    const head = this.getBone("head");
    if (!scene || !head) return;
    scene.updateMatrixWorld(true);
    const worldBounds = new THREE.Box3().setFromObject(scene);
    if (worldBounds.isEmpty()) return;

    // Calibrate a semantic skull-top point once in the head bone's local frame.
    // It is a skeletal anchor derived from the loaded avatar bounds, not a
    // per-frame mesh-vertex query.
    const localBounds = new THREE.Box3();
    for (const x of [worldBounds.min.x, worldBounds.max.x]) {
      for (const y of [worldBounds.min.y, worldBounds.max.y]) {
        for (const z of [worldBounds.min.z, worldBounds.max.z]) {
          localBounds.expandByPoint(scene.worldToLocal(new THREE.Vector3(x, y, z)));
        }
      }
    }
    const rootTop = new THREE.Vector3(
      (localBounds.min.x + localBounds.max.x) * 0.5,
      localBounds.max.y,
      (localBounds.min.z + localBounds.max.z) * 0.5
    );
    const worldTop = scene.localToWorld(rootTop.clone());
    const headLocal = head.worldToLocal(worldTop);
    this.virtualLandmarks.set("headTop", { bone: "head", offset: headLocal });

    // Anterior / Posterior torso landmarks (follow upperChest orientation)
    const upperChest = this.getBone("upperChest") || this.getBone("chest") || this.getBone("spine");
    if (upperChest) {
      const ucWorld = upperChest.getWorldPosition(new THREE.Vector3());
      const rootQuat = scene.getWorldQuaternion(new THREE.Quaternion());
      const forwardWorld = new THREE.Vector3(0, 0, -1).applyQuaternion(rootQuat);
      const backWorld = new THREE.Vector3(0, 0, 1).applyQuaternion(rootQuat);
      this.virtualLandmarks.set("chestFront", {
        bone: upperChest === this.getBone("upperChest") ? "upperChest" : "chest",
        offset: upperChest.worldToLocal(ucWorld.clone().addScaledVector(forwardWorld, 0.11))
      });
      this.virtualLandmarks.set("backCenter", {
        bone: upperChest === this.getBone("upperChest") ? "upperChest" : "chest",
        offset: upperChest.worldToLocal(ucWorld.clone().addScaledVector(backWorld, 0.11))
      });
    }

    // Elbow inner (flexion/bend face) vs outer (olecranon/back face) & Knee front
    const rootQuat = scene.getWorldQuaternion(new THREE.Quaternion());
    const fwdWorld = new THREE.Vector3(0, 0, -1).applyQuaternion(rootQuat);
    const bwdWorld = new THREE.Vector3(0, 0, 1).applyQuaternion(rootQuat);
    for (const side of ["left", "right"]) {
      const lowerArm = this.getBone(side + "LowerArm");
      if (lowerArm) {
        const elbowW = lowerArm.getWorldPosition(new THREE.Vector3());
        this.virtualLandmarks.set(side + "ElbowInner", {
          bone: side + "LowerArm",
          offset: lowerArm.worldToLocal(elbowW.clone().addScaledVector(fwdWorld, 0.06))
        });
        this.virtualLandmarks.set(side + "ElbowOuter", {
          bone: side + "LowerArm",
          offset: lowerArm.worldToLocal(elbowW.clone().addScaledVector(bwdWorld, 0.06))
        });
      }
      const lowerLeg = this.getBone(side + "LowerLeg");
      if (lowerLeg) {
        const kneeW = lowerLeg.getWorldPosition(new THREE.Vector3());
        this.virtualLandmarks.set(side + "KneeFront", {
          bone: side + "LowerLeg",
          offset: lowerLeg.worldToLocal(kneeW.clone().addScaledVector(fwdWorld, 0.08))
        });
      }
    }
  }

  _buildBodyColliders() {
    this.bodyColliders = [];
    const scene = this.avatar?.scene;
    if (!scene) return;
    scene.updateMatrixWorld(true);

    // Build lookup of measured radii from embedded ANATOMY_PROFILE if present
    const measuredRadius = new Map();
    for (const c of this.anatomyProfile?.body_colliders || []) {
      if (c?.name && Number.isFinite(c.radius_m)) {
        measuredRadius.set(c.name, c.radius_m);
      }
    }
    const r = (name, fallback) => measuredRadius.get(name) ?? fallback;

    const addCapsule = (name, group, boneA, boneB, radius, offsetWorldA = null, offsetWorldB = null) => {
      const bA = this.getBone(boneA);
      const bB = this.getBone(boneB);
      if (!bA || !bB) return;
      const wA = bA.getWorldPosition(new THREE.Vector3());
      const wB = bB.getWorldPosition(new THREE.Vector3());
      if (offsetWorldA) wA.add(offsetWorldA);
      if (offsetWorldB) wB.add(offsetWorldB);
      this.bodyColliders.push({
        name,
        group,
        type: boneA === boneB && !offsetWorldB ? "sphere" : "capsule",
        boneA,
        boneB,
        localA: bA.worldToLocal(wA.clone()),
        localB: bB.worldToLocal(wB.clone()),
        radius
      });
    };

    const rootQuat = scene.getWorldQuaternion(new THREE.Quaternion());
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(rootQuat);
    const leftDir = new THREE.Vector3(-1, 0, 0).applyQuaternion(rootQuat);
    const upDir = new THREE.Vector3(0, 1, 0).applyQuaternion(rootQuat);

    // Core Torso & Head
    addCapsule("COL_pelvis", "torso", "hips", "spine", r("COL_pelvis", 0.115));
    addCapsule("COL_abdomen", "torso", "spine", "chest", r("COL_abdomen", 0.095));
    if (this.getBone("upperChest")) {
      addCapsule("COL_thorax_lower", "torso", "chest", "upperChest", r("COL_thorax_lower", 0.095));
      addCapsule("COL_thorax_upper", "torso", "upperChest", "neck", r("COL_thorax_upper", 0.085));
      // Anterior chest pads (left & right pectoral surface along model forward -Z)
      const padFront = fwd.clone().multiplyScalar(0.065).addScaledVector(upDir, -0.02);
      addCapsule("COL_chest_front_L", "torso", "upperChest", "upperChest", r("COL_chest_front_L", 0.055),
        padFront.clone().addScaledVector(leftDir, 0.055),
        padFront.clone().addScaledVector(leftDir, 0.055));
      addCapsule("COL_chest_front_R", "torso", "upperChest", "upperChest", r("COL_chest_front_R", 0.055),
        padFront.clone().addScaledVector(leftDir, -0.055),
        padFront.clone().addScaledVector(leftDir, -0.055));
    } else {
      addCapsule("COL_thorax", "torso", "chest", "neck", r("COL_thorax_lower", 0.10));
    }

    addCapsule("COL_neck", "head", "neck", "head", r("COL_neck", 0.05));
    const headTop = this.getLandmarkWorldPosition("headTop", new THREE.Vector3());
    const headBone = this.getBone("head");
    if (headBone) {
      const headW = headBone.getWorldPosition(new THREE.Vector3());
      const headOff = headTop ? headTop.clone().sub(headW).multiplyScalar(0.38) : upDir.clone().multiplyScalar(0.09);
      addCapsule("COL_head", "head", "head", "head", r("COL_head", 0.135), headOff, headOff);
    }

    // Arms, Palms, Fingertips & Legs
    for (const side of ["left", "right"]) {
      const S = side === "left" ? "L" : "R";
      addCapsule(`COL_upperArm_${S}`, `${side}_arm`, `${side}UpperArm`, `${side}LowerArm`, r(`COL_upperArm_${S}`, 0.045));
      addCapsule(`COL_forearm_${S}`, `${side}_arm`, `${side}LowerArm`, `${side}Hand`, r(`COL_forearm_${S}`, 0.042));
      if (this.getBone(`${side}MiddleIntermediate`)) {
        addCapsule(`COL_hand_palm_${S}`, `${side}_hand`, `${side}Hand`, `${side}MiddleIntermediate`, r(`COL_hand_palm_${S}`, 0.025));
      }
      for (const finger of ["Thumb", "Index", "Middle"]) {
        const distB = `${side}${finger}Distal`;
        if (this.getBone(distB)) {
          addCapsule(`COL_tip_${finger}_${S}`, `${side}_hand`, distB, distB, r(`COL_tip_${finger}_${S}`, 0.012));
        }
      }
      addCapsule(`COL_thigh_${S}`, `${side}_leg`, `${side}UpperLeg`, `${side}LowerLeg`, r(`COL_thigh_${S}`, 0.075));
      addCapsule(`COL_shin_${S}`, `${side}_leg`, `${side}LowerLeg`, `${side}Foot`, r(`COL_shin_${S}`, 0.058));
    }
  }

  _buildBodyCalibration() {
    const boneNameByNode = new Map([...this.bones].map(([name, bone]) => [bone, name]));
    const bones = BONE_NAMES.map(name => {
      const bone = this.getBone(name);
      if (!bone) return { name, available: false, parent: null, restPosition: null, restRotation: null, childSegmentLengths: [] };
      let parent = bone.parent;
      while (parent && !boneNameByNode.has(parent)) parent = parent.parent;
      const worldPosition = bone.getWorldPosition(new THREE.Vector3());
      const childLengths = [...this.bones].filter(([, child]) => {
        let ancestor = child.parent;
        while (ancestor && !boneNameByNode.has(ancestor)) ancestor = ancestor.parent;
        return ancestor === bone;
      }).map(([, child]) => worldPosition.distanceTo(child.getWorldPosition(new THREE.Vector3())));
      return {
        name,
        available: true,
        parent: parent ? boneNameByNode.get(parent) : null,
        restPosition: this.restPositions.get(name)?.toArray().map(value => Number(value.toFixed(4))) ?? [0, 0, 0],
        restRotation: this.restRotations.get(name)?.toArray().map(value => Number(value.toFixed(4))) ?? [0, 0, 0, 1],
        childSegmentLengths: childLengths.map(value => Number(value.toFixed(4)))
      };
    });
    const scene = this.avatar?.scene;
    const points = Object.fromEntries(ANATOMICAL_POINTS.map(([name, labelJa, boneName, definition]) => {
      const anchor = this.virtualLandmarks.get(name);
      const bone = anchor ? this.getBone(anchor.bone) : this.getBone(boneName);
      const worldPosition = bone && anchor
        ? bone.localToWorld(anchor.offset.clone())
        : bone?.getWorldPosition(new THREE.Vector3());
      const rootPosition = worldPosition && scene
        ? scene.worldToLocal(worldPosition.clone())
        : worldPosition;
      const offset = anchor?.offset ?? new THREE.Vector3();
      return [name, {
        labelJa,
        definition,
        bone: anchor?.bone ?? boneName,
        available: Boolean(bone),
        offsetBoneLocal: bone ? offset.toArray().map(value => Number(value.toFixed(4))) : null,
        restPositionRootLocal: rootPosition
          ? rootPosition.toArray().map(value => Number(value.toFixed(4))) : null
      }];
    }));
    for (const [name, anchor] of this.virtualLandmarks) {
      if (!points[name]) {
        const bone = this.getBone(anchor.bone);
        const worldPosition = bone?.localToWorld(anchor.offset.clone());
        const rootPosition = worldPosition && scene
          ? scene.worldToLocal(worldPosition.clone()) : worldPosition;
        points[name] = {
          labelJa: name,
          definition: "モデル外形から推定し、headボーンに固定した仮想ランドマーク",
          bone: anchor.bone,
          available: Boolean(bone),
          offsetBoneLocal: anchor.offset.toArray().map(value => Number(value.toFixed(4))),
          restPositionRootLocal: rootPosition
            ? rootPosition.toArray().map(value => Number(value.toFixed(4))) : null
        };
      }
    }
    this.bodyCalibration = {
      schema: "vrm-humanoid-body-map-v1",
      coordinateFrame: "VRM normalized humanoid bones; restPosition is parent-local, restPositionRootLocal is relative to avatar root, rotations are [x,y,z,w]",
      forwardAxis: "-Z",
      upAxis: "+Y",
      units: "meters and radians",
      scope: "All VRM 1.0 Humanoid bone slots and semantic joint landmarks. Missing slots are listed with available=false. Mesh surface vertices and unrigged anatomy are not individually named.",
      bones,
      points
    };
  }

  _measureDimensions() {
    if (!this.avatar?.scene) return;
    const box = new THREE.Box3().setFromObject(this.avatar.scene);
    this.height = Math.max(0.3, box.max.y - box.min.y);
  }

  _captureArmLengths() {
    const shoulder = new THREE.Vector3();
    const elbow = new THREE.Vector3();
    const wrist = new THREE.Vector3();
    const armDirection = new THREE.Vector3();
    const bendDirection = new THREE.Vector3();
    const rootInverseRotation = new THREE.Quaternion();
    this.avatar?.scene?.getWorldQuaternion(rootInverseRotation);
    rootInverseRotation.invert();

    for (const side of ["left", "right"]) {
      const upper = this.getBone(side + "UpperArm");
      const lower = this.getBone(side + "LowerArm");
      const hand = this.getBone(side + "Hand");
      if (!upper || !lower || !hand) continue;

      upper.getWorldPosition(shoulder);
      lower.getWorldPosition(elbow);
      hand.getWorldPosition(wrist);

      const upperLen = shoulder.distanceTo(elbow);
      const lowerLen = elbow.distanceTo(wrist);
      armDirection.subVectors(wrist, shoulder);
      const armReach = armDirection.length();
      if (armReach > 1e-5) armDirection.multiplyScalar(1 / armReach);
      bendDirection.subVectors(elbow, shoulder);
      bendDirection.addScaledVector(armDirection, -bendDirection.dot(armDirection))
        .applyQuaternion(rootInverseRotation);
      if (bendDirection.length() < upperLen * 0.05) {
        const sideSign = side === "left" ? -1 : 1;
        bendDirection.set(sideSign * 0.45, -0.25, 0.86);
      }
      bendDirection.normalize();
      this.armLengths.set(side, {
        upper: upperLen,
        lower: lowerLen,
        total: upperLen + lowerLen,
        bendDirection: bendDirection.clone(),
        // Store normalized-bone local segment directions. VRM models do not
        // share Euler axes, so IK must align these measured vectors.
        upperRestDirection: upper.worldToLocal(elbow.clone()).normalize(),
        lowerRestDirection: lower.worldToLocal(wrist.clone()).normalize()
      });
    }
  }

  _captureLegLengths() {
    const hipPos = new THREE.Vector3();
    const kneePos = new THREE.Vector3();
    const footPos = new THREE.Vector3();
    const hipsInverse = new THREE.Quaternion();
    const restChainDir = new THREE.Vector3();
    const restElbowOffset = new THREE.Vector3();

    const hips = this.getBone("hips");
    if (hips) {
      hips.getWorldQuaternion(hipsInverse).invert();
    }

    for (const side of ["left", "right"]) {
      const upper = this.getBone(side + "UpperLeg");
      const lower = this.getBone(side + "LowerLeg");
      const foot = this.getBone(side + "Foot");
      if (!upper || !lower || !foot) continue;

      upper.getWorldPosition(hipPos);
      lower.getWorldPosition(kneePos);
      foot.getWorldPosition(footPos);

      restChainDir.copy(footPos).sub(hipPos).normalize().applyQuaternion(hipsInverse);
      restElbowOffset.copy(kneePos).sub(hipPos).applyQuaternion(hipsInverse);
      restElbowOffset.addScaledVector(restChainDir, -restElbowOffset.dot(restChainDir));
      if (restElbowOffset.length() < hipPos.distanceTo(kneePos) * 0.06) {
        restElbowOffset.set(0, 0, -1);
        restElbowOffset.addScaledVector(restChainDir, -restElbowOffset.dot(restChainDir));
      }
      if (restElbowOffset.z > 0) restElbowOffset.negate();
      restElbowOffset.normalize();

      const upperLen = hipPos.distanceTo(kneePos);
      const lowerLen = kneePos.distanceTo(footPos);
      this.legLengths.set(side, {
        upper: upperLen,
        lower: lowerLen,
        total: upperLen + lowerLen,
        bendDirection: restElbowOffset.clone()
      });

      if (this.avatar?.scene) {
        this.legRestFootPositions.set(side, this.avatar.scene.worldToLocal(footPos.clone()));
        const rootInverse = this.avatar.scene.getWorldQuaternion(new THREE.Quaternion()).invert();
        this.legRestFootRootRotations.set(side, rootInverse.multiply(foot.getWorldQuaternion(new THREE.Quaternion())));
      }
      // Feet are blended through their parent-local quaternion in both gait
      // settling and the whole-body solver, so keep the captured rest frame local.
      this.legRestFootRotations.set(side, foot.quaternion.clone());
    }
  }

  _captureFingerFlexAxes() {
    this.fingerFlexAxes.clear();
    const scene = this.avatar?.scene;
    if (!scene) return;
    scene.updateMatrixWorld(true);
    const sceneQInv = scene.getWorldQuaternion(new THREE.Quaternion()).invert();
    const posInModel = name => {
      const b = this.getBone(name);
      return b ? scene.worldToLocal(b.getWorldPosition(new THREE.Vector3())) : null;
    };
    const leftSh = posInModel("leftUpperArm");
    const rightSh = posInModel("rightUpperArm");
    const up = new THREE.Vector3(0, 1, 0);
    const down = new THREE.Vector3(0, -1, 0);
    const leftDir = leftSh && rightSh
      ? leftSh.clone().sub(rightSh).setY(0).normalize()
      : new THREE.Vector3(-1, 0, 0);
    const fingers = ["Thumb", "Index", "Middle", "Ring", "Little"];

    for (const side of ["left", "right"]) {
      const outDir = side === "left" ? leftDir.clone() : leftDir.clone().negate();
      // Curl axis in model space: rotates T-pose outstretched fingertips downward toward the palm
      const curlAxisModel = new THREE.Vector3().crossVectors(outDir, down).normalize();
      const indexBase = posInModel(`${side}IndexProximal`);
      const middleBase = posInModel(`${side}MiddleProximal`);
      const littleBase = posInModel(`${side}LittleProximal`);
      const ulnarDir = indexBase && littleBase
        ? littleBase.clone().sub(indexBase).normalize()
        : new THREE.Vector3().crossVectors(down, outDir).normalize();
      // Inward-across-palm target direction for thumb opposition & flexion
      const thumbMetacarpalTarget = down.clone().multiplyScalar(0.55).addScaledVector(ulnarDir, 0.85).normalize();
      const thumbFlexTarget = down.clone().multiplyScalar(0.75).addScaledVector(ulnarDir, 0.65).normalize();

      for (const finger of fingers) {
        const segs = finger === "Thumb"
          ? ["Metacarpal", "Proximal", "Distal"]
          : ["Proximal", "Intermediate", "Distal"];
        for (let si = 0; si < segs.length; si++) {
          const seg = segs[si];
          const name = `${side}${finger}${seg}`;
          const bone = this.getBone(name);
          if (!bone) continue;
          let axisModel = curlAxisModel.clone();
          if (finger === "Thumb") {
            const p0 = posInModel(`${side}ThumbMetacarpal`) || posInModel(`${side}ThumbProximal`) || posInModel(name);
            const p1 = posInModel(`${side}ThumbDistal`) || posInModel(`${side}ThumbProximal`) || p0;
            const segStart = posInModel(name) || p0;
            const segEnd = si < segs.length - 1 ? (posInModel(`${side}Thumb${segs[si + 1]}`) || p1) : p1;
            const dir = segEnd && segStart && segEnd.distanceToSquared(segStart) > 1e-8
              ? segEnd.clone().sub(segStart).normalize()
              : (p1 && p0 && p1.distanceToSquared(p0) > 1e-8 ? p1.clone().sub(p0).normalize() : null);
            if (dir) {
              const targetDir = seg === "Metacarpal" ? thumbMetacarpalTarget : thumbFlexTarget;
              const thumbAxis = new THREE.Vector3().crossVectors(dir, targetDir);
              if (thumbAxis.lengthSq() > 1e-6) {
                axisModel = thumbAxis.normalize();
              }
            }
          }
          const restModelQ = bone.getWorldQuaternion(new THREE.Quaternion()).premultiply(sceneQInv);
          const localAxis = axisModel.clone().applyQuaternion(restModelQ.invert()).normalize();
          if (localAxis.lengthSq() > 0.5) {
            this.fingerFlexAxes.set(name, localAxis);
          }
        }
      }
    }
  }

  getFingerFlexAxis(name) {
    return this.fingerFlexAxes.get(name) || null;
  }

  getBone(name) {
    return this.bones.get(name) || this.humanoid?.getNormalizedBoneNode(name) || null;
  }

  getRestRotation(name) {
    return this.restRotations.get(name)?.clone() || new THREE.Quaternion();
  }

  getRestPosition(name) {
    return this.restPositions.get(name)?.clone() || new THREE.Vector3();
  }

  getBoneWorldPosition(name, target = new THREE.Vector3()) {
    const bone = this.getBone(name);
    if (!bone) return null;
    return bone.getWorldPosition(target);
  }

  getLandmarkWorldPosition(name, target = new THREE.Vector3()) {
    const virtual = this.virtualLandmarks.get(name);
    if (virtual) {
      const bone = this.getBone(virtual.bone);
      if (!bone) return null;
      return bone.localToWorld(target.copy(virtual.offset));
    }
    return this.getBoneWorldPosition(this.bodyCalibration?.points[name]?.bone ?? name, target);
  }

  getBoneWorldQuaternion(name, target = new THREE.Quaternion()) {
    const bone = this.getBone(name);
    if (!bone) return null;
    return bone.getWorldQuaternion(target);
  }

  resetToRestPose() {
    for (const [name, bone] of this.bones.entries()) {
      const restRot = this.restRotations.get(name);
      if (restRot) bone.quaternion.copy(restRot);
      const restPos = this.restPositions.get(name);
      if (restPos) bone.position.copy(restPos);
    }
    if (this.avatar?.scene) {
      this.avatar.scene.updateMatrixWorld(true);
    }
  }
}
