#include "VrmSpeechClientComponent.h"

#include "HttpModule.h"
#include "Interfaces/IHttpRequest.h"
#include "Interfaces/IHttpResponse.h"
#include "Dom/JsonObject.h"
#include "Engine/SkeletalMesh.h"
#include "GameFramework/Actor.h"
#include "HAL/PlatformTime.h"
#include "ReferenceSkeleton.h"
#include "Components/SkeletalMeshComponent.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"

namespace
{
	bool SerializeJsonObject(const TSharedRef<FJsonObject>& Object, FString& OutJson)
	{
		const TSharedRef<TJsonWriter<>> Writer = TJsonWriterFactory<>::Create(&OutJson);
		return FJsonSerializer::Serialize(Object, Writer);
	}

	bool ReadVector3(const TSharedPtr<FJsonObject>& Object, const TCHAR* Field, FVector& OutVector)
	{
		const TArray<TSharedPtr<FJsonValue>>* Values = nullptr;
		if (!Object.IsValid() || !Object->TryGetArrayField(Field, Values) || !Values || Values->Num() != 3) return false;
		for (const TSharedPtr<FJsonValue>& Value : *Values)
		{
			if (!Value.IsValid() || Value->Type != EJson::Number || !FMath::IsFinite(Value->AsNumber())) return false;
		}
		OutVector = FVector((*Values)[0]->AsNumber(), (*Values)[1]->AsNumber(), (*Values)[2]->AsNumber());
		return true;
	}

	float EasePlanSegment(float Alpha)
	{
		const float T = FMath::Clamp(Alpha, 0.0f, 1.0f);
		return T * T * (3.0f - 2.0f * T);
	}

	void CopyOptionalJsonField(const TSharedPtr<FJsonObject>& Source, const TSharedRef<FJsonObject>& Destination, const TCHAR* FieldName)
	{
		if (!Source.IsValid()) return;
		const FString Name(FieldName);
		if (const TSharedPtr<FJsonValue>* Value = Source->Values.Find(Name))
		{
			if (Value->IsValid()) Destination->SetField(Name, *Value);
		}
	}

	FVector UeVectorToPlanner(const FVector& Value, double UnitsPerMeter = 100.0)
	{
		return FVector(Value.Y / UnitsPerMeter, Value.Z / UnitsPerMeter, -Value.X / UnitsPerMeter);
	}

	FQuat UeRotationToPlanner(const FQuat& Rotation)
	{
		// UE->planner changes handedness. Quaternion axes are pseudovectors, so
		// the axis transform is -C for C = (UE X,Y,Z) -> (planner -Z,X,Y).
		return FQuat(-Rotation.Y, -Rotation.Z, Rotation.X, Rotation.W).GetNormalized();
	}

	TArray<TSharedPtr<FJsonValue>> JsonVector3(const FVector& Value)
	{
		TArray<TSharedPtr<FJsonValue>> Result;
		Result.Reserve(3);
		Result.Add(MakeShared<FJsonValueNumber>(Value.X));
		Result.Add(MakeShared<FJsonValueNumber>(Value.Y));
		Result.Add(MakeShared<FJsonValueNumber>(Value.Z));
		return Result;
	}

	FString ToVrmSemanticBoneName(const FName BoneName)
	{
		static const TMap<FString, FString> Aliases = {
			{TEXT("J_Bip_C_Hips"), TEXT("hips")}, {TEXT("J_Bip_C_Spine"), TEXT("spine")},
			{TEXT("J_Bip_C_Chest"), TEXT("chest")}, {TEXT("J_Bip_C_UpperChest"), TEXT("upperChest")},
			{TEXT("J_Bip_C_Neck"), TEXT("neck")}, {TEXT("J_Bip_C_Head"), TEXT("head")},
			{TEXT("J_Bip_L_Eye"), TEXT("leftEye")}, {TEXT("J_Bip_R_Eye"), TEXT("rightEye")},
			{TEXT("J_Bip_C_Jaw"), TEXT("jaw")},
			{TEXT("J_Bip_L_Shoulder"), TEXT("leftShoulder")}, {TEXT("J_Bip_R_Shoulder"), TEXT("rightShoulder")},
			{TEXT("J_Bip_L_UpperArm"), TEXT("leftUpperArm")}, {TEXT("J_Bip_R_UpperArm"), TEXT("rightUpperArm")},
			{TEXT("J_Bip_L_LowerArm"), TEXT("leftLowerArm")}, {TEXT("J_Bip_R_LowerArm"), TEXT("rightLowerArm")},
			{TEXT("J_Bip_L_Hand"), TEXT("leftHand")}, {TEXT("J_Bip_R_Hand"), TEXT("rightHand")},
			{TEXT("J_Bip_L_UpperLeg"), TEXT("leftUpperLeg")}, {TEXT("J_Bip_R_UpperLeg"), TEXT("rightUpperLeg")},
			{TEXT("J_Bip_L_LowerLeg"), TEXT("leftLowerLeg")}, {TEXT("J_Bip_R_LowerLeg"), TEXT("rightLowerLeg")},
			{TEXT("J_Bip_L_Foot"), TEXT("leftFoot")}, {TEXT("J_Bip_R_Foot"), TEXT("rightFoot")},
			{TEXT("J_Bip_L_Toes"), TEXT("leftToes")}, {TEXT("J_Bip_R_Toes"), TEXT("rightToes")}
		};
		const FString RawName = BoneName.ToString();
		if (const FString* Alias = Aliases.Find(RawName)) return *Alias;

		FString Side;
		FString FingerName;
		if (RawName.StartsWith(TEXT("J_Bip_L_")))
		{
			Side = TEXT("left");
			FingerName = RawName.RightChop(8);
		}
		else if (RawName.StartsWith(TEXT("J_Bip_R_")))
		{
			Side = TEXT("right");
			FingerName = RawName.RightChop(8);
		}
		if (!Side.IsEmpty() && FingerName.Len() > 1 && FingerName.Right(1).IsNumeric())
		{
			const TCHAR Segment = FingerName[FingerName.Len() - 1];
			FingerName.LeftChopInline(1);
			FString Finger;
			if (FingerName == TEXT("Thumb")) Finger = TEXT("Thumb");
			else if (FingerName == TEXT("Index")) Finger = TEXT("Index");
			else if (FingerName == TEXT("Middle")) Finger = TEXT("Middle");
			else if (FingerName == TEXT("Ring")) Finger = TEXT("Ring");
			else if (FingerName == TEXT("Little")) Finger = TEXT("Little");
			if (!Finger.IsEmpty())
			{
				const TCHAR* Part = Segment == TEXT('1') ? (Finger == TEXT("Thumb") ? TEXT("Metacarpal") : TEXT("Proximal"))
					: Segment == TEXT('2') ? (Finger == TEXT("Thumb") ? TEXT("Proximal") : TEXT("Intermediate"))
					: Segment == TEXT('3') ? (Finger == TEXT("Thumb") ? TEXT("Distal") : TEXT("Distal")) : nullptr;
				if (Part) return Side + Finger + Part;
			}
		}
		return RawName;
	}

	TArray<FString> GetRequiredVrmBoneSlots()
	{
		TArray<FString> Slots = {
			TEXT("hips"), TEXT("spine"), TEXT("chest"), TEXT("upperChest"), TEXT("neck"), TEXT("head"),
			TEXT("leftEye"), TEXT("rightEye"), TEXT("jaw"),
			TEXT("leftUpperLeg"), TEXT("leftLowerLeg"), TEXT("leftFoot"), TEXT("leftToes"),
			TEXT("rightUpperLeg"), TEXT("rightLowerLeg"), TEXT("rightFoot"), TEXT("rightToes"),
			TEXT("leftShoulder"), TEXT("leftUpperArm"), TEXT("leftLowerArm"), TEXT("leftHand"),
			TEXT("rightShoulder"), TEXT("rightUpperArm"), TEXT("rightLowerArm"), TEXT("rightHand")
		};
		for (const FString& Side : { FString(TEXT("left")), FString(TEXT("right")) })
		{
			Slots.Add(Side + TEXT("ThumbMetacarpal"));
			Slots.Add(Side + TEXT("ThumbProximal"));
			Slots.Add(Side + TEXT("ThumbDistal"));
			for (const FString& Finger : { FString(TEXT("Index")), FString(TEXT("Middle")), FString(TEXT("Ring")), FString(TEXT("Little")) })
			{
				Slots.Add(Side + Finger + TEXT("Proximal"));
				Slots.Add(Side + Finger + TEXT("Intermediate"));
				Slots.Add(Side + Finger + TEXT("Distal"));
			}
		}
		return Slots;
	}
}

UVrmSpeechClientComponent::UVrmSpeechClientComponent()
{
	PrimaryComponentTick.bCanEverTick = true;
	PrimaryComponentTick.bStartWithTickEnabled = true;
}

