#pragma once

#include "CoreMinimal.h"
#include "Components/ActorComponent.h"
#include "Interfaces/IHttpRequest.h"
#include "Dom/JsonValue.h"
#include "VrmSpeechClientComponent.generated.h"

class USkeletalMeshComponent;

USTRUCT(BlueprintType)
struct FVRMSpeechDirectedLine
{
	GENERATED_BODY()

	UPROPERTY(BlueprintReadOnly, Category = "VRM Speech") FString Text;
	UPROPERTY(BlueprintReadOnly, Category = "VRM Speech") FString Gesture;
	UPROPERTY(BlueprintReadOnly, Category = "VRM Speech") FString Expression;
	UPROPERTY(BlueprintReadOnly, Category = "VRM Speech") FString Accent;
	UPROPERTY(BlueprintReadOnly, Category = "VRM Speech") float Strength = 0.7f;
	UPROPERTY(BlueprintReadOnly, Category = "VRM Speech") FString RawJson;
};

USTRUCT(BlueprintType)
struct FVRMSpeechPoseTarget
{
	GENERATED_BODY()
	UPROPERTY(BlueprintReadOnly, Category = "VRM Speech") FString Part;
	UPROPERTY(BlueprintReadOnly, Category = "VRM Speech") FString Frame;
	UPROPERTY(BlueprintReadOnly, Category = "VRM Speech") FString Reference;
	UPROPERTY(BlueprintReadOnly, Category = "VRM Speech") FString RelativeTo;
	UPROPERTY(BlueprintReadOnly, Category = "VRM Speech") FVector PositionMeters = FVector::ZeroVector;
	UPROPERTY(BlueprintReadOnly, Category = "VRM Speech") FVector RotationRadians = FVector::ZeroVector;
	UPROPERTY(BlueprintReadOnly, Category = "VRM Speech") float YawRadians = 0.0f;
	UPROPERTY(BlueprintReadOnly, Category = "VRM Speech") FString Shape;
	UPROPERTY(BlueprintReadOnly, Category = "VRM Speech") FString NextShape;
	UPROPERTY(BlueprintReadOnly, Category = "VRM Speech") float ShapeBlend = 0.0f;
	UPROPERTY(BlueprintReadOnly, Category = "VRM Speech") float BlendAlpha = 1.0f;
	UPROPERTY(BlueprintReadOnly, Category = "VRM Speech") bool bHasPosition = false;
	UPROPERTY(BlueprintReadOnly, Category = "VRM Speech") bool bHasRotation = false;
	UPROPERTY(BlueprintReadOnly, Category = "VRM Speech") bool bHasYaw = false;
	UPROPERTY(BlueprintReadOnly, Category = "VRM Speech") bool bHasShape = false;
	UPROPERTY(BlueprintReadOnly, Category = "VRM Speech") bool bHoldCurrent = false;
	UPROPERTY(BlueprintReadOnly, Category = "VRM Speech") bool bHoldRest = false;
};

USTRUCT(BlueprintType)
struct FVRMSpeechPoseSample
{
	GENERATED_BODY()
	UPROPERTY(BlueprintReadOnly, Category = "VRM Speech") FString PlanId;
	UPROPERTY(BlueprintReadOnly, Category = "VRM Speech") FString Intent;
	UPROPERTY(BlueprintReadOnly, Category = "VRM Speech") FString Posture;
	UPROPERTY(BlueprintReadOnly, Category = "VRM Speech") FString ConstraintsJson;
	UPROPERTY(BlueprintReadOnly, Category = "VRM Speech") float ElapsedSec = 0.0f;
	UPROPERTY(BlueprintReadOnly, Category = "VRM Speech") float Progress = 0.0f;
	UPROPERTY(BlueprintReadOnly, Category = "VRM Speech") bool bActive = false;
	UPROPERTY(BlueprintReadOnly, Category = "VRM Speech") TArray<FVRMSpeechPoseTarget> Targets;
	// Each item is the original speech[] entry JSON, including expression and timing metadata.
	UPROPERTY(BlueprintReadOnly, Category = "VRM Speech") TArray<FString> DueSpeechJson;
};

DECLARE_DYNAMIC_MULTICAST_DELEGATE_OneParam(FOnVRMSpeechLine, const FVRMSpeechDirectedLine&, Line);
DECLARE_DYNAMIC_MULTICAST_DELEGATE_OneParam(FOnVRMSpeechStatus, const FString&, Message);
DECLARE_DYNAMIC_MULTICAST_DELEGATE_TwoParams(FOnVRMSpeechActionPlan, const FString&, PlanJson, const FString&, Source);
DECLARE_DYNAMIC_MULTICAST_DELEGATE_OneParam(FOnVRMSpeechPoseSample, const FVRMSpeechPoseSample&, Sample);

struct FVRMSpeechRuntimeKey
{
	double TimeSec = 0.0;
	FString Frame;
	FVector PositionMeters = FVector::ZeroVector;
	FVector RotationRadians = FVector::ZeroVector;
	float YawRadians = 0.0f;
	FString Shape;
	bool bHasPosition = false;
	bool bHasRotation = false;
	bool bHasYaw = false;
	bool bHasShape = false;
	bool bHoldCurrent = false;
	bool bHoldRest = false;
};

