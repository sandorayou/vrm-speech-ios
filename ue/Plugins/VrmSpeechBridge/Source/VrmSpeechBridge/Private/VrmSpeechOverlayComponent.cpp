#include "VrmSpeechOverlayComponent.h"
#include "VrmSpeechAnimInstance.h"

#include "Engine/Engine.h"
#include "Engine/GameViewportClient.h"
#include "EngineUtils.h"
#include "GameFramework/Character.h"
#include "GameFramework/CharacterMovementComponent.h"
#include "GameFramework/PlayerController.h"
#include "Camera/CameraActor.h"
#include "Camera/CameraComponent.h"
#include "Components/SkeletalMeshComponent.h"
#include "HttpModule.h"
#include "Interfaces/IHttpResponse.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "Dom/JsonObject.h"
#include "Widgets/SOverlay.h"
#include "Widgets/SBoxPanel.h"
#include "Widgets/Layout/SBorder.h"
#include "Widgets/Layout/SBox.h"
#include "Widgets/Text/STextBlock.h"
#include "Widgets/Input/SButton.h"
#include "Widgets/Input/SEditableTextBox.h"
#include "Styling/CoreStyle.h"
#include "MediaPlayer.h"
#include "FileMediaSource.h"
#include "MediaSoundComponent.h"
#include "HAL/PlatformFileManager.h"
#include "Misc/FileHelper.h"
#include "Misc/Paths.h"

UVrmSpeechOverlayComponent::UVrmSpeechOverlayComponent()
{
	PrimaryComponentTick.bCanEverTick = true;
}

UVrmSpeechClientComponent* UVrmSpeechOverlayComponent::EnsureClientComponent()
{
	AActor* Owner = GetOwner();
	if (!Owner) return nullptr;

	UVrmSpeechClientComponent* Client = Owner->FindComponentByClass<UVrmSpeechClientComponent>();
	if (!Client)
	{
		Client = NewObject<UVrmSpeechClientComponent>(Owner, TEXT("VrmSpeechAutoClientComponent"));
		if (Client)
		{
			Client->RegisterComponent();
			UE_LOG(LogTemp, Display, TEXT("[VrmSpeechBridge] Auto-created and registered UVrmSpeechClientComponent on %s"), *Owner->GetName());
		}
	}
	if (Client)
	{
		Client->ServerBaseUrl = ServerBaseUrl;
		Client->OnDirectedLine.RemoveDynamic(this, &UVrmSpeechOverlayComponent::HandleDirectedLine);
		Client->OnDirectedLine.AddDynamic(this, &UVrmSpeechOverlayComponent::HandleDirectedLine);
		Client->OnPoseSample.RemoveDynamic(this, &UVrmSpeechOverlayComponent::HandlePoseSample);
		Client->OnPoseSample.AddDynamic(this, &UVrmSpeechOverlayComponent::HandlePoseSample);
		Client->OnRequestStatus.RemoveDynamic(this, &UVrmSpeechOverlayComponent::HandleBridgeStatus);
		Client->OnRequestStatus.AddDynamic(this, &UVrmSpeechOverlayComponent::HandleBridgeStatus);
	}
	return Client;
}

UVrmSpeechAnimInstance* UVrmSpeechOverlayComponent::EnsureVrmAnimInstance() const
{
	USkeletalMeshComponent* VrmMesh = FindVrmMesh();
	if (!VrmMesh) return nullptr;

	UVrmSpeechAnimInstance* VrmAnim = Cast<UVrmSpeechAnimInstance>(VrmMesh->GetAnimInstance());
	if (!VrmAnim)
	{
		VrmMesh->SetAnimationMode(EAnimationMode::AnimationBlueprint);
		VrmMesh->SetAnimInstanceClass(UVrmSpeechAnimInstance::StaticClass());
		VrmAnim = Cast<UVrmSpeechAnimInstance>(VrmMesh->GetAnimInstance());
		if (VrmAnim)
		{
			UE_LOG(LogTemp, Display, TEXT("[VrmSpeechBridge] Bound native C++ UVrmSpeechAnimInstance (Full-Body IK & Unconscious Rig) to %s"), *VrmMesh->GetName());
		}
	}
	return VrmAnim;
}

void UVrmSpeechOverlayComponent::BeginPlay()
{
	Super::BeginPlay();

	// Fix legacy serialized Blueprint URL if it pointed to port 5174 while vite.config.js runs on 5173
	if (ServerBaseUrl.IsEmpty() || ServerBaseUrl.Contains(TEXT("5174")))
	{
		ServerBaseUrl = TEXT("http://127.0.0.1:5173");
	}

	if (AActor* Owner = GetOwner())
	{
		APawn* OwnerPawn = Cast<APawn>(Owner);
		AController* OwnerController = OwnerPawn ? OwnerPawn->GetController() : nullptr;
		UE_LOG(LogTemp, Display, TEXT("[VrmSpeechBridge] Overlay owner=%s class=%s pawn=%s controller=%s playerControlled=%s"),
			*Owner->GetName(), *Owner->GetClass()->GetName(), OwnerPawn ? TEXT("yes") : TEXT("no"),
			OwnerController ? *OwnerController->GetClass()->GetName() : TEXT("none"),
			OwnerPawn && OwnerPawn->IsPlayerControlled() ? TEXT("yes") : TEXT("no"));

		TArray<USkeletalMeshComponent*> Meshes;
		Owner->GetComponents<USkeletalMeshComponent>(Meshes);
		USkeletalMeshComponent* VrmMesh = nullptr;
		for (USkeletalMeshComponent* Mesh : Meshes)
		{
			if (Mesh && Mesh->GetBoneIndex(FName(TEXT("J_Bip_C_Hips"))) != INDEX_NONE)
			{
				VrmMesh = Mesh;
				break;
			}
		}
		if (VrmMesh)
		{
			VrmMesh->SetHiddenInGame(false, true);
			VrmMesh->SetVisibility(true, true);
			VrmMesh->SetComponentTickEnabled(true);
			// Prevent harsh 3D self-shadows from bangs/nose across the anime face (matches flat MToon Web look)
			VrmMesh->SetCastShadow(false);
			VrmMesh->bCastDynamicShadow = false;
			VrmMesh->VisibilityBasedAnimTickOption = EVisibilityBasedAnimTickOption::AlwaysTickPoseAndRefreshBones;
			VrmMesh->bEnableUpdateRateOptimizations = false;
			for (USkeletalMeshComponent* Mesh : Meshes)
			{
				if (!Mesh) continue;
				if (Mesh != VrmMesh)
				{
					Mesh->VisibilityBasedAnimTickOption = EVisibilityBasedAnimTickOption::AlwaysTickPoseAndRefreshBones;
					Mesh->bEnableUpdateRateOptimizations = false;
					Mesh->SetVisibility(false, false);
				}
			}
		}

		DrivenVrmActor = VrmMesh ? Owner : nullptr;
		if (UWorld* World = GetWorld())
		{
			for (TActorIterator<AActor> It(World); It; ++It)
			{
				AActor* Candidate = *It;
				if (!Candidate || Candidate == Owner) continue;
				TArray<USkeletalMeshComponent*> CandidateMeshes;
				Candidate->GetComponents<USkeletalMeshComponent>(CandidateMeshes);
				for (USkeletalMeshComponent* CandidateMesh : CandidateMeshes)
				{
					if (CandidateMesh && CandidateMesh->GetBoneIndex(FName(TEXT("J_Bip_C_Hips"))) != INDEX_NONE)
					{
						if (VrmMesh)
						{
							CandidateMesh->SetVisibility(false, false);
							CandidateMesh->SetHiddenInGame(true, false);
							Candidate->SetActorEnableCollision(false);
							Candidate->SetActorHiddenInGame(true);
						}
						else
						{
							DrivenVrmActor = Candidate;
							CandidateMesh->SetMobility(EComponentMobility::Movable);
						}
						break;
					}
				}
				if (DrivenVrmActor.Get() == Candidate) break;
			}
		}
	}

	EnsureClientComponent();
	EnsureVrmAnimInstance();

	if (AActor* Owner = GetOwner())
	{
		TtsMediaPlayer = NewObject<UMediaPlayer>(this);
		if (TtsMediaPlayer)
		{
			TtsMediaPlayer->SetLooping(false);
			TtsMediaComponent = NewObject<UMediaSoundComponent>(Owner);
			if (TtsMediaComponent)
			{
				TtsMediaComponent->SetupAttachment(Owner->GetRootComponent());
				TtsMediaComponent->SetMediaPlayer(TtsMediaPlayer);
				TtsMediaComponent->RegisterComponent();
				TtsMediaComponent->Activate(true);
			}
		}
	}

	UpdateStudioCamera(0.0f);
	CreateHudWidget();
}