void UVrmSpeechClientComponent::BeginPlay()
{
	Super::BeginPlay();
	if (bCaptureWorldStateOnBeginPlay)
	{
		if (AActor* Owner = GetOwner())
		{
			if (USkeletalMeshComponent* Mesh = Owner->FindComponentByClass<USkeletalMeshComponent>())
			{
				CaptureWorldStateFromSkeletalMesh(Mesh, false);
			}
			else
			{
				OnRequestStatus.Broadcast(TEXT("WorldStateを自動取得できません。OwnerにSkeletalMeshComponentがありません。"));
			}
		}
	}
}

void UVrmSpeechClientComponent::EndPlay(const EEndPlayReason::Type EndPlayReason)
{
	Super::EndPlay(EndPlayReason);
}

void UVrmSpeechClientComponent::TickComponent(float DeltaTime, ELevelTick TickType, FActorComponentTickFunction* ThisTickFunction)
{
	Super::TickComponent(DeltaTime, TickType, ThisTickFunction);
	if (bActionPlanPlaying) EmitPoseSample(DeltaTime);
}

void UVrmSpeechClientComponent::SetBodyStateMeters(FVector PositionMeters, float YawRadians, float HeightMeters)
{
	RootPositionMeters = FVector(
		FMath::Clamp(PositionMeters.X, -20.0, 20.0),
		FMath::Clamp(PositionMeters.Y, -2.0, 20.0),
		FMath::Clamp(PositionMeters.Z, -20.0, 20.0));
	RootYawRadians = FMath::Clamp(YawRadians, -20.0f * PI, 20.0f * PI);
	AvatarHeightMeters = FMath::Clamp(HeightMeters, 0.5f, 2.5f);
}

