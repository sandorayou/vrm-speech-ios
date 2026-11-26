# UE 5.4 移植状況

最終確認: 2026-11-22

## 目標

`vrm-speech` の会話AI・ActionPlan・自律動作をUE 5.4のVRMキャラクターへ移す。Web版はAI計画サーバーとして残し、UE側に身体の実行器を作る。

## 現物確認

- WebアプリはVite/Three.js/`@pixiv/three-vrm`。`vite.config.js` が `/api/chat` と `/api/agent/plan` を提供し、開発サーバーは `127.0.0.1:5173` にbindする。
- `src/body/` にActionPlan検証・実行、全身ソルバー、歩行、ポーズ合成、WorldStateのブラウザー実装がある。`src/agent/AutonomousAgent.js` がプランAPIを呼ぶ。
- VRM素材は `vrm-speech/h.vrm` にある。
- UEプロジェクトは `C:\Users\81904\OneDrive - 東京理科大学\ドキュメント\Unreal Projects\GameAnimationサンプル\GameAnimationサンプル.uproject`。UE 5.4.4で、エディターのプロセスも確認した。
- UEプロジェクトに `Plugins/VRM4U` と `Content/SK_h.uasset` がある。VRM4Uインポート済みアセットが存在する。
- UEエディターで `SK_h` を読み取り確認した。体幹は `J_Bip_C_Hips → J_Bip_C_Spine → J_Bip_C_Chest → J_Bip_C_UpperChest → J_Bip_C_Neck → J_Bip_C_Head`。実Morph Targetとして `Fcl_ALL_{Neutral,Angry,Fun,Joy,Sorrow,Surprised}`, `Fcl_EYE_Close{,_L,_R}`, `Fcl_MTH_{A,I,U,E,O}` を確認した。
- `VrmSpeechBridge` を有効化し、`.uproject` に登録済み。UEログでProject pluginとしてマウントされることを確認した。
- Build ToolsにMSVC 14.38.33130、Windows SDK 10.0.26100.0、.NET Framework 4.8 SDKを追加した。UE 5.4.4は明示的に14.38 toolchainを指定してビルドする必要がある。
- UE C++ビルド成功。初回は138/138 actions、最新ソースでは4/4 actions成功（ひとつ前の版は5/5）し、`UnrealEditor-VrmSpeechBridge.dll`を生成した。日本語を含む実パスではMSVC response fileの文字化けがあったため、ASCII一時junction経由でビルドした。
- ブリッジに`CaptureWorldStateFromSkeletalMesh` Blueprint APIを追加し、実Meshのroot、体高、VRM skeleton/骨長/rest transform、主要ランドマーク、腕到達距離、hand workspace、活動状態をplanner軸のメートル単位JSONへ収集する。PIE画面にWorldState更新が表示され、サーバーへの状態POSTも200を確認した。

## UE移植状況

| 領域 | ブラウザー版 | UE側の状態 |
| --- | --- | --- |
| AI会話 | `/api/chat`、最大4つの指示line | C++ HTTPクライアントとOverlay UIあり。PIEにUI表示。会話送信成功とPlan生成は未確認 |
| 時間付きActionPlan | `/api/agent/plan` + `ActionProtocol` | 全Planを検証し、型付きpose sampleとspeech cueを通知。root移動・yaw・actor gaze・speech cueを一部実行。骨格track出力は未接続 |
| 身体状態 | `WorldState` | 実Skeletonから基本状態を収集し、PIEで更新表示、API POST 200を確認 |
| 自律行動の継続・割込み | `AutonomousAgent` | 自律ループ管理未実装。Plan HTTP要求キャンセルあり |
| 全身IK/視線/指 | `WholeBodySolver`、`PoseMixer` | 骨格trackのAnimBP/Control Rig適用、IK、関節制限、指形状は未実装。gazeはPawn全体のyawのみ |
| 歩行/旋回 | `LocomotionController` 等 | PIEでOverlayとWorldStateを確認。修正後は前景の余分なMeshが消え、キャラが表示される。VRMのRetarget歩行・Motion Matchingは未確認 |
| 音声/表情/瞬き | `main.js` | C++に表情Morph mapping、ランダム瞬き、簡易母音サイクル、`/api/tts`取得とMediaPlayer再生経路あり。UEの`WmfMedia`を有効化し、UE用`format:"wav"`出力をFFmpegでMP3から変換、HTTPでRIFF/WAVE応答を確認。UE側もWAV保存へ更新しC++ビルド成功。PIE実音声/表情の再確認は未完了。口形は時間ベース近似で音声解析同期ではない |
| VRMA/GLB | Web loader | UE内互換・リターゲット未確認 |