void UVrmSpeechOverlayComponent::EndPlay(const EEndPlayReason::Type EndPlayReason)
{
	RemoveHudWidget();
	if (StudioCameraActor && IsValid(StudioCameraActor))
	{
		StudioCameraActor->Destroy();
		StudioCameraActor = nullptr;
	}
	Super::EndPlay(EndPlayReason);
}

void UVrmSpeechOverlayComponent::CycleStudioCameraMode()
{
	StudioCameraMode = (StudioCameraMode + 1) % 3;
	if (CameraModeTextBlock.IsValid())
	{
		const FString Label = StudioCameraMode == 1 ? TEXT("🎥 視点: 対面アップ")
			: StudioCameraMode == 2 ? TEXT("🎥 視点: 全身正面")
			: TEXT("🎥 視点: 自由カメラ");
		CameraModeTextBlock->SetText(FText::FromString(Label));
	}
	if (StudioCameraMode == 0)
	{
		if (UWorld* World = GetWorld())
		{
			if (APlayerController* PC = World->GetFirstPlayerController())
			{
				if (AActor* MainActor = FindDrivenVrmActor())
				{
					PC->SetViewTargetWithBlend(MainActor, 0.35f);
				}
			}
		}
	}
	else
	{
		UpdateStudioCamera(0.0f);
	}
}

void UVrmSpeechOverlayComponent::UpdateStudioCamera(float DeltaTime)
{
	if (StudioCameraMode == 0) return;

	UWorld* World = GetWorld();
	AActor* TargetActor = FindDrivenVrmActor();
	if (!World || !TargetActor) return;

	if (!StudioCameraActor || !IsValid(StudioCameraActor))
	{
		FActorSpawnParameters SpawnParams;
		SpawnParams.SpawnCollisionHandlingOverride = ESpawnActorCollisionHandlingMethod::AlwaysSpawn;
		StudioCameraActor = World->SpawnActor<ACameraActor>(ACameraActor::StaticClass(), TargetActor->GetActorLocation(), FRotator::ZeroRotator, SpawnParams);
		if (StudioCameraActor && StudioCameraActor->GetCameraComponent())
		{
			StudioCameraActor->GetCameraComponent()->bConstrainAspectRatio = false;
		}
	}
	if (!StudioCameraActor) return;

	// Determine character forward & head position in World Space
	FVector CharOrigin = TargetActor->GetActorLocation();
	FVector CharForward = TargetActor->GetActorForwardVector();
	FVector HeadWorld = CharOrigin + FVector(0.0f, 0.0f, 152.0f);
	if (USkeletalMeshComponent* VrmMesh = FindVrmMesh())
	{
		CharOrigin = VrmMesh->GetComponentLocation();
		const int32 HeadIdx = VrmMesh->GetBoneIndex(FName(TEXT("J_Bip_C_Head")));
		if (HeadIdx != INDEX_NONE)
		{
			HeadWorld = VrmMesh->GetBoneLocation(FName(TEXT("J_Bip_C_Head")));
		}
		const int32 FootIdx = VrmMesh->GetBoneIndex(FName(TEXT("J_Bip_L_Foot")));
		const int32 ToesIdx = VrmMesh->GetBoneIndex(FName(TEXT("J_Bip_L_Toes")));
		if (FootIdx != INDEX_NONE && ToesIdx != INDEX_NONE)
		{
			FVector ToeDir = VrmMesh->GetBoneLocation(FName(TEXT("J_Bip_L_Toes"))) - VrmMesh->GetBoneLocation(FName(TEXT("J_Bip_L_Foot")));
			ToeDir.Z = 0.0f;
			if (!ToeDir.IsNearlyZero())
			{
				CharForward = ToeDir.GetSafeNormal();
			}
		}
	}

	const bool bCloseUp = (StudioCameraMode == 1);
	const float DistanceCm = bCloseUp ? 168.0f : 310.0f;
	const float TargetFov = bCloseUp ? 46.0f : 48.0f;
	const FVector LookAtPoint = bCloseUp
		? (HeadWorld - FVector(0.0f, 0.0f, 9.0f))
		: (CharOrigin + FVector(0.0f, 0.0f, (HeadWorld.Z - CharOrigin.Z) * 0.56f));
	const FVector DesiredCamLoc = bCloseUp
		? (HeadWorld + CharForward * DistanceCm - FVector(0.0f, 0.0f, 4.0f))
		: (CharOrigin + CharForward * DistanceCm + FVector(0.0f, 0.0f, (HeadWorld.Z - CharOrigin.Z) * 0.65f));
	const FRotator DesiredCamRot = (LookAtPoint - DesiredCamLoc).Rotation();

	if (DeltaTime <= 0.0f)
	{
		StudioCameraActor->SetActorLocationAndRotation(DesiredCamLoc, DesiredCamRot);
	}
	else
	{
		const float Smooth = 1.0f - FMath::Exp(-8.0f * DeltaTime);
		StudioCameraActor->SetActorLocation(FMath::Lerp(StudioCameraActor->GetActorLocation(), DesiredCamLoc, Smooth));
		StudioCameraActor->SetActorRotation(FMath::RInterpTo(StudioCameraActor->GetActorRotation(), DesiredCamRot, DeltaTime, 8.0f));
	}

	if (StudioCameraActor->GetCameraComponent())
	{
		StudioCameraActor->GetCameraComponent()->SetFieldOfView(TargetFov);
	}

	if (APlayerController* PC = World->GetFirstPlayerController())
	{
		if (PC->GetViewTarget() != StudioCameraActor)
		{
			PC->SetViewTargetWithBlend(StudioCameraActor, DeltaTime <= 0.0f ? 0.0f : 0.3f);
		}
	}
}

void UVrmSpeechOverlayComponent::TriggerQuickGesture(const FString& GestureName, const FString& ExpressionName, float DurationSec)
{
	SetFacialExpression(ExpressionName, 0.85f);
	if (UVrmSpeechAnimInstance* VrmAnim = EnsureVrmAnimInstance())
	{
		VrmAnim->TriggerProceduralGesture(GestureName, DurationSec, 0.9f);
	}
}