void UVrmSpeechClientComponent::CaptureWorldStateFromSkeletalMesh(USkeletalMeshComponent* Mesh, bool bIsSpeaking)
{
	if (!IsValid(Mesh) || !Mesh->GetSkeletalMeshAsset())
	{
		OnRequestStatus.Broadcast(TEXT("WorldState取得に失敗しました。SkeletalMeshComponentとSkeletal Meshを指定してください。"));
		return;
	}

	const FVector RootWorldCm = Mesh->GetComponentLocation();
	const FVector PlannerForward = UeVectorToPlanner(Mesh->GetComponentTransform().TransformVectorNoScale(FVector(1.0, 0.0, 0.0)), 1.0);
	const float YawRadians = FMath::Atan2(-PlannerForward.X, -PlannerForward.Z);
	const double HeightMeters = (Mesh->Bounds.BoxExtent.Z * 2.0) / 100.0;
	SetBodyStateMeters(UeVectorToPlanner(RootWorldCm), YawRadians, FMath::Clamp(HeightMeters, 0.5, 2.5));

	TSharedPtr<FJsonObject> State = MakeShared<FJsonObject>();
	if (!WorldStateJson.IsEmpty())
	{
		const TSharedRef<TJsonReader<>> ExistingReader = TJsonReaderFactory<>::Create(WorldStateJson);
		TSharedPtr<FJsonObject> ExistingState;
		if (FJsonSerializer::Deserialize(ExistingReader, ExistingState) && ExistingState.IsValid()) State = ExistingState;
	}
	double StateSequence = 0.0;
	State->TryGetNumberField(TEXT("stateSeq"), StateSequence);
	State->SetNumberField(TEXT("stateSeq"), StateSequence + 1.0);
	State->SetNumberField(TEXT("timeSec"), FPlatformTime::Seconds());

	TSharedRef<FJsonObject> Units = MakeShared<FJsonObject>();
	Units->SetStringField(TEXT("distance"), TEXT("meters"));
	Units->SetStringField(TEXT("time"), TEXT("seconds"));
	State->SetObjectField(TEXT("units"), Units);
	TSharedRef<FJsonObject> Frames = MakeShared<FJsonObject>();
	Frames->SetStringField(TEXT("world"), TEXT("UE world mapped to planner axes: +X right, +Y up, -Z forward; meters"));
	Frames->SetStringField(TEXT("rootLocal"), TEXT("relative to the mesh root; +Y up; -Z forward; meters"));
	State->SetObjectField(TEXT("coordinateFrames"), Frames);

	if (!State->HasField(TEXT("environment")))
	{
		TSharedRef<FJsonObject> Environment = MakeShared<FJsonObject>();
		TSharedRef<FJsonObject> Floor = MakeShared<FJsonObject>();
		Floor->SetNumberField(TEXT("height"), 0.0);
		Floor->SetArrayField(TEXT("normal"), JsonVector3(FVector(0.0, 1.0, 0.0)));
		Environment->SetObjectField(TEXT("floor"), Floor);
		Environment->SetArrayField(TEXT("obstacles"), TArray<TSharedPtr<FJsonValue>>());
		Environment->SetArrayField(TEXT("objects"), TArray<TSharedPtr<FJsonValue>>());
		State->SetObjectField(TEXT("environment"), Environment);
	}

	const FReferenceSkeleton& RefSkeleton = Mesh->GetSkeletalMeshAsset()->GetRefSkeleton();
	const TArray<FTransform>& RefPose = RefSkeleton.GetRefBonePose();
	TMap<FString, FName> BoneBySemantic;
	TMap<FString, FVector> RestRootBySemantic;
	TMap<FString, FVector> CurrentBoneWorldMeters;
	TSharedRef<FJsonObject> LandmarksWorld = MakeShared<FJsonObject>();
	TArray<TSharedPtr<FJsonValue>> BoneMap;
	BoneMap.Reserve(RefSkeleton.GetNum());

	for (int32 BoneIndex = 0; BoneIndex < RefSkeleton.GetNum(); ++BoneIndex)
	{
		const FName RawBoneName = RefSkeleton.GetBoneName(BoneIndex);
		const FString SemanticName = ToVrmSemanticBoneName(RawBoneName);
		const int32 ParentIndex = RefSkeleton.GetParentIndex(BoneIndex);
		const FTransform& LocalRest = RefPose[BoneIndex];
		FVector RestRootPosition = LocalRest.GetLocation();
		for (int32 Parent = ParentIndex; Parent >= 0; Parent = RefSkeleton.GetParentIndex(Parent))
		{
			RestRootPosition = RefPose[Parent].TransformPosition(RestRootPosition);
		}
		RestRootBySemantic.Add(SemanticName, RestRootPosition);

		TSharedRef<FJsonObject> Bone = MakeShared<FJsonObject>();
		Bone->SetStringField(TEXT("name"), SemanticName);
		Bone->SetBoolField(TEXT("available"), true);
		if (ParentIndex >= 0) Bone->SetStringField(TEXT("parent"), ToVrmSemanticBoneName(RefSkeleton.GetBoneName(ParentIndex)));
		else Bone->SetField(TEXT("parent"), MakeShared<FJsonValueNull>());
		Bone->SetArrayField(TEXT("restPosition"), JsonVector3(UeVectorToPlanner(LocalRest.GetLocation())));
		const FQuat RestRotation = UeRotationToPlanner(LocalRest.GetRotation());
		TArray<TSharedPtr<FJsonValue>> Rotation;
		Rotation.Add(MakeShared<FJsonValueNumber>(RestRotation.X));
		Rotation.Add(MakeShared<FJsonValueNumber>(RestRotation.Y));
		Rotation.Add(MakeShared<FJsonValueNumber>(RestRotation.Z));
		Rotation.Add(MakeShared<FJsonValueNumber>(RestRotation.W));
		Bone->SetArrayField(TEXT("restRotation"), Rotation);
		TArray<TSharedPtr<FJsonValue>> ChildLengths;
		for (int32 ChildIndex = 0; ChildIndex < RefSkeleton.GetNum(); ++ChildIndex)
		{
			if (RefSkeleton.GetParentIndex(ChildIndex) == BoneIndex)
			{
				ChildLengths.Add(MakeShared<FJsonValueNumber>(RefPose[ChildIndex].GetLocation().Size() / 100.0));
			}
		}
		Bone->SetArrayField(TEXT("childSegmentLengths"), ChildLengths);
		BoneMap.Add(MakeShared<FJsonValueObject>(Bone));
		BoneBySemantic.Add(SemanticName, RawBoneName);

		const FTransform BoneWorld = Mesh->GetBoneTransform(RawBoneName, RTS_World);
		const FVector WorldMeters = UeVectorToPlanner(BoneWorld.GetLocation());
		CurrentBoneWorldMeters.Add(SemanticName, WorldMeters);
		LandmarksWorld->SetArrayField(SemanticName, JsonVector3(WorldMeters));
	}

	TSharedRef<FJsonObject> Points = MakeShared<FJsonObject>();
	for (const FString& Slot : GetRequiredVrmBoneSlots())
	{
		if (BoneBySemantic.Contains(Slot)) continue;
		TSharedRef<FJsonObject> MissingBone = MakeShared<FJsonObject>();
		MissingBone->SetStringField(TEXT("name"), Slot);
		MissingBone->SetBoolField(TEXT("available"), false);
		MissingBone->SetField(TEXT("parent"), MakeShared<FJsonValueNull>());
		MissingBone->SetField(TEXT("restPosition"), MakeShared<FJsonValueNull>());
		MissingBone->SetField(TEXT("restRotation"), MakeShared<FJsonValueNull>());
		MissingBone->SetArrayField(TEXT("childSegmentLengths"), TArray<TSharedPtr<FJsonValue>>());
		BoneMap.Add(MakeShared<FJsonValueObject>(MissingBone));
	}
	TSharedRef<FJsonObject> BodyMapObject = MakeShared<FJsonObject>();
	BodyMapObject->SetStringField(TEXT("schema"), TEXT("vrm-humanoid-body-map-v1"));
	BodyMapObject->SetStringField(TEXT("coordinateFrame"), TEXT("UE VRM reference skeleton mapped to planner axes; positions meters; rotations [x,y,z,w]"));
	BodyMapObject->SetStringField(TEXT("forwardAxis"), TEXT("-Z"));
	BodyMapObject->SetStringField(TEXT("upAxis"), TEXT("+Y"));
	BodyMapObject->SetStringField(TEXT("units"), TEXT("meters and radians"));
	BodyMapObject->SetStringField(TEXT("scope"), TEXT("Reference skeleton bones with explicit availability for standard VRM humanoid slots; landmarks are skeletal anchors, not mesh surface points."));
	BodyMapObject->SetArrayField(TEXT("bones"), BoneMap);

	FVector BasisRightCS(-1.0, 0.0, 0.0);
	FVector BasisUpCS(0.0, 0.0, 1.0);
	FVector BasisForwardCS(0.0, -1.0, 0.0);
	if (const FVector* LArm = RestRootBySemantic.Find(TEXT("leftUpperArm")))
	{
		if (const FVector* RArm = RestRootBySemantic.Find(TEXT("rightUpperArm")))
		{
			FVector LeftToRight = (*RArm - *LArm);
			LeftToRight.Z = 0.0;
			if (!LeftToRight.IsNearlyZero()) BasisRightCS = LeftToRight.GetSafeNormal();
		}
	}
	if (const FVector* LFoot = RestRootBySemantic.Find(TEXT("leftFoot")))
	{
		if (const FVector* LToes = RestRootBySemantic.Find(TEXT("leftToes")))
		{
			FVector ToeDir = (*LToes - *LFoot);
			ToeDir -= BasisUpCS * FVector::DotProduct(ToeDir, BasisUpCS);
			ToeDir -= BasisRightCS * FVector::DotProduct(ToeDir, BasisRightCS);
			if (!ToeDir.IsNearlyZero()) BasisForwardCS = ToeDir.GetSafeNormal();
		}
	}
	const auto ComponentCmToPlannerRootLocal = [&](const FVector& PosCS) -> FVector
	{
		return FVector(
			FVector::DotProduct(PosCS, BasisRightCS) / 100.0,
			FVector::DotProduct(PosCS, BasisUpCS) / 100.0,
			-FVector::DotProduct(PosCS, BasisForwardCS) / 100.0);
	};

	const TArray<TPair<FString, FString>> AnatomicalAliases = {
		{TEXT("pelvisCenter"), TEXT("hips")}, {TEXT("spineBase"), TEXT("spine")},
		{TEXT("chestCenter"), TEXT("chest")}, {TEXT("upperChestCenter"), TEXT("upperChest")},
		{TEXT("neckBase"), TEXT("neck")}, {TEXT("headCenter"), TEXT("head")},
		{TEXT("leftShoulder"), TEXT("leftUpperArm")}, {TEXT("rightShoulder"), TEXT("rightUpperArm")},
		{TEXT("leftElbow"), TEXT("leftLowerArm")}, {TEXT("rightElbow"), TEXT("rightLowerArm")},
		{TEXT("leftWrist"), TEXT("leftHand")}, {TEXT("rightWrist"), TEXT("rightHand")},
		{TEXT("leftPalm"), TEXT("leftHand")}, {TEXT("rightPalm"), TEXT("rightHand")},
		{TEXT("leftHip"), TEXT("leftUpperLeg")}, {TEXT("rightHip"), TEXT("rightUpperLeg")},
		{TEXT("leftKnee"), TEXT("leftLowerLeg")}, {TEXT("rightKnee"), TEXT("rightLowerLeg")},
		{TEXT("leftAnkle"), TEXT("leftFoot")}, {TEXT("rightAnkle"), TEXT("rightFoot")},
		{TEXT("leftToe"), TEXT("leftToes")}, {TEXT("rightToe"), TEXT("rightToes")}
	};
	for (const TPair<FString, FString>& Alias : AnatomicalAliases)
	{
		if (const FVector* WorldPoint = CurrentBoneWorldMeters.Find(Alias.Value))
		{
			LandmarksWorld->SetArrayField(Alias.Key, JsonVector3(*WorldPoint));
		}
		TSharedRef<FJsonObject> Point = MakeShared<FJsonObject>();
		const bool bAvailable = RestRootBySemantic.Contains(Alias.Value);
		Point->SetStringField(TEXT("labelJa"), Alias.Key);
		Point->SetStringField(TEXT("definition"), TEXT("VRM humanoid bone anchor; approximate anatomical landmark."));
		Point->SetStringField(TEXT("bone"), Alias.Value);
		Point->SetBoolField(TEXT("available"), bAvailable);
		Point->SetArrayField(TEXT("offsetBoneLocal"), JsonVector3(FVector::ZeroVector));
		if (const FVector* RestPosition = RestRootBySemantic.Find(Alias.Value))
		{
			Point->SetArrayField(TEXT("restPositionRootLocal"), JsonVector3(ComponentCmToPlannerRootLocal(*RestPosition)));
		}
		else
		{
			Point->SetField(TEXT("restPositionRootLocal"), MakeShared<FJsonValueNull>());
		}
		Points->SetObjectField(Alias.Key, Point);
	}
	const FVector HeadTopLocal = Mesh->GetComponentTransform().InverseTransformPosition(
		FVector(Mesh->Bounds.Origin.X, Mesh->Bounds.Origin.Y, Mesh->Bounds.Origin.Z + Mesh->Bounds.BoxExtent.Z));
	TSharedRef<FJsonObject> HeadTopPoint = MakeShared<FJsonObject>();
	HeadTopPoint->SetStringField(TEXT("labelJa"), TEXT("headTop"));
	HeadTopPoint->SetStringField(TEXT("definition"), TEXT("Estimated from skeletal mesh bounds; not a rigged surface point."));
	HeadTopPoint->SetStringField(TEXT("bone"), TEXT("head"));
	HeadTopPoint->SetBoolField(TEXT("available"), BoneBySemantic.Contains(TEXT("head")));
	HeadTopPoint->SetField(TEXT("offsetBoneLocal"), MakeShared<FJsonValueNull>());
	HeadTopPoint->SetArrayField(TEXT("restPositionRootLocal"), JsonVector3(ComponentCmToPlannerRootLocal(HeadTopLocal)));
	Points->SetObjectField(TEXT("headTop"), HeadTopPoint);
	BodyMapObject->SetObjectField(TEXT("points"), Points);
	const FVector HeadTopWorldCm(Mesh->Bounds.Origin.X, Mesh->Bounds.Origin.Y, Mesh->Bounds.Origin.Z + Mesh->Bounds.BoxExtent.Z);
	LandmarksWorld->SetArrayField(TEXT("headTop"), JsonVector3(UeVectorToPlanner(HeadTopWorldCm)));

	const auto FindWorld = [&CurrentBoneWorldMeters](const FString& Name, FVector& OutWorld)
	{
		if (const FVector* Value = CurrentBoneWorldMeters.Find(Name)) { OutWorld = *Value; return true; }
		return false;
	};
	FVector LeftShoulder = FVector::ZeroVector, LeftElbow = FVector::ZeroVector, LeftHand = FVector::ZeroVector;
	FVector RightShoulder = FVector::ZeroVector, RightElbow = FVector::ZeroVector, RightHand = FVector::ZeroVector;
	const bool bHasLeftArm = FindWorld(TEXT("leftUpperArm"), LeftShoulder) && FindWorld(TEXT("leftLowerArm"), LeftElbow) && FindWorld(TEXT("leftHand"), LeftHand);
	const bool bHasRightArm = FindWorld(TEXT("rightUpperArm"), RightShoulder) && FindWorld(TEXT("rightLowerArm"), RightElbow) && FindWorld(TEXT("rightHand"), RightHand);
	const double LeftReach = bHasLeftArm ? ((LeftElbow - LeftShoulder).Size() + (LeftHand - LeftElbow).Size()) : 0.5;
	const double RightReach = bHasRightArm ? ((RightElbow - RightShoulder).Size() + (RightHand - RightElbow).Size()) : 0.5;

	TSharedRef<FJsonObject> Avatar = MakeShared<FJsonObject>();
	Avatar->SetNumberField(TEXT("height"), AvatarHeightMeters);
	TSharedRef<FJsonObject> Root = MakeShared<FJsonObject>();
	Root->SetArrayField(TEXT("position"), JsonVector3(RootPositionMeters));
	Root->SetNumberField(TEXT("yawRad"), RootYawRadians);
	Root->SetArrayField(TEXT("rotationRad"), JsonVector3(FVector(0.0, RootYawRadians, 0.0)));
	Avatar->SetObjectField(TEXT("root"), Root);
	Avatar->SetStringField(TEXT("currentPose"), TEXT("standing"));
	TSharedRef<FJsonObject> Support = MakeShared<FJsonObject>();
	const double SpeedMetersPerSec = Mesh->GetOwner() ? Mesh->GetOwner()->GetVelocity().Size2D() / 100.0 : 0.0;
	Support->SetBoolField(TEXT("leftFoot"), SpeedMetersPerSec < 0.08);
	Support->SetBoolField(TEXT("rightFoot"), SpeedMetersPerSec < 0.08);
	Avatar->SetObjectField(TEXT("support"), Support);
	Avatar->SetObjectField(TEXT("landmarksWorld"), LandmarksWorld);
	TSharedRef<FJsonObject> Limbs = MakeShared<FJsonObject>();
	Limbs->SetNumberField(TEXT("leftArmReach"), LeftReach);
	Limbs->SetNumberField(TEXT("rightArmReach"), RightReach);
	Limbs->SetNumberField(TEXT("shoulderWidth"), bHasLeftArm && bHasRightArm ? (LeftShoulder - RightShoulder).Size() : 0.3);
	Avatar->SetObjectField(TEXT("limbs"), Limbs);
	TSharedRef<FJsonObject> Workspace = MakeShared<FJsonObject>();
	for (const TPair<FString, FVector>& SideAndShoulder : { TPair<FString, FVector>(TEXT("left"), LeftShoulder), TPair<FString, FVector>(TEXT("right"), RightShoulder) })
	{
		const bool bHasArm = SideAndShoulder.Key == TEXT("left") ? bHasLeftArm : bHasRightArm;
		if (!bHasArm) continue;
		const FString BoneKey = SideAndShoulder.Key == TEXT("left") ? TEXT("leftUpperArm") : TEXT("rightUpperArm");
		const FVector ShoulderLocalCm = RestRootBySemantic.Contains(BoneKey)
			? RestRootBySemantic[BoneKey]
			: Mesh->GetComponentTransform().InverseTransformPosition(Mesh->GetBoneTransform(BoneBySemantic[BoneKey], RTS_World).GetLocation());
		TSharedRef<FJsonObject> SideWorkspace = MakeShared<FJsonObject>();
		SideWorkspace->SetArrayField(TEXT("centerRootLocal"), JsonVector3(ComponentCmToPlannerRootLocal(ShoulderLocalCm)));
		SideWorkspace->SetNumberField(TEXT("radius"), (SideAndShoulder.Key == TEXT("left") ? LeftReach : RightReach) * 0.995);
		Workspace->SetObjectField(SideAndShoulder.Key, SideWorkspace);
	}
	Avatar->SetObjectField(TEXT("handWorkspace"), Workspace);
	Avatar->SetObjectField(TEXT("bodyMap"), BodyMapObject);
	State->SetObjectField(TEXT("avatar"), Avatar);

	TSharedRef<FJsonObject> Activity = MakeShared<FJsonObject>();
	Activity->SetBoolField(TEXT("isSpeaking"), bIsSpeaking);
	Activity->SetField(TEXT("activeUtterance"), MakeShared<FJsonValueNull>());
	Activity->SetBoolField(TEXT("isWalking"), SpeedMetersPerSec >= 0.08);
	Activity->SetBoolField(TEXT("isTurning"), false);
	Activity->SetNumberField(TEXT("walkSpeed"), SpeedMetersPerSec);
	State->SetObjectField(TEXT("activity"), Activity);

	FString Json;
	if (!SerializeJsonObject(State.ToSharedRef(), Json))
	{
		OnRequestStatus.Broadcast(TEXT("Skeletal MeshからWorldState JSONを作成できませんでした。"));
		return;
	}
	SetWorldStateJson(Json);
	OnRequestStatus.Broadcast(FString::Printf(TEXT("WorldStateを更新しました。ボーン %d本、身長 %.2fm"), RefSkeleton.GetNum(), AvatarHeightMeters));
}

