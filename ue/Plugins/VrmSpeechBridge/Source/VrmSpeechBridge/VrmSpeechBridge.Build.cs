using UnrealBuildTool;

public class VrmSpeechBridge : ModuleRules
{
	public VrmSpeechBridge(ReadOnlyTargetRules Target) : base(Target)
	{
		PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;
		PublicDependencyModuleNames.AddRange(new string[] {
			"Core", "CoreUObject", "Engine", "HTTP", "Json", "JsonUtilities", "Slate", "SlateCore", "MediaAssets"
		});
	}
}
