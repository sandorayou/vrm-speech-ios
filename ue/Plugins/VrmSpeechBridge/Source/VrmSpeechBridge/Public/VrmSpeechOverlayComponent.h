#pragma once

#include "CoreMinimal.h"
#include "Components/ActorComponent.h"
#include "Interfaces/IHttpRequest.h"
#include "VrmSpeechClientComponent.h"
#include "VrmSpeechOverlayComponent.generated.h"

class SWidget;
class SEditableTextBox;
class STextBlock;
class USkeletalMeshComponent;
class UMediaPlayer;
class UMediaSoundComponent;
class UVrmSpeechAnimInstance;
class ACameraActor;

/**
 * Adds a vrm-speech interactive studio UI overlay, face-to-face studio camera,
 * real WAV PCM lip-sync + Audio2Gesture analyzer, and automatic C++ Full-Body IK
 * Control Rig attachment (UVrmSpeechAnimInstance) to the VRM character on BeginPlay.
 */
UCLASS(ClassGroup=(AI), BlueprintType, Blueprintable, meta=(BlueprintSpawnableComponent))
class VRMSPEECHBRIDGE_API UVrmSpeechOverlayComponent final : public UActorComponent
{
	GENERATED_BODY()

public:
	UVrmSpeechOverlayComponent();

	virtual void BeginPlay() override;
	virtual void EndPlay(const EEndPlayReason::Type EndPlayReason) override;
	virtual void TickComponent(float DeltaTime, ELevelTick TickType, FActorComponentTickFunction* ThisTickFunction) override;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "VRM Speech|UI")
	FString ServerBaseUrl = TEXT("http://127.0.0.1:5173");

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "VRM Speech|UI")
	bool bAutonomousEnabled = false;

	// 0 = Default UE Free Camera, 1 = Face-to-Face Medium Studio Shot (Default), 2 = Full-Body Studio Shot
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "VRM Speech|Camera")
	int32 StudioCameraMode = 1;

	UFUNCTION(BlueprintCallable, Category = "VRM Speech|UI")
	void SendChat(const FString& Message);

	UFUNCTION(BlueprintCallable, Category = "VRM Speech|UI")
	void WalkRelativeMeters(float ForwardMeters, float RightMeters);

	UFUNCTION(BlueprintCallable, Category = "VRM Speech|UI")
	void SetFacialExpression(const FString& ExpressionName, float Weight = 0.7f);

	UFUNCTION(BlueprintCallable, Category = "VRM Speech|UI")
	void TriggerQuickGesture(const FString& GestureName, const FString& ExpressionName = TEXT("happy"), float DurationSec = 2.8f);

	UFUNCTION(BlueprintCallable, Category = "VRM Speech|Camera")
	void CycleStudioCameraMode();

private:
	void CreateHudWidget();
	void RemoveHudWidget();
	void PollRemoteCommand();
	void RequestAutonomousStep();
	void ApplyServerPayload(const FString& JsonBody);
	UFUNCTION()
	void HandleDirectedLine(const FVRMSpeechDirectedLine& Line);
	UFUNCTION()
	void HandlePoseSample(const FVRMSpeechPoseSample& Sample);
	UFUNCTION()
	void HandleBridgeStatus(const FString& Message);
	void PlaySpeechAudio(const FString& Text);
	void AnalyzeWavPcmEnvelope(const TArray<uint8>& WavBytes, const FString& Text);
	USkeletalMeshComponent* FindVrmMesh() const;
	AActor* FindDrivenVrmActor() const;
	UVrmSpeechAnimInstance* EnsureVrmAnimInstance() const;
	UVrmSpeechClientComponent* EnsureClientComponent();
	void UpdateBlinkAndMouth(float DeltaTime);
	void UpdateStudioCamera(float DeltaTime);

	TSharedPtr<SWidget> HudOverlay;
	TSharedPtr<SEditableTextBox> ChatInputBox;
	TSharedPtr<STextBlock> StatusTextBlock;
	TSharedPtr<STextBlock> ReplyTextBlock;
	TSharedPtr<STextBlock> AutoToggleTextBlock;
	TSharedPtr<STextBlock> CameraModeTextBlock;

	FVector ActiveMoveTarget = FVector::ZeroVector;
	TWeakObjectPtr<AActor> DrivenVrmActor;
	bool bHasActiveMoveTarget = false;
	float MoveTimeoutSec = 0.0f;

	float CommandPollTimer = 0.0f;
	float WorldStatePostTimer = 0.0f;
	float AutonomousTimer = 0.0f;
	float BlinkTimer = 2.5f;
	float BlinkProgress = -1.0f;

	// Acoustic WAV envelope & lip-sync state
	float SpeakingTimeRemaining = 0.0f;
	float SpeakingElapsedSec = 0.0f;
	float SpeakingTotalDurationSec = 0.0f;
	TArray<float> WavAmplitudeFrames; // 60Hz normalized RMS amplitude
	TArray<int32> WavVowelFrames;     // 60Hz vowel index 0..4 (A,I,U,E,O)
	float SmoothedVowelWeights[5] = { 0.0f, 0.0f, 0.0f, 0.0f, 0.0f };
	float PrevSpeechAmplitude = 0.0f;

	FString CurrentExpression = TEXT("neutral");
	float CurrentExpressionWeight = 0.0f;
	float TargetExpressionWeight = 0.0f;
	float ExpressionHoldTimerSec = 0.0f;
	FString LastUserMessage;
	FString CurrentSpeechText;

	UPROPERTY(Transient)
	TObjectPtr<UMediaPlayer> TtsMediaPlayer;
	UPROPERTY(Transient)
	TObjectPtr<UMediaSoundComponent> TtsMediaComponent;
	UPROPERTY(Transient)
	TObjectPtr<ACameraActor> StudioCameraActor;

	bool bAwaitingChatLine = false;
	bool bRequestedPlanForChat = false;
};