void UVrmSpeechOverlayComponent::CreateHudWidget()
{
	if (!GEngine || !GEngine->GameViewport) return;

	if (APlayerController* PC = GetWorld() ? GetWorld()->GetFirstPlayerController() : nullptr)
	{
		PC->bShowMouseCursor = true;
		FInputModeGameAndUI InputMode;
		InputMode.SetLockMouseToViewportBehavior(EMouseLockMode::DoNotLock);
		InputMode.SetHideCursorDuringCapture(false);
		PC->SetInputMode(InputMode);
	}

	const FLinearColor PanelBg(0.06f, 0.09f, 0.14f, 0.88f);
	const FLinearColor AccentBg(0.14f, 0.38f, 0.72f, 0.95f);
	const FLinearColor BtnBg(0.14f, 0.19f, 0.27f, 0.95f);

	auto MakeQuickButton = [this, BtnBg](const FString& Label, TFunction<void()> OnClick) -> TSharedRef<SWidget>
	{
		return SNew(SButton)
			.ButtonColorAndOpacity(BtnBg)
			.OnClicked_Lambda([OnClick]() { OnClick(); return FReply::Handled(); })
			[
				SNew(STextBlock)
				.Text(FText::FromString(Label))
				.ColorAndOpacity(FSlateColor(FLinearColor::White))
			];
	};

	const FString InitialCamLabel = StudioCameraMode == 1 ? TEXT("🎥 視点: 対面アップ")
		: StudioCameraMode == 2 ? TEXT("🎥 視点: 全身正面")
		: TEXT("🎥 視点: 自由カメラ");

	HudOverlay = SNew(SOverlay)
		+ SOverlay::Slot()
		.HAlign(HAlign_Right)
		.VAlign(VAlign_Top)
		.Padding(FMargin(20.0f))
		[
			SNew(SBox)
			.WidthOverride(400.0f)
			[
				SNew(SBorder)
				.BorderBackgroundColor(PanelBg)
				.Padding(FMargin(14.0f))
				[
					SNew(SVerticalBox)
					+ SVerticalBox::Slot().AutoHeight().Padding(0, 0, 0, 8)
					[
						SNew(SHorizontalBox)
						+ SHorizontalBox::Slot().FillWidth(1.0f).VAlign(VAlign_Center)
						[
							SNew(STextBlock)
							.Text(FText::FromString(TEXT("VRM Speech Studio (C++ Control Rig & IK)")))
							.ColorAndOpacity(FSlateColor(FLinearColor(0.65f, 0.85f, 1.0f, 1.0f)))
						]
						+ SHorizontalBox::Slot().AutoWidth()
						[
							SNew(SButton)
							.ButtonColorAndOpacity(BtnBg)
							.OnClicked_Lambda([this]() {
								CycleStudioCameraMode();
								return FReply::Handled();
							})
							[
								SAssignNew(CameraModeTextBlock, STextBlock)
								.Text(FText::FromString(InitialCamLabel))
								.ColorAndOpacity(FSlateColor(FLinearColor::White))
							]
						]
					]
					+ SVerticalBox::Slot().AutoHeight().Padding(0, 0, 0, 8)
					[
						SAssignNew(ReplyTextBlock, STextBlock)
						.Text(FText::FromString(TEXT("こんにちは！無意識呼吸・視線・全身IK・リップシンクが有効です。話しかけるかボタンを押してください。")))
						.AutoWrapText(true)
						.ColorAndOpacity(FSlateColor(FLinearColor::White))
					]
					+ SVerticalBox::Slot().AutoHeight().Padding(0, 0, 0, 8)
					[
						SNew(SHorizontalBox)
						+ SHorizontalBox::Slot().FillWidth(1.0f).Padding(0, 0, 6, 0)
						[
							SAssignNew(ChatInputBox, SEditableTextBox)
							.HintText(FText::FromString(TEXT("キャラに話しかける（例：手を振って / 歩いてみて）")))
						]
						+ SHorizontalBox::Slot().AutoWidth()
						[
							SNew(SButton)
							.ButtonColorAndOpacity(AccentBg)
							.OnClicked_Lambda([this]() {
								if (ChatInputBox.IsValid())
								{
									const FString Msg = ChatInputBox->GetText().ToString().TrimStartAndEnd();
									if (!Msg.IsEmpty())
									{
										SendChat(Msg);
										ChatInputBox->SetText(FText::GetEmpty());
									}
								}
								return FReply::Handled();
							})
							[
								SNew(STextBlock)
								.Text(FText::FromString(TEXT("話しかける")))
								.ColorAndOpacity(FSlateColor(FLinearColor::White))
							]
						]
					]
					+ SVerticalBox::Slot().AutoHeight().Padding(0, 0, 0, 6)
					[
						SNew(SHorizontalBox)
						+ SHorizontalBox::Slot().AutoWidth().Padding(0, 0, 4, 0)
						[ MakeQuickButton(TEXT("👋 手振り挨拶"), [this]() { TriggerQuickGesture(TEXT("wave"), TEXT("happy"), 2.8f); SendChat(TEXT("手を振って挨拶してください。")); }) ]
						+ SHorizontalBox::Slot().AutoWidth().Padding(0, 0, 4, 0)
						[ MakeQuickButton(TEXT("🙌 バンザイ"), [this]() { TriggerQuickGesture(TEXT("cheer"), TEXT("happy"), 2.6f); }) ]
						+ SHorizontalBox::Slot().AutoWidth().Padding(0, 0, 4, 0)
						[ MakeQuickButton(TEXT("🤔 考える"), [this]() { TriggerQuickGesture(TEXT("think"), TEXT("neutral"), 3.0f); }) ]
						+ SHorizontalBox::Slot().AutoWidth().Padding(0, 0, 4, 0)
						[ MakeQuickButton(TEXT("🙇 お辞儀"), [this]() { TriggerQuickGesture(TEXT("bow"), TEXT("happy"), 2.4f); }) ]
					]
					+ SVerticalBox::Slot().AutoHeight().Padding(0, 0, 0, 6)
					[
						SNew(SHorizontalBox)
						+ SHorizontalBox::Slot().AutoWidth().Padding(0, 0, 4, 0)
						[ MakeQuickButton(TEXT("🚶 前に歩く"), [this]() { WalkRelativeMeters(1.6f, 0.0f); }) ]
						+ SHorizontalBox::Slot().AutoWidth().Padding(0, 0, 4, 0)
						[ MakeQuickButton(TEXT("↩ 後ろへ"), [this]() { WalkRelativeMeters(-1.2f, 0.0f); }) ]
						+ SHorizontalBox::Slot().AutoWidth()
						[
							SNew(SButton)
							.ButtonColorAndOpacity(BtnBg)
							.OnClicked_Lambda([this]() {
								bAutonomousEnabled = !bAutonomousEnabled;
								AutonomousTimer = 0.2f;
								if (AutoToggleTextBlock.IsValid())
								{
									AutoToggleTextBlock->SetText(FText::FromString(bAutonomousEnabled ? TEXT("🤖 自律行動: ON") : TEXT("🤖 自律行動: OFF")));
								}
								return FReply::Handled();
							})
							[
								SAssignNew(AutoToggleTextBlock, STextBlock)
								.Text(FText::FromString(bAutonomousEnabled ? TEXT("🤖 自律行動: ON") : TEXT("🤖 自律行動: OFF")))
								.ColorAndOpacity(FSlateColor(FLinearColor::White))
							]
						]
					]
					+ SVerticalBox::Slot().AutoHeight().Padding(0, 0, 0, 8)
					[
						SNew(SHorizontalBox)
						+ SHorizontalBox::Slot().AutoWidth().Padding(0, 0, 4, 0)
						[ MakeQuickButton(TEXT("😊 笑顔"), [this]() { SetFacialExpression(TEXT("happy"), 0.85f); }) ]
						+ SHorizontalBox::Slot().AutoWidth().Padding(0, 0, 4, 0)
						[ MakeQuickButton(TEXT("😲 驚き"), [this]() { SetFacialExpression(TEXT("surprised"), 0.85f); }) ]
						+ SHorizontalBox::Slot().AutoWidth().Padding(0, 0, 4, 0)
						[ MakeQuickButton(TEXT("😢 悲しみ"), [this]() { SetFacialExpression(TEXT("sad"), 0.8f); }) ]
						+ SHorizontalBox::Slot().AutoWidth()
						[ MakeQuickButton(TEXT("😐 通常"), [this]() { SetFacialExpression(TEXT("neutral"), 0.0f); }) ]
					]
					+ SVerticalBox::Slot().AutoHeight()
					[
						SAssignNew(StatusTextBlock, STextBlock)
						.Text(FText::FromString(FString::Printf(TEXT("接続先: %s"), *ServerBaseUrl)))
						.ColorAndOpacity(FSlateColor(FLinearColor(0.75f, 0.8f, 0.88f, 1.0f)))
					]
				]
			]
		];

	GEngine->GameViewport->AddViewportWidgetContent(HudOverlay.ToSharedRef(), 50);
}