struct FVRMSpeechRuntimeTrack
{
	FString Part;
	FString Frame;
	FString Reference;
	FString RelativeTo;
	TArray<FVRMSpeechRuntimeKey> Keys;
};

UCLASS(ClassGroup=(AI), BlueprintType, Blueprintable, meta=(BlueprintSpawnableComponent))
class VRMSPEECHBRIDGE_API UVrmSpeechClientComponent final : public UActorComponent
{
	GENERATED_BODY()

public:
	UVrmSpeechClientComponent();
	virtual void BeginPlay() override;
	virtual void EndPlay(const EEndPlayReason::Type EndPlayReason) override;
	virtual void TickComponent(float DeltaTime, ELevelTick TickType, FActorComponentTickFunction* ThisTickFunction) override;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "VRM Speech|Startup")
	bool bCaptureWorldStateOnBeginPlay = true;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "VRM Speech|Connection")
	FString ServerBaseUrl = TEXT("http://127.0.0.1:5173");

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "VRM Speech|Connection")
	FString Engine = TEXT("fast");

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "VRM Speech|Body", meta=(ClampMin="0.5", ClampMax="2.5"))
	float AvatarHeightMeters = 1.7f;

	UPROPERTY(BlueprintReadOnly, Category = "VRM Speech|Body")
	FVector RootPositionMeters = FVector::ZeroVector;

	UPROPERTY(BlueprintReadOnly, Category = "VRM Speech|Body")
	float RootYawRadians = 0.0f;

	UPROPERTY(BlueprintReadOnly, Category = "VRM Speech|State")
	bool bRequestInProgress = false;

	UPROPERTY(BlueprintAssignable, Category = "VRM Speech|Events")
	FOnVRMSpeechLine OnDirectedLine;

	UPROPERTY(BlueprintAssignable, Category = "VRM Speech|Events")
	FOnVRMSpeechStatus OnRequestStatus;

	// The complete validated ActionPlan JSON is passed through unchanged. A UE
	// executor can add support for tracks without changing the transport layer.
	UPROPERTY(BlueprintAssignable, Category = "VRM Speech|Events")
	FOnVRMSpeechActionPlan OnActionPlanReceived;

	UPROPERTY(BlueprintAssignable, Category = "VRM Speech|Events")
	FOnVRMSpeechPoseSample OnPoseSample;

	UFUNCTION(BlueprintCallable, Category = "VRM Speech")
	void SetBodyStateMeters(FVector PositionMeters, float YawRadians, float HeightMeters);

	// Captures a VRM/UE skeletal mesh into the vrm-speech meter-based WorldState.
	// Call before chat/planning requests; world and root-local coordinates are
	// converted from UE (+X forward, +Z up, centimeters) to planner (+Y up,
	// -Z forward, meters).
	UFUNCTION(BlueprintCallable, Category = "VRM Speech|Body")
	void CaptureWorldStateFromSkeletalMesh(USkeletalMeshComponent* Mesh, bool bIsSpeaking);

	UFUNCTION(BlueprintCallable, Category = "VRM Speech")
	void SendChatMessage(const FString& Message);

	UFUNCTION(BlueprintCallable, Category = "VRM Speech|Action Plan")
	void SetWorldStateJson(const FString& Json);

	UFUNCTION(BlueprintCallable, Category = "VRM Speech|Action Plan")
	void SetPlannerContextJson(const FString& Json);

	UFUNCTION(BlueprintCallable, Category = "VRM Speech|Action Plan")
	void RequestActionPlan(const FString& Reason, const FString& UserText, const FString& ConversationReply, bool bAllowSpeech);

	UFUNCTION(BlueprintCallable, Category = "VRM Speech|Action Plan")
	void CancelActionPlanRequest();

	UFUNCTION(BlueprintCallable, Category = "VRM Speech|Action Plan")
	void PlayActionPlanJson(const FString& PlanJson);

	UFUNCTION(BlueprintCallable, Category = "VRM Speech|Action Plan")
	void StopActionPlan();

private:
	void HandleChatResponse(FHttpRequestPtr Request, FHttpResponsePtr Response, bool bWasSuccessful);
	void HandleActionPlanResponse(FHttpRequestPtr Request, FHttpResponsePtr Response, bool bWasSuccessful, int64 RequestSerial);
	void EmitPoseSample(float DeltaSeconds);

	FString WorldStateJson;
	FString PlannerContextJson;
	FHttpRequestPtr ActiveActionPlanRequest;
	int64 ActionPlanRequestSerial = 0;
	FString ActivePlanId;
	FString ActivePlanIntent;
	FString ActivePlanPosture;
	FString ActivePlanConstraintsJson;
	float ActivePlanDurationSec = 0.0f;
	float ActivePlanElapsedSec = 0.0f;
	bool bActionPlanPlaying = false;
	TArray<FVRMSpeechRuntimeTrack> ActiveTracks;
	TArray<double> SpeechStartTimesSec;
	TArray<FString> SpeechItemsJson;
	TSet<int32> TriggeredSpeechIndices;
};