## 移植単位と受け入れ条件

上から順に実装する。各段階はUEプロジェクトで動作を確認してから次へ進む。

1. **PIE接続確認**：Blueprintにブリッジcomponentを追加し、`/api/chat`と`/api/agent/plan`を呼び、line/plan/statusイベントを画面ログへ出す。OverlayとWorldState POSTは確認済み。チャット/planの成功と失敗経路は未確認。
2. **VRMボディマップ/WorldState**：`SK_h`のSkeletonへ`CaptureWorldStateFromSkeletalMesh`を呼び、実WorldStateのJSON形状、欠損bone、座標軸、heightとworkspaceがplannerの期待に合うかPIEで確認して修正する。
3. **ActionPlan実行器**：HTTP応答を検証し、全trackを単一のAnimBP/Control Rig入力へ渡す。現在はroot移動/yaw、actor gaze、speech cueだけ。最初に頭/胸/腰をAnimGraphの最終ポーズへ通す。
4. **腕・脚のIKと安全制約**：UE Full Body IKまたはControl Rig solverで両腕/脚、elbow/knee hint、wrist、finger shapeを処理。Webの到達距離投影、関節可動域、足固定、衝突/身体回避、unreachable報告を順に移植する。成功条件は極端な手先要求でも関節が反転/伸び切らず、結果がWorldStateへ返ること。
5. **歩行と方向転換**：`CBP_VRMCharacter`の`SK_h` meshに`RTG_UEFN_h`タグを設定済み。まずPIEでリターゲットが動作するかを確かめ、次にVRM互換のidle/walk/runを成立させる。その後、Game AnimationサンプルのPoseSearchを`SK_h`の骨格へ対応させる。成功条件は入力速度/向きに対して足滑りや急な骨格崩れが目立たず移動すること。Motion Matching資産がVRM Skeletonで使えない場合はRetarget済み状態機械を先に使う。
6. **会話・音声・表情**：TTS→WAV→WmfMediaの経路をPIEで再生確認する。Morph表情/瞬き/簡易口形も実行を確認し、波形/音素viseme同期と呼吸を実装する。
7. **自律・UI・障害復帰**：会話/自律ループ、割込み、plan cancel、speech cooldown、idle timeout、最近のplan要約、状態/エラーUIを移植。成功条件はユーザー発話中の自律Plan停止、無通信/不正Plan/サーバー停止時の復帰をPIEで確認できること。

共通の合格基準は、PIEで`SK_h`を使い各機能を試し、API要求・状態・動作・失敗表示をUEログまたは画面で確認すること。ビルド成功だけでは移植完了としない。

## 残作業

1. `ABP_VRMRetarget`の`Retarget Pose From Mesh`がManny親を選ぶタグを確認し、VRM子MeshがTポーズを抜けて歩くようにする。UIのチャットとActionPlan要求もPIEで実測する。
3. `FVRMSpeechPoseSample`をAnimBP/Control Rigへ接続し、root/head/chest/gaze、両腕・脚・指を再生する。Full Body IK制約、足接地、停止/割込み時の復帰も実装する。
4. TTSのUE内再生、Morph表情/瞬き/簡易口形のPIE動作を確かめ、音声エネルギー/音素ベースのvisemeと呼吸を実装する。
5. 自律Agentの継続・割込み・会話抑制・エラー復帰、VRMA/GLB読込を移植する。Motion MatchingはVRM Skeletonでリターゲットが安定してから接続する。

## 検証の境界

UE側C++はWAV再生の`UFileMediaSource`対応をUE 5.4.4で6/6 actionsビルド。PIEで挨拶からWAV生成（274,254 bytes）と、修正後にWmfMediaの読込エラーがないことを確認（スピーカー出力は未確認）。今回の歩行指示に対する`/api/agent/plan`の実測応答は`source: fallback`で、手/視線トラックのみ、`root`移動なしだった。UEのPoseSample実行器はroot/gazeしか適用しないため、発話や表情だけで座標は変わらない。fallbackで「歩く/進む/移動」指示をrootLocalのroot移動トラックに変換する処理を追加し、同じ2m歩行依頼で`指定方向へ2.0m歩く`と2mのroot trackが返ることを確認。PIEで移動と歩行アニメが実行されるかは未確認。ゲームアセットではDefaultLevelのGameModeがGM_Sandbox、DefaultPawnClassがCBP_VRMCharacterを参照しているが、実行時にControllerがそれをPossessしているかは未計測。画面上のVRMは腕を広げた参照姿勢に見え、リターゲット歩行も未確認。全機能移植完了とは扱わない。

