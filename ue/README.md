# UE 5.4 ブリッジ

このプラグインの原本は、UEプロジェクト `C:\Users\81904\OneDrive - 東京理科大学\ドキュメント\Unreal Projects\GameAnimationサンプル\Plugins\VrmSpeechBridge` にあります。このディレクトリは原本のソースを同梱するための配布コピーです。

## 現在ある機能

- `/api/chat` へHTTP POSTし、返却された発話lineを`OnDirectedLine`で通知
- `SetWorldStateJson`でWorldState全体を渡し、簡易状態は`SetBodyStateMeters`から生成
- `SetPlannerContextJson`で会話履歴、listener、recentPlans等を渡す
- `/api/agent/plan`からActionPlanを取得し、プラン全体をJSONで`OnActionPlanReceived`へ返す
- Planを時間で補間し、毎Tickの`FVRMSpeechPoseSample`と発話開始時の`DueSpeechJson`を`OnPoseSample`へ通知
- 進行中のPlan HTTP要求のキャンセルとPlan再生停止

公開Blueprint API: `SetWorldStateJson`, `SetPlannerContextJson`, `SendChatMessage`, `RequestActionPlan`, `CancelActionPlanRequest`, `PlayActionPlanJson`, `StopActionPlan`。イベントは`OnDirectedLine`, `OnRequestStatus`, `OnActionPlanReceived`, `OnPoseSample`。`OnPoseSample.Targets`はpart/frame/reference付きで、位置はメートル、角度はラジアンのまま通知します。UE単位への変換と骨への適用はホスト側実装です。

## まだUE側に必要な実装

このプラグインは通信とPlan評価のデータ層です。イベントを受け取るだけではキャラクターの骨は動きません。`FVRMSpeechPoseSample`を対象VRMのボーンに適用するAnimBP/Control Rig、身体寸法/関節制限付きIK、移動、音声/TTS、Morph Targetの表情・口形・瞬き、UI、自律行動ループはホストプロジェクトで実装する必要があります。

対象プロジェクトの `SK_h` では、UEエディター上で体幹ボーン `J_Bip_C_Hips`, `J_Bip_C_Spine`, `J_Bip_C_Chest`, `J_Bip_C_UpperChest`, `J_Bip_C_Neck`, `J_Bip_C_Head` と、全体表情 `Fcl_ALL_Neutral/Angry/Fun/Joy/Sorrow/Surprise` の存在を確認済みです。口形visemeの名前と実動作は未確認なので、Morph Targetを追加する前に対象一覧と値の見た目を確認してください。

## プロジェクトで有効化してビルドする

このPCのUE 5.4.4プロジェクトではプラグインを有効化し、`.uproject` へ登録済みです。Project pluginとしてmountし、C++ビルドも通りました。配布元プロジェクトへ導入する場合は以下を行います。

1. `Visual Studio Build Tools 2022` の **Desktop development with C++**、MSVC 14.38、Windows SDK、.NET Framework 4.8 SDKを用意します。フル版Visual Studio IDEは不要です。
2. UEエディターを閉じます。
3. プラグインフォルダーを`Plugins/VrmSpeechBridge`へ置き、`.uproject` の`Plugins`配列に`{ "Name": "VrmSpeechBridge", "Enabled": true }`を追加します。
4. UE 5.4の`Engine/Build/BatchFiles/Build.bat`から`UnrealEditor Win64 Development -Project="<uproject path>" -WaitMutex`を実行します。日本語パスではresponse fileが文字化けする環境があり、このPCではASCIIの一時junctionを介して`Start-Process`でBuild.batを呼び出しました。`-CompilerVersion=14.38.33130`を指定してUE 5.4互換toolchainを選びます。
5. エディターでActor Blueprintに`VrmSpeechClientComponent`を追加し、`ServerBaseUrl`を`http://127.0.0.1:5173`にします。`CaptureWorldStateFromSkeletalMesh`へキャラのSkeletal Mesh Componentを渡してから`SendChatMessage`/`RequestActionPlan`を呼びます。
6. このリポジトリで`npm run dev`を起動し、`OnDirectedLine`、`OnActionPlanReceived`、`OnPoseSample`、`OnRequestStatus`を画面ログに出します。

MSVCの導入にはVisual Studio InstallerのWindows管理者許可と利用規約確認が必要です。UE5.4のサポート情報は[Epic GamesのUE 5.4リリースノート](https://dev.epicgames.com/documentation/en-us/unreal-engine/unreal-engine-5.4-release-notes?application_version=5.4)、Build ToolsのC++ワークロードは[Microsoft Learn](https://learn.microsoft.com/en-us/visualstudio/install/workload-component-id-vs-build-tools?view=vs-2022)を参照してください。

## 検証状況

プラグインはこのPCのUE 5.4.4プロジェクトでmountされ、C++ビルド成功を確認済みです。`CaptureWorldStateFromSkeletalMesh`もコンパイル済みですが、Blueprint接続、HTTP応答、PIEの動作は未確認です。ブラウザー版の`npm run build`はUEの実行確認にはなりません。
