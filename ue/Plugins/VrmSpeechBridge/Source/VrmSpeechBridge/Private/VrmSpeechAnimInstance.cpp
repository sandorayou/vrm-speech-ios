#include "VrmSpeechAnimInstance.h"

#include "Animation/AnimInstanceProxy.h"
#include "BoneContainer.h"
#include "BonePose.h"
#include "Components/SkeletalMeshComponent.h"
#include "Engine/World.h"
#include "GameFramework/Actor.h"
#include "GameFramework/PlayerController.h"
#include "Camera/PlayerCameraManager.h"

UVrmSpeechAnimInstance::UVrmSpeechAnimInstance()
{
}

void UVrmSpeechAnimInstance::SetPoseSample(const FVRMSpeechPoseSample& Sample)
{
	PendingInput.bHasActivePlan = Sample.bActive;
	PendingInput.Posture = Sample.Posture.IsEmpty() ? TEXT("standing") : Sample.Posture;

	auto ResetGoal = [](FVRMSpeechLimbGoal& Goal)
	{
		Goal.bActive = false;
		Goal.bHoldRest = false;
		Goal.bHasPosition = false;
		Goal.bHasRotation = false;
		Goal.BlendAlpha = 1.0f;
	};

	ResetGoal(PendingInput.LeftHand);
	ResetGoal(PendingInput.RightHand);
	ResetGoal(PendingInput.LeftElbowHint);
	ResetGoal(PendingInput.RightElbowHint);
	ResetGoal(PendingInput.LeftWrist);
	ResetGoal(PendingInput.RightWrist);
	ResetGoal(PendingInput.LeftFoot);
	ResetGoal(PendingInput.RightFoot);
	ResetGoal(PendingInput.Head);
	ResetGoal(PendingInput.Chest);
	ResetGoal(PendingInput.Hips);
	ResetGoal(PendingInput.Gaze);
	PendingInput.LeftFingerShape = TEXT("relaxed");
	PendingInput.RightFingerShape = TEXT("relaxed");

	if (!Sample.bActive)
	{
		return;
	}

	auto AssignGoal = [](FVRMSpeechLimbGoal& Dest, const FVRMSpeechPoseTarget& Src)
	{
		if (Src.bHoldRest)
		{
			Dest.bActive = false;
			Dest.bHoldRest = true;
			return;
		}
		Dest.bActive = Src.bHasPosition || Src.bHasRotation || Src.bHoldCurrent;
		Dest.bHoldRest = Src.bHoldRest;
		Dest.Frame = Src.Frame.IsEmpty() ? TEXT("rootLocal") : Src.Frame;
		if (Src.bHasPosition)
		{
			Dest.PositionMeters = Src.PositionMeters;
			Dest.bHasPosition = true;
		}
		if (Src.bHasRotation)
		{
			Dest.RotationRadians = Src.RotationRadians;
			Dest.bHasRotation = true;
		}
		Dest.BlendAlpha = FMath::Clamp(Src.BlendAlpha, 0.0f, 1.0f);
	};

	for (const FVRMSpeechPoseTarget& Target : Sample.Targets)
	{
		if (Target.Part == TEXT("leftHand")) AssignGoal(PendingInput.LeftHand, Target);
		else if (Target.Part == TEXT("rightHand")) AssignGoal(PendingInput.RightHand, Target);
		else if (Target.Part == TEXT("leftElbowHint")) AssignGoal(PendingInput.LeftElbowHint, Target);
		else if (Target.Part == TEXT("rightElbowHint")) AssignGoal(PendingInput.RightElbowHint, Target);
		else if (Target.Part == TEXT("leftWrist")) AssignGoal(PendingInput.LeftWrist, Target);
		else if (Target.Part == TEXT("rightWrist")) AssignGoal(PendingInput.RightWrist, Target);
		else if (Target.Part == TEXT("leftFoot")) AssignGoal(PendingInput.LeftFoot, Target);
		else if (Target.Part == TEXT("rightFoot")) AssignGoal(PendingInput.RightFoot, Target);
		else if (Target.Part == TEXT("head")) AssignGoal(PendingInput.Head, Target);
		else if (Target.Part == TEXT("chest")) AssignGoal(PendingInput.Chest, Target);
		else if (Target.Part == TEXT("hips")) AssignGoal(PendingInput.Hips, Target);
		else if (Target.Part == TEXT("gaze")) AssignGoal(PendingInput.Gaze, Target);
		else if (Target.Part == TEXT("leftFingers") && Target.bHasShape)
		{
			PendingInput.LeftFingerShape = Target.ShapeBlend >= 0.5f && !Target.NextShape.IsEmpty() ? Target.NextShape : Target.Shape;
		}
		else if (Target.Part == TEXT("rightFingers") && Target.bHasShape)
		{
			PendingInput.RightFingerShape = Target.ShapeBlend >= 0.5f && !Target.NextShape.IsEmpty() ? Target.NextShape : Target.Shape;
		}
	}
}

void UVrmSpeechAnimInstance::ClearPoseSample()
{
	PendingInput.bHasActivePlan = false;
	PendingInput.LeftHand.bActive = false;
	PendingInput.RightHand.bActive = false;
	PendingInput.Head.bActive = false;
	PendingInput.Chest.bActive = false;
	PendingInput.Hips.bActive = false;
	PendingInput.Gaze.bActive = false;
	PendingInput.LeftFoot.bActive = false;
	PendingInput.RightFoot.bActive = false;
}

void UVrmSpeechAnimInstance::TriggerProceduralGesture(const FString& GestureName, float DurationSec, float Strength)
{
	PendingInput.ActiveGesture = GestureName.ToLower().TrimStartAndEnd();
	PendingInput.GestureElapsedSec = 0.0f;
	PendingInput.GestureDurationSec = FMath::Clamp(DurationSec, 0.5f, 15.0f);
	PendingInput.GestureStrength = FMath::Clamp(Strength, 0.1f, 1.0f);
}

void UVrmSpeechAnimInstance::SetSpeechAcousticState(bool bSpeaking, float Amplitude, float Emphasis, float ElapsedSec)
{
	PendingInput.bIsSpeaking = bSpeaking;
	PendingInput.SpeechAmplitude = FMath::Clamp(Amplitude, 0.0f, 1.0f);
	PendingInput.SpeechEmphasis = FMath::Clamp(Emphasis, 0.0f, 1.0f);
	PendingInput.SpeechTimeSec = ElapsedSec;
}

void UVrmSpeechAnimInstance::SetThinkingState(bool bThinking)
{
	PendingInput.bIsThinking = bThinking;
}

void FVrmSpeechAnimInstanceProxy::PreUpdate(UAnimInstance* InAnimInstance, float DeltaSeconds)
{
	FAnimInstanceProxy::PreUpdate(InAnimInstance, DeltaSeconds);

	UVrmSpeechAnimInstance* VrmAnim = Cast<UVrmSpeechAnimInstance>(InAnimInstance);
	if (!VrmAnim) return;

	VrmAnim->PendingInput.DeltaTime = FMath::Clamp(DeltaSeconds, 1.0f / 240.0f, 0.1f);
	if (UWorld* World = VrmAnim->GetWorld())
	{
		VrmAnim->PendingInput.WorldTimeSec = World->GetTimeSeconds();
	}
	else
	{
		VrmAnim->PendingInput.WorldTimeSec += VrmAnim->PendingInput.DeltaTime;
	}

	if (!VrmAnim->PendingInput.ActiveGesture.IsEmpty())
	{
		VrmAnim->PendingInput.GestureElapsedSec += VrmAnim->PendingInput.DeltaTime;
		if (VrmAnim->PendingInput.GestureElapsedSec >= VrmAnim->PendingInput.GestureDurationSec)
		{
			VrmAnim->PendingInput.ActiveGesture.Empty();
			VrmAnim->PendingInput.GestureElapsedSec = 0.0f;
		}
	}

	if (USkeletalMeshComponent* MeshComp = VrmAnim->GetSkelMeshComponent())
	{
		const FTransform CompTransform = MeshComp->GetComponentTransform();
		VrmAnim->PendingInput.ComponentToWorld = CompTransform;

		if (AActor* Owner = MeshComp->GetOwner())
		{
			const FVector VelWorld = Owner->GetVelocity();
			const FVector Vel2D(VelWorld.X, VelWorld.Y, 0.0f);
			VrmAnim->PendingInput.SpeedCmPerSec = Vel2D.Size();
			VrmAnim->PendingInput.bIsMoving = VrmAnim->PendingInput.SpeedCmPerSec > 8.0f;
			if (VrmAnim->PendingInput.bIsMoving)
			{
				VrmAnim->PendingInput.LocalVelocityDirCS = CompTransform.InverseTransformVectorNoScale(Vel2D.GetSafeNormal());
			}
			else
			{
				VrmAnim->PendingInput.LocalVelocityDirCS = FVector::ZeroVector;
			}
		}

		VrmAnim->PendingInput.bHasCameraTargetCS = false;
		if (UWorld* World = VrmAnim->GetWorld())
		{
			if (APlayerController* PC = World->GetFirstPlayerController())
			{
				if (PC->PlayerCameraManager)
				{
					const FVector CamWorld = PC->PlayerCameraManager->GetCameraLocation();
					VrmAnim->PendingInput.CameraTargetCS = CompTransform.InverseTransformPosition(CamWorld);
					VrmAnim->PendingInput.bHasCameraTargetCS = true;
				}
			}
		}
	}

	Input = VrmAnim->PendingInput;
}

void FVrmSpeechAnimInstanceProxy::Update(float DeltaSeconds)
{
	FAnimInstanceProxy::Update(DeltaSeconds);
}