void UVrmSpeechClientComponent::SendChatMessage(const FString& Message)
{
	const FString CleanMessage = Message.TrimStartAndEnd();
	if (CleanMessage.IsEmpty())
	{
		OnRequestStatus.Broadcast(TEXT("メッセージが空です。"));
		return;
	}
	if (bRequestInProgress)
	{
		OnRequestStatus.Broadcast(TEXT("前のAI応答を待っています。"));
		return;
	}

	TSharedRef<FJsonObject> Root = MakeShared<FJsonObject>();
	Root->SetStringField(TEXT("message"), CleanMessage.Left(4000));
	Root->SetStringField(TEXT("engine"), Engine == TEXT("codex") || Engine == TEXT("gemini") ? Engine : TEXT("fast"));
	TSharedPtr<FJsonObject> ParsedWorldState;
	if (!WorldStateJson.IsEmpty())
	{
		const TSharedRef<TJsonReader<>> StateReader = TJsonReaderFactory<>::Create(WorldStateJson);
		if (!FJsonSerializer::Deserialize(StateReader, ParsedWorldState) || !ParsedWorldState.IsValid())
		{
			OnRequestStatus.Broadcast(TEXT("保存されたWorldState JSONが不正です。"));
			return;
		}
	}
	TSharedRef<FJsonObject> WorldState = MakeShared<FJsonObject>();
	TSharedRef<FJsonObject> Avatar = MakeShared<FJsonObject>();
	TSharedRef<FJsonObject> RootPose = MakeShared<FJsonObject>();
	TArray<TSharedPtr<FJsonValue>> Position;
	Position.Add(MakeShared<FJsonValueNumber>(RootPositionMeters.X));
	Position.Add(MakeShared<FJsonValueNumber>(RootPositionMeters.Y));
	Position.Add(MakeShared<FJsonValueNumber>(RootPositionMeters.Z));
	RootPose->SetArrayField(TEXT("position"), Position);
	RootPose->SetNumberField(TEXT("yawRad"), RootYawRadians);
	Avatar->SetObjectField(TEXT("root"), RootPose);
	Avatar->SetNumberField(TEXT("height"), AvatarHeightMeters);
	WorldState->SetObjectField(TEXT("avatar"), Avatar);
	Root->SetObjectField(TEXT("worldState"), ParsedWorldState.IsValid() ? ParsedWorldState.ToSharedRef() : WorldState);
	if (!PlannerContextJson.IsEmpty())
	{
		TSharedPtr<FJsonObject> Context;
		const TSharedRef<TJsonReader<>> ContextReader = TJsonReaderFactory<>::Create(PlannerContextJson);
		if (!FJsonSerializer::Deserialize(ContextReader, Context) || !Context.IsValid())
		{
			OnRequestStatus.Broadcast(TEXT("PlannerContext JSONが不正です。"));
			return;
		}
		CopyOptionalJsonField(Context, Root, TEXT("history"));
	}

	FString Body;
	if (!SerializeJsonObject(Root, Body))
	{
		OnRequestStatus.Broadcast(TEXT("AIリクエストJSONを作成できませんでした。"));
		return;
	}

	FString Base = ServerBaseUrl.TrimStartAndEnd();
	while (Base.EndsWith(TEXT("/"))) Base.LeftChopInline(1);
	TSharedRef<IHttpRequest, ESPMode::ThreadSafe> Request = FHttpModule::Get().CreateRequest();
	Request->SetURL(Base + TEXT("/api/chat"));
	Request->SetVerb(TEXT("POST"));
	Request->SetHeader(TEXT("Content-Type"), TEXT("application/json; charset=utf-8"));
	Request->SetTimeout(30.0f);
	Request->SetContentAsString(Body);
	Request->OnProcessRequestComplete().BindUObject(this, &UVrmSpeechClientComponent::HandleChatResponse);
	bRequestInProgress = true;
	OnRequestStatus.Broadcast(TEXT("AIに話しかけています…"));
	if (!Request->ProcessRequest())
	{
		bRequestInProgress = false;
		OnRequestStatus.Broadcast(TEXT("vrm-speechへ接続できません。npm run dev の起動を確認してください。"));
	}
}

void UVrmSpeechClientComponent::SetWorldStateJson(const FString& Json)
{
	const FString Trimmed = Json.TrimStartAndEnd();
	if (Trimmed.IsEmpty())
	{
		WorldStateJson.Reset();
		OnRequestStatus.Broadcast(TEXT("WorldStateをクリアしました。簡易状態を使用します。"));
		return;
	}
	if (Trimmed.Len() > 512 * 1024)
	{
		OnRequestStatus.Broadcast(TEXT("WorldState JSONが512KBを超えています。"));
		return;
	}

	TSharedPtr<FJsonObject> Parsed;
	const TSharedRef<TJsonReader<>> Reader = TJsonReaderFactory<>::Create(Trimmed);
	if (!FJsonSerializer::Deserialize(Reader, Parsed) || !Parsed.IsValid())
	{
		OnRequestStatus.Broadcast(TEXT("WorldState JSONを読み取れません。前回の状態を維持します。"));
		return;
	}
	WorldStateJson = Trimmed;
	OnRequestStatus.Broadcast(TEXT("WorldState JSONを設定しました。"));
}

