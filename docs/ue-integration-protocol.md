# UE 5.4 接続プロトコル

既存のVite APIを使う。UEは実行中のVite URL（このPCの現在の起動先は `http://127.0.0.1:5174`）へHTTP接続し、AI資格情報はUEへ渡さない。サーバーはローカルホストのみにbindされている。

## 使用API

### 会話

`POST /api/chat`、`Content-Type: application/json`

```json
{
  "message": "こんにちは",
  "engine": "fast",
  "history": [],
  "worldState": { "avatar": { "root": { "position": [0, 0, 0], "yawRad": 0 } } }
}
```

応答には `ok`, `engine`, `lines[]` があり、各lineにテキストと演出の情報が含まれる。Web側の完全な会話形式を使う場合は、追加フィールドを保持する。

### 全身動作計画

`POST /api/agent/plan`、`Content-Type: application/json`

```json
{
  "state": {
    "stateSeq": 1,
    "units": { "distance": "meters", "time": "seconds" },
    "coordinateFrames": {
      "world": "scene world coordinates",
      "rootLocal": "relative to avatar root; +Y up; -Z forward"
    },
    "environment": { "floor": { "height": 0 }, "obstacles": [], "objects": [] },
    "avatar": {
      "height": 1.7,
      "root": { "position": [0, 0, 0], "yawRad": 0 },
      "landmarksWorld": {},
      "handWorkspace": {},
      "bodyMap": null
    },
    "activity": { "isSpeaking": false, "isWalking": false }
  },
  "reason": "user_conversation",
  "userText": "こんにちは",
  "conversationReply": "こんにちは！",
  "allowSpeech": true,
  "engine": "fast",
  "history": [],
  "listener": { "position": [0, 1.55, -1.5], "eyeHeight": 1.55 },
  "recentPlans": []
}
```

成功応答は `{ "ok": true, "plan": ActionPlan, "source": "..." }`。失敗時はHTTP 500と`{ "ok": false, "error": "..." }`。

ActionPlan全体を保持する。最低限、`planId`, `baseStateSeq`, `durationSec`, `intent`, `posture`, `constraints`, `speech[]`, `tracks[]` を扱う。各trackは`part`, `frame`, optional `reference`/`relativeTo`, `keys[]`を持つ。keyは秒単位の`t`と、`position`, `rotation`, `yaw`, `shape`, `holdCurrent`, `holdRest`等を含む。未知の将来フィールドもJSONに残し、無言で間引かない。

## 対応する身体トラック名

`root`, `gaze`, `leftHand`, `rightHand`, `leftElbowHint`, `rightElbowHint`, `leftFoot`, `rightFoot`, `leftKneeHint`, `rightKneeHint`, `leftWrist`, `rightWrist`, `hips`, `chest`, `head`, `leftFingers`, `rightFingers`, `landmark`。

指形状は`relaxed`, `open`, `curl`, `point`, `pinch`。フレームは`world`, `rootLocal`, `bone`, `relative`。ランドマークの`reference`には`headTop`等の許可名が入る。すべてのPlanは必ずしも全トラックを含まない。

## 座標・時間・変換

- APIの距離はメートル、時刻は秒、角度はラジアン。
- UEワールド位置の距離はセンチメートルなので、位置値をUEへ適用する境界で一度だけ`×100`する。角度のラジアンはUE APIに合わせ度へ変換してから適用する。
- 既存VRM実行器では`rootLocal`の`+Y`が上、`-Z`がキャラクター前方。UE Skeletonのボーン軸はVRM4Uの実リグで確認し、rootLocal変換時に一度だけ変換する。
- `root`の`world`位置は絶対位置。腕や視線はtrackの`frame`に従う。フレームを無視した加算は禁止。
- ブリッジの`OnPoseSample`は、各ターゲットのメートル/ラジアン値、part/frame/reference、shape補間、holdCurrent/holdRestを毎Tickで通知する。`DueSpeechJson`は開始時刻を越えたspeech itemを一度だけ含む。
- 同じPlan内のkeyは時刻順に補間する。実行終了時はrestへ戻す指示を尊重する。停止時は現在姿勢から安全にブレンドする。

## 安全・互換性

- HTTPタイムアウトは30秒まで。Plan `durationSec`は1〜60秒、track数・key数・本文長を上限付きで扱う。
- 数値が有限でない、位置配列長が違う、時間が範囲外、未知のpartが来た場合はPlanを拒否してエラーを表示する。
- 受信したPlanの全体サイズを制限し、画面に表示するテキストは長さを制限する。
- 手先目標は現在の身体寸法と手の到達領域で制約する。範囲外を実行した場合は`unreachable`として扱う。
- `allowSpeech:false`では自律Planに音声を含めない。会話中は自律Planを中断/一時停止し、会話終了後に再開する。
- 視線・手足・rootの任意値を毎Tick別々に直接上書きしない。Animation Blueprint/Control Rigの単一の最終ポーズ経路へ渡す。

