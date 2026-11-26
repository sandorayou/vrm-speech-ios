# vrm-speech 自律身体エージェント化：実装設計 v1

対象: アップロード済み `vrm-speech (3).zip` の `main.js`, `motor-network.js`, `motion_planner.js`, `vite.config.js`, `script.js`。
目的: AI が未登録の身体動作を、現在姿勢と環境を見ながら、時間付きの軌道として創作・実行・修正する。既存の会話UI、VRM表示、音声・表情は維持する。

## 1. 現状分析（ソースに確認できた事実）

- `main.js` の `animate(now, dt)` は `active`（発話）に基づき `gesture`, `parts`, `targets`, `positionTarget` を適用。動作が主に発話時間進行に結びついている。
- `motor-network.js` は `ANATOMICAL_POSES` と `SEMANTIC_MAPPINGS` から関節姿勢を計算し、`planForUtterance` で更新する。`update(dt)` は空。
- `vite.config.js` の `AI_DIRECTOR_SYSTEM_PROMPT` はセリフ＋ `gesture` + `positionDelta` 中心。`normalizeDirectorLines` は `applyAiActionDirective` によって既知のアクションへ変換する。`targets` は現行の API 正規化返却に含まれない。
- `main.js` は `avatarProfile`, `history`, `listener` を `/api/chat` に送るが、現行 `/api/chat` の実プロンプトでは `message` のみを主に使用している。
- `main.js` は `getNormalizedBoneNode` で正規化ボーンを取得し、腕・脚長を測定し、簡易IKとVRMAクリップの再生を持つ。この部分は資産。
- 位置移動は `resolveLinePosition` による画角内への制限を含む。自由な部屋移動には別の移動管理が必要。

## 2. 必須設計原則

1. 行動は発話とは独立したタイムラインで走る。無言でも行動し、発話途中でも行動を変更できる。
2. LLM は毎フレームの骨角を生成しない。1〜数秒の目標やキーフレームを考え、常時動く Motion Executor が補間・IK・制約処理をする。
3. LLM の動作語彙を閉じた `gesture` enum にしない。部位の目標位置・方向・経路・接触・姿勢・タイミング・優先度を指定できる汎用コマンドを使う。
4. 重要: 「どんな動きも一発で自然」は保証できない。到達不能・接触不可は実行拒否、部分実行、代替提案として明示する。
5. 1フレーム内のボーン回転の書き手は **一箇所**。複数プランナーが同時に直接ボーンを書き換えない。レイヤーごとにポーズを合成してから適用。
6. 外部AIからの任意JavaScript / shell / 関節上限無視の命令を実行しない。厳密なJSON検証を行う。

## 3. 新規ファイルと責務

- `src/body/AvatarRig.js`: VRM正規化ボーン、静止姿勢、長さ、身体マーカー、制約、接地フラグ、座標変換。
- `src/body/WorldState.js`: 実際の関節・手足・root姿勢、床、物体、接触判定、現在の行動結果を取得。
- `src/body/ActionProtocol.js`: JSON解析・型・単位・数値・上限検証。許可された `part`, `bone`, `frame`, `objectId` をチェック。
- `src/body/ActionScheduler.js`: 時間付きの複数トラック、割り込み、ブレンド、完了/失敗報告を管理。
- `src/body/WholeBodySolver.js`: 手足IK、肘・膝ヒント、腰・胴、足接地、支持基底と重心近似の制約、可動域補正。
- `src/body/LocomotionController.js`: ルート軌道、足の接地/遊脚サイクル、方向転換、段差・障害物処理。
- `src/body/PoseMixer.js`: 動作軌道、視線、表情、呼吸、瞬き、待機揺れ、音声同期を適用直前に合成。
- `src/agent/AutonomousAgent.js`: WorldState を読んでAIに行動計画を求め、計画・監視・再計画する。
- `src/agent/AutonomyState.js`: `idle | planning | acting | speaking | interrupted | recovering` と優先度。
- `server/body-agent.js` （または `vite.config.js` プラグインから切り出し）: `/api/agent/plan` エンドポイント、Codex CLI連携、応答検証。

## 4. WorldState（モデルに渡す身体の理解）

座標系を必ず明記: 単位はメートル、時間は秒。`rootLocal`, `world`, `boneLocal` を厳密区別。

```json
{
  "stateSeq": 1234,
  "timeSec": 456.2,
  "avatar": {
    "height": 1.63,
    "root": {"position": [0,0,0], "yawRad": 0},
    "currentPose": "standing",
    "support": {"leftFoot": true, "rightFoot": true},
    "landmarksWorld": {"head": [0,1.48,0], "leftHand": [-0.32,0.9,0.1], "rightHand": [0.32,0.9,0.1]},
    "limbs": {"rightArmReach": 0.52, "leftArmReach": 0.51},
    "jointLimitsProfile": "calibrated-v1"
  },
  "scene": {
    "floorY": 0,
    "objects": [{"id":"chair-1", "type":"chair", "position":[1,0,0.5], "size":[0.5,0.8,0.5], "interactionPoints": {"seat":[1,0.46,0.5]}}]
  },
  "activity": {"actionId":"a-17", "progress":0.37, "status":"acting"},
  "input": {"userText":null, "isSpeaking":false}
}
```

## 5. ActionPlan（固定ジェスチャーなしの汎用形式）

```json
{
  "planId": "p-001",
  "baseStateSeq": 1234,
  "durationSec": 2.6,
  "intent": "少し考えながら頭をかく",
  "speech": [{"startSec":0.5, "text":"うーん、どうしようかな。"}],
  "tracks": [
    {"part":"rightHand", "frame":"bone", "reference":"head", "keys":[
      {"t":0, "holdCurrent":true},
      {"t":0.8, "position":[0.19,-0.05,0.12]},
      {"t":1.1, "position":[0.18,0.01,0.12]},
      {"t":1.4, "position":[0.19,-0.04,0.12]},
      {"t":2.6, "holdRest":true}
    ]},
    {"part":"gaze", "frame":"rootLocal", "keys":[
      {"t":0, "position":[0,1.5,2]},
      {"t":0.8, "position":[-0.7,1.4,1.7]},
      {"t":2.6, "position":[0,1.5,2]}
    ]}
  ],
  "constraints": {"feetPlanted":true, "enforceJointLimits":true, "avoidSelfCollision":true},
  "onUnreachable":"project-and-report"
}
```

## 6. 実装フェーズ概要
- Phase 1: 身体認識と外部ターゲット制御（AvatarRig, WorldState, ManualTargetController, Legacy/Autonomous切替, 開発UI）
- Phase 2: ActionPlan再生（ActionProtocol, ActionScheduler, WholeBodySolver, PoseMixer）
- Phase 3: AI接続と自発行動（/api/agent/plan, 自律計画ループ）
- Phase 4: 歩行と環境（3D空間、障害物、接触判定）
- Phase 5: 動作品質（歩容クリップ、自然な姿勢ブレンド）
