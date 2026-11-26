#pragma once

#include "CoreMinimal.h"
#include "Animation/AnimInstance.h"
#include "Animation/AnimInstanceProxy.h"
#include "VrmSpeechClientComponent.h"
#include "VrmSpeechAnimInstance.generated.h"

USTRUCT(BlueprintType)
struct FVRMSpeechLimbGoal
{
	GENERATED_BODY()

	UPROPERTY(BlueprintReadWrite, Category = "VRM Speech|IK")
	bool bActive = false;

	UPROPERTY(BlueprintReadWrite, Category = "VRM Speech|IK")
	bool bHoldRest = false;

	UPROPERTY(BlueprintReadWrite, Category = "VRM Speech|IK")
	FString Frame = TEXT("rootLocal");

	// Planner coordinates in meters: +X right, +Y up, -Z forward
	UPROPERTY(BlueprintReadWrite, Category = "VRM Speech|IK")
	FVector PositionMeters = FVector::ZeroVector;

	// Pitch, Yaw, Roll in radians
	UPROPERTY(BlueprintReadWrite, Category = "VRM Speech|IK")
	FVector RotationRadians = FVector::ZeroVector;

	UPROPERTY(BlueprintReadWrite, Category = "VRM Speech|IK")
	bool bHasPosition = false;

	UPROPERTY(BlueprintReadWrite, Category = "VRM Speech|IK")
	bool bHasRotation = false;

	UPROPERTY(BlueprintReadWrite, Category = "VRM Speech|IK")
	float BlendAlpha = 1.0f;
};

struct FVRMSpeechControlRigInput
{
	float DeltaTime = 1.0f / 60.0f;
	float WorldTimeSec = 0.0f;

	// Locomotion state
	float SpeedCmPerSec = 0.0f;
	FVector LocalVelocityDirCS = FVector::ZeroVector;
	bool bIsMoving = false;

	// Speech & Audio2Gesture state
	bool bIsSpeaking = false;
	bool bIsThinking = false;
	float SpeechAmplitude = 0.0f;
	float SpeechEmphasis = 0.0f;
	float SpeechTimeSec = 0.0f;

	// Active quick/procedural gesture state (when triggered by chat line or button)
	FString ActiveGesture;
	float GestureElapsedSec = 0.0f;
	float GestureDurationSec = 0.0f;
	float GestureStrength = 0.75f;

	// Listener / Camera position in Component Space (cm)
	bool bHasCameraTargetCS = false;
	FVector CameraTargetCS = FVector(0.0f, 180.0f, 145.0f);

	// AI ActionPlan Pose Sample targets
	bool bHasActivePlan = false;
	FString Posture = TEXT("standing");
	FVRMSpeechLimbGoal LeftHand;
	FVRMSpeechLimbGoal RightHand;
	FVRMSpeechLimbGoal LeftElbowHint;
	FVRMSpeechLimbGoal RightElbowHint;
	FVRMSpeechLimbGoal LeftWrist;
	FVRMSpeechLimbGoal RightWrist;
	FVRMSpeechLimbGoal LeftFoot;
	FVRMSpeechLimbGoal RightFoot;
	FVRMSpeechLimbGoal Head;
	FVRMSpeechLimbGoal Chest;
	FVRMSpeechLimbGoal Hips;
	FVRMSpeechLimbGoal Gaze;
	FString LeftFingerShape = TEXT("relaxed");
	FString RightFingerShape = TEXT("relaxed");

	FTransform ComponentToWorld = FTransform::Identity;
};

struct FVrmSpeechAnimInstanceProxy final : public FAnimInstanceProxy
{
	FVrmSpeechAnimInstanceProxy() = default;
	explicit FVrmSpeechAnimInstanceProxy(UAnimInstance* Instance)
		: FAnimInstanceProxy(Instance)
	{
	}

	virtual void PreUpdate(UAnimInstance* InAnimInstance, float DeltaSeconds) override;
	virtual void Update(float DeltaSeconds) override;
	virtual bool Evaluate(FPoseContext& Output) override;

private:
	void CalibrateIfNeeded(const FBoneContainer& BoneContainer);
	void RecomputeComponentSpace(const FCompactPose& Pose, TArray<FTransform>& OutCS) const;
	void SetBoneComponentSpaceRotation(FCompactPose& Pose, TArray<FTransform>& CS, FCompactPoseBoneIndex BoneIdx, const FQuat& TargetCSRot) const;
	void ApplyBoneComponentSpaceDelta(FCompactPose& Pose, TArray<FTransform>& CS, FCompactPoseBoneIndex BoneIdx, const FQuat& DeltaCSRot, float Alpha = 1.0f) const;
	FQuat MakeAnatomicalRotationCS(float PitchUpRad, float YawRightRad, float RollRightRad) const;
	FVector PlannerToComponentSpaceCm(const FVector& PlannerMeters, const FString& Frame) const;