void FVrmSpeechAnimInstanceProxy::CalibrateIfNeeded(const FBoneContainer& BoneContainer)
{
	const int32 NumCompactBones = BoneContainer.GetCompactPoseNumBones();
	if (bCalibrated && CalibratedBoneCount == NumCompactBones)
	{
		return;
	}

	auto FindCompact = [&BoneContainer](const TCHAR* Name) -> FCompactPoseBoneIndex
	{
		const int32 MeshIdx = BoneContainer.GetPoseBoneIndexForBoneName(FName(Name));
		if (MeshIdx == INDEX_NONE) return FCompactPoseBoneIndex(INDEX_NONE);
		return BoneContainer.MakeCompactPoseIndex(FMeshPoseBoneIndex(MeshIdx));
	};

	IdxHips = FindCompact(TEXT("J_Bip_C_Hips"));
	IdxSpine = FindCompact(TEXT("J_Bip_C_Spine"));
	IdxChest = FindCompact(TEXT("J_Bip_C_Chest"));
	IdxUpperChest = FindCompact(TEXT("J_Bip_C_UpperChest"));
	IdxNeck = FindCompact(TEXT("J_Bip_C_Neck"));
	IdxHead = FindCompact(TEXT("J_Bip_C_Head"));
	IdxLeftEye = FindCompact(TEXT("J_Bip_L_Eye"));
	IdxRightEye = FindCompact(TEXT("J_Bip_R_Eye"));
	IdxJaw = FindCompact(TEXT("J_Bip_C_Jaw"));

	IdxLeftShoulder = FindCompact(TEXT("J_Bip_L_Shoulder"));
	IdxLeftUpperArm = FindCompact(TEXT("J_Bip_L_UpperArm"));
	IdxLeftLowerArm = FindCompact(TEXT("J_Bip_L_LowerArm"));
	IdxLeftHand = FindCompact(TEXT("J_Bip_L_Hand"));

	IdxRightShoulder = FindCompact(TEXT("J_Bip_R_Shoulder"));
	IdxRightUpperArm = FindCompact(TEXT("J_Bip_R_UpperArm"));
	IdxRightLowerArm = FindCompact(TEXT("J_Bip_R_LowerArm"));
	IdxRightHand = FindCompact(TEXT("J_Bip_R_Hand"));

	IdxLeftUpperLeg = FindCompact(TEXT("J_Bip_L_UpperLeg"));
	IdxLeftLowerLeg = FindCompact(TEXT("J_Bip_L_LowerLeg"));
	IdxLeftFoot = FindCompact(TEXT("J_Bip_L_Foot"));
	IdxLeftToes = FindCompact(TEXT("J_Bip_L_Toes"));

	IdxRightUpperLeg = FindCompact(TEXT("J_Bip_R_UpperLeg"));
	IdxRightLowerLeg = FindCompact(TEXT("J_Bip_R_LowerLeg"));
	IdxRightFoot = FindCompact(TEXT("J_Bip_R_Foot"));
	IdxRightToes = FindCompact(TEXT("J_Bip_R_Toes"));

	const TCHAR* Sides[2] = { TEXT("L"), TEXT("R") };
	const TCHAR* FingerNames[5] = { TEXT("Thumb"), TEXT("Index"), TEXT("Middle"), TEXT("Ring"), TEXT("Little") };
	for (int32 Side = 0; Side < 2; ++Side)
	{
		for (int32 F = 0; F < 5; ++F)
		{
			for (int32 S = 0; S < 3; ++S)
			{
				const FString BoneStr = FString::Printf(TEXT("J_Bip_%s_%s%d"), Sides[Side], FingerNames[F], S + 1);
				IdxFingers[Side][F][S] = FindCompact(*BoneStr).GetInt();
			}
		}
	}

	RefCS.SetNum(NumCompactBones);
	for (int32 i = 0; i < NumCompactBones; ++i)
	{
		const FCompactPoseBoneIndex BoneIdx(i);
		const FCompactPoseBoneIndex ParentIdx = BoneContainer.GetParentBoneIndex(BoneIdx);
		const FTransform& RefLocal = BoneContainer.GetRefPoseTransform(BoneIdx);
		RefCS[i] = ParentIdx.IsValid() ? (RefLocal * RefCS[ParentIdx.GetInt()]) : RefLocal;
	}

	if (IdxHips.IsValid() && IdxHead.IsValid())
	{
		const FVector HipsToHead = RefCS[IdxHead.GetInt()].GetLocation() - RefCS[IdxHips.GetInt()].GetLocation();
		if (!HipsToHead.IsNearlyZero())
		{
			UpCS = FVector(0.0f, 0.0f, HipsToHead.Z >= 0.0f ? 1.0f : -1.0f);
		}
		RestHipsPosCS = RefCS[IdxHips.GetInt()].GetLocation();
		AvatarHeightCm = FMath::Clamp(RefCS[IdxHead.GetInt()].GetLocation().Z + 16.0f, 110.0f, 220.0f);
	}

	if (IdxLeftUpperArm.IsValid() && IdxRightUpperArm.IsValid())
	{
		FVector LeftToRight = RefCS[IdxRightUpperArm.GetInt()].GetLocation() - RefCS[IdxLeftUpperArm.GetInt()].GetLocation();
		LeftToRight -= UpCS * FVector::DotProduct(LeftToRight, UpCS);
		if (!LeftToRight.IsNearlyZero())
		{
			RightCS = LeftToRight.GetSafeNormal();
		}
	}

	FVector FwdCandidate = FVector::ZeroVector;
	if (IdxLeftFoot.IsValid() && IdxLeftToes.IsValid())
	{
		FwdCandidate = RefCS[IdxLeftToes.GetInt()].GetLocation() - RefCS[IdxLeftFoot.GetInt()].GetLocation();
	}
	else if (IdxHead.IsValid() && IdxLeftEye.IsValid())
	{
		FwdCandidate = RefCS[IdxLeftEye.GetInt()].GetLocation() - RefCS[IdxHead.GetInt()].GetLocation();
	}
	FwdCandidate -= UpCS * FVector::DotProduct(FwdCandidate, UpCS);
	FwdCandidate -= RightCS * FVector::DotProduct(FwdCandidate, RightCS);
	if (!FwdCandidate.IsNearlyZero())
	{
		ForwardCS = FwdCandidate.GetSafeNormal();
	}
	else
	{
		// In UE5 with Up=+Z and Left=+X (Right=-X), standard VRM faces -Y or +Y
		ForwardCS = FVector(0.0f, -1.0f, 0.0f);
	}

	if (IdxLeftUpperArm.IsValid() && IdxLeftLowerArm.IsValid() && IdxLeftHand.IsValid())
	{
		LeftUpperArmLenCm = FMath::Max(8.0f, FVector::Dist(RefCS[IdxLeftUpperArm.GetInt()].GetLocation(), RefCS[IdxLeftLowerArm.GetInt()].GetLocation()));
		LeftLowerArmLenCm = FMath::Max(8.0f, FVector::Dist(RefCS[IdxLeftLowerArm.GetInt()].GetLocation(), RefCS[IdxLeftHand.GetInt()].GetLocation()));
	}
	if (IdxRightUpperArm.IsValid() && IdxRightLowerArm.IsValid() && IdxRightHand.IsValid())
	{
		RightUpperArmLenCm = FMath::Max(8.0f, FVector::Dist(RefCS[IdxRightUpperArm.GetInt()].GetLocation(), RefCS[IdxRightLowerArm.GetInt()].GetLocation()));
		RightLowerArmLenCm = FMath::Max(8.0f, FVector::Dist(RefCS[IdxRightLowerArm.GetInt()].GetLocation(), RefCS[IdxRightHand.GetInt()].GetLocation()));
	}
	if (IdxLeftUpperLeg.IsValid() && IdxLeftLowerLeg.IsValid() && IdxLeftFoot.IsValid())
	{
		LeftUpperLegLenCm = FMath::Max(12.0f, FVector::Dist(RefCS[IdxLeftUpperLeg.GetInt()].GetLocation(), RefCS[IdxLeftLowerLeg.GetInt()].GetLocation()));
		LeftLowerLegLenCm = FMath::Max(12.0f, FVector::Dist(RefCS[IdxLeftLowerLeg.GetInt()].GetLocation(), RefCS[IdxLeftFoot.GetInt()].GetLocation()));
		LeftRestFootPosCS = RefCS[IdxLeftFoot.GetInt()].GetLocation();
	}
	if (IdxRightUpperLeg.IsValid() && IdxRightLowerLeg.IsValid() && IdxRightFoot.IsValid())
	{
		RightUpperLegLenCm = FMath::Max(12.0f, FVector::Dist(RefCS[IdxRightUpperLeg.GetInt()].GetLocation(), RefCS[IdxRightLowerLeg.GetInt()].GetLocation()));
		RightLowerLegLenCm = FMath::Max(12.0f, FVector::Dist(RefCS[IdxRightLowerLeg.GetInt()].GetLocation(), RefCS[IdxRightFoot.GetInt()].GetLocation()));
		RightRestFootPosCS = RefCS[IdxRightFoot.GetInt()].GetLocation();
	}

	bCalibrated = true;
	CalibratedBoneCount = static_cast<uint16>(NumCompactBones);

	UE_LOG(LogTemp, Display, TEXT("[VrmSpeechBridge] VrmSpeechAnimInstance calibrated %d bones | RightCS=%s UpCS=%s ForwardCS=%s | ArmL=%.1f+%.1fcm LegL=%.1f+%.1fcm Height=%.1fcm"),
		NumCompactBones, *RightCS.ToCompactString(), *UpCS.ToCompactString(), *ForwardCS.ToCompactString(),
		LeftUpperArmLenCm, LeftLowerArmLenCm, LeftUpperLegLenCm, LeftLowerLegLenCm, AvatarHeightCm);
}

void FVrmSpeechAnimInstanceProxy::RecomputeComponentSpace(const FCompactPose& Pose, TArray<FTransform>& OutCS) const
{
	const int32 NumBones = Pose.GetNumBones();
	OutCS.SetNumUninitialized(NumBones);
	for (int32 i = 0; i < NumBones; ++i)
	{
		const FCompactPoseBoneIndex BoneIdx(i);
		const FCompactPoseBoneIndex ParentIdx = Pose.GetParentBoneIndex(BoneIdx);
		OutCS[i] = ParentIdx.IsValid() ? (Pose[BoneIdx] * OutCS[ParentIdx.GetInt()]) : Pose[BoneIdx];
	}
}

void FVrmSpeechAnimInstanceProxy::SetBoneComponentSpaceRotation(
	FCompactPose& Pose,
	TArray<FTransform>& CS,
	FCompactPoseBoneIndex BoneIdx,
	const FQuat& TargetCSRot) const
{
	if (!BoneIdx.IsValid()) return;
	const FCompactPoseBoneIndex ParentIdx = Pose.GetParentBoneIndex(BoneIdx);
	const FQuat ParentCSRot = ParentIdx.IsValid() ? CS[ParentIdx.GetInt()].GetRotation() : FQuat::Identity;
	Pose[BoneIdx].SetRotation((ParentCSRot.Inverse() * TargetCSRot).GetNormalized());
	RecomputeComponentSpace(Pose, CS);
}