void UVrmSpeechOverlayComponent::RemoveHudWidget()
{
	if (HudOverlay.IsValid() && GEngine && GEngine->GameViewport)
	{
		GEngine->GameViewport->RemoveViewportWidgetContent(HudOverlay.ToSharedRef());
	}
	HudOverlay.Reset();
}

void UVrmSpeechOverlayComponent::TickComponent(float DeltaTime, ELevelTick TickType, FActorComponentTickFunction* ThisTickFunction)
{
	Super::TickComponent(DeltaTime, TickType, ThisTickFunction);

	EnsureVrmAnimInstance();
	UpdateBlinkAndMouth(DeltaTime);
	UpdateStudioCamera(DeltaTime);

	// Drive locomotion smoothly toward ActiveMoveTarget
	if (bHasActiveMoveTarget)
	{
		AActor* MoveActor = FindDrivenVrmActor();
		if (MoveActor)
		{
			const FVector CurPos = MoveActor->GetActorLocation();
			FVector Delta = ActiveMoveTarget - CurPos;
			Delta.Z = 0.0f;
			const float Dist = Delta.Size();
			MoveTimeoutSec -= DeltaTime;
			if (Dist < 22.0f || MoveTimeoutSec <= 0.0f)
			{
				bHasActiveMoveTarget = false;
				if (StatusTextBlock.IsValid())
				{
					StatusTextBlock->SetText(FText::FromString(TEXT("目的地に到着しました")));
				}
			}
			else
			{
				if (ACharacter* Character = Cast<ACharacter>(MoveActor))
				{
					Character->AddMovementInput(Delta.GetSafeNormal(), 1.0f);
				}
				else
				{
					const FVector Step = Delta.GetClampedToMaxSize(150.0f * DeltaTime);
					MoveActor->SetActorLocation(CurPos + FVector(Step.X, Step.Y, 0.0f), false);
				}
			}
		}
	}

	CommandPollTimer += DeltaTime;
	if (CommandPollTimer >= 0.5f)
	{
		CommandPollTimer = 0.0f;
		PollRemoteCommand();
	}

	WorldStatePostTimer += DeltaTime;
	if (WorldStatePostTimer >= 0.75f)
	{
		WorldStatePostTimer = 0.0f;
		if (AActor* Owner = GetOwner())
		{
			AActor* StateActor = FindDrivenVrmActor();
			const FVector P = StateActor ? StateActor->GetActorLocation() : Owner->GetActorLocation();
			const float Yaw = StateActor ? StateActor->GetActorRotation().Yaw : Owner->GetActorRotation().Yaw;
			const FString Body = FString::Printf(TEXT("{\"posCm\":[%.2f,%.2f,%.2f],\"yawDeg\":%.2f}"), P.X, P.Y, P.Z, Yaw);
			TSharedRef<IHttpRequest, ESPMode::ThreadSafe> StateReq = FHttpModule::Get().CreateRequest();
			StateReq->SetURL(ServerBaseUrl / TEXT("api/ue/state"));
			StateReq->SetVerb(TEXT("POST"));
			StateReq->SetHeader(TEXT("Content-Type"), TEXT("application/json"));
			StateReq->SetContentAsString(Body);
			StateReq->ProcessRequest();

			if (USkeletalMeshComponent* Mesh = FindVrmMesh())
			{
				if (UVrmSpeechClientComponent* Client = EnsureClientComponent())
				{
					Client->CaptureWorldStateFromSkeletalMesh(Mesh, SpeakingTimeRemaining > 0.0f);
				}
			}
		}
	}

	if (bAutonomousEnabled && !bHasActiveMoveTarget && SpeakingTimeRemaining <= 0.0f)
	{
		AutonomousTimer -= DeltaTime;
		if (AutonomousTimer <= 0.0f)
		{
			AutonomousTimer = 5.5f;
			RequestAutonomousStep();
		}
	}
}

void UVrmSpeechOverlayComponent::WalkRelativeMeters(float ForwardMeters, float RightMeters)
{
	AActor* MoveActor = FindDrivenVrmActor();
	if (!MoveActor) return;
	const FVector Forward = MoveActor->GetActorForwardVector();
	const FVector Right = MoveActor->GetActorRightVector();
	ActiveMoveTarget = MoveActor->GetActorLocation() + Forward * (ForwardMeters * 100.0f) + Right * (RightMeters * 100.0f);
	bHasActiveMoveTarget = true;
	MoveTimeoutSec = 5.0f;
	if (StatusTextBlock.IsValid())
	{
		StatusTextBlock->SetText(FText::FromString(TEXT("歩行中...")));
	}
}

void UVrmSpeechOverlayComponent::SetFacialExpression(const FString& ExpressionName, float Weight)
{
	CurrentExpression = ExpressionName.ToLower().TrimStartAndEnd();
	if (CurrentExpression == TEXT("neutral") || CurrentExpression.IsEmpty())
	{
		TargetExpressionWeight = 0.0f;
		ExpressionHoldTimerSec = 0.0f;
	}
	else
	{
		// Keep expression subtle and natural (Web anime balance); auto-return to neutral after hold
		TargetExpressionWeight = FMath::Clamp(Weight * 0.50f, 0.0f, 0.45f);
		ExpressionHoldTimerSec = 2.8f;
	}
}

void UVrmSpeechOverlayComponent::SendChat(const FString& Message)
{
	LastUserMessage = Message.Left(4000);
	bAwaitingChatLine = true;
	bRequestedPlanForChat = true;

	// Immediate (<0.01s) unconscious/predictive body reaction so there is zero latency before HTTP response
	if (UVrmSpeechAnimInstance* VrmAnim = EnsureVrmAnimInstance())
	{
		if (LastUserMessage.Contains(TEXT("手を振")) || LastUserMessage.Contains(TEXT("こんにちは"))
			|| LastUserMessage.Contains(TEXT("バイバイ")) || LastUserMessage.Contains(TEXT("おはよ")))
		{
			VrmAnim->SetThinkingState(false);
			VrmAnim->TriggerProceduralGesture(TEXT("wave"), 3.2f, 0.9f);
			SetFacialExpression(TEXT("happy"), 0.85f);
		}
		else if (LastUserMessage.Contains(TEXT("バンザイ")) || LastUserMessage.Contains(TEXT("やった"))
			|| LastUserMessage.Contains(TEXT("ハイタッチ")))
		{
			VrmAnim->SetThinkingState(false);
			VrmAnim->TriggerProceduralGesture(TEXT("cheer"), 3.0f, 0.95f);
			SetFacialExpression(TEXT("happy"), 0.9f);
		}
		else if (LastUserMessage.Contains(TEXT("お辞儀")) || LastUserMessage.Contains(TEXT("おじぎ"))
			|| LastUserMessage.Contains(TEXT("ありがと")))
		{
			VrmAnim->SetThinkingState(false);
			VrmAnim->TriggerProceduralGesture(TEXT("bow"), 2.6f, 0.85f);
			SetFacialExpression(TEXT("happy"), 0.75f);
		}
		else if (LastUserMessage.Contains(TEXT("頭")))
		{
			VrmAnim->SetThinkingState(false);
			VrmAnim->TriggerProceduralGesture(TEXT("touch-head"), 3.0f, 0.85f);
		}
		else if (LastUserMessage.Contains(TEXT("ジャンプ")) || LastUserMessage.Contains(TEXT("跳")))
		{
			VrmAnim->SetThinkingState(false);
			VrmAnim->TriggerProceduralGesture(TEXT("jump"), 2.2f, 0.95f);
			SetFacialExpression(TEXT("happy"), 0.85f);
		}
		else if (LastUserMessage.Contains(TEXT("右を指")) || LastUserMessage.Contains(TEXT("右を見")))
		{
			VrmAnim->SetThinkingState(false);
			VrmAnim->TriggerProceduralGesture(TEXT("point-right"), 2.8f, 0.9f);
		}
		else if (LastUserMessage.Contains(TEXT("左を指")) || LastUserMessage.Contains(TEXT("左を見")))
		{
			VrmAnim->SetThinkingState(false);
			VrmAnim->TriggerProceduralGesture(TEXT("point-left"), 2.8f, 0.9f);
		}
		else if (LastUserMessage.Contains(TEXT("後ろ")) || LastUserMessage.Contains(TEXT("下が")))
		{
			VrmAnim->SetThinkingState(false);
			WalkRelativeMeters(-1.2f, 0.0f);
		}
		else if (LastUserMessage.Contains(TEXT("歩")) || LastUserMessage.Contains(TEXT("前に")) || LastUserMessage.Contains(TEXT("進")))
		{
			VrmAnim->SetThinkingState(false);
			WalkRelativeMeters(1.6f, 0.0f);
		}
		else
		{
			VrmAnim->SetThinkingState(true);
		}
	}

	if (UVrmSpeechClientComponent* Client = EnsureClientComponent())
	{
		if (USkeletalMeshComponent* Mesh = FindVrmMesh())
		{
			Client->CaptureWorldStateFromSkeletalMesh(Mesh, SpeakingTimeRemaining > 0.0f);
		}
		// Fire both chat dialogue and 3D trajectory planning concurrently to halve response latency
		Client->SendChatMessage(LastUserMessage);
		Client->RequestActionPlan(TEXT("user_conversation"), LastUserMessage, TEXT(""), true);
		if (StatusTextBlock.IsValid())
		{
			StatusTextBlock->SetText(FText::FromString(TEXT("AIが会話と身体軌道を並列生成中...")));
		}
		return;
	}
}

