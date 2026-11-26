import * as THREE from "three";

const aliases = {
  headTop: ["頭", "髪", "頭のてっぺん", "髪の毛"], neckBase: ["首"],
  chestFront: ["胸の前", "胸"], backCenter: ["背中", "腰の後ろ"],
  pelvisCenter: ["腰", "骨盤"], spineBase: ["腰椎"],
  jaw: ["あご", "アゴ"],
  ...Object.fromEntries(["left", "right"].flatMap(side => {
    const ja = side === "left" ? "左" : "右";
    return [
      [side + "ElbowInner", [ja + "肘の内側"]],
      [side + "ElbowOuter", [ja + "肘の外側"]],
      [side + "KneeFront", [ja + "膝の前", ja + "膝のお皿"]],
      ...Object.entries({ Thumb: "親指", Index: "人差し指", Middle: "中指", Ring: "薬指", Little: "小指" })
        .map(([finger, label]) => [side + finger + "Distal", [ja + label, ja + label + "の先"]])
    ];
  }))
};

export function resolveBodyLandmark(text, rig, hand) {
  const { points = {}, bones = [] } = rig?.bodyCalibration ?? {};
  const normalized = text.normalize("NFKC").toLowerCase().replace(/の(?=[肩肘膝手足目])/gu, "").replace(/ひざ/gu, "膝").replace(/ひじ/gu, "肘");
  const matches = [];
  for (const [id, info] of Object.entries({ ...Object.fromEntries(bones.map(bone => [bone.name, bone])), ...points })) {
    if (!info.available) continue;
    const labels = [id, info.labelJa, ...(aliases[id] ?? [])];
    if (id.startsWith(hand) && points[id]) labels.push(info.labelJa?.slice(1));
    for (const label of labels) {
      if (label && normalized.includes(label.toLowerCase())) matches.push({ id, length: label.length });
    }
  }
  return matches.sort((a, b) => b.length - a.length)[0]?.id ?? null;
}