void FVrmSpeechAnimInstanceProxy::ApplyBoneComponentSpaceDelta(
	FCompactPose& Pose,
	TArray<FTransform>& CS,
	FCompactPoseBoneIndex BoneIdx,
	const FQuat& DeltaCSRot,
	float Alpha) const
{
	if (!BoneIdx.IsValid()) return;
	const FQuat CurCS = CS[BoneIdx.GetInt()].GetRotation();
	const FQuat BlendedDelta = FQuat::Slerp(FQuat::Identity, DeltaCSRot, FMath::Clamp(Alpha, 0.0f, 1.0f));
	SetBoneComponentSpaceRotation(Pose, CS, BoneIdx, (BlendedDelta * CurCS).GetNormalized());
}

FQuat FVrmSpeechAnimInstanceProxy::MakeAnatomicalRotationCS(float PitchUpRad, float YawRightRad, float RollRightRad) const
{
	const float ClampedPitch = FMath::Clamp(PitchUpRad, -1.45f, 1.45f);
	const float ClampedYaw = FMath::Clamp(YawRightRad, -1.45f, 1.45f);
	const float ClampedRoll = FMath::Clamp(RollRightRad, -1.45f, 1.45f);

	const FQuat QPitch = FQuat::FindBetweenNormals(
		ForwardCS,
		(ForwardCS * FMath::Cos(ClampedPitch) + UpCS * FMath::Sin(ClampedPitch)).GetSafeNormal());
	const FQuat QYaw = FQuat::FindBetweenNormals(
		ForwardCS,
		(ForwardCS * FMath::Cos(ClampedYaw) + RightCS * FMath::Sin(ClampedYaw)).GetSafeNormal());
	const FQuat QRoll = FQuat::FindBetweenNormals(
		UpCS,
		(UpCS * FMath::Cos(ClampedRoll) + RightCS * FMath::Sin(ClampedRoll)).GetSafeNormal());
	return (QYaw * QPitch * QRoll).GetNormalized();
}

FVector FVrmSpeechAnimInstanceProxy::PlannerToComponentSpaceCm(const FVector& PlannerMeters, const FString& Frame) const
{
	if (Frame == TEXT("world"))
	{
		// Planner world: +X right (UE +Y), +Y up (UE +Z), -Z forward (UE +X)
		const FVector WorldCm(-PlannerMeters.Z * 100.0f, PlannerMeters.X * 100.0f, PlannerMeters.Y * 100.0f);
		return Input.ComponentToWorld.InverseTransformPosition(WorldCm);
	}
	// Planner rootLocal: +X right, +Y up, -Z forward (in meters)
	return (RightCS * PlannerMeters.X + UpCS * PlannerMeters.Y + ForwardCS * (-PlannerMeters.Z)) * 100.0f;
}