void UVrmSpeechOverlayComponent::HandleDirectedLine(const FVRMSpeechDirectedLine& Line)
{
	if (UVrmSpeechAnimInstance* VrmAnim = EnsureVrmAnimInstance())
	{
		VrmAnim->SetThinkingState(false);
		if (!Line.Gesture.IsEmpty())
		{
			VrmAnim->TriggerProceduralGesture(Line.Gesture, FMath::Clamp(Line.Text.Len() * 0.16f, 2.2f, 5.0f), Line.Strength);
		}
	}

	if (ReplyTextBlock.IsValid())
	{
		ReplyTextBlock->SetText(FText::FromString(Line.Text));
	}
	SetFacialExpression(Line.Expression, Line.Strength);

	// Start voice synthesis immediately so there is zero dead air while full trajectory plan is fetched
	if (!Line.Text.IsEmpty() && Line.Text != CurrentSpeechText)
	{
		CurrentSpeechText = Line.Text;
		PlaySpeechAudio(Line.Text);
	}

	if (bAwaitingChatLine && !bRequestedPlanForChat)
	{
		bRequestedPlanForChat = true;
		bAwaitingChatLine = false;
		if (UVrmSpeechClientComponent* Client = EnsureClientComponent())
		{
			Client->RequestActionPlan(TEXT("user_conversation"), LastUserMessage, Line.Text, true);
		}
	}
}

void UVrmSpeechOverlayComponent::HandlePoseSample(const FVRMSpeechPoseSample& Sample)
{
	if (UVrmSpeechAnimInstance* VrmAnim = EnsureVrmAnimInstance())
	{
		VrmAnim->SetThinkingState(false);
		VrmAnim->SetPoseSample(Sample);
	}

	if (!Sample.bActive)
	{
		bHasActiveMoveTarget = false;
		return;
	}

	for (const FVRMSpeechPoseTarget& Target : Sample.Targets)
	{
		if (Target.Part == TEXT("root"))
		{
			if (Target.bHasPosition)
			{
				const FVector P = Target.PositionMeters;
				FVector TargetCm(-P.Z * 100.0f, P.X * 100.0f, P.Y * 100.0f);
				if (Target.Frame == TEXT("rootLocal"))
				{
					if (AActor* MoveActor = FindDrivenVrmActor())
					{
						TargetCm = MoveActor->GetActorLocation() + MoveActor->GetActorTransform().TransformVectorNoScale(TargetCm);
					}
				}
				ActiveMoveTarget = TargetCm;
				bHasActiveMoveTarget = true;
				MoveTimeoutSec = 15.0f;
			}
			if (Target.bHasYaw)
			{
				if (AActor* MoveActor = FindDrivenVrmActor())
				{
					MoveActor->SetActorRotation(FRotator(0.0f, -FMath::RadiansToDegrees(Target.YawRadians), 0.0f));
				}
			}
		}
	}

	for (const FString& SpeechJson : Sample.DueSpeechJson)
	{
		TSharedPtr<FJsonObject> Speech;
		const TSharedRef<TJsonReader<>> Reader = TJsonReaderFactory<>::Create(SpeechJson);
		if (!FJsonSerializer::Deserialize(Reader, Speech) || !Speech.IsValid()) continue;
		FString Text, Expression;
		Speech->TryGetStringField(TEXT("text"), Text);
		Speech->TryGetStringField(TEXT("expression"), Expression);
		if (!Text.IsEmpty() && (Text != CurrentSpeechText || SpeakingTimeRemaining <= 0.0f))
		{
			CurrentSpeechText = Text;
			if (ReplyTextBlock.IsValid()) ReplyTextBlock->SetText(FText::FromString(Text));
			PlaySpeechAudio(Text);
		}
		if (!Expression.IsEmpty()) SetFacialExpression(Expression, 0.75f);
	}
}

void UVrmSpeechOverlayComponent::HandleBridgeStatus(const FString& Message)
{
	if (StatusTextBlock.IsValid())
	{
		StatusTextBlock->SetText(FText::FromString(Message.Left(160)));
	}
}