export function requestedBodyAction(message, rig) {
  const text = String(message).normalize("NFKC");
  const seconds = Number(/(\d+(?:\.\d+)?)\s*秒/u.exec(text)?.[1]);
  const hold = Number.isFinite(seconds) ? Math.min(25, seconds) : null;
  const reach = text.trim().match(/^(?:(右|左|両)(?:の)?)?(?:手|腕)(?:を)?(?:少し|まっすぐ)?(真?前|後ろ|うしろ|前方|後方)(?:に|へ)(?:少し|まっすぐ)?(?:出し|だし|伸ばし|のばし|引い|ひい|動かし)て(?:みて|ください|くれる|ね|[。!?！？\s])*$/u);
  if (reach) {
    return {
      kind: "raise", side: reach[1] === "両" ? "both" : reach[1] === "左" ? "left" : "right",
      level: /前/u.test(reach[2]) ? "front" : "back", hold: hold ?? 0.85
    };
  }
  const raise = text.trim().match(/^(?:じゃあ[、, ]*|少し|軽く|\d+(?:\.\d+)?秒(?:間)?|\s)*(?:(右|左|両)(?:の)?)?(?:手|腕)(?:を|も)?(?:上に|高く|頭の上まで|まっすぐ|ゆっくり|肩の高さまで|横に|前に|\s|[、,]|\d+(?:\.\d+)?秒(?:間)?)*(?:上げ|あげ|挙げ|あが)(?:て(?:みて)?|ろ|よう)(?:ください|くれる|ね|[。!?！？、,\s])*(?:\d+(?:\.\d+)?秒(?:間)?(?:そのまま|キープ)?[。!?！？\s]*)?$/u);
  if (raise) {
    return {
      kind: "raise", side: raise[1] === "両" ? "both" : raise[1] === "左" ? "left" : "right",
      level: /肩の高さ|横に/u.test(text) ? "side" : /前に/u.test(text) ? "front" : "overhead",
      hold: hold ?? 0.85
    };
  }
  const effector = /([左右])(?:の)?手(?:のひら)?で/u.exec(text)
    ?? /([左右])(?:の)?手(?:のひら)?(?:を|の人差し指)/u.exec(text);
  const side = effector?.[1] === "左" ? "left" : "right";
  const simple = !/歩|進ん|移動|近づ|戻|それから|その後|ついで|しながら|反対の手|両手|説明|話して|教えて|触ったら|について|どうして|なぜ/u.test(text);
  if (/ウインク|ういんく|ウィンク|\bwink\b/iu.test(text)) {
    const winkSide = /右目|右/u.test(text) ? "right" : "left";
    return { kind: "wink", side: winkSide, hold: hold ?? 1.25, compact: simple };
  }
  if (/グーパー|ぐーぱー|指(?:を)?(?:動かし|曲げ伸ばし|開閉|にぎにぎ)/u.test(text)) {
    const fSide = /両/u.test(text) ? "both" : /左/u.test(text) ? "left" : side;
    return { kind: "fingerExercise", side: fSide, hold: hold ?? 2.4, compact: simple };
  }
  if (/ピース|チョキ|Vサイン|ブイサイン|\bpeace\b/iu.test(text)) {
    const fSide = /両/u.test(text) ? "both" : /左/u.test(text) ? "left" : side;
    return { kind: "fingerPose", shape: "peace", side: fSide, hold: hold ?? 1.6, compact: simple };
  }
  if (/サムズアップ|グッド(?:サイン)?|親指(?:を)?立て|いいねポーズ/u.test(text)) {
    const fSide = /両/u.test(text) ? "both" : /左/u.test(text) ? "left" : side;
    return { kind: "fingerPose", shape: "thumbsUp", side: fSide, hold: hold ?? 1.6, compact: simple };
  }
  if (/(?:^|[^ァ-ヶー])(?:グー|ぐー)(?:に|して|を|[。!?！？\s]*$)|握りこぶし|拳(?:を)?握|手(?:を)?握/u.test(text)) {
    const fSide = /両/u.test(text) ? "both" : /左/u.test(text) ? "left" : side;
    return { kind: "fingerPose", shape: "fist", side: fSide, hold: hold ?? 1.4, compact: simple };
  }
  if (/(?:^|[^ァ-ヶー])(?:パー|ぱー)(?:に|して|を|[。!?！？\s]*$)|(?:手|指)(?:を)?(?:大きく)?開い/u.test(text)) {
    const fSide = /両/u.test(text) ? "both" : /左/u.test(text) ? "left" : side;
    return { kind: "fingerPose", shape: "open", side: fSide, hold: hold ?? 1.4, compact: simple };
  }
  if (/人[差さ]し指|人指し指/u.test(text) && /立て|伸ば|掲げ/u.test(text)) {
    const behind = /胸の(?:後ろ|裏)|背中側/u.test(text)
      || (!/胸の(?:真)?前/u.test(text) && /後ろで|背中で/u.test(text));
    return { kind: "point", side, behind, hold: hold ?? 1.5, compact: simple };
  }
  const touching = /触|さわ|撫|なで/u.test(text);
  if (touching || (/手/u.test(text) && /動か|置い|移し|伸ば|持って/u.test(text))) {
    const destination = text.replace(/(?:右|左)?(?:の)?手(?:のひら)?(?:を|で)(?=.+)/gu,
      (match, offset) => match.endsWith("で") || offset < 4 && !touching ? "" : match);
    const landmark = resolveBodyLandmark(destination, rig, side);
    if (landmark) {
      return { kind: "touch", side, landmark, hold: hold ?? 1.2,
        compact: simple };
    }
  }
  if (/(?:ひざ|膝).{0,4}(?:伸ば|のば|曲げ|まげ)/u.test(text)) {
    return { kind: /曲げ|まげ/u.test(text) ? "bend" : "extend", hold: hold ?? 1, compact: simple };
  }
  if (/ガリレオ|実に面白い|湯川/u.test(text)) {
    // 湯川学の「実に面白い」ポーズは「フレミングの左手の法則」がモチーフのため既定は左手（右手指定時のみ右手）
    return { kind: "galileo", side: /右手/u.test(text) ? "right" : "left", hold: hold ?? 2.8, compact: simple };
  }
  if (/ジョジョ|jojo/iu.test(text) && /ポーズ|立ち/u.test(text)) {
    return { kind: "jojo", hold: hold ?? 2.8, compact: simple };
  }
  if (/シェー/u.test(text) && /ポーズ|して|やって/u.test(text)) {
    return { kind: "sheeh", hold: hold ?? 2.6, compact: simple };
  }
  if (/敬礼|けいれい|\bsalute\b/iu.test(text)) {
    return { kind: "salute", side: /左手/u.test(text) ? "left" : "right", hold: hold ?? 2.2, compact: simple };
  }
  if (/ガッツポーズ/u.test(text)) {
    return { kind: "guts", side: /両/u.test(text) ? "both" : /左/u.test(text) ? "left" : "right", hold: hold ?? 2.2, compact: simple };
  }
  if (/腕(?:を)?組|腕組み/u.test(text)) {
    return { kind: "crossArms", hold: hold ?? 2.8, compact: simple };
  }
  if (/考える人|ロダン/u.test(text)) {
    return { kind: "thinker", side: /左手/u.test(text) ? "left" : "right", hold: hold ?? 2.8, compact: simple };
  }
  if (/ジャンプ|跳んで|跳べ|跳び|飛んで|\bjump\b/iu.test(text) && !/バク転|宙返り|スキップ/u.test(text)) {
    return { kind: "jump", oneLeg: /片足|片脚/u.test(text), side, compact: simple && /(?:ジャンプ|跳んで|飛んで|jump)(?:して|しよう|みて)?[。！？!\s]*$/iu.test(text) };
  }
  return null;
}
export function gestureHandDirection(side, shape, landmark, rig) {
  if (shape === "pointUp" || shape === "fleming") return new THREE.Vector3(0, 1, -0.08).normalize();
  if (shape !== "touchLandmark" || !landmark || !rig) return null;
  const scene = rig.avatar.scene;
  const point = rig.getLandmarkWorldPosition(landmark);
  const shoulder = rig.getBoneWorldPosition(side + "UpperArm");
  if (!point || !shoulder) return null;
  const direction = scene.worldToLocal(point).sub(scene.worldToLocal(shoulder));
  const lateral = side === "left" ? 1 : -1;
  direction.x += lateral * rig.height * 0.14;
  direction.z += rig.height * 0.05;
  return direction.lengthSq() > 1e-6 ? direction.normalize() : new THREE.Vector3(lateral, 0, 0);
}