bool FVrmSpeechAnimInstanceProxy::Evaluate(FPoseContext& Output)
{
	Output.ResetToRefPose();

	const FBoneContainer& BoneContainer = Output.Pose.GetBoneContainer();
	if (!BoneContainer.IsValid())
	{
		return true;
	}

	CalibrateIfNeeded(BoneContainer);
	if (!IdxHips.IsValid())
	{
		return true;
	}

	const float Dt = FMath::Clamp(Input.DeltaTime, 1.0f / 240.0f, 0.1f);
	const float T = Input.WorldTimeSec;
	const float HeightScale = FMath::Clamp(AvatarHeightCm / 160.0f, 0.65f, 1.35f);

	TArray<FTransform> CS;
	RecomputeComponentSpace(Output.Pose, CS);

	// =========================================================================
	// 0. Default Anatomical Neutral Hand Rest Targets (T-Pose Elimination)
	// =========================================================================
	const FVector LeftShoulderRestCS = IdxLeftUpperArm.IsValid() ? RefCS[IdxLeftUpperArm.GetInt()].GetLocation() : (-RightCS * 15.0f + UpCS * 138.0f);
	const FVector RightShoulderRestCS = IdxRightUpperArm.IsValid() ? RefCS[IdxRightUpperArm.GetInt()].GetLocation() : (RightCS * 15.0f + UpCS * 138.0f);
	const float LeftReachCm = LeftUpperArmLenCm + LeftLowerArmLenCm;
	const float RightReachCm = RightUpperArmLenCm + RightLowerArmLenCm;

	// Natural relaxed arm hang: slightly outward from hip, elbows gently bent forward
	const FVector BreathHandMod = UpCS * (FMath::Sin(T * 1.65f) * 0.45f) + ForwardCS * (FMath::Cos(T * 1.1f) * 0.35f);
	FVector DesiredLeftHandCS = LeftShoulderRestCS
		- RightCS * (4.5f * HeightScale)
		- UpCS * (LeftReachCm * 0.88f)
		+ ForwardCS * (8.5f * HeightScale)
		+ BreathHandMod;
	FVector DesiredRightHandCS = RightShoulderRestCS
		+ RightCS * (4.5f * HeightScale)
		- UpCS * (RightReachCm * 0.88f)
		+ ForwardCS * (8.5f * HeightScale)
		+ BreathHandMod;

	if (!bSolverStateInitialized)
	{
		SmoothedLeftHandCS = DesiredLeftHandCS;
		SmoothedRightHandCS = DesiredRightHandCS;
		// Match WholeBodySolver.js initial pole: outward, down, and FORWARD (+ForwardCS)
		SmoothedLeftPoleCS = (-RightCS * 0.5f - UpCS * 0.8f + ForwardCS * 0.3f).GetSafeNormal();
		SmoothedRightPoleCS = (RightCS * 0.5f - UpCS * 0.8f + ForwardCS * 0.3f).GetSafeNormal();
		bSolverStateInitialized = true;
	}

	float DesiredLeftPronation = 0.0f;
	float DesiredRightPronation = 0.0f;
	float DesiredLeftWaveRoll = 0.0f;
	float DesiredRightWaveRoll = 0.0f;
	FString EffectiveLeftFingers = Input.LeftFingerShape;
	FString EffectiveRightFingers = Input.RightFingerShape;
	FVector DesiredHeadAddPYR = FVector::ZeroVector;
	FVector DesiredSpineAddPYR = FVector::ZeroVector;
	FVector DesiredHipsOffsetCS = FVector::ZeroVector;

	// =========================================================================
	// 1. Layer 1: Biological Unconscious Sway, Weight Shift & Breathing
	// =========================================================================
	// Multi-harmonic 1/f postural sway (non-repeating natural standing balance)
	const float SwayLateralCm = (FMath::Sin(T * 0.53f) * 0.55f + FMath::Sin(T * 1.17f + 1.3f) * 0.25f + FMath::Sin(T * 0.23f + 0.7f) * 0.85f) * HeightScale;
	const float SwayForwardCm = (FMath::Sin(T * 0.67f + 0.4f) * 0.35f + FMath::Cos(T * 1.31f) * 0.18f) * HeightScale;
	const float BreathPhase = FMath::Sin(T * (Input.bIsSpeaking ? 2.2f : 1.65f));
	const float BreathVerticalCm = BreathPhase * 0.25f * HeightScale;

	if (!Input.bIsMoving)
	{
		DesiredHipsOffsetCS += RightCS * SwayLateralCm + ForwardCS * SwayForwardCm + UpCS * BreathVerticalCm;
	}

	// =========================================================================
	// 2. Layer 2: Audio2Gesture (Speech-Driven Conversational Beats & Head Prosody)
	// =========================================================================
	float SpeechHandOpenMod = 0.0f;
	if (Input.bIsSpeaking)
	{
		const float Amp = Input.SpeechAmplitude;
		const float Emph = Input.SpeechEmphasis;
		const float ST = Input.SpeechTimeSec;

		// Prosodic head nodding & subtle tilt synced to voice energy and syllable emphasis
		const float ProsodyNodDown = -(0.04f * Amp + 0.09f * Emph) * (0.6f + 0.4f * FMath::Sin(ST * 6.2f));
		const float ProsodyYaw = FMath::Sin(ST * 1.85f + 0.5f) * (0.04f + 0.05f * Amp);
		const float ProsodyRoll = FMath::Sin(ST * 2.4f) * (0.035f + 0.045f * Emph);
		DesiredHeadAddPYR += FVector(ProsodyNodDown, ProsodyYaw, ProsodyRoll);

		// Conversational torso breath & lean forward while speaking
		DesiredSpineAddPYR += FVector(-0.03f * Amp, ProsodyYaw * 0.35f, ProsodyRoll * 0.25f);
		SpeechHandOpenMod = FMath::Clamp(Amp * 0.65f + Emph * 0.45f, 0.0f, 1.0f);

		// If AI ActionPlan is not explicitly overriding the hands, perform natural conversational hand beat gestures!
		const bool bHasExplicitRight = Input.bHasActivePlan && Input.RightHand.bActive && Input.RightHand.bHasPosition;
		const bool bHasExplicitLeft = Input.bHasActivePlan && Input.LeftHand.bActive && Input.LeftHand.bHasPosition;
		const bool bHasProceduralGesture = !Input.ActiveGesture.IsEmpty();

		if (!bHasExplicitRight && !bHasProceduralGesture && !Input.bIsMoving)
		{
			// Bring right hand up into conversational waist/chest zone with beat pulses
			const float BeatCycle = FMath::Sin(ST * 4.8f);
			const float PhraseArc = 0.5f + 0.5f * FMath::Sin(ST * 1.3f);
			const float LiftUpCm = (16.0f + 10.0f * Amp + 8.0f * Emph + 4.0f * BeatCycle) * HeightScale;
			const float ReachFwdCm = (21.0f + 6.0f * Amp + 5.0f * Emph) * HeightScale;
			const float SpreadOutCm = (6.0f + 5.0f * PhraseArc + 3.0f * Emph) * HeightScale;

			DesiredRightHandCS = RightShoulderRestCS
				+ RightCS * SpreadOutCm
				- UpCS * (RightReachCm * 0.86f - LiftUpCm)
				+ ForwardCS * ReachFwdCm;
			DesiredRightPronation = 0.35f;
		}
		if (!bHasExplicitLeft && !bHasProceduralGesture && !Input.bIsMoving)
		{
			// Secondary hand joins in during higher emphasis phrases
			const float LeftParticipate = FMath::Clamp((Amp + Emph - 0.35f) * 1.4f, 0.0f, 1.0f);
			if (LeftParticipate > 0.05f)
			{
				const float BeatCycleL = FMath::Sin(ST * 4.2f + 1.2f);
				const float LiftUpCm = (12.0f + 8.0f * Amp + 6.0f * Emph + 3.0f * BeatCycleL) * LeftParticipate * HeightScale;
				const float ReachFwdCm = (18.0f + 6.0f * LeftParticipate) * HeightScale;
				const float SpreadOutCm = (5.0f + 4.0f * LeftParticipate) * HeightScale;

				DesiredLeftHandCS = LeftShoulderRestCS
					- RightCS * SpreadOutCm
					- UpCS * (LeftReachCm * 0.87f - LiftUpCm)
					+ ForwardCS * ReachFwdCm;
				DesiredLeftPronation = 0.25f * LeftParticipate;
			}
		}
	}

	// Thinking state (waiting for AI response): natural upward-side gaze & chin touch
	if (Input.bIsThinking && !Input.bHasActivePlan && Input.ActiveGesture.IsEmpty())
	{
		DesiredHeadAddPYR += FVector(0.08f, -0.14f, 0.10f);
		DesiredRightHandCS = RightShoulderRestCS
			+ RightCS * (-3.0f * HeightScale)
			+ UpCS * (6.0f * HeightScale)
			+ ForwardCS * (17.0f * HeightScale);
	}

	// =========================================================================
	// 3. Layer 3A: Immediate Procedural Gesture Synthesis (from Chat / Buttons)
	// =========================================================================
	if (!Input.ActiveGesture.IsEmpty())
	{
		const FString& G = Input.ActiveGesture;
		const float GT = Input.GestureElapsedSec;
		const float GDur = FMath::Max(0.5f, Input.GestureDurationSec);
		const float GNorm = FMath::Clamp(GT / GDur, 0.0f, 1.0f);
		// Smooth envelope that ramps in over first 20% and ramps out over last 25%
		const float Env = FMath::SmoothStep(0.0f, 0.18f, GNorm) * (1.0f - FMath::SmoothStep(0.75f, 1.0f, GNorm)) * Input.GestureStrength;

		if (G.Contains(TEXT("wave")) || G.Contains(TEXT("greet")))
		{
			const bool bWaveLeft = G.Contains(TEXT("left"));
			const float WaveOsc = FMath::Sin(GT * 9.5f);
			const FVector WavePosR = RightShoulderRestCS
				+ RightCS * ((14.0f + 8.0f * WaveOsc) * HeightScale)
				+ UpCS * ((14.0f + 3.0f * FMath::Abs(WaveOsc)) * HeightScale)
				+ ForwardCS * (22.0f * HeightScale);
			const FVector WavePosL = LeftShoulderRestCS
				- RightCS * ((14.0f + 8.0f * WaveOsc) * HeightScale)
				+ UpCS * ((14.0f + 3.0f * FMath::Abs(WaveOsc)) * HeightScale)
				+ ForwardCS * (22.0f * HeightScale);

			if (bWaveLeft)
			{
				DesiredLeftHandCS = FMath::Lerp(DesiredLeftHandCS, WavePosL, Env);
				DesiredLeftPronation = FMath::Lerp(DesiredLeftPronation, 0.95f, Env);
				DesiredLeftWaveRoll = WaveOsc * 0.38f * Env;
				EffectiveLeftFingers = TEXT("open");
			}
			else
			{
				DesiredRightHandCS = FMath::Lerp(DesiredRightHandCS, WavePosR, Env);
				DesiredRightPronation = FMath::Lerp(DesiredRightPronation, 0.95f, Env);
				DesiredRightWaveRoll = WaveOsc * 0.38f * Env;
				EffectiveRightFingers = TEXT("open");
			}
			DesiredHeadAddPYR += FVector(0.04f * Env, 0.0f, 0.09f * WaveOsc * Env);
		}
		else if (G.Contains(TEXT("cheer")) || G.Contains(TEXT("high-five")))
		{
			const float Bounce = FMath::Abs(FMath::Sin(GT * 7.5f));
			// Raise hands clearly in front of the body (+ForwardCS * 24cm) and overhead
			const FVector CheerR = RightShoulderRestCS + RightCS * (14.0f * HeightScale) + UpCS * ((28.0f + 5.0f * Bounce) * HeightScale) + ForwardCS * (24.0f * HeightScale);
			const FVector CheerL = LeftShoulderRestCS - RightCS * (14.0f * HeightScale) + UpCS * ((28.0f + 5.0f * Bounce) * HeightScale) + ForwardCS * (24.0f * HeightScale);
			DesiredRightHandCS = FMath::Lerp(DesiredRightHandCS, CheerR, Env);
			DesiredLeftHandCS = FMath::Lerp(DesiredLeftHandCS, CheerL, Env);
			EffectiveRightFingers = TEXT("open");
			EffectiveLeftFingers = TEXT("open");
			DesiredHipsOffsetCS += UpCS * (Bounce * 2.5f * Env);
			DesiredHeadAddPYR += FVector(0.08f * Env, 0.0f, 0.0f);
		}
		else if (G.Contains(TEXT("bow")))
		{
			DesiredSpineAddPYR += FVector(-0.42f * Env, 0.0f, 0.0f);
			DesiredHeadAddPYR += FVector(-0.28f * Env, 0.0f, 0.0f);
			DesiredRightHandCS = FMath::Lerp(DesiredRightHandCS, RightShoulderRestCS + RightCS * 2.0f - UpCS * (RightReachCm * 0.84f) + ForwardCS * 14.0f, Env);
			DesiredLeftHandCS = FMath::Lerp(DesiredLeftHandCS, LeftShoulderRestCS - RightCS * 2.0f - UpCS * (LeftReachCm * 0.84f) + ForwardCS * 14.0f, Env);
		}
		else if (G.Contains(TEXT("nod")))
		{
			const float NodOsc = -FMath::Abs(FMath::Sin(GT * 7.0f)) * 0.26f;
			DesiredHeadAddPYR += FVector(NodOsc * Env, 0.0f, 0.0f);
		}
		else if (G.Contains(TEXT("think")) || G.Contains(TEXT("question")) || G.Contains(TEXT("tilt")))
		{
			const FVector ChinPos = RightShoulderRestCS - RightCS * (4.0f * HeightScale) + UpCS * (7.0f * HeightScale) + ForwardCS * (17.0f * HeightScale);
			DesiredRightHandCS = FMath::Lerp(DesiredRightHandCS, ChinPos, Env);
			DesiredHeadAddPYR += FVector(0.06f * Env, -0.10f * Env, 0.16f * Env);
			EffectiveRightFingers = TEXT("point");
		}
		else if (G.Contains(TEXT("touch-head")))
		{
			const FVector HeadTopPos = RightShoulderRestCS - RightCS * (8.0f * HeightScale) + UpCS * (28.0f * HeightScale) + ForwardCS * (8.0f * HeightScale);
			DesiredRightHandCS = FMath::Lerp(DesiredRightHandCS, HeadTopPos, Env);
		}
		else if (G.Contains(TEXT("point-left")))
		{
			const FVector PointL = LeftShoulderRestCS - RightCS * (34.0f * HeightScale) + UpCS * (6.0f * HeightScale) + ForwardCS * (20.0f * HeightScale);
			DesiredLeftHandCS = FMath::Lerp(DesiredLeftHandCS, PointL, Env);
			EffectiveLeftFingers = TEXT("point");
			DesiredHeadAddPYR += FVector(0.0f, -0.28f * Env, 0.0f);
		}
		else if (G.Contains(TEXT("point-right")))
		{
			const FVector PointR = RightShoulderRestCS + RightCS * (34.0f * HeightScale) + UpCS * (6.0f * HeightScale) + ForwardCS * (20.0f * HeightScale);
			DesiredRightHandCS = FMath::Lerp(DesiredRightHandCS, PointR, Env);
			EffectiveRightFingers = TEXT("point");
			DesiredHeadAddPYR += FVector(0.0f, 0.28f * Env, 0.0f);
		}
		else if (G.Contains(TEXT("jump")))
		{
			const float JumpArc = FMath::Sin(GNorm * PI);
			DesiredHipsOffsetCS += UpCS * (JumpArc * 16.0f * HeightScale);
			DesiredRightHandCS += UpCS * (JumpArc * 22.0f * HeightScale);
			DesiredLeftHandCS += UpCS * (JumpArc * 22.0f * HeightScale);
		}
	}

	// =========================================================================
	// 4. Layer 3B: Explicit AI ActionPlan Trajectories (Full-Body Control Rig)
	// =========================================================================
	if (Input.bHasActivePlan)
	{
		if (Input.LeftHand.bActive && Input.LeftHand.bHasPosition)
		{
			DesiredLeftHandCS = PlannerToComponentSpaceCm(Input.LeftHand.PositionMeters, Input.LeftHand.Frame);
			const float RelUp = FVector::DotProduct(DesiredLeftHandCS - LeftShoulderRestCS, UpCS);
			if (RelUp > 0.0f)
			{
				DesiredLeftPronation = FMath::Clamp(RelUp / 22.0f, 0.0f, 0.95f);
			}
		}
		if (Input.RightHand.bActive && Input.RightHand.bHasPosition)
		{
			DesiredRightHandCS = PlannerToComponentSpaceCm(Input.RightHand.PositionMeters, Input.RightHand.Frame);
			const float RelUp = FVector::DotProduct(DesiredRightHandCS - RightShoulderRestCS, UpCS);
			if (RelUp > 0.0f)
			{
				DesiredRightPronation = FMath::Clamp(RelUp / 22.0f, 0.0f, 0.95f);
			}
		}
		if (Input.Head.bActive && Input.Head.bHasRotation)
		{
			// Planner rotation: [pitch, yaw, roll]
			DesiredHeadAddPYR += FVector(-Input.Head.RotationRadians.X, -Input.Head.RotationRadians.Y, Input.Head.RotationRadians.Z);
		}
		if (Input.Chest.bActive && Input.Chest.bHasRotation)
		{
			DesiredSpineAddPYR += FVector(-Input.Chest.RotationRadians.X, -Input.Chest.RotationRadians.Y, Input.Chest.RotationRadians.Z);
		}
	}

	// =========================================================================
	// 5. Locomotion Procedural Gait (When Walking / Moving)
	// =========================================================================
	FVector LeftFootTargetCS = LeftRestFootPosCS;
	FVector RightFootTargetCS = RightRestFootPosCS;
	float LeftAnklePitchRad = 0.0f;
	float RightAnklePitchRad = 0.0f;

	if (Input.bIsMoving)
	{
		const float NormSpeed = FMath::Clamp(Input.SpeedCmPerSec / 180.0f, 0.15f, 1.4f);
		WalkPhaseRad = FMath::Fmod(WalkPhaseRad + Dt * (5.2f + 3.4f * NormSpeed), 2.0f * PI);

		const float StepLengthCm = 24.0f * NormSpeed * HeightScale;
		const float StepHeightCm = 9.5f * NormSpeed * HeightScale;
		const float PhaseL = WalkPhaseRad;
		const float PhaseR = WalkPhaseRad + PI;

		const float SwingL = FMath::Sin(PhaseL);
		const float LiftL = FMath::Max(0.0f, FMath::Cos(PhaseL));
		const float SwingR = FMath::Sin(PhaseR);
		const float LiftR = FMath::Max(0.0f, FMath::Cos(PhaseR));

		LeftFootTargetCS = LeftRestFootPosCS + ForwardCS * (SwingL * StepLengthCm) + UpCS * (LiftL * StepHeightCm);
		RightFootTargetCS = RightRestFootPosCS + ForwardCS * (SwingR * StepLengthCm) + UpCS * (LiftR * StepHeightCm);
		LeftAnklePitchRad = -SwingL * 0.18f * NormSpeed;
		RightAnklePitchRad = -SwingR * 0.18f * NormSpeed;

		// Double-frequency vertical bounce & lateral weight transfer during gait
		const float WalkBounceCm = -FMath::Abs(FMath::Cos(WalkPhaseRad)) * 2.2f * NormSpeed * HeightScale;
		const float WalkSwayCm = FMath::Sin(WalkPhaseRad) * 1.8f * NormSpeed * HeightScale;
		DesiredHipsOffsetCS += UpCS * WalkBounceCm + RightCS * WalkSwayCm;

		// Counter-phase arm swing when hands aren't overridden by an AI trajectory
		if (!(Input.bHasActivePlan && Input.LeftHand.bActive))
		{
			DesiredLeftHandCS += ForwardCS * (-SwingL * 14.0f * NormSpeed * HeightScale) + UpCS * (FMath::Abs(SwingL) * 2.5f * NormSpeed);
		}
		if (!(Input.bHasActivePlan && Input.RightHand.bActive))
		{
			DesiredRightHandCS += ForwardCS * (-SwingR * 14.0f * NormSpeed * HeightScale) + UpCS * (FMath::Abs(SwingR) * 2.5f * NormSpeed);
		}
	}

	if (Input.bHasActivePlan)
	{
		if (Input.LeftFoot.bActive && Input.LeftFoot.bHasPosition)
		{
			LeftFootTargetCS = PlannerToComponentSpaceCm(Input.LeftFoot.PositionMeters, Input.LeftFoot.Frame);
		}
		if (Input.RightFoot.bActive && Input.RightFoot.bHasPosition)
		{
			RightFootTargetCS = PlannerToComponentSpaceCm(Input.RightFoot.PositionMeters, Input.RightFoot.Frame);
		}
	}

	// =========================================================================
	// 6. Smooth Hand Targets (Spherical Front-of-Body Swing) & Torso Cooperation
	// =========================================================================
	auto SmoothHandInFrontOfBody = [&](FVector& SmoothedCS, const FVector& RawDesiredCS, const FVector& ShoulderCS, bool bLeftArm)
	{
		const FVector Outward = bLeftArm ? -RightCS : RightCS;
		FVector DesiredRel = RawDesiredCS - ShoulderCS;

		// Enforce anatomical front-of-body workspace: when hand is above waist/hip level,
		// keep it in the anterior (+ForwardCS) hemisphere so it never swings behind the back.
		const float DesiredUp = FVector::DotProduct(DesiredRel, UpCS);
		float DesiredFwd = FVector::DotProduct(DesiredRel, ForwardCS);
		float DesiredOut = FVector::DotProduct(DesiredRel, Outward);
		if (DesiredUp > -24.0f && DesiredFwd < 10.0f)
		{
			DesiredRel += ForwardCS * (10.0f - DesiredFwd);
			DesiredFwd = 10.0f;
		}

		const FVector PrevRel = SmoothedCS - ShoulderCS;
		const float PrevDist = FMath::Max(12.0f, PrevRel.Size());
		const float NextDist = FMath::Max(12.0f, DesiredRel.Size());
		const float Alpha = 1.0f - FMath::Exp(-12.0f * Dt);

		// Interpolate direction on the front sphere around the shoulder so lifting the arm
		// (e.g. from hip rest up to wave/cheer) swings OUT IN FRONT (+ForwardCS) at full arm radius
		// instead of cutting a straight line through the shoulder joint!
		FVector BlendedDir = FMath::Lerp(PrevRel.GetSafeNormal(), DesiredRel.GetSafeNormal(), Alpha);
		const float VerticalSpan = FMath::Abs(DesiredUp - FVector::DotProduct(PrevRel, UpCS));
		if (VerticalSpan > 8.0f)
		{
			// Bias swing trajectory forward (+ForwardCS) and slightly outward during vertical lifts
			const float LiftBias = FMath::Clamp(VerticalSpan / 35.0f, 0.0f, 0.65f);
			BlendedDir = (BlendedDir + ForwardCS * (LiftBias * 0.75f) + Outward * (LiftBias * 0.20f)).GetSafeNormal();
		}
		else if (!BlendedDir.IsNearlyZero())
		{
			BlendedDir.Normalize();
		}

		float BlendedDist = FMath::Lerp(PrevDist, NextDist, Alpha);
		if (VerticalSpan > 10.0f)
		{
			BlendedDist = FMath::Max(BlendedDist, 32.0f * HeightScale);
		}

		FVector NewRel = BlendedDir * BlendedDist;
		// Final anterior guard: while above hip level, hand must remain in front of shoulder plane
		const float NewUp = FVector::DotProduct(NewRel, UpCS);
		const float NewFwd = FVector::DotProduct(NewRel, ForwardCS);
		if (NewUp > -22.0f && NewFwd < 10.0f)
		{
			NewRel += ForwardCS * (10.0f - NewFwd);
		}
		SmoothedCS = ShoulderCS + NewRel;
	};

	SmoothHandInFrontOfBody(SmoothedLeftHandCS, DesiredLeftHandCS, LeftShoulderRestCS, true);
	SmoothHandInFrontOfBody(SmoothedRightHandCS, DesiredRightHandCS, RightShoulderRestCS, false);
	const float HandSmoothAlpha = 1.0f - FMath::Exp(-14.0f * Dt);
	SmoothedLeftPronation = FMath::Lerp(SmoothedLeftPronation, DesiredLeftPronation, HandSmoothAlpha);
	SmoothedRightPronation = FMath::Lerp(SmoothedRightPronation, DesiredRightPronation, HandSmoothAlpha);
	SmoothedLeftWaveRoll = FMath::Lerp(SmoothedLeftWaveRoll, DesiredLeftWaveRoll, 1.0f - FMath::Exp(-20.0f * Dt));
	SmoothedRightWaveRoll = FMath::Lerp(SmoothedRightWaveRoll, DesiredRightWaveRoll, 1.0f - FMath::Exp(-20.0f * Dt));

	// Measure hand displacement from rest to drive Spine Cooperation & Center-of-Mass Balance!
	const FVector LeftDeltaM = (SmoothedLeftHandCS - (LeftShoulderRestCS - UpCS * (LeftReachCm * 0.88f))) / 100.0f;
	const FVector RightDeltaM = (SmoothedRightHandCS - (RightShoulderRestCS - UpCS * (RightReachCm * 0.88f))) / 100.0f;
	const FVector AvgHandDeltaM = (LeftDeltaM + RightDeltaM) * 0.5f;

	const float ReachFwdM = FMath::Max(0.0f, FVector::DotProduct(AvgHandDeltaM, ForwardCS) - 0.10f);
	const float ReachSideM = FVector::DotProduct(AvgHandDeltaM, RightCS);
	const float ReachUpM = FMath::Max(0.0f, FVector::DotProduct(AvgHandDeltaM, UpCS) - 0.25f);

	// Pelvis shifts slightly opposite to reaching hands to maintain Center of Mass over feet
	DesiredHipsOffsetCS -= ForwardCS * FMath::Clamp(ReachFwdM * 9.0f, -3.5f, 4.5f);
	DesiredHipsOffsetCS -= RightCS * FMath::Clamp(ReachSideM * 8.0f, -3.5f, 3.5f);

	if (Input.Posture == TEXT("sitting"))
	{
		DesiredHipsOffsetCS -= UpCS * (34.0f * HeightScale);
	}

	const float HipsSmoothAlpha = 1.0f - FMath::Exp(-10.0f * Dt);
	SmoothedHipsOffsetCS = FMath::Lerp(SmoothedHipsOffsetCS, DesiredHipsOffsetCS, HipsSmoothAlpha);

	// Apply Hips translation & subtle counter-tilt in Component Space
	{
		FTransform HipsLocal = Output.Pose[IdxHips];
		const FCompactPoseBoneIndex HipsParent = Output.Pose.GetParentBoneIndex(IdxHips);
		const FTransform ParentCS = HipsParent.IsValid() ? CS[HipsParent.GetInt()] : FTransform::Identity;
		const FVector TargetHipsPosCS = RestHipsPosCS + SmoothedHipsOffsetCS;
		HipsLocal.SetLocation(ParentCS.InverseTransformPosition(TargetHipsPosCS));
		Output.Pose[IdxHips] = HipsLocal;
		RecomputeComponentSpace(Output.Pose, CS);

		const float PelvisRollRad = FMath::Clamp(-FVector::DotProduct(SmoothedHipsOffsetCS, RightCS) * 0.008f, -0.06f, 0.06f);
		const float PelvisPitchRad = FMath::Clamp(-FVector::DotProduct(SmoothedHipsOffsetCS, ForwardCS) * 0.006f, -0.05f, 0.05f);
		ApplyBoneComponentSpaceDelta(Output.Pose, CS, IdxHips, MakeAnatomicalRotationCS(PelvisPitchRad, 0.0f, PelvisRollRad), 1.0f);
	}

	// Spine & Chest cooperation with reaching hands + breathing expansion
	const float BreathPitchRad = BreathPhase * (Input.bIsSpeaking ? 0.022f : 0.015f);
	const float CoopPitchUpRad = FMath::Clamp(-ReachFwdM * 0.22f + ReachUpM * 0.14f + BreathPitchRad + DesiredSpineAddPYR.X, -0.35f, 0.25f);
	const float CoopYawRightRad = FMath::Clamp(ReachSideM * 0.28f + DesiredSpineAddPYR.Y, -0.28f, 0.28f);
	const float CoopRollRightRad = FMath::Clamp(ReachSideM * 0.22f + FVector::DotProduct(SmoothedHipsOffsetCS, RightCS) * 0.005f + DesiredSpineAddPYR.Z, -0.20f, 0.20f);

	SmoothedSpinePitchYawRoll = FMath::Lerp(
		SmoothedSpinePitchYawRoll,
		FVector(CoopPitchUpRad, CoopYawRightRad, CoopRollRightRad),
		1.0f - FMath::Exp(-10.0f * Dt));

	const FQuat SpineDeltaCS = MakeAnatomicalRotationCS(
		SmoothedSpinePitchYawRoll.X,
		SmoothedSpinePitchYawRoll.Y,
		SmoothedSpinePitchYawRoll.Z);

	ApplyBoneComponentSpaceDelta(Output.Pose, CS, IdxSpine, SpineDeltaCS, 0.45f);
	ApplyBoneComponentSpaceDelta(Output.Pose, CS, IdxChest, SpineDeltaCS, 0.35f);
	ApplyBoneComponentSpaceDelta(Output.Pose, CS, IdxUpperChest, SpineDeltaCS, 0.25f);

	// Breathing shoulder micro-elevation
	if (IdxLeftShoulder.IsValid())
	{
		ApplyBoneComponentSpaceDelta(Output.Pose, CS, IdxLeftShoulder, MakeAnatomicalRotationCS(0.0f, 0.0f, -BreathPhase * 0.014f), 1.0f);
	}
	if (IdxRightShoulder.IsValid())
	{
		ApplyBoneComponentSpaceDelta(Output.Pose, CS, IdxRightShoulder, MakeAnatomicalRotationCS(0.0f, 0.0f, BreathPhase * 0.014f), 1.0f);
	}

	// =========================================================================
	// 7. Gaze / Camera Look-At + Oculomotor Saccades + Neck & Head Chain
	// =========================================================================
	SaccadeTimerSec -= Dt;
	if (SaccadeTimerSec <= 0.0f)
	{
		SaccadeTimerSec = FMath::FRandRange(0.75f, 2.3f);
		// Biological micro-saccade fixation jitter (±2.5 deg yaw, ±1.5 deg pitch)
		TargetSaccadeOffset = FVector2D(
			FMath::FRandRange(-0.045f, 0.045f),
			FMath::FRandRange(-0.025f, 0.025f));
	}
	SmoothedEyeSaccadeYawPitch = FMath::Lerp(SmoothedEyeSaccadeYawPitch, TargetSaccadeOffset, 1.0f - FMath::Exp(-24.0f * Dt));

	FVector GazeTargetCS = (IdxHead.IsValid() ? CS[IdxHead.GetInt()].GetLocation() : (UpCS * 148.0f)) + ForwardCS * 180.0f;
	if (Input.bHasActivePlan && Input.Gaze.bActive && Input.Gaze.bHasPosition)
	{
		GazeTargetCS = PlannerToComponentSpaceCm(Input.Gaze.PositionMeters, Input.Gaze.Frame);
	}
	else if (Input.bHasCameraTargetCS)
	{
		GazeTargetCS = Input.CameraTargetCS;
	}

	float TargetGazeYawRight = 0.0f;
	float TargetGazePitchUp = 0.0f;
	if (IdxHead.IsValid())
	{
		const FVector HeadPosCS = CS[IdxHead.GetInt()].GetLocation();
		const FVector ToGaze = (GazeTargetCS - HeadPosCS).GetSafeNormal();
		const float FwdComp = FVector::DotProduct(ToGaze, ForwardCS);
		const float RightComp = FVector::DotProduct(ToGaze, RightCS);
		const float UpComp = FVector::DotProduct(ToGaze, UpCS);

		// Only track when target is generally in the forward hemisphere; otherwise smoothly return forward
		if (FwdComp > -0.25f)
		{
			TargetGazeYawRight = FMath::Clamp(FMath::Atan2(RightComp, FMath::Max(0.15f, FwdComp)), -0.62f, 0.62f);
			TargetGazePitchUp = FMath::Clamp(FMath::Atan2(UpComp, FMath::Max(0.2f, FMath::Sqrt(FwdComp * FwdComp + RightComp * RightComp))), -0.38f, 0.38f);
		}
	}

	SmoothedGazeYawPitch = FMath::Lerp(
		SmoothedGazeYawPitch,
		FVector2D(TargetGazeYawRight, TargetGazePitchUp),
		1.0f - FMath::Exp(-8.5f * Dt));

	SmoothedHeadAddPitchYawRoll = FMath::Lerp(
		SmoothedHeadAddPitchYawRoll,
		DesiredHeadAddPYR,
		1.0f - FMath::Exp(-12.0f * Dt));

	const float TotalHeadPitchUp = FMath::Clamp(SmoothedGazeYawPitch.Y + SmoothedHeadAddPitchYawRoll.X + SmoothedEyeSaccadeYawPitch.Y * 0.35f, -0.52f, 0.52f);
	const float TotalHeadYawRight = FMath::Clamp(SmoothedGazeYawPitch.X + SmoothedHeadAddPitchYawRoll.Y + SmoothedEyeSaccadeYawPitch.X * 0.35f, -0.70f, 0.70f);
	const float TotalHeadRollRight = FMath::Clamp(SmoothedHeadAddPitchYawRoll.Z + FMath::Sin(T * 0.71f) * 0.018f, -0.40f, 0.40f);

	const FQuat HeadChainRotCS = MakeAnatomicalRotationCS(TotalHeadPitchUp, TotalHeadYawRight, TotalHeadRollRight);
	ApplyBoneComponentSpaceDelta(Output.Pose, CS, IdxNeck, HeadChainRotCS, 0.35f);
	ApplyBoneComponentSpaceDelta(Output.Pose, CS, IdxHead, HeadChainRotCS, 0.65f);
	// Leave IdxLeftEye and IdxRightEye at their reference pose (matching Web WholeBodySolver.js)
	// to prevent VRoid iris/pupil mesh misalignment and uncanny eye-rolling.

	// =========================================================================
	// 8. Analytic Two-Bone Arm IK (Left & Right Arms) + Finger Shapes
	// =========================================================================
	FVector LeftElbowHintCS = FVector::ZeroVector;
	const FVector* LeftElbowPtr = nullptr;
	if (Input.bHasActivePlan && Input.LeftElbowHint.bActive && Input.LeftElbowHint.bHasPosition)
	{
		LeftElbowHintCS = PlannerToComponentSpaceCm(Input.LeftElbowHint.PositionMeters, Input.LeftElbowHint.Frame);
		LeftElbowPtr = &LeftElbowHintCS;
	}
	const FVector* LeftWristRotPtr = (Input.bHasActivePlan && Input.LeftWrist.bActive && Input.LeftWrist.bHasRotation)
		? &Input.LeftWrist.RotationRadians : nullptr;

	SolveTwoBoneArmIK(
		Output.Pose,
		CS,
		true,
		SmoothedLeftHandCS,
		LeftElbowPtr,
		SmoothedLeftPronation,
		SmoothedLeftWaveRoll,
		LeftWristRotPtr,
		1.0f);

	FVector RightElbowHintCS = FVector::ZeroVector;
	const FVector* RightElbowPtr = nullptr;
	if (Input.bHasActivePlan && Input.RightElbowHint.bActive && Input.RightElbowHint.bHasPosition)
	{
		RightElbowHintCS = PlannerToComponentSpaceCm(Input.RightElbowHint.PositionMeters, Input.RightElbowHint.Frame);
		RightElbowPtr = &RightElbowHintCS;
	}
	const FVector* RightWristRotPtr = (Input.bHasActivePlan && Input.RightWrist.bActive && Input.RightWrist.bHasRotation)
		? &Input.RightWrist.RotationRadians : nullptr;

	SolveTwoBoneArmIK(
		Output.Pose,
		CS,
		false,
		SmoothedRightHandCS,
		RightElbowPtr,
		SmoothedRightPronation,
		SmoothedRightWaveRoll,
		RightWristRotPtr,
		1.0f);

	ApplyFingerShape(Output.Pose, CS, true, EffectiveLeftFingers, SpeechHandOpenMod * 0.5f);
	ApplyFingerShape(Output.Pose, CS, false, EffectiveRightFingers, SpeechHandOpenMod);

	// =========================================================================
	// 9. Analytic Two-Bone Leg IK (Feet Planted Balance & Walking Gait)
	// =========================================================================
	SolveTwoBoneLegIK(Output.Pose, CS, true, LeftFootTargetCS, LeftAnklePitchRad, 1.0f);
	SolveTwoBoneLegIK(Output.Pose, CS, false, RightFootTargetCS, RightAnklePitchRad, 1.0f);

	Output.Pose.NormalizeRotations();
	return true;
}