void UVrmSpeechOverlayComponent::AnalyzeWavPcmEnvelope(const TArray<uint8>& WavBytes, const FString& Text)
{
	WavAmplitudeFrames.Reset();
	WavVowelFrames.Reset();
	SpeakingElapsedSec = 0.0f;

	// Default fallback if WAV header is non-standard
	const float FallbackDur = FMath::Clamp(Text.Len() * 0.16f, 1.2f, 18.0f);
	SpeakingTotalDurationSec = FallbackDur;
	SpeakingTimeRemaining = FallbackDur;

	if (WavBytes.Num() <= 44) return;

	// Locate "fmt " and "data" chunks in RIFF WAVE
	int32 SampleRate = 24000;
	int32 NumChannels = 1;
	int32 BitsPerSample = 16;
	int32 DataOffset = -1;
	int32 DataSize = 0;

	int32 Pos = 12;
	while (Pos + 8 <= WavBytes.Num())
	{
		const uint32 ChunkId = (uint32)WavBytes[Pos] | ((uint32)WavBytes[Pos + 1] << 8) | ((uint32)WavBytes[Pos + 2] << 16) | ((uint32)WavBytes[Pos + 3] << 24);
		const int32 ChunkSize = (int32)((uint32)WavBytes[Pos + 4] | ((uint32)WavBytes[Pos + 5] << 8) | ((uint32)WavBytes[Pos + 6] << 16) | ((uint32)WavBytes[Pos + 7] << 24));
		if (ChunkSize < 0 || Pos + 8 + ChunkSize > WavBytes.Num()) break;

		// "fmt " = 0x20746D66
		if (ChunkId == 0x20746D66 && ChunkSize >= 16)
		{
			NumChannels = FMath::Max(1, (int32)((uint16)WavBytes[Pos + 10] | ((uint16)WavBytes[Pos + 11] << 8)));
			SampleRate = FMath::Max(8000, (int32)((uint32)WavBytes[Pos + 12] | ((uint32)WavBytes[Pos + 13] << 8) | ((uint32)WavBytes[Pos + 14] << 16) | ((uint32)WavBytes[Pos + 15] << 24)));
			BitsPerSample = FMath::Max(8, (int32)((uint16)WavBytes[Pos + 22] | ((uint16)WavBytes[Pos + 23] << 8)));
		}
		// "data" = 0x61746164
		else if (ChunkId == 0x61746164)
		{
			DataOffset = Pos + 8;
			DataSize = ChunkSize;
			break;
		}
		Pos += 8 + ChunkSize + (ChunkSize & 1);
	}

	if (DataOffset < 0 || DataSize <= 0 || BitsPerSample != 16) return;

	const int32 BytesPerSampleFrame = NumChannels * 2;
	const int32 TotalSampleFrames = DataSize / BytesPerSampleFrame;
	if (TotalSampleFrames <= 0) return;

	SpeakingTotalDurationSec = FMath::Clamp(static_cast<float>(TotalSampleFrames) / static_cast<float>(SampleRate), 0.3f, 30.0f);
	SpeakingTimeRemaining = SpeakingTotalDurationSec;

	const int32 FrameRateHz = 60;
	const int32 NumEnvelopeFrames = FMath::Max(1, FMath::CeilToInt(SpeakingTotalDurationSec * FrameRateHz));
	const int32 SamplesPerEnvFrame = FMath::Max(1, TotalSampleFrames / NumEnvelopeFrames);

	WavAmplitudeFrames.SetNumZeroed(NumEnvelopeFrames);
	WavVowelFrames.SetNumZeroed(NumEnvelopeFrames);

	// Map Japanese text characters to rough vowel timeline (0=A, 1=I, 2=U, 3=E, 4=O)
	auto CharToVowel = [](TCHAR Ch) -> int32
	{
		const FString S = FString::Chr(Ch);
		if (FString(TEXT("あかさたなはまやらわいきしちにひみりうくすつぬふむゆるえけせてねへめれおこそとのほもよろを")).Contains(S) == false)
		{
			if (FString(TEXT("アイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワヲ")).Contains(S))
			{
				if (FString(TEXT("アカサタナハマヤラワガザダバパァャ")).Contains(S)) return 0;
				if (FString(TEXT("イキシチニヒミリギジヂビピィ")).Contains(S)) return 1;
				if (FString(TEXT("ウクスツヌフムユルグズヅブプゥュヴ")).Contains(S)) return 2;
				if (FString(TEXT("エケセテネヘメレゲゼデベペェ")).Contains(S)) return 3;
				return 4;
			}
		}
		if (FString(TEXT("あかさたなはまやらわがざだばぱぁゃaA")).Contains(S)) return 0;
		if (FString(TEXT("いきしちにひみりぎじぢびぴぃiI")).Contains(S)) return 1;
		if (FString(TEXT("うくすつぬふむゆるぐずづぶぷぅゅuU")).Contains(S)) return 2;
		if (FString(TEXT("えけせてねへめれげぜでべぺぇeE")).Contains(S)) return 3;
		if (FString(TEXT("おこそとのほもよろをごぞどぼぽぉょoO")).Contains(S)) return 4;
		return -1;
	};

	float MaxRms = 0.05f;
	for (int32 FIdx = 0; FIdx < NumEnvelopeFrames; ++FIdx)
	{
		const int32 StartSample = FIdx * SamplesPerEnvFrame;
		const int32 EndSample = FMath::Min(TotalSampleFrames, StartSample + SamplesPerEnvFrame);
		double SumSq = 0.0;
		int32 ZeroCrossings = 0;
		int16 PrevS = 0;
		for (int32 S = StartSample; S < EndSample; ++S)
		{
			const int32 ByteIdx = DataOffset + S * BytesPerSampleFrame;
			if (ByteIdx + 1 >= WavBytes.Num()) break;
			const int16 SampleVal = (int16)((uint16)WavBytes[ByteIdx] | ((uint16)WavBytes[ByteIdx + 1] << 8));
			const float Norm = static_cast<float>(SampleVal) / 32768.0f;
			SumSq += Norm * Norm;
			if ((SampleVal >= 0 && PrevS < 0) || (SampleVal < 0 && PrevS >= 0))
			{
				++ZeroCrossings;
			}
			PrevS = SampleVal;
		}
		const int32 Count = FMath::Max(1, EndSample - StartSample);
		const float Rms = FMath::Sqrt(static_cast<float>(SumSq / Count));
		WavAmplitudeFrames[FIdx] = Rms;
		MaxRms = FMath::Max(MaxRms, Rms);

		// Determine vowel from text position + zero-crossing rate
		int32 Vowel = -1;
		if (!Text.IsEmpty())
		{
			const int32 CharIdx = FMath::Clamp(FMath::FloorToInt((static_cast<float>(FIdx) / NumEnvelopeFrames) * Text.Len()), 0, Text.Len() - 1);
			Vowel = CharToVowel(Text[CharIdx]);
		}
		if (Vowel < 0)
		{
			const float Zcr = static_cast<float>(ZeroCrossings) / static_cast<float>(Count);
			// High ZCR -> front vowels I/E; Mid ZCR -> open vowel A; Low ZCR -> rounded O/U
			Vowel = (Zcr > 0.16f) ? 1 : (Zcr > 0.11f) ? 3 : (Rms > MaxRms * 0.55f) ? 0 : (FIdx % 2 == 0 ? 4 : 2);
		}
		WavVowelFrames[FIdx] = Vowel;
	}

	// Normalize RMS amplitude envelope to 0..1
	for (int32 FIdx = 0; FIdx < NumEnvelopeFrames; ++FIdx)
	{
		WavAmplitudeFrames[FIdx] = FMath::Clamp((WavAmplitudeFrames[FIdx] / MaxRms) * 1.25f, 0.0f, 1.0f);
	}
}

void UVrmSpeechOverlayComponent::PlaySpeechAudio(const FString& Text)
{
	if (Text.IsEmpty()) return;
	TSharedRef<FJsonObject> Body = MakeShared<FJsonObject>();
	Body->SetStringField(TEXT("text"), Text.Left(1000));
	Body->SetStringField(TEXT("voice"), TEXT("fast-neural"));
	Body->SetStringField(TEXT("format"), TEXT("wav"));
	FString JsonBody;
	const TSharedRef<TJsonWriter<>> Writer = TJsonWriterFactory<>::Create(&JsonBody);
	FJsonSerializer::Serialize(Body, Writer);

	TSharedRef<IHttpRequest, ESPMode::ThreadSafe> Req = FHttpModule::Get().CreateRequest();
	Req->SetURL(ServerBaseUrl / TEXT("api/tts"));
	Req->SetVerb(TEXT("POST"));
	Req->SetHeader(TEXT("Content-Type"), TEXT("application/json; charset=utf-8"));
	Req->SetTimeout(30.0f);
	Req->SetContentAsString(JsonBody);

	TWeakObjectPtr<UVrmSpeechOverlayComponent> WeakThis(this);
	Req->OnProcessRequestComplete().BindLambda([WeakThis, Text](FHttpRequestPtr, FHttpResponsePtr Response, bool bOk)
	{
		if (!WeakThis.IsValid()) return;
		UVrmSpeechOverlayComponent* Self = WeakThis.Get();
		if (!bOk || !Response.IsValid() || !EHttpResponseCodes::IsOk(Response->GetResponseCode()))
		{
			// Even if TTS fails, still drive procedural mouth + Audio2Gesture for the text duration
			Self->SpeakingTotalDurationSec = FMath::Clamp(Text.Len() * 0.16f, 1.5f, 12.0f);
			Self->SpeakingTimeRemaining = Self->SpeakingTotalDurationSec;
			Self->SpeakingElapsedSec = 0.0f;
			Self->WavAmplitudeFrames.Reset();
			return;
		}
		const TArray<uint8>& Audio = Response->GetContent();
		if (Audio.Num() < 128 || Audio.Num() > 12 * 1024 * 1024) return;

		Self->AnalyzeWavPcmEnvelope(Audio, Text);

		const FString Directory = FPaths::Combine(FPaths::ProjectSavedDir(), TEXT("VRMSpeech"));
		IPlatformFile& PlatformFile = FPlatformFileManager::Get().GetPlatformFile();
		PlatformFile.CreateDirectoryTree(*Directory);
		const FString FilePath = FPaths::Combine(Directory, TEXT("tts-latest.wav"));
		if (!FFileHelper::SaveArrayToFile(Audio, *FilePath)) return;
		if (!Self->TtsMediaPlayer || !Self->TtsMediaComponent) return;

		UFileMediaSource* MediaSource = NewObject<UFileMediaSource>(Self);
		MediaSource->SetFilePath(FPaths::ConvertRelativePathToFull(FilePath));
		if (Self->TtsMediaPlayer->OpenSource(MediaSource))
		{
			Self->TtsMediaPlayer->Play();
			Self->TtsMediaComponent->Activate(true);
		}
	});
	Req->ProcessRequest();
}