void UVrmSpeechClientComponent::SetPlannerContextJson(const FString& Json)
{
	const FString Trimmed = Json.TrimStartAndEnd();
	if (Trimmed.IsEmpty())
	{
		PlannerContextJson.Reset();
		OnRequestStatus.Broadcast(TEXT("PlannerContextをクリアしました。"));
		return;
	}
	if (Trimmed.Len() > 64 * 1024)
	{
		OnRequestStatus.Broadcast(TEXT("PlannerContext JSONが64KBを超えています。"));
		return;
	}
	TSharedPtr<FJsonObject> Parsed;
	const TSharedRef<TJsonReader<>> Reader = TJsonReaderFactory<>::Create(Trimmed);
	if (!FJsonSerializer::Deserialize(Reader, Parsed) || !Parsed.IsValid())
	{
		OnRequestStatus.Broadcast(TEXT("PlannerContext JSONを読み取れません。前回の状態を維持します。"));
		return;
	}
	PlannerContextJson = Trimmed;
	OnRequestStatus.Broadcast(TEXT("PlannerContext JSONを設定しました。"));
}

void UVrmSpeechClientComponent::RequestActionPlan(const FString& Reason, const FString& UserText, const FString& ConversationReply, bool bAllowSpeech)
{
	if (ActiveActionPlanRequest.IsValid())
	{
		CancelActionPlanRequest();
	}

	TSharedPtr<FJsonObject> State;
	if (!WorldStateJson.IsEmpty())
	{
		const TSharedRef<TJsonReader<>> StateReader = TJsonReaderFactory<>::Create(WorldStateJson);
		if (!FJsonSerializer::Deserialize(StateReader, State) || !State.IsValid())
		{
			OnRequestStatus.Broadcast(TEXT("保存されたWorldState JSONが不正です。"));
			return;
		}
	}
	else
	{
		State = MakeShared<FJsonObject>();
		State->SetNumberField(TEXT("stateSeq"), 1);
		TSharedRef<FJsonObject> Units = MakeShared<FJsonObject>();
		Units->SetStringField(TEXT("distance"), TEXT("meters"));
		Units->SetStringField(TEXT("time"), TEXT("seconds"));
		State->SetObjectField(TEXT("units"), Units);
		TSharedRef<FJsonObject> Frames = MakeShared<FJsonObject>();
		Frames->SetStringField(TEXT("world"), TEXT("scene world coordinates"));
		Frames->SetStringField(TEXT("rootLocal"), TEXT("relative to avatar root; +Y up; -Z forward"));
		State->SetObjectField(TEXT("coordinateFrames"), Frames);
		TSharedRef<FJsonObject> Environment = MakeShared<FJsonObject>();
		TSharedRef<FJsonObject> Floor = MakeShared<FJsonObject>();
		Floor->SetNumberField(TEXT("height"), 0.0);
		Environment->SetObjectField(TEXT("floor"), Floor);
		Environment->SetArrayField(TEXT("obstacles"), TArray<TSharedPtr<FJsonValue>>());
		Environment->SetArrayField(TEXT("objects"), TArray<TSharedPtr<FJsonValue>>());
		State->SetObjectField(TEXT("environment"), Environment);
		TSharedRef<FJsonObject> Avatar = MakeShared<FJsonObject>();
		Avatar->SetNumberField(TEXT("height"), AvatarHeightMeters);
		TSharedRef<FJsonObject> RootPose = MakeShared<FJsonObject>();
		TArray<TSharedPtr<FJsonValue>> Position;
		Position.Add(MakeShared<FJsonValueNumber>(RootPositionMeters.X));
		Position.Add(MakeShared<FJsonValueNumber>(RootPositionMeters.Y));
		Position.Add(MakeShared<FJsonValueNumber>(RootPositionMeters.Z));
		RootPose->SetArrayField(TEXT("position"), Position);
		RootPose->SetNumberField(TEXT("yawRad"), RootYawRadians);
		Avatar->SetObjectField(TEXT("root"), RootPose);
		Avatar->SetObjectField(TEXT("landmarksWorld"), MakeShared<FJsonObject>());
		Avatar->SetObjectField(TEXT("handWorkspace"), MakeShared<FJsonObject>());
		State->SetObjectField(TEXT("avatar"), Avatar);
		TSharedRef<FJsonObject> Activity = MakeShared<FJsonObject>();
		Activity->SetBoolField(TEXT("isSpeaking"), false);
		Activity->SetBoolField(TEXT("isWalking"), false);
		State->SetObjectField(TEXT("activity"), Activity);
	}

	TSharedRef<FJsonObject> Payload = MakeShared<FJsonObject>();
	Payload->SetObjectField(TEXT("state"), State.ToSharedRef());
	Payload->SetStringField(TEXT("reason"), Reason.Left(64));
	Payload->SetStringField(TEXT("userText"), UserText.Left(4000));
	Payload->SetStringField(TEXT("conversationReply"), ConversationReply.Left(4000));
	Payload->SetBoolField(TEXT("allowSpeech"), bAllowSpeech);
	Payload->SetStringField(TEXT("engine"), Engine == TEXT("codex") || Engine == TEXT("gemini") ? Engine : TEXT("fast"));
	if (!PlannerContextJson.IsEmpty())
	{
		TSharedPtr<FJsonObject> Context;
		const TSharedRef<TJsonReader<>> ContextReader = TJsonReaderFactory<>::Create(PlannerContextJson);
		if (!FJsonSerializer::Deserialize(ContextReader, Context) || !Context.IsValid())
		{
			OnRequestStatus.Broadcast(TEXT("PlannerContext JSONが不正です。"));
			return;
		}
		CopyOptionalJsonField(Context, Payload, TEXT("listener"));
		CopyOptionalJsonField(Context, Payload, TEXT("history"));
		CopyOptionalJsonField(Context, Payload, TEXT("recentPlans"));
		CopyOptionalJsonField(Context, Payload, TEXT("quick"));
	}
	FString Body;
	if (!SerializeJsonObject(Payload, Body))
	{
		OnRequestStatus.Broadcast(TEXT("ActionPlanリクエストJSONを作成できませんでした。"));
		return;
	}

	FString Base = ServerBaseUrl.TrimStartAndEnd();
	while (Base.EndsWith(TEXT("/"))) Base.LeftChopInline(1);
	const int64 RequestSerial = ++ActionPlanRequestSerial;
	TSharedRef<IHttpRequest, ESPMode::ThreadSafe> Request = FHttpModule::Get().CreateRequest();
	Request->SetURL(Base + TEXT("/api/agent/plan"));
	Request->SetVerb(TEXT("POST"));
	Request->SetHeader(TEXT("Content-Type"), TEXT("application/json; charset=utf-8"));
	Request->SetTimeout(30.0f);
	Request->SetContentAsString(Body);
	TWeakObjectPtr<UVrmSpeechClientComponent> WeakThis(this);
	Request->OnProcessRequestComplete().BindLambda(
		[WeakThis, RequestSerial](FHttpRequestPtr CompletedRequest, FHttpResponsePtr Response, bool bWasSuccessful)
		{
			if (WeakThis.IsValid())
			{
				WeakThis->HandleActionPlanResponse(CompletedRequest, Response, bWasSuccessful, RequestSerial);
			}
		});
	ActiveActionPlanRequest = Request;
	bRequestInProgress = true;
	OnRequestStatus.Broadcast(TEXT("AIが全身ActionPlanを作成中です…"));
	if (!Request->ProcessRequest())
	{
		ActiveActionPlanRequest.Reset();
		bRequestInProgress = false;
		OnRequestStatus.Broadcast(TEXT("ActionPlan要求を開始できません。npm run devの起動を確認してください。"));
	}
}

void UVrmSpeechClientComponent::CancelActionPlanRequest()
{
	if (!ActiveActionPlanRequest.IsValid()) return;
	++ActionPlanRequestSerial;
	ActiveActionPlanRequest->CancelRequest();
	ActiveActionPlanRequest.Reset();
	bRequestInProgress = false;
	OnRequestStatus.Broadcast(TEXT("ActionPlan要求をキャンセルしました。"));
}