void FVrmSpeechAnimInstanceProxy::SolveTwoBoneArmIK(
	FCompactPose& Pose,
	TArray<FTransform>& CS,
	bool bIsLeft,
	const FVector& RawTargetWristCS,
	const FVector* OptionalElbowHintCS,
	float PalmForwardPronation,
	float WristWaveRollRad,
	const FVector* OptionalWristRotRad,
	float BlendAlpha)
{
	const FCompactPoseBoneIndex ShoulderIdx = bIsLeft ? IdxLeftShoulder : IdxRightShoulder;
	const FCompactPoseBoneIndex UpperIdx = bIsLeft ? IdxLeftUpperArm : IdxRightUpperArm;
	const FCompactPoseBoneIndex LowerIdx = bIsLeft ? IdxLeftLowerArm : IdxRightLowerArm;
	const FCompactPoseBoneIndex HandIdx = bIsLeft ? IdxLeftHand : IdxRightHand;
	if (!UpperIdx.IsValid() || !LowerIdx.IsValid() || !HandIdx.IsValid())
	{
		return;
	}

	const FVector OutwardCS = bIsLeft ? -RightCS : RightCS;
	const float L1 = bIsLeft ? LeftUpperArmLenCm : RightUpperArmLenCm;
	const float L2 = bIsLeft ? LeftLowerArmLenCm : RightLowerArmLenCm;
	FVector TargetWristCS = RawTargetWristCS;

	// 1. Self-Collision Guard: Keep wrist outside torso cylinder and head sphere
	if (IdxHips.IsValid() && IdxChest.IsValid())
	{
		const FVector TorsoBot = CS[IdxHips.GetInt()].GetLocation();
		const FVector TorsoTop = IdxUpperChest.IsValid() ? CS[IdxUpperChest.GetInt()].GetLocation() : CS[IdxChest.GetInt()].GetLocation();
		const FVector Axis = TorsoTop - TorsoBot;
		const float AxisLenSq = Axis.SizeSquared();
		if (AxisLenSq > 1.0f)
		{
			const float ProjT = FMath::Clamp(FVector::DotProduct(TargetWristCS - TorsoBot, Axis) / AxisLenSq, 0.0f, 1.0f);
			const FVector Closest = TorsoBot + Axis * ProjT;
			FVector Delta = TargetWristCS - Closest;
			const float MinTorsoRadiusCm = 18.0f;
			const float Dist = Delta.Size();
			if (Dist < MinTorsoRadiusCm)
			{
				const FVector PushDir = Dist > 0.1f ? (Delta / Dist) : (ForwardCS * 0.7f + OutwardCS * 0.7f).GetSafeNormal();
				TargetWristCS = Closest + PushDir * MinTorsoRadiusCm;
			}
		}
	}
	if (IdxHead.IsValid())
	{
		const FVector HeadCenter = CS[IdxHead.GetInt()].GetLocation() + UpCS * 7.0f;
		const float MinHeadRadiusCm = 15.5f;
		const FVector Delta = TargetWristCS - HeadCenter;
		const float Dist = Delta.Size();
		if (Dist < MinHeadRadiusCm)
		{
			const FVector PushDir = Dist > 0.1f ? (Delta / Dist) : (ForwardCS * 0.6f + OutwardCS * 0.8f).GetSafeNormal();
			TargetWristCS = HeadCenter + PushDir * MinHeadRadiusCm;
		}
	}

	// 2. Clavicle Auto-Elevation & Protraction
	if (ShoulderIdx.IsValid())
	{
		const FVector UpperOriginCS = CS[UpperIdx.GetInt()].GetLocation();
		const FVector Rel = TargetWristCS - UpperOriginCS;
		const float RelUpM = FVector::DotProduct(Rel, UpCS) / 100.0f;
		const float RelFwdM = FVector::DotProduct(Rel, ForwardCS) / 100.0f;

		const float ElevRad = FMath::Clamp((RelUpM - 0.04f) * 0.42f, -0.12f, 0.40f);
		const float ProtractRad = FMath::Clamp(RelFwdM * 0.22f, -0.15f, 0.30f);

		const FVector TargetClavDir = (OutwardCS * FMath::Cos(ElevRad) + UpCS * FMath::Sin(ElevRad) + ForwardCS * FMath::Sin(ProtractRad)).GetSafeNormal();
		const FQuat ClavDeltaCS = FQuat::FindBetweenNormals(OutwardCS, TargetClavDir);
		ApplyBoneComponentSpaceDelta(Pose, CS, ShoulderIdx, ClavDeltaCS, BlendAlpha);
	}

	// 3. Two-Bone Analytic Law of Cosines
	const FVector ShoulderPosCS = CS[UpperIdx.GetInt()].GetLocation();
	const FVector ToTarget = TargetWristCS - ShoulderPosCS;
	const float RawDist = ToTarget.Size();
	const float MinReach = FMath::Abs(L1 - L2) + 2.5f;
	const float MaxReach = (L1 + L2) * 0.992f;
	const float Dist = FMath::Clamp(RawDist, MinReach, MaxReach);
	const FVector TargetDir = RawDist > 1e-3f ? (ToTarget / RawDist) : ForwardCS;
	const FVector SolvedWristCS = ShoulderPosCS + TargetDir * Dist;

	const float HeightFactor = FMath::Clamp(((FVector::DotProduct(ToTarget, UpCS) / 100.0f) + 0.10f) / 0.50f, 0.0f, 1.0f);

	// Match WholeBodySolver.js (lines 498-502):
	// In Three.js, -Z is Forward (+ForwardCS). So -0.2 * heightFactor in Three.js is +ForwardCS!
	FVector DesiredPoleCS = (OutwardCS * (0.35f + 0.65f * HeightFactor)
		+ UpCS * (-1.0f + 0.85f * HeightFactor)
		+ ForwardCS * (0.15f + 0.35f * HeightFactor)).GetSafeNormal();

	if (OptionalElbowHintCS)
	{
		const FVector HintVec = *OptionalElbowHintCS - ShoulderPosCS;
		if (HintVec.SizeSquared() > 4.0f)
		{
			DesiredPoleCS = HintVec.GetSafeNormal();
		}
	}

	// Orthogonalize pole against TargetDir
	DesiredPoleCS = (DesiredPoleCS - TargetDir * FVector::DotProduct(DesiredPoleCS, TargetDir));
	if (DesiredPoleCS.SizeSquared() < 1e-4f)
	{
		DesiredPoleCS = (OutwardCS - TargetDir * FVector::DotProduct(OutwardCS, TargetDir));
	}
	DesiredPoleCS.Normalize();

	FVector& PersistentPoleCS = bIsLeft ? SmoothedLeftPoleCS : SmoothedRightPoleCS;
	PersistentPoleCS = FMath::Lerp(PersistentPoleCS, DesiredPoleCS, 1.0f - FMath::Exp(-14.0f * Input.DeltaTime));
	PersistentPoleCS -= TargetDir * FVector::DotProduct(PersistentPoleCS, TargetDir);
	if (PersistentPoleCS.SizeSquared() < 1e-4f)
	{
		PersistentPoleCS = DesiredPoleCS;
	}
	PersistentPoleCS.Normalize();

	const float Along = (L1 * L1 - L2 * L2 + Dist * Dist) / (2.0f * Dist);
	const float ElbowHeight = FMath::Sqrt(FMath::Max(0.0f, L1 * L1 - Along * Along));
	const FVector MidLinePosCS = ShoulderPosCS + TargetDir * Along;
	FVector ElbowPosCS = MidLinePosCS + PersistentPoleCS * ElbowHeight;

	// Anterior (Front-of-Body) Elbow Guard:
	// When the hand is raised (HeightFactor > 0.2), the elbow must NEVER go behind the shoulder back plane (-ForwardCS).
	if (HeightFactor > 0.2f)
	{
		const float MinElbowFwdCm = FMath::Lerp(-2.0f, 6.0f, HeightFactor);
		const float CurElbowFwdCm = FVector::DotProduct(ElbowPosCS - ShoulderPosCS, ForwardCS);
		if (CurElbowFwdCm < MinElbowFwdCm)
		{
			FVector CorrectedElbow = ElbowPosCS + ForwardCS * (MinElbowFwdCm - CurElbowFwdCm) + OutwardCS * 4.0f;
			FVector CorrectedPole = CorrectedElbow - MidLinePosCS;
			CorrectedPole -= TargetDir * FVector::DotProduct(CorrectedPole, TargetDir);
			if (!CorrectedPole.IsNearlyZero())
			{
				PersistentPoleCS = CorrectedPole.GetSafeNormal();
				ElbowPosCS = MidLinePosCS + PersistentPoleCS * ElbowHeight;
			}
		}
	}

	// Push elbow outside torso capsule if needed
	if (IdxHips.IsValid() && IdxChest.IsValid())
	{
		const FVector TorsoBot = CS[IdxHips.GetInt()].GetLocation();
		const FVector TorsoTop = CS[IdxChest.GetInt()].GetLocation();
		const FVector Axis = TorsoTop - TorsoBot;
		const float AxisLenSq = Axis.SizeSquared();
		if (AxisLenSq > 1.0f)
		{
			const float ProjT = FMath::Clamp(FVector::DotProduct(ElbowPosCS - TorsoBot, Axis) / AxisLenSq, 0.0f, 1.0f);
			const FVector Closest = TorsoBot + Axis * ProjT;
			const FVector Delta = ElbowPosCS - Closest;
			if (Delta.Size() < 17.5f)
			{
				FVector OutPole = (Delta + OutwardCS * 8.0f + ForwardCS * 4.0f);
				OutPole -= TargetDir * FVector::DotProduct(OutPole, TargetDir);
				if (!OutPole.IsNearlyZero())
				{
					PersistentPoleCS = OutPole.GetSafeNormal();
					ElbowPosCS = MidLinePosCS + PersistentPoleCS * ElbowHeight;
				}
			}
		}
	}

	const FVector UpperDirCS = (ElbowPosCS - ShoulderPosCS).GetSafeNormal();
	const FVector LowerDirCS = (SolvedWristCS - ElbowPosCS).GetSafeNormal();

	// 4. UpperArm Rotation: Direct translation of WholeBodySolver.js _aimArmBoneAtChildPosition (lines 900-925)
	// Rebuild from the calibrated rest frame in current parent space with NO artificial twist.
	const FCompactPoseBoneIndex UpperParentIdx = Pose.GetParentBoneIndex(UpperIdx);
	const FQuat UpperParentCSRot = UpperParentIdx.IsValid() ? CS[UpperParentIdx.GetInt()].GetRotation() : FQuat::Identity;
	const FQuat RestLocalUpper = Pose.GetBoneContainer().GetRefPoseTransform(UpperIdx).GetRotation();
	const FQuat RestWorldUpper = (UpperParentCSRot * RestLocalUpper).GetNormalized();
	const FVector UpperRestDirLocal = Pose.GetBoneContainer().GetRefPoseTransform(LowerIdx).GetLocation().GetSafeNormal();
	const FVector FromUpperDirCS = RestWorldUpper.RotateVector(UpperRestDirLocal);
	const FQuat QUpperSwing = FQuat::FindBetweenNormals(FromUpperDirCS, UpperDirCS);
	const FQuat UpperRotCS = (QUpperSwing * RestWorldUpper).GetNormalized();
	SetBoneComponentSpaceRotation(Pose, CS, UpperIdx, UpperRotCS);

	// 5. LowerArm Rotation: Direct translation of WholeBodySolver.js _aimArmBoneAtChildPosition
	// Swing purely from UpperArm's new orientation so the elbow and forearm never twist inside-out.
	const FQuat LowerParentCSRot = CS[UpperIdx.GetInt()].GetRotation();
	const FQuat RestLocalLower = Pose.GetBoneContainer().GetRefPoseTransform(LowerIdx).GetRotation();
	const FQuat RestWorldLower = (LowerParentCSRot * RestLocalLower).GetNormalized();
	const FVector LowerRestDirLocal = Pose.GetBoneContainer().GetRefPoseTransform(HandIdx).GetLocation().GetSafeNormal();
	const FVector FromLowerDirCS = RestWorldLower.RotateVector(LowerRestDirLocal);
	const FQuat QLowerSwing = FQuat::FindBetweenNormals(FromLowerDirCS, LowerDirCS);
	FQuat LowerRotCS = (QLowerSwing * RestWorldLower).GetNormalized();

	if (OptionalWristRotRad && FMath::Abs(OptionalWristRotRad->Z) > 1e-3f)
	{
		const float ForearmRoll = FMath::Clamp(OptionalWristRotRad->Z, -1.2f, 1.2f);
		const FVector Ortho = (UpCS - LowerDirCS * FVector::DotProduct(UpCS, LowerDirCS)).GetSafeNormal();
		const FVector OrthoSide = FVector::CrossProduct(LowerDirCS, Ortho).GetSafeNormal();
		const FQuat QRoll = FQuat::FindBetweenNormals(Ortho, Ortho * FMath::Cos(ForearmRoll) + OrthoSide * FMath::Sin(ForearmRoll));
		LowerRotCS = (QRoll * LowerRotCS).GetNormalized();
	}

	SetBoneComponentSpaceRotation(Pose, CS, LowerIdx, LowerRotCS);

	// 6. Hand (Wrist) Rotation: Keep calibrated wrist frame aligned with forearm (WholeBodySolver.js lines 604-613)
	const FQuat HandParentCSRot = CS[LowerIdx.GetInt()].GetRotation();
	const FQuat RestLocalHand = Pose.GetBoneContainer().GetRefPoseTransform(HandIdx).GetRotation();
	FQuat HandRotCS = (HandParentCSRot * RestLocalHand).GetNormalized();

	if (FMath::Abs(WristWaveRollRad) > 1e-3f)
	{
		const FQuat QWave = FQuat::FindBetweenNormals(
			UpCS,
			(UpCS * FMath::Cos(WristWaveRollRad) + RightCS * FMath::Sin(WristWaveRollRad)).GetSafeNormal());
		HandRotCS = (QWave * HandRotCS).GetNormalized();
	}
	if (OptionalWristRotRad)
	{
		const FQuat QWrist = MakeAnatomicalRotationCS(
			FMath::Clamp(-OptionalWristRotRad->X, -0.75f, 0.75f),
			FMath::Clamp(-OptionalWristRotRad->Y, -0.35f, 0.45f),
			0.0f);
		HandRotCS = (QWrist * HandRotCS).GetNormalized();
	}

	SetBoneComponentSpaceRotation(Pose, CS, HandIdx, HandRotCS);
	(void)PalmForwardPronation;
}