export function getContactPoint(rig, side, landmark) {
  if (!landmark) return null;
  const scene = rig.avatar.scene;
  const point = rig.getLandmarkWorldPosition(landmark);
  if (!point) return null;
  const local = scene.worldToLocal(point);
  if (rig.virtualLandmarks.has(landmark)) return local;
  const bone = rig.bodyCalibration?.points[landmark]?.bone ?? landmark;
  const direction = gestureHandDirection(side, "touchLandmark", landmark, rig);
  if (!direction) return local;
  // The named joint is usually inside the mesh. Use its calibrated proxy
  // radius on the approach side when the rig has a collider for that joint.
  const radii = rig.bodyColliders.filter(c => c.boneA === bone || c.boneB === bone).map(c => c.radius);
  if (radii.length) local.addScaledVector(direction, -Math.min(...radii));
  return local;
}

export function buildRequestedStage(action, rig, height) {
  const targets = {};
  const local = name => {
    const point = rig.getLandmarkWorldPosition(name);
    return point ? rig.avatar.scene.worldToLocal(point) : null;
  };
  const { kind, side, hold } = action;
  let shape;
  let crouch = 0;
  let expression;
  let fingerSequence;
  if (kind === "wink") {
    const sign = side === "left" ? -1 : 1;
    expression = side === "right" ? "winkRight" : "winkLeft";
    shape = "peace";
    targets.head = { rotation: [0.04, 0, side === "left" ? 0.14 : -0.14] };
    targets[side + "Hand"] = [sign * height * 0.13, height * 0.84, -height * 0.17];
    targets[side + "ElbowHint"] = [sign * height * 0.25, height * 0.62, -height * 0.08];
  }
  if (kind === "galileo") {
    // 湯川学（ガリレオ）「実に面白い」ポーズ:
    // 「フレミングの左手の法則」の形（親指・人差し指・中指を開く fleming）にした手を顔の真正面（口元〜鼻筋・眼鏡の前、X≈0）にかざし、
    // 人差し指が目の高さに来るよう手首の高さを顎〜口元の高さ（headPos.y - 0.11m）に配置する。
    // もう片方の手（添え手）は上げた腕の肘の下（みぞおち・胸の前）に添える。
    const leadSide = side === "right" ? "right" : "left";
    const supSide = leadSide === "left" ? "right" : "left";
    const sign = leadSide === "left" ? -1 : 1;
    const headPos = local("head") ?? new THREE.Vector3(0, height * 0.87, 0);
    // 手首は顎〜口元の少し下に置くと、真上に伸びた人差し指・中指がちょうど顔のど真ん前（鼻筋〜眉間）に重なり、前腕で顔が隠れない！
    const wristY = headPos.y - height * 0.068;
    shape = "fleming";
    targets.head = { rotation: [0.05, -sign * 0.02, sign * 0.03] };
    targets.chest = { rotation: [-0.02, -sign * 0.03, 0] };
    // 顔のど真ん前（Xはほぼ0、顔の前方 -Z = -0.17m）
    targets[leadSide + "Hand"] = [sign * 0.01, wristY, -0.17];
    targets[leadSide + "Fingers"] = "fleming";
    // 肘は下〜手前に自然に下ろし、前腕がほぼ垂直に立ち上がるようにする
    targets[leadSide + "ElbowHint"] = [sign * 0.13, wristY - height * 0.20, -0.22];
    // 反対の手は上げた腕の肘下に軽く添える
    targets[supSide + "Hand"] = [sign * 0.06, wristY - height * 0.17, -0.18];
    targets[supSide + "ElbowHint"] = [-sign * 0.18, wristY - height * 0.24, -0.10];
    targets[supSide + "Fingers"] = "relaxed";
  }
  if (kind === "salute") {
    const leadSide = side === "left" ? "left" : "right";
    const sign = leadSide === "left" ? -1 : 1;
    shape = "open";
    targets.head = { rotation: [-0.03, 0, 0] };
    targets.chest = { rotation: [-0.04, 0, 0] };
    targets[leadSide + "Hand"] = [sign * height * 0.12, height * 0.93, -height * 0.15];
    targets[leadSide + "ElbowHint"] = [sign * height * 0.32, height * 0.78, -height * 0.06];
    targets[leadSide + "Wrist"] = [-0.15, -sign * 0.25, sign * 0.35];
  }
  if (kind === "guts") {
    shape = "fist";
    const activeSides = side === "both" ? ["left", "right"] : [side];
    targets.chest = { rotation: [-0.06, 0, 0] };
    for (const arm of activeSides) {
      const sign = arm === "left" ? -1 : 1;
      targets[arm + "Hand"] = [sign * height * 0.18, height * 0.86, -height * 0.18];
      targets[arm + "ElbowHint"] = [sign * height * 0.26, height * 0.56, -height * 0.08];
    }
  }
  if (kind === "crossArms") {
    shape = "relaxed";
    targets.chest = { rotation: [-0.03, 0.04, 0] };
    targets.head = { rotation: [0.04, 0, -0.04] };
    targets.rightHand = [-height * 0.11, height * 0.70, -height * 0.18];
    targets.rightElbowHint = [height * 0.20, height * 0.58, -height * 0.10];
    targets.leftHand = [height * 0.11, height * 0.68, -height * 0.19];
    targets.leftElbowHint = [-height * 0.20, height * 0.58, -height * 0.10];
  }
  if (kind === "thinker") {
    const leadSide = side === "left" ? "left" : "right";
    const supSide = leadSide === "right" ? "left" : "right";
    const sign = leadSide === "left" ? -1 : 1;
    shape = "fist";
    crouch = height * 0.08;
    targets.head = { rotation: [0.22, -sign * 0.06, sign * 0.08] };
    targets.chest = { rotation: [0.18, 0, 0] };
    targets[leadSide + "Hand"] = [sign * height * 0.04, height * 0.83, -height * 0.18];
    targets[leadSide + "ElbowHint"] = [sign * height * 0.14, height * 0.58, -height * 0.16];
    targets[leadSide + "Fingers"] = "fist";
    targets[supSide + "Hand"] = [sign * height * 0.08, height * 0.62, -height * 0.16];
    targets[supSide + "Fingers"] = "relaxed";
  }
  if (kind === "jojo") {
    shape = "open";
    targets.hips = { rotation: [-0.08, -0.22, 0.16] };
    targets.chest = { rotation: [-0.14, 0.26, -0.18] };
    targets.head = { rotation: [0.10, -0.18, 0.14] };
    targets.rightHand = [height * 0.06, height * 0.91, -height * 0.18];
    targets.rightElbowHint = [height * 0.28, height * 0.80, -height * 0.06];
    targets.leftHand = [-height * 0.22, height * 0.62, height * 0.05];
    targets.leftElbowHint = [-height * 0.30, height * 0.56, height * 0.12];
  }
  if (kind === "sheeh") {
    shape = "open";
    targets.hips = { rotation: [0, 0.12, -0.15] };
    targets.chest = { rotation: [0, -0.14, 0.18] };
    targets.head = { rotation: [0, 0.08, 0.14] };
    targets.rightHand = [height * 0.12, height * 1.04, -height * 0.10];
    targets.rightElbowHint = [height * 0.26, height * 0.85, -height * 0.05];
    targets.leftHand = [height * 0.12, height * 0.72, -height * 0.20];
    targets.leftElbowHint = [-height * 0.20, height * 0.62, -height * 0.10];
  }
  if (kind === "fingerPose" || kind === "fingerExercise") {
    shape = kind === "fingerExercise" ? "open" : action.shape;
    if (kind === "fingerExercise") {
      fingerSequence = ["open", "fist", "open", "fist", "open"];
    }
    const activeSides = side === "both" ? ["left", "right"] : [side];
    for (const arm of activeSides) {
      const sign = arm === "left" ? -1 : 1;
      targets[arm + "Hand"] = [sign * height * 0.14, height * 0.74, -height * 0.22];
      targets[arm + "ElbowHint"] = [sign * height * 0.25, height * 0.56, -height * 0.08];
    }
  }
  if (kind === "point" || kind === "touch") {
    const sign = side === "left" ? -1 : 1;
    const hand = side + "Hand";
    const finger = local(side + "MiddleDistal");
    const wrist = local(hand);
    const fingerReach = finger && wrist ? finger.distanceTo(wrist) * 0.9 : 0.09;
    let target;
    if (kind === "point") {
      target = local(action.behind ? "backCenter" : "chestFront")
        ?? new THREE.Vector3(0, height * 0.72, action.behind ? 0.10 : -0.10);
      target.x += sign * height * (action.behind ? 0.13 : 0.06);
      target.y -= height * 0.075;
      target.z += height * (action.behind ? 0.04 : -0.10);
      shape = "pointUp";
      targets[side + "ElbowHint"] = [sign * height * 0.25, height * 0.49, target.z * 0.55];
    } else {
      shape = "touchLandmark";
      target = getContactPoint(rig, side, action.landmark);
      const shoulder = local(side + "UpperArm");
      const direction = gestureHandDirection(side, shape, action.landmark, rig);
      if (target && shoulder && direction) {
        target.addScaledVector(direction, -fingerReach);
        const reach = rig.armLengths.get(side)?.total ?? height * 0.28;
        crouch = THREE.MathUtils.clamp(shoulder.y - target.y - reach * 0.78, 0, height * 0.40);
        if (crouch < height * 0.04) crouch = 0;
        target.y += crouch;
        targets[side + "ElbowHint"] = [target.x + sign * height * 0.14, target.y - height * 0.06, target.z - height * 0.09];
        if (crouch) {
          const lean = Math.min(0.62, crouch / height * 1.55);
          targets.hips = { rotation: [-lean, 0, 0] };
          targets.chest = { rotation: [-lean * 0.85, 0, 0] };
        }
      }
    }
    if (target) targets[hand] = target.toArray();
  }
  const sides = (kind === "raise" || kind === "fingerPose" || kind === "fingerExercise" || kind === "guts")
    ? (side === "both" ? ["left", "right"] : [side])
    : (kind === "crossArms" || kind === "jojo" || kind === "sheeh" || kind === "galileo" || kind === "thinker")
      ? ["left", "right"]
      : shape ? [side] : [];
  if (kind === "raise") {
    for (const arm of sides) {
      const sign = arm === "left" ? -1 : 1;
      const shoulder = local(arm + "UpperArm") ?? new THREE.Vector3(sign * height * 0.11, height * 0.81, 0);
      const reach = rig.armLengths.get(arm)?.total ?? height * 0.26;
      const direction = new THREE.Vector3(
        ...(action.level === "side" ? [sign, 0, -0.12] : action.level === "front" ? [sign * 0.16, 0, -1]
          : action.level === "back" ? [sign * 0.62, -0.8, 0.6] : [sign * 0.33, 1, -0.24])
      ).normalize();
      targets[arm + "Hand"] = shoulder.clone().addScaledVector(direction, reach * 0.93).toArray();
      targets[arm + "ElbowHint"] = shoulder.clone().add(new THREE.Vector3(sign * reach * 0.52, reach * (action.level === "front" ? -0.25 : 0.20),
        reach * (action.level === "back" ? 0.24 : -0.08))).toArray();
    }
  }
  if (kind === "bend") crouch = height * 0.12;
  const durationSec = crouch > 0 ? 1.4 : kind === "jump" ? 1.35 : kind === "wink" ? 0.55 : 0.85;
  return {
    gesture: kind === "jump" ? (action.oneLeg ? "jump-one-leg" : "jump") : kind === "wink" ? "wink" : "neutral",
    targets, parts: shape ? { fingers: shape } : {}, sides,
    durationSec, holdSec: hold ?? 0, crouch, extendKnees: kind === "extend",
    fixedHandPose: Boolean(shape && !fingerSequence) || kind === "raise",
    ...(fingerSequence ? { fingerSequence } : {}),
    ...(expression ? { expression } : {}),
    contactLandmark: kind === "touch" ? action.landmark : undefined
  };
}