void UVrmSpeechClientComponent::HandleActionPlanResponse(FHttpRequestPtr Request, FHttpResponsePtr Response, bool bWasSuccessful, int64 RequestSerial)
{
	if (RequestSerial != ActionPlanRequestSerial) return;
	ActiveActionPlanRequest.Reset();
	bRequestInProgress = false;
	if (!bWasSuccessful || !Response.IsValid())
	{
		OnRequestStatus.Broadcast(TEXT("ActionPlan APIとのHTTP通信に失敗しました。"));
		return;
	}
	if (!EHttpResponseCodes::IsOk(Response->GetResponseCode()))
	{
		OnRequestStatus.Broadcast(FString::Printf(TEXT("ActionPlan APIエラー: HTTP %d"), Response->GetResponseCode()));
		return;
	}
	const FString ResponseText = Response->GetContentAsString();
	if (ResponseText.Len() > 1024 * 1024)
	{
		OnRequestStatus.Broadcast(TEXT("ActionPlan応答が1MBの上限を超えています。"));
		return;
	}
	TSharedPtr<FJsonObject> Json;
	const TSharedRef<TJsonReader<>> Reader = TJsonReaderFactory<>::Create(ResponseText);
	if (!FJsonSerializer::Deserialize(Reader, Json) || !Json.IsValid())
	{
		OnRequestStatus.Broadcast(TEXT("ActionPlan応答JSONを読み取れません。"));
		return;
	}
	bool bOk = false;
	if (!Json->TryGetBoolField(TEXT("ok"), bOk) || !bOk)
	{
		FString Error;
		Json->TryGetStringField(TEXT("error"), Error);
		OnRequestStatus.Broadcast(Error.IsEmpty() ? TEXT("ActionPlan APIが失敗を返しました。") : Error.Left(512));
		return;
	}
	const TSharedPtr<FJsonObject>* PlanObject = nullptr;
	if (!Json->TryGetObjectField(TEXT("plan"), PlanObject) || !PlanObject || !PlanObject->IsValid())
	{
		OnRequestStatus.Broadcast(TEXT("ActionPlan応答にplanオブジェクトがありません。"));
		return;
	}
	FString PlanJson;
	if (!SerializeJsonObject(PlanObject->ToSharedRef(), PlanJson) || PlanJson.Len() > 512 * 1024)
	{
		OnRequestStatus.Broadcast(TEXT("ActionPlanを保持できません。JSONサイズを確認してください。"));
		return;
	}
	FString Source = TEXT("unknown");
	Json->TryGetStringField(TEXT("source"), Source);
	OnActionPlanReceived.Broadcast(PlanJson, Source);
	PlayActionPlanJson(PlanJson);
	OnRequestStatus.Broadcast(FString::Printf(TEXT("ActionPlanを受信しました (%s)。"), *Source));
}

void UVrmSpeechClientComponent::PlayActionPlanJson(const FString& PlanJson)
{
	if (PlanJson.Len() > 512 * 1024)
	{
		OnRequestStatus.Broadcast(TEXT("ActionPlan JSONが512KBを超えています。"));
		return;
	}
	TSharedPtr<FJsonObject> Plan;
	const TSharedRef<TJsonReader<>> Reader = TJsonReaderFactory<>::Create(PlanJson);
	if (!FJsonSerializer::Deserialize(Reader, Plan) || !Plan.IsValid())
	{
		OnRequestStatus.Broadcast(TEXT("ActionPlan JSONを読み取れません。"));
		return;
	}
	double DurationSec = 0.0;
	FString PlanId;
	if (!Plan->TryGetNumberField(TEXT("durationSec"), DurationSec) || !FMath::IsFinite(DurationSec)
		|| DurationSec <= 0.0 || DurationSec > 60.0 || !Plan->TryGetStringField(TEXT("planId"), PlanId))
	{
		OnRequestStatus.Broadcast(TEXT("ActionPlanのplanIdまたはdurationSecが不正です。"));
		return;
	}
	const TArray<TSharedPtr<FJsonValue>>* TrackValues = nullptr;
	if (!Plan->TryGetArrayField(TEXT("tracks"), TrackValues) || !TrackValues || TrackValues->Num() == 0 || TrackValues->Num() > 64)
	{
		OnRequestStatus.Broadcast(TEXT("ActionPlanのtracksが空、または64件を超えています。"));
		return;
	}

	static const TSet<FString> AllowedParts = {
		TEXT("root"), TEXT("gaze"), TEXT("leftHand"), TEXT("rightHand"), TEXT("leftElbowHint"), TEXT("rightElbowHint"),
		TEXT("leftFoot"), TEXT("rightFoot"), TEXT("leftKneeHint"), TEXT("rightKneeHint"), TEXT("leftWrist"), TEXT("rightWrist"),
		TEXT("hips"), TEXT("chest"), TEXT("head"), TEXT("leftFingers"), TEXT("rightFingers"), TEXT("landmark")
	};
	static const TSet<FString> AllowedFrames = { TEXT("world"), TEXT("rootLocal"), TEXT("bone"), TEXT("relative") };
	static const TSet<FString> AllowedFingerShapes = { TEXT("relaxed"), TEXT("open"), TEXT("curl"), TEXT("point"), TEXT("pinch") };
	TArray<FVRMSpeechRuntimeTrack> ParsedTracks;
	for (const TSharedPtr<FJsonValue>& TrackValue : *TrackValues)
	{
		if (!TrackValue.IsValid() || TrackValue->Type != EJson::Object)
		{
			OnRequestStatus.Broadcast(TEXT("ActionPlanに不正なtrackがあります。"));
			return;
		}
		const TSharedPtr<FJsonObject> TrackObject = TrackValue->AsObject();
		FVRMSpeechRuntimeTrack Track;
		TrackObject->TryGetStringField(TEXT("part"), Track.Part);
		TrackObject->TryGetStringField(TEXT("frame"), Track.Frame);
		TrackObject->TryGetStringField(TEXT("reference"), Track.Reference);
		TrackObject->TryGetStringField(TEXT("relativeTo"), Track.RelativeTo);
		if (!AllowedParts.Contains(Track.Part) || !AllowedFrames.Contains(Track.Frame))
		{
			OnRequestStatus.Broadcast(FString::Printf(TEXT("未対応のActionPlanトラックです: %s (%s)"), *Track.Part, *Track.Frame));
			return;
		}
		const TArray<TSharedPtr<FJsonValue>>* KeyValues = nullptr;
		if (!TrackObject->TryGetArrayField(TEXT("keys"), KeyValues) || !KeyValues || KeyValues->Num() == 0 || KeyValues->Num() > 128)
		{
			OnRequestStatus.Broadcast(FString::Printf(TEXT("ActionPlanの%s keysが不正です。"), *Track.Part));
			return;
		}
		double LastTime = -1.0;
		for (const TSharedPtr<FJsonValue>& KeyValue : *KeyValues)
		{
			if (!KeyValue.IsValid() || KeyValue->Type != EJson::Object)
			{
				OnRequestStatus.Broadcast(TEXT("ActionPlanに不正なkeyがあります。"));
				return;
			}
			const TSharedPtr<FJsonObject> KeyObject = KeyValue->AsObject();
			FVRMSpeechRuntimeKey Key;
			if (!KeyObject->TryGetNumberField(TEXT("t"), Key.TimeSec) || !FMath::IsFinite(Key.TimeSec)
				|| Key.TimeSec < 0.0 || Key.TimeSec > DurationSec || Key.TimeSec < LastTime)
			{
				OnRequestStatus.Broadcast(FString::Printf(TEXT("ActionPlanの%s key時刻が範囲外または順不同です。"), *Track.Part));
				return;
			}
			LastTime = Key.TimeSec;
			KeyObject->TryGetStringField(TEXT("frame"), Key.Frame);
			if (KeyObject->HasField(TEXT("frame")) && Key.Frame.IsEmpty())
			{
				OnRequestStatus.Broadcast(FString::Printf(TEXT("ActionPlanの%s key frameは文字列で指定してください。"), *Track.Part));
				return;
			}
			if (!Key.Frame.IsEmpty() && !AllowedFrames.Contains(Key.Frame))
			{
				OnRequestStatus.Broadcast(FString::Printf(TEXT("ActionPlanの%s key frameが未対応です。"), *Track.Part));
				return;
			}
			Key.bHasPosition = ReadVector3(KeyObject, TEXT("position"), Key.PositionMeters);
			if (KeyObject->HasField(TEXT("position")) && !Key.bHasPosition)
			{
				OnRequestStatus.Broadcast(FString::Printf(TEXT("ActionPlanの%s positionは有限な3要素配列である必要があります。"), *Track.Part));
				return;
			}
			if (Key.bHasPosition && Key.PositionMeters.GetAbsMax() > 20.0)
			{
				OnRequestStatus.Broadcast(FString::Printf(TEXT("ActionPlanの%s positionが±20mの安全範囲を超えています。"), *Track.Part));
				return;
			}
			Key.bHasRotation = ReadVector3(KeyObject, TEXT("rotation"), Key.RotationRadians);
			if (KeyObject->HasField(TEXT("rotation")) && !Key.bHasRotation)
			{
				OnRequestStatus.Broadcast(FString::Printf(TEXT("ActionPlanの%s rotationは有限な3要素配列である必要があります。"), *Track.Part));
				return;
			}
			Key.bHasYaw = KeyObject->TryGetNumberField(TEXT("yaw"), Key.YawRadians) && FMath::IsFinite(Key.YawRadians);
			if (KeyObject->HasField(TEXT("yaw")) && (!Key.bHasYaw || Track.Part != TEXT("root") || FMath::Abs(Key.YawRadians) > 20.0f * PI))
			{
				OnRequestStatus.Broadcast(FString::Printf(TEXT("ActionPlanの%s yawが不正または許可範囲外です。"), *Track.Part));
				return;
			}
			Key.bHasShape = KeyObject->TryGetStringField(TEXT("shape"), Key.Shape);
			if (KeyObject->HasField(TEXT("shape")) && !Key.bHasShape)
			{
				OnRequestStatus.Broadcast(FString::Printf(TEXT("ActionPlanの%s shapeは文字列で指定してください。"), *Track.Part));
				return;
			}
			if (Key.bHasShape && !AllowedFingerShapes.Contains(Key.Shape))
			{
				OnRequestStatus.Broadcast(FString::Printf(TEXT("ActionPlanの%s shapeが未対応です: %s"), *Track.Part, *Key.Shape));
				return;
			}
			KeyObject->TryGetBoolField(TEXT("holdCurrent"), Key.bHoldCurrent);
			KeyObject->TryGetBoolField(TEXT("holdRest"), Key.bHoldRest);
			auto IsBooleanField = [&KeyObject](const TCHAR* Name)
			{
				const FString FieldName(Name);
				const TSharedPtr<FJsonValue>* Value = KeyObject->Values.Find(FieldName);
				return Value && Value->IsValid() && (*Value)->Type == EJson::Boolean;
			};
			if ((KeyObject->HasField(TEXT("holdCurrent")) && !IsBooleanField(TEXT("holdCurrent")))
				|| (KeyObject->HasField(TEXT("holdRest")) && !IsBooleanField(TEXT("holdRest"))))
			{
				OnRequestStatus.Broadcast(FString::Printf(TEXT("ActionPlanの%s holdフラグが不正です。"), *Track.Part));
				return;
			}
			if (Key.bHasShape && Track.Part != TEXT("leftFingers") && Track.Part != TEXT("rightFingers"))
			{
				OnRequestStatus.Broadcast(FString::Printf(TEXT("ActionPlanの%sではshapeを使えません。"), *Track.Part));
				return;
			}
			if (!Key.bHasPosition && !Key.bHasRotation && !Key.bHasYaw && !Key.bHasShape && !Key.bHoldCurrent && !Key.bHoldRest)
			{
				OnRequestStatus.Broadcast(FString::Printf(TEXT("ActionPlanの%s keyに実行可能な値がありません。"), *Track.Part));
				return;
			}
			Track.Keys.Add(MoveTemp(Key));
		}
		ParsedTracks.Add(MoveTemp(Track));
	}

	FString ParsedIntent;
	FString ParsedPosture;
	Plan->TryGetStringField(TEXT("intent"), ParsedIntent);
	Plan->TryGetStringField(TEXT("posture"), ParsedPosture);
	FString ParsedConstraintsJson;
	const TSharedPtr<FJsonObject>* ConstraintsObject = nullptr;
	if (Plan->TryGetObjectField(TEXT("constraints"), ConstraintsObject) && ConstraintsObject && ConstraintsObject->IsValid())
	{
		SerializeJsonObject(ConstraintsObject->ToSharedRef(), ParsedConstraintsJson);
	}
	TArray<double> ParsedSpeechStartTimesSec;
	TArray<FString> ParsedSpeechItemsJson;
	const TArray<TSharedPtr<FJsonValue>>* SpeechValues = nullptr;
	if (Plan->HasField(TEXT("speech")) && !Plan->TryGetArrayField(TEXT("speech"), SpeechValues))
	{
		OnRequestStatus.Broadcast(TEXT("ActionPlanのspeechは配列である必要があります。"));
		return;
	}
	if (Plan->TryGetArrayField(TEXT("speech"), SpeechValues) && SpeechValues)
	{
		if (SpeechValues->Num() > 64)
		{
			OnRequestStatus.Broadcast(TEXT("ActionPlanのspeechは64件を超えています。"));
			return;
		}
		for (const TSharedPtr<FJsonValue>& SpeechValue : *SpeechValues)
		{
			if (!SpeechValue.IsValid() || SpeechValue->Type != EJson::Object)
			{
				OnRequestStatus.Broadcast(TEXT("ActionPlanに不正なspeech itemがあります。"));
				return;
			}
			const TSharedPtr<FJsonObject> SpeechObject = SpeechValue->AsObject();
			double StartSec = 0.0;
			if (SpeechObject->HasField(TEXT("startSec")) && !SpeechObject->TryGetNumberField(TEXT("startSec"), StartSec))
			{
				OnRequestStatus.Broadcast(TEXT("ActionPlanのspeech.startSecが不正です。"));
				return;
			}
			FString Text;
			if (!SpeechObject->TryGetStringField(TEXT("text"), Text) || Text.Len() > 4000)
			{
				OnRequestStatus.Broadcast(TEXT("ActionPlanのspeech.textが不正、または4000文字を超えています。"));
				return;
			}
			FString SpeechJson;
			if (!Text.IsEmpty() && SerializeJsonObject(SpeechObject.ToSharedRef(), SpeechJson))
			{
				ParsedSpeechStartTimesSec.Add(FMath::Clamp(StartSec, 0.0, DurationSec));
				ParsedSpeechItemsJson.Add(MoveTemp(SpeechJson));
			}
		}
	}
	ActivePlanId = PlanId;
	ActivePlanIntent = MoveTemp(ParsedIntent);
	ActivePlanPosture = MoveTemp(ParsedPosture);
	ActivePlanConstraintsJson = MoveTemp(ParsedConstraintsJson);
	ActivePlanDurationSec = static_cast<float>(DurationSec);
	ActivePlanElapsedSec = 0.0f;
	ActiveTracks = MoveTemp(ParsedTracks);
	SpeechStartTimesSec = MoveTemp(ParsedSpeechStartTimesSec);
	SpeechItemsJson = MoveTemp(ParsedSpeechItemsJson);
	TriggeredSpeechIndices.Reset();
	bActionPlanPlaying = true;
	OnRequestStatus.Broadcast(FString::Printf(TEXT("ActionPlanを再生します: %s (%d tracks)"), *ActivePlanId, ActiveTracks.Num()));
	EmitPoseSample(0.0f);
}