	void SolveTwoBoneArmIK(
		FCompactPose& Pose,
		TArray<FTransform>& CS,
		bool bIsLeft,
		const FVector& TargetWristCS,
		const FVector* OptionalElbowHintCS,
		float PalmForwardPronation,
		float WristWaveRollRad,
		const FVector* OptionalWristRotRad,
		float BlendAlpha);

	void SolveTwoBoneLegIK(
		FCompactPose& Pose,
		TArray<FTransform>& CS,
		bool bIsLeft,
		const FVector& TargetFootCS,
		float AnklePitchRad,
		float BlendAlpha) const;

	void ApplyFingerShape(
		FCompactPose& Pose,
		TArray<FTransform>& CS,
		bool bIsLeft,
		const FString& ShapeName,
		float SpeechOpenMod) const;

	FVRMSpeechControlRigInput Input;

	// Calibration state
	bool bCalibrated = false;
	uint16 CalibratedBoneCount = 0;

	// Anatomical basis in Component Space
	FVector RightCS = FVector(-1.0f, 0.0f, 0.0f);
	FVector UpCS = FVector(0.0f, 0.0f, 1.0f);
	FVector ForwardCS = FVector(0.0f, 1.0f, 0.0f);

	// Cached compact bone indices
	FCompactPoseBoneIndex IdxHips = FCompactPoseBoneIndex(INDEX_NONE);
	FCompactPoseBoneIndex IdxSpine = FCompactPoseBoneIndex(INDEX_NONE);
	FCompactPoseBoneIndex IdxChest = FCompactPoseBoneIndex(INDEX_NONE);
	FCompactPoseBoneIndex IdxUpperChest = FCompactPoseBoneIndex(INDEX_NONE);
	FCompactPoseBoneIndex IdxNeck = FCompactPoseBoneIndex(INDEX_NONE);
	FCompactPoseBoneIndex IdxHead = FCompactPoseBoneIndex(INDEX_NONE);
	FCompactPoseBoneIndex IdxLeftEye = FCompactPoseBoneIndex(INDEX_NONE);
	FCompactPoseBoneIndex IdxRightEye = FCompactPoseBoneIndex(INDEX_NONE);
	FCompactPoseBoneIndex IdxJaw = FCompactPoseBoneIndex(INDEX_NONE);

	FCompactPoseBoneIndex IdxLeftShoulder = FCompactPoseBoneIndex(INDEX_NONE);
	FCompactPoseBoneIndex IdxLeftUpperArm = FCompactPoseBoneIndex(INDEX_NONE);
	FCompactPoseBoneIndex IdxLeftLowerArm = FCompactPoseBoneIndex(INDEX_NONE);
	FCompactPoseBoneIndex IdxLeftHand = FCompactPoseBoneIndex(INDEX_NONE);

	FCompactPoseBoneIndex IdxRightShoulder = FCompactPoseBoneIndex(INDEX_NONE);
	FCompactPoseBoneIndex IdxRightUpperArm = FCompactPoseBoneIndex(INDEX_NONE);
	FCompactPoseBoneIndex IdxRightLowerArm = FCompactPoseBoneIndex(INDEX_NONE);
	FCompactPoseBoneIndex IdxRightHand = FCompactPoseBoneIndex(INDEX_NONE);

	FCompactPoseBoneIndex IdxLeftUpperLeg = FCompactPoseBoneIndex(INDEX_NONE);
	FCompactPoseBoneIndex IdxLeftLowerLeg = FCompactPoseBoneIndex(INDEX_NONE);
	FCompactPoseBoneIndex IdxLeftFoot = FCompactPoseBoneIndex(INDEX_NONE);
	FCompactPoseBoneIndex IdxLeftToes = FCompactPoseBoneIndex(INDEX_NONE);