void FVrmSpeechAnimInstanceProxy::SolveTwoBoneLegIK(
	FCompactPose& Pose,
	TArray<FTransform>& CS,
	bool bIsLeft,
	const FVector& TargetFootCS,
	float AnklePitchRad,
	float BlendAlpha) const
{
	const FCompactPoseBoneIndex UpperIdx = bIsLeft ? IdxLeftUpperLeg : IdxRightUpperLeg;
	const FCompactPoseBoneIndex LowerIdx = bIsLeft ? IdxLeftLowerLeg : IdxRightLowerLeg;
	const FCompactPoseBoneIndex FootIdx = bIsLeft ? IdxLeftFoot : IdxRightFoot;
	if (!UpperIdx.IsValid() || !LowerIdx.IsValid() || !FootIdx.IsValid())
	{
		return;
	}

	const float L1 = bIsLeft ? LeftUpperLegLenCm : RightUpperLegLenCm;
	const float L2 = bIsLeft ? LeftLowerLegLenCm : RightLowerLegLenCm;
	const FVector HipPosCS = CS[UpperIdx.GetInt()].GetLocation();
	const FVector ToFoot = TargetFootCS - HipPosCS;
	const float RawDist = ToFoot.Size();
	if (RawDist < 1.0f) return;

	const float MinReach = FMath::Abs(L1 - L2) + 2.0f;
	const float MaxReach = (L1 + L2) * 0.994f;
	const float Dist = FMath::Clamp(RawDist, MinReach, MaxReach);
	const FVector TargetDir = ToFoot / RawDist;
	const FVector SolvedFootCS = HipPosCS + TargetDir * Dist;

	// Human knee always bends FORWARD (+ForwardCS)
	FVector KneePoleCS = ForwardCS - TargetDir * FVector::DotProduct(ForwardCS, TargetDir);
	if (KneePoleCS.SizeSquared() < 1e-4f)
	{
		KneePoleCS = UpCS;
	}
	KneePoleCS.Normalize();

	const float Along = (L1 * L1 - L2 * L2 + Dist * Dist) / (2.0f * Dist);
	const float KneeHeight = FMath::Sqrt(FMath::Max(0.0f, L1 * L1 - Along * Along));
	const FVector KneePosCS = HipPosCS + TargetDir * Along + KneePoleCS * KneeHeight;

	const FVector UpperDirCS = (KneePosCS - HipPosCS).GetSafeNormal();
	const FVector LowerDirCS = (SolvedFootCS - KneePosCS).GetSafeNormal();

	const FVector RefUpperDirCS = (RefCS[LowerIdx.GetInt()].GetLocation() - RefCS[UpperIdx.GetInt()].GetLocation()).GetSafeNormal();
	const FQuat QUpperSwing = FQuat::FindBetweenNormals(RefUpperDirCS, UpperDirCS);
	const FQuat UpperRotCS = (QUpperSwing * RefCS[UpperIdx.GetInt()].GetRotation()).GetNormalized();
	SetBoneComponentSpaceRotation(Pose, CS, UpperIdx, UpperRotCS);

	const FQuat RefUpperToLower = RefCS[UpperIdx.GetInt()].GetRotation().Inverse() * RefCS[LowerIdx.GetInt()].GetRotation();
	const FQuat StraightLowerRotCS = (UpperRotCS * RefUpperToLower).GetNormalized();
	const FQuat QKneeHinge = FQuat::FindBetweenNormals(UpperDirCS, LowerDirCS);
	const FQuat LowerRotCS = (QKneeHinge * StraightLowerRotCS).GetNormalized();
	SetBoneComponentSpaceRotation(Pose, CS, LowerIdx, LowerRotCS);

	// Keep foot level with the ground + optional gait ankle pitch
	const FQuat FootPitchCS = MakeAnatomicalRotationCS(AnklePitchRad, 0.0f, 0.0f);
	const FQuat TargetFootRotCS = (FootPitchCS * RefCS[FootIdx.GetInt()].GetRotation()).GetNormalized();
	SetBoneComponentSpaceRotation(Pose, CS, FootIdx, TargetFootRotCS);
	(void)BlendAlpha;
}