void UVrmSpeechClientComponent::StopActionPlan()
{
	if (!bActionPlanPlaying) return;
	FVRMSpeechPoseSample Sample;
	Sample.PlanId = ActivePlanId;
	Sample.Intent = ActivePlanIntent;
	Sample.Posture = ActivePlanPosture;
	Sample.ConstraintsJson = ActivePlanConstraintsJson;
	Sample.ElapsedSec = ActivePlanElapsedSec;
	Sample.Progress = ActivePlanDurationSec > 0.0f ? FMath::Clamp(ActivePlanElapsedSec / ActivePlanDurationSec, 0.0f, 1.0f) : 0.0f;
	Sample.bActive = false;
	OnPoseSample.Broadcast(Sample);
	bActionPlanPlaying = false;
	ActiveTracks.Reset();
	SpeechItemsJson.Reset();
	SpeechStartTimesSec.Reset();
	TriggeredSpeechIndices.Reset();
	OnRequestStatus.Broadcast(TEXT("ActionPlanを停止しました。"));
}

void UVrmSpeechClientComponent::EmitPoseSample(float DeltaSeconds)
{
	if (!bActionPlanPlaying) return;
	ActivePlanElapsedSec = FMath::Min(ActivePlanDurationSec, ActivePlanElapsedSec + FMath::Max(0.0f, DeltaSeconds));
	FVRMSpeechPoseSample Sample;
	Sample.PlanId = ActivePlanId;
	Sample.Intent = ActivePlanIntent;
	Sample.Posture = ActivePlanPosture;
	Sample.ConstraintsJson = ActivePlanConstraintsJson;
	Sample.ElapsedSec = ActivePlanElapsedSec;
	Sample.Progress = ActivePlanDurationSec > 0.0f ? ActivePlanElapsedSec / ActivePlanDurationSec : 1.0f;
	Sample.bActive = ActivePlanElapsedSec < ActivePlanDurationSec;
	for (int32 SpeechIndex = 0; SpeechIndex < SpeechItemsJson.Num(); ++SpeechIndex)
	{
		if (!TriggeredSpeechIndices.Contains(SpeechIndex) && ActivePlanElapsedSec >= SpeechStartTimesSec[SpeechIndex])
		{
			TriggeredSpeechIndices.Add(SpeechIndex);
			Sample.DueSpeechJson.Add(SpeechItemsJson[SpeechIndex]);
		}
	}
	for (const FVRMSpeechRuntimeTrack& Track : ActiveTracks)
	{
		if (Track.Keys.IsEmpty()) continue;
		int32 LowerIndex = INDEX_NONE;
		int32 UpperIndex = INDEX_NONE;
		for (int32 KeyIndex = 0; KeyIndex < Track.Keys.Num(); ++KeyIndex)
		{
			if (Track.Keys[KeyIndex].TimeSec <= ActivePlanElapsedSec) LowerIndex = KeyIndex;
			else { UpperIndex = KeyIndex; break; }
		}
		const FVRMSpeechRuntimeKey* Lower = LowerIndex != INDEX_NONE ? &Track.Keys[LowerIndex] : nullptr;
		const FVRMSpeechRuntimeKey* Upper = UpperIndex != INDEX_NONE ? &Track.Keys[UpperIndex] : nullptr;
		const float SegmentAlpha = Lower && Upper && Upper->TimeSec > Lower->TimeSec
			? EasePlanSegment(static_cast<float>((ActivePlanElapsedSec - Lower->TimeSec) / (Upper->TimeSec - Lower->TimeSec)))
			: 1.0f;
		FVRMSpeechPoseTarget Target;
		Target.Part = Track.Part;
		Target.Frame = Lower && !Lower->Frame.IsEmpty() ? Lower->Frame
			: Upper && !Upper->Frame.IsEmpty() ? Upper->Frame : Track.Frame;
		Target.Reference = Track.Reference;
		Target.RelativeTo = Track.RelativeTo;
		Target.BlendAlpha = SegmentAlpha;
		Target.bHoldCurrent = Lower && Lower->bHoldCurrent;
		Target.bHoldRest = Lower && Lower->bHoldRest;

		auto SampleVector = [&](bool FVRMSpeechRuntimeKey::* HasValue, FVector FVRMSpeechRuntimeKey::* Value, bool& bOutHas, FVector& OutValue)
		{
			const FVRMSpeechRuntimeKey* From = nullptr;
			const FVRMSpeechRuntimeKey* To = nullptr;
			for (int32 Index = LowerIndex; Index >= 0; --Index) if (Track.Keys[Index].*HasValue) { From = &Track.Keys[Index]; break; }
			for (int32 Index = UpperIndex == INDEX_NONE ? Track.Keys.Num() : UpperIndex; Index < Track.Keys.Num(); ++Index) if (Track.Keys[Index].*HasValue) { To = &Track.Keys[Index]; break; }
			if (!From && !To) return;
			bOutHas = true;
			if (From && To && From != To)
			{
				const float Alpha = To->TimeSec > From->TimeSec
					? EasePlanSegment(static_cast<float>((ActivePlanElapsedSec - From->TimeSec) / (To->TimeSec - From->TimeSec))) : 1.0f;
				OutValue = FMath::Lerp(From->*Value, To->*Value, Alpha);
			}
			else OutValue = From ? From->*Value : To->*Value;
		};
		SampleVector(&FVRMSpeechRuntimeKey::bHasPosition, &FVRMSpeechRuntimeKey::PositionMeters, Target.bHasPosition, Target.PositionMeters);
		SampleVector(&FVRMSpeechRuntimeKey::bHasRotation, &FVRMSpeechRuntimeKey::RotationRadians, Target.bHasRotation, Target.RotationRadians);
		const FVRMSpeechRuntimeKey* ShapeFrom = nullptr;
		const FVRMSpeechRuntimeKey* ShapeTo = nullptr;
		for (int32 Index = LowerIndex; Index >= 0; --Index) if (Track.Keys[Index].bHasShape) { ShapeFrom = &Track.Keys[Index]; break; }
		for (int32 Index = UpperIndex == INDEX_NONE ? Track.Keys.Num() : UpperIndex; Index < Track.Keys.Num(); ++Index) if (Track.Keys[Index].bHasShape) { ShapeTo = &Track.Keys[Index]; break; }
		if (ShapeFrom || ShapeTo)
		{
			Target.bHasShape = true;
			Target.Shape = ShapeFrom ? ShapeFrom->Shape : ShapeTo->Shape;
			Target.NextShape = ShapeTo ? ShapeTo->Shape : Target.Shape;
			const float ShapeAlpha = ShapeFrom && ShapeTo && ShapeFrom != ShapeTo && ShapeTo->TimeSec > ShapeFrom->TimeSec
				? EasePlanSegment(static_cast<float>((ActivePlanElapsedSec - ShapeFrom->TimeSec) / (ShapeTo->TimeSec - ShapeFrom->TimeSec)))
				: 1.0f;
			Target.ShapeBlend = ShapeAlpha;
		}
		const FVRMSpeechRuntimeKey* YawFrom = nullptr;
		const FVRMSpeechRuntimeKey* YawTo = nullptr;
		for (int32 Index = LowerIndex; Index >= 0; --Index) if (Track.Keys[Index].bHasYaw) { YawFrom = &Track.Keys[Index]; break; }
		for (int32 Index = UpperIndex == INDEX_NONE ? Track.Keys.Num() : UpperIndex; Index < Track.Keys.Num(); ++Index) if (Track.Keys[Index].bHasYaw) { YawTo = &Track.Keys[Index]; break; }
		if (YawFrom || YawTo)
		{
			Target.bHasYaw = true;
			Target.YawRadians = YawFrom ? YawFrom->YawRadians : YawTo->YawRadians;
			if (YawFrom && YawTo && YawFrom != YawTo)
			{
				const float Alpha = YawTo->TimeSec > YawFrom->TimeSec
					? EasePlanSegment(static_cast<float>((ActivePlanElapsedSec - YawFrom->TimeSec) / (YawTo->TimeSec - YawFrom->TimeSec))) : 1.0f;
				Target.YawRadians = FMath::Lerp(YawFrom->YawRadians, YawTo->YawRadians, Alpha);
			}
		}
		Sample.Targets.Add(MoveTemp(Target));
	}
	OnPoseSample.Broadcast(Sample);
	if (!Sample.bActive)
	{
		bActionPlanPlaying = false;
		ActiveTracks.Reset();
		SpeechItemsJson.Reset();
		SpeechStartTimesSec.Reset();
		TriggeredSpeechIndices.Reset();
		OnRequestStatus.Broadcast(FString::Printf(TEXT("ActionPlanが終了しました: %s"), *ActivePlanId));
	}
}