	FCompactPoseBoneIndex IdxRightUpperLeg = FCompactPoseBoneIndex(INDEX_NONE);
	FCompactPoseBoneIndex IdxRightLowerLeg = FCompactPoseBoneIndex(INDEX_NONE);
	FCompactPoseBoneIndex IdxRightFoot = FCompactPoseBoneIndex(INDEX_NONE);
	FCompactPoseBoneIndex IdxRightToes = FCompactPoseBoneIndex(INDEX_NONE);

	// Finger bones: [Side 0=Left, 1=Right][Finger 0=Thumb, 1=Index, 2=Middle, 3=Ring, 4=Little][Seg 0..2] stored as compact pose int32 index
	int32 IdxFingers[2][5][3] = {
		{ { -1, -1, -1 }, { -1, -1, -1 }, { -1, -1, -1 }, { -1, -1, -1 }, { -1, -1, -1 } },
		{ { -1, -1, -1 }, { -1, -1, -1 }, { -1, -1, -1 }, { -1, -1, -1 }, { -1, -1, -1 } }
	};

	TArray<FTransform> RefCS;
	float LeftUpperArmLenCm = 23.0f;
	float LeftLowerArmLenCm = 22.0f;
	float RightUpperArmLenCm = 23.0f;
	float RightLowerArmLenCm = 22.0f;
	float LeftUpperLegLenCm = 38.0f;
	float LeftLowerLegLenCm = 38.0f;
	float RightUpperLegLenCm = 38.0f;
	float RightLowerLegLenCm = 38.0f;
	FVector LeftRestFootPosCS = FVector::ZeroVector;
	FVector RightRestFootPosCS = FVector::ZeroVector;
	FVector RestHipsPosCS = FVector(0.0f, 0.0f, 85.0f);
	float AvatarHeightCm = 160.0f;

	// Persistent smoothed runtime solver state (critically damped springs / low-pass filters)
	bool bSolverStateInitialized = false;
	FVector SmoothedLeftHandCS = FVector::ZeroVector;
	FVector SmoothedRightHandCS = FVector::ZeroVector;
	FVector SmoothedLeftPoleCS = FVector::ZeroVector;
	FVector SmoothedRightPoleCS = FVector::ZeroVector;
	FVector SmoothedHipsOffsetCS = FVector::ZeroVector;
	FVector2D SmoothedGazeYawPitch = FVector2D::ZeroVector;
	FVector2D SmoothedEyeSaccadeYawPitch = FVector2D::ZeroVector;
	FVector SmoothedSpinePitchYawRoll = FVector::ZeroVector;
	FVector SmoothedHeadAddPitchYawRoll = FVector::ZeroVector;
	float SmoothedLeftPronation = 0.0f;
	float SmoothedRightPronation = 0.0f;
	float SmoothedLeftWaveRoll = 0.0f;
	float SmoothedRightWaveRoll = 0.0f;
	float WalkPhaseRad = 0.0f;
	float SaccadeTimerSec = 0.0f;
	FVector2D TargetSaccadeOffset = FVector2D::ZeroVector;
};

/**
 * Native C++ Control Rig & 3-Layer Unconscious/AI Motion AnimInstance for VRM characters.
 * Replaces fragile Blueprint retargeting with direct Component-Space Analytic Full-Body IK,
 * breathing, 1/f postural sway, eye/head gaze tracking, Audio2Gesture beat sync, and procedural locomotion.
 */
UCLASS(Transient, Blueprintable)
class VRMSPEECHBRIDGE_API UVrmSpeechAnimInstance : public UAnimInstance
{
	GENERATED_BODY()

public:
	UVrmSpeechAnimInstance();

	void SetPoseSample(const FVRMSpeechPoseSample& Sample);
	void ClearPoseSample();
	void TriggerProceduralGesture(const FString& GestureName, float DurationSec = 2.6f, float Strength = 0.8f);
	void SetSpeechAcousticState(bool bSpeaking, float Amplitude, float Emphasis, float ElapsedSec);
	void SetThinkingState(bool bThinking);

	FVRMSpeechControlRigInput PendingInput;

protected:
	virtual FAnimInstanceProxy* CreateAnimInstanceProxy() override
	{
		return &Proxy;
	}

	virtual void DestroyAnimInstanceProxy(FAnimInstanceProxy* InProxy) override
	{
	}

private:
	FVrmSpeechAnimInstanceProxy Proxy{ this };
	friend struct FVrmSpeechAnimInstanceProxy;
};