void UVrmSpeechOverlayComponent::PollRemoteCommand()
{
	TSharedRef<IHttpRequest, ESPMode::ThreadSafe> Req = FHttpModule::Get().CreateRequest();
	Req->SetURL(ServerBaseUrl / TEXT("api/ue/command"));
	Req->SetVerb(TEXT("GET"));
	TWeakObjectPtr<UVrmSpeechOverlayComponent> WeakThis(this);
	Req->OnProcessRequestComplete().BindLambda([WeakThis](FHttpRequestPtr, FHttpResponsePtr Resp, bool bOk)
	{
		if (!WeakThis.IsValid() || !bOk || !Resp.IsValid()) return;
		TSharedPtr<FJsonObject> Root;
		TSharedRef<TJsonReader<>> Reader = TJsonReaderFactory<>::Create(Resp->GetContentAsString());
		if (!FJsonSerializer::Deserialize(Reader, Root) || !Root.IsValid()) return;
		bool bHasCmd = false;
		if (!Root->TryGetBoolField(TEXT("hasCommand"), bHasCmd) || !bHasCmd) return;
		const TSharedPtr<FJsonObject>* CmdObj = nullptr;
		if (Root->TryGetObjectField(TEXT("command"), CmdObj) && CmdObj && CmdObj->IsValid())
		{
			FString CmdStr;
			TSharedRef<TJsonWriter<>> Writer = TJsonWriterFactory<>::Create(&CmdStr);
			FJsonSerializer::Serialize(CmdObj->ToSharedRef(), Writer);
			WeakThis->ApplyServerPayload(CmdStr);
		}
	});
	Req->ProcessRequest();
}

void UVrmSpeechOverlayComponent::RequestAutonomousStep()
{
	if (UVrmSpeechClientComponent* Client = EnsureClientComponent())
	{
		if (USkeletalMeshComponent* Mesh = FindVrmMesh())
		{
			Client->CaptureWorldStateFromSkeletalMesh(Mesh, false);
		}
		Client->RequestActionPlan(TEXT("autonomous_idle"), TEXT(""), TEXT(""), true);
		return;
	}
}

void UVrmSpeechOverlayComponent::ApplyServerPayload(const FString& JsonBody)
{
	TSharedPtr<FJsonObject> Root;
	TSharedRef<TJsonReader<>> Reader = TJsonReaderFactory<>::Create(JsonBody);
	if (!FJsonSerializer::Deserialize(Reader, Root) || !Root.IsValid()) return;

	FString Text;
	if (Root->TryGetStringField(TEXT("text"), Text) && !Text.IsEmpty())
	{
		if (ReplyTextBlock.IsValid())
		{
			ReplyTextBlock->SetText(FText::FromString(Text));
		}
		PlaySpeechAudio(Text);
	}

	FString Expr;
	if (Root->TryGetStringField(TEXT("expression"), Expr))
	{
		double Strength = 0.7;
		Root->TryGetNumberField(TEXT("strength"), Strength);
		SetFacialExpression(Expr, static_cast<float>(Strength));
	}

	FString Gesture;
	if (Root->TryGetStringField(TEXT("gesture"), Gesture) && !Gesture.IsEmpty())
	{
		if (UVrmSpeechAnimInstance* VrmAnim = EnsureVrmAnimInstance())
		{
			VrmAnim->TriggerProceduralGesture(Gesture, 2.8f, 0.85f);
		}
	}

	const TArray<TSharedPtr<FJsonValue>>* DeltaArr = nullptr;
	if (Root->TryGetArrayField(TEXT("positionDelta"), DeltaArr) && DeltaArr && DeltaArr->Num() == 3)
	{
		const float Dx = static_cast<float>((*DeltaArr)[0]->AsNumber());
		const float Dz = static_cast<float>((*DeltaArr)[2]->AsNumber());
		if (FMath::Abs(Dx) > 0.05f || FMath::Abs(Dz) > 0.05f)
		{
			WalkRelativeMeters(Dz, Dx);
		}
	}
}

USkeletalMeshComponent* UVrmSpeechOverlayComponent::FindVrmMesh() const
{
	AActor* Owner = DrivenVrmActor.IsValid() ? DrivenVrmActor.Get() : GetOwner();
	if (!Owner) return nullptr;
	TArray<USkeletalMeshComponent*> Meshes;
	Owner->GetComponents<USkeletalMeshComponent>(Meshes);
	for (USkeletalMeshComponent* Mesh : Meshes)
	{
		if (Mesh && Mesh->GetBoneIndex(FName(TEXT("J_Bip_C_Hips"))) != INDEX_NONE) return Mesh;
	}
	return nullptr;
}

AActor* UVrmSpeechOverlayComponent::FindDrivenVrmActor() const
{
	if (DrivenVrmActor.IsValid()) return DrivenVrmActor.Get();
	AActor* Owner = GetOwner();
	if (!Owner) return nullptr;
	if (FindVrmMesh()) return Owner;
	if (UWorld* World = GetWorld())
	{
		for (TActorIterator<AActor> It(World); It; ++It)
		{
			AActor* Candidate = *It;
			if (!Candidate) continue;
			TArray<USkeletalMeshComponent*> Meshes;
			Candidate->GetComponents<USkeletalMeshComponent>(Meshes);
			for (USkeletalMeshComponent* Mesh : Meshes)
				if (Mesh && Mesh->GetBoneIndex(FName(TEXT("J_Bip_C_Hips"))) != INDEX_NONE) return Candidate;
		}
	}
	return Owner;
}