## 現在の実装差

UE用`/api/ue/chat`は会話応答の薄いラッパーであり、ActionPlan APIの代わりにはならない。Vite側にはUE向けcommand queueとautonomous endpointがある。C++ソースにはActionPlan全体の受信、基本的な時系列サンプル、発話cue通知を実装し、UE 5.4.4でプラグインのビルド成功を確認した。

### 実機接続の確認状況（2026-11-22）

- `CBP_VRMCharacter`に`VrmSpeechOverlayComponent`と`VrmSpeechClientComponent`を追加し、接続URLを両方`http://127.0.0.1:5174`に設定済み。
- PIEで`VRM Speech Studio (UE 5.4)` UIとWorldState更新表示が出ることを確認。表示用Mesh選択を`J_Bip_C_Hips`で判定し、他のSkeletal Mesh描画を隠す処理を追加後、PIEで大きな前景Meshが消え、キャラクターとUIが残ることを確認。歩行は未確認。
- `ABP_VRMRetarget`のRetarget Pose From Meshは`RTG_UEFN_h`を参照する。現在確認できている`CBP_VRMCharacter.uasset`文字列には`Manny`, `Mesh`, `RTG_UEFN_h`, `SK_h`が含まれるが、タグがソース側/ターゲット側のどちらに設定されているか、AnimGraphが正しいメッシュを選ぶかはPIEで未確認。Tポーズ解消とMotion Matchingは未確認。
- OverlayのVRMメッシュ選択を`J_Bip_C_Hips`骨で識別し、VRMが見つかった場合に他のSkeletal Mesh描画を隠す処理を追加。UE 5.4.4のC++ビルド成功後、PIEで別Meshが消えることを確認。
- `.uproject`で`WmfMedia`を有効化。UEは`/api/tts`へWAV形式を要求し、FFmpegでMP3からWAVへ変換する経路を実装。APIはHTTP 200とRIFF/WAVEデータを返す。PIEの挨拶操作からWAVファイル生成まで確認し、`UFileMediaSource`経由へ変更した後はWmfMediaのファイル読込エラーが出ないことを確認。スピーカー出力自体は未確認。
- `/api/health`、WorldState POST、`/api/ue/command` GET、`/api/tts` MP3/WAV POSTはローカルHTTP 200を確認。UI経由chat/planとUE内音声再生・表情適用は未確認。
- `/api/ue/command`はGETによるキュー取得APIである。POSTで叩くと404になる。5174のトップページ応答だけでは各APIの稼働確認にならない。
- ActionPlanのroot移動/yaw、Pawn全体のgaze yaw、speech cue再生は部分実装。head/chest/hips/hand/foot/fingerをAnimBP/Control Rigで骨格へ適用するExecutor、Full Body IK、制約、足接地、自律ループ、音素解析viseme、呼吸、VRMA/GLB読み込みは未実装。したがって「vrm-speech全機能移植完了」とは言えない。

### 次に行う順序

1. `ABP_VRMRetarget`のSource Mesh Component TagをソースManny Meshに合わせ、ターゲットのVRM Meshがアニメーションするよう修正する。Tポーズ/歩行をPIEで確認する。
2. `OnPoseSample`をControl Rig/AnimBPの単一ポーズ経路に接続し、head/chest/hips、手足IK、指、関節制限を実装する。
3. chat/ActionPlan、TTS→WAV→WmfMedia、表情・瞬き・viseme、会話割込み/自律loopをPIEで一連に検証する。現状のUE移植は部分段階で、完了ではない。

## `SK_h` のUEエディター確認値

UE 5.4.4のSkeletal Mesh Editorと`SK_h.uasset`のアセットデータで確認した体幹ボーンは`J_Bip_C_Hips`, `J_Bip_C_Spine`, `J_Bip_C_Chest`, `J_Bip_C_UpperChest`, `J_Bip_C_Neck`, `J_Bip_C_Head`。Morph Targetには`Fcl_ALL_{Neutral,Angry,Fun,Joy,Sorrow,Surprised}`, `Fcl_EYE_Close{,_L,_R}`, `Fcl_MTH_{A,I,U,E,O}`がある。これは名前の存在確認で、Morphのランタイム反映は未確認。手足/目のボーン名と軸向きは未確認。Meshのプレビューは参照ポーズで、アニメーション確認ではない。