void UVrmSpeechClientComponent::HandleChatResponse(FHttpRequestPtr Request, FHttpResponsePtr Response, bool bWasSuccessful)
{
	bRequestInProgress = false;
	if (!bWasSuccessful || !Response.IsValid())
	{
		OnRequestStatus.Broadcast(TEXT("vrm-speechへのHTTP通信に失敗しました。"));
		return;
	}
	if (!EHttpResponseCodes::IsOk(Response->GetResponseCode()))
	{
		OnRequestStatus.Broadcast(FString::Printf(TEXT("vrm-speech API エラー: HTTP %d"), Response->GetResponseCode()));
		return;
	}

	TSharedPtr<FJsonObject> Json;
	const TSharedRef<TJsonReader<>> Reader = TJsonReaderFactory<>::Create(Response->GetContentAsString());
	if (!FJsonSerializer::Deserialize(Reader, Json) || !Json.IsValid())
	{
		OnRequestStatus.Broadcast(TEXT("vrm-speechの応答JSONを読み取れません。"));
		return;
	}
	const TArray<TSharedPtr<FJsonValue>>* Lines = nullptr;
	if (!Json->TryGetArrayField(TEXT("lines"), Lines) || !Lines)
	{
		OnRequestStatus.Broadcast(TEXT("応答に動作行（lines）がありません。"));
		return;
	}

	int32 BroadcastCount = 0;
	for (const TSharedPtr<FJsonValue>& Value : *Lines)
	{
		if (!Value.IsValid() || Value->Type != EJson::Object || BroadcastCount >= 4) continue;
		const TSharedPtr<FJsonObject> LineObject = Value->AsObject();
		FVRMSpeechDirectedLine Line;
		LineObject->TryGetStringField(TEXT("text"), Line.Text);
		LineObject->TryGetStringField(TEXT("gesture"), Line.Gesture);
		LineObject->TryGetStringField(TEXT("expression"), Line.Expression);
		LineObject->TryGetStringField(TEXT("accent"), Line.Accent);
		double Strength = 0.7;
		LineObject->TryGetNumberField(TEXT("strength"), Strength);
		Line.Strength = FMath::Clamp(Strength, 0.0, 1.0);
		const TSharedRef<TJsonWriter<>> LineWriter = TJsonWriterFactory<>::Create(&Line.RawJson);
		FJsonSerializer::Serialize(LineObject.ToSharedRef(), LineWriter);
		if (Line.Text.IsEmpty()) continue;
		OnDirectedLine.Broadcast(Line);
		++BroadcastCount;
	}
	OnRequestStatus.Broadcast(BroadcastCount > 0 ? TEXT("AIの返答と動作指示を受信しました。") : TEXT("AIの応答に実行可能なセリフがありません。"));
}