void UVrmSpeechOverlayComponent::UpdateBlinkAndMouth(float DeltaTime)
{
	USkeletalMeshComponent* Mesh = FindVrmMesh();
	if (!Mesh) return;

	const bool bSpeaking = SpeakingTimeRemaining > 0.0f;

	// Auto-reset expression back to neutral after speech/hold finishes (matches Web main.js audio.onended)
	if (ExpressionHoldTimerSec > 0.0f && !bSpeaking)
	{
		ExpressionHoldTimerSec = FMath::Max(0.0f, ExpressionHoldTimerSec - DeltaTime);
		if (ExpressionHoldTimerSec <= 0.0f)
		{
			TargetExpressionWeight = 0.0f;
		}
	}

	// 1. Unconscious Autonomous Blinking (single Fcl_EYE_Close morph only, matching Web PoseMixer.js)
	BlinkTimer -= DeltaTime;
	if (BlinkTimer <= 0.0f && BlinkProgress < 0.0f)
	{
		BlinkProgress = 0.0f;
		BlinkTimer = FMath::FRandRange(2.5f, 5.0f);
	}
	float BlinkVal = 0.0f;
	if (BlinkProgress >= 0.0f)
	{
		BlinkProgress += DeltaTime / 0.155f;
		if (BlinkProgress >= 1.0f)
		{
			BlinkProgress = -1.0f;
			BlinkVal = 0.0f;
		}
		else
		{
			BlinkVal = FMath::Sin(PI * BlinkProgress);
		}
	}

	// 2. Web PoseMixer.js Lip-Sync (soft aa/ih/ou sine envelope modulated by WAV energy)
	float TargetVowelWeights[5] = { 0.0f, 0.0f, 0.0f, 0.0f, 0.0f };
	float CurrentAmplitude = 0.0f;
	float CurrentEmphasis = 0.0f;

	if (bSpeaking)
	{
		SpeakingTimeRemaining = FMath::Max(0.0f, SpeakingTimeRemaining - DeltaTime);
		SpeakingElapsedSec += DeltaTime;
		if (SpeakingTimeRemaining <= 0.0f)
		{
			TargetExpressionWeight = 0.0f;
		}

		if (WavAmplitudeFrames.Num() > 0)
		{
			const int32 FrameIdx = FMath::Clamp(FMath::FloorToInt(SpeakingElapsedSec * 60.0f), 0, WavAmplitudeFrames.Num() - 1);
			CurrentAmplitude = WavAmplitudeFrames[FrameIdx];
		}
		else
		{
			CurrentAmplitude = 0.35f + 0.35f * FMath::Abs(FMath::Sin(SpeakingElapsedSec * 8.0f));
		}

		CurrentEmphasis = FMath::Clamp((CurrentAmplitude - PrevSpeechAmplitude) * 4.0f + CurrentAmplitude * 0.3f, 0.0f, 1.0f);
		PrevSpeechAmplitude = FMath::Lerp(PrevSpeechAmplitude, CurrentAmplitude, 1.0f - FMath::Exp(-15.0f * DeltaTime));

		if (CurrentAmplitude > 0.07f)
		{
			// Exact Web PoseMixer.js (lines 119-124) formula scaled to gentle anime mouth range
			const float NowMs = SpeakingElapsedSec * 1000.0f;
			const float Energy = FMath::Clamp(CurrentAmplitude * 0.85f, 0.12f, 0.85f);
			TargetVowelWeights[0] = FMath::Clamp((0.16f + 0.28f * FMath::Abs(FMath::Sin(NowMs * 0.014f))) * Energy, 0.0f, 0.44f); // A
			TargetVowelWeights[1] = FMath::Clamp(0.14f * FMath::Max(0.0f, FMath::Sin(NowMs * 0.019f + 1.1f)) * Energy, 0.0f, 0.22f); // I
			TargetVowelWeights[2] = FMath::Clamp(0.12f * FMath::Max(0.0f, FMath::Cos(NowMs * 0.011f + 0.5f)) * Energy, 0.0f, 0.20f); // U
		}
	}
	else
	{
		PrevSpeechAmplitude = 0.0f;
	}

	const TCHAR* VowelMorphs[5] = { TEXT("Fcl_MTH_A"), TEXT("Fcl_MTH_I"), TEXT("Fcl_MTH_U"), TEXT("Fcl_MTH_E"), TEXT("Fcl_MTH_O") };
	const float LipSmooth = 1.0f - FMath::Exp(-16.0f * DeltaTime);
	float TotalVowelOpen = 0.0f;
	for (int32 Index = 0; Index < 5; ++Index)
	{
		SmoothedVowelWeights[Index] = FMath::Lerp(SmoothedVowelWeights[Index], TargetVowelWeights[Index], LipSmooth);
		Mesh->SetMorphTarget(FName(VowelMorphs[Index]), SmoothedVowelWeights[Index]);
		TotalVowelOpen += SmoothedVowelWeights[Index];
	}

	// 3. Gentle Separated Facial Expression (Never use Fcl_ALL_Joy which squishes eyelids & stretches mouth!)
	CurrentExpressionWeight = FMath::Lerp(CurrentExpressionWeight, TargetExpressionWeight, 1.0f - FMath::Exp(-7.0f * DeltaTime));

	for (const TCHAR* Name : {
		TEXT("Fcl_ALL_Neutral"), TEXT("Fcl_ALL_Angry"), TEXT("Fcl_ALL_Fun"),
		TEXT("Fcl_ALL_Joy"), TEXT("Fcl_ALL_Sorrow"), TEXT("Fcl_ALL_Surprised"),
		TEXT("Fcl_BRW_Angry"), TEXT("Fcl_BRW_Fun"), TEXT("Fcl_BRW_Joy"), TEXT("Fcl_BRW_Sorrow"), TEXT("Fcl_BRW_Surprised"),
		TEXT("Fcl_EYE_Angry"), TEXT("Fcl_EYE_Fun"), TEXT("Fcl_EYE_Joy"), TEXT("Fcl_EYE_Sorrow"), TEXT("Fcl_EYE_Surprised"),
		TEXT("Fcl_MTH_Angry"), TEXT("Fcl_MTH_Fun"), TEXT("Fcl_MTH_Joy"), TEXT("Fcl_MTH_Sorrow"), TEXT("Fcl_MTH_Surprised"),
		TEXT("Fcl_EYE_Close_L"), TEXT("Fcl_EYE_Close_R") })
	{
		Mesh->SetMorphTarget(FName(Name), 0.0f);
	}

	// Fade out emotion mouth morph whenever lip-sync opens the mouth so two mouth morphs NEVER add together
	const float MouthEmotionGate = FMath::Clamp(1.0f - TotalVowelOpen * 2.2f, 0.0f, 1.0f);
	// Fade out emotion eye morph during blinks so eyelids never clip
	const float EyeEmotionGate = FMath::Clamp(1.0f - BlinkVal * 1.2f, 0.0f, 1.0f);

	if (CurrentExpressionWeight > 0.005f)
	{
		if (CurrentExpression == TEXT("happy") || CurrentExpression == TEXT("joy") || CurrentExpression == TEXT("fun") || CurrentExpression == TEXT("relaxed"))
		{
			Mesh->SetMorphTarget(FName(TEXT("Fcl_BRW_Fun")), CurrentExpressionWeight * 0.75f);
			Mesh->SetMorphTarget(FName(TEXT("Fcl_EYE_Fun")), CurrentExpressionWeight * 0.45f * EyeEmotionGate);
			Mesh->SetMorphTarget(FName(TEXT("Fcl_MTH_Fun")), CurrentExpressionWeight * 0.70f * MouthEmotionGate);
		}
		else if (CurrentExpression == TEXT("surprised") || CurrentExpression == TEXT("surprise"))
		{
			Mesh->SetMorphTarget(FName(TEXT("Fcl_BRW_Surprised")), CurrentExpressionWeight * 0.75f);
			Mesh->SetMorphTarget(FName(TEXT("Fcl_EYE_Surprised")), CurrentExpressionWeight * 0.50f * EyeEmotionGate);
			Mesh->SetMorphTarget(FName(TEXT("Fcl_MTH_Surprised")), CurrentExpressionWeight * 0.45f * MouthEmotionGate);
		}
		else if (CurrentExpression == TEXT("sad") || CurrentExpression == TEXT("sorrow"))
		{
			Mesh->SetMorphTarget(FName(TEXT("Fcl_BRW_Sorrow")), CurrentExpressionWeight * 0.80f);
			Mesh->SetMorphTarget(FName(TEXT("Fcl_EYE_Sorrow")), CurrentExpressionWeight * 0.50f * EyeEmotionGate);
			Mesh->SetMorphTarget(FName(TEXT("Fcl_MTH_Sorrow")), CurrentExpressionWeight * 0.50f * MouthEmotionGate);
		}
		else if (CurrentExpression == TEXT("angry"))
		{
			Mesh->SetMorphTarget(FName(TEXT("Fcl_BRW_Angry")), CurrentExpressionWeight * 0.75f);
			Mesh->SetMorphTarget(FName(TEXT("Fcl_EYE_Angry")), CurrentExpressionWeight * 0.45f * EyeEmotionGate);
			Mesh->SetMorphTarget(FName(TEXT("Fcl_MTH_Angry")), CurrentExpressionWeight * 0.45f * MouthEmotionGate);
		}
	}

	Mesh->SetMorphTarget(FName(TEXT("Fcl_EYE_Close")), BlinkVal);

	if (UVrmSpeechAnimInstance* VrmAnim = EnsureVrmAnimInstance())
	{
		VrmAnim->SetSpeechAcousticState(bSpeaking, CurrentAmplitude, CurrentEmphasis, SpeakingElapsedSec);
	}
}