void FVrmSpeechAnimInstanceProxy::ApplyFingerShape(
	FCompactPose& Pose,
	TArray<FTransform>& CS,
	bool bIsLeft,
	const FString& ShapeName,
	float SpeechOpenMod) const
{
	const int32 SideIdx = bIsLeft ? 0 : 1;
	const FVector OutwardCS = bIsLeft ? -RightCS : RightCS;

	// Base curl angles in radians for [Thumb, Index, Middle, Ring, Little]
	float BaseCurls[5] = { 0.18f, 0.24f, 0.32f, 0.40f, 0.48f };
	if (ShapeName == TEXT("open"))
	{
		BaseCurls[0] = 0.04f;
		BaseCurls[1] = 0.03f;
		BaseCurls[2] = 0.04f;
		BaseCurls[3] = 0.05f;
		BaseCurls[4] = 0.06f;
	}
	else if (ShapeName == TEXT("curl"))
	{
		BaseCurls[0] = 0.55f;
		BaseCurls[1] = 0.95f;
		BaseCurls[2] = 1.02f;
		BaseCurls[3] = 1.08f;
		BaseCurls[4] = 1.12f;
	}
	else if (ShapeName == TEXT("point"))
	{
		BaseCurls[0] = 0.45f;
		BaseCurls[1] = 0.04f; // Index extended
		BaseCurls[2] = 0.92f;
		BaseCurls[3] = 1.00f;
		BaseCurls[4] = 1.05f;
	}
	else if (ShapeName == TEXT("pinch"))
	{
		BaseCurls[0] = 0.48f;
		BaseCurls[1] = 0.58f;
		BaseCurls[2] = 0.22f;
		BaseCurls[3] = 0.28f;
		BaseCurls[4] = 0.34f;
	}
	else
	{
		// Relaxed natural hand; gently opens slightly during emphatic speech beats
		const float RelaxScale = FMath::Clamp(1.0f - SpeechOpenMod * 0.55f, 0.35f, 1.0f);
		for (int32 F = 0; F < 5; ++F) BaseCurls[F] *= RelaxScale;
	}

	const float SegWeights[3] = { 0.75f, 1.0f, 0.65f };
	for (int32 F = 0; F < 5; ++F)
	{
		for (int32 S = 0; S < 3; ++S)
		{
			const FCompactPoseBoneIndex FIdx(IdxFingers[SideIdx][F][S]);
			if (!FIdx.IsValid()) continue;

			const float AngleRad = FMath::Clamp(BaseCurls[F] * SegWeights[S], 0.0f, 1.25f);
			// In Reference T-pose, fingers point along OutwardCS and curl toward -UpCS (Thumb curls toward -UpCS - OutwardCS*0.5)
			const FVector CurlTowardCS = (F == 0) ? (-UpCS * 0.7f - ForwardCS * 0.4f).GetSafeNormal() : (-UpCS);
			const FQuat CurlDeltaRefCS = FQuat::FindBetweenNormals(
				OutwardCS,
				(OutwardCS * FMath::Cos(AngleRad) + CurlTowardCS * FMath::Sin(AngleRad)).GetSafeNormal());

			// Convert Reference-Pose Component-Space curl into the finger bone's Local Space
			const FCompactPoseBoneIndex ParentIdx = Pose.GetParentBoneIndex(FIdx);
			const FQuat RefParentCSRot = ParentIdx.IsValid() ? RefCS[ParentIdx.GetInt()].GetRotation() : FQuat::Identity;
			const FQuat RefBoneCSRot = RefCS[FIdx.GetInt()].GetRotation();
			const FQuat NewLocalRot = (RefParentCSRot.Inverse() * CurlDeltaRefCS * RefBoneCSRot).GetNormalized();
			Pose[FIdx].SetRotation(NewLocalRot);
		}
	}
	RecomputeComponentSpace(Pose, CS);
}
