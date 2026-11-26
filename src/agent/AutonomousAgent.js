import { ActionProtocol } from "../body/ActionProtocol.js";
import { generateDirectBrowserAutonomousPlan } from "./DirectGeminiClient.js";
import * as THREE from "three";

export class AutonomousAgent {
  constructor(options = {}) {
    this.scheduler = options.scheduler;
    this.worldState = options.worldState;
    this.rig = options.rig;
    this.isPlanning = false;
    this.autoLoopEnabled = false;
    this.lastPlanTime = 0;
    this.planIntervalMs = 8000; // 自発行動の落ち着いたインターバル
    this.lastUserInteractionAt = performance.now();
    this.lastSpontaneousSpeechAt = -Infinity;
    this.silenceAfterIdleMs = 30000; // 30秒無反応なら以降は話しかけない
    this.minSpeechCooldownMs = 15000; // 自発発話は最低15秒間隔（話題提供程度）
    this.conversationSuspended = false;
    this.planRequestVersion = 0;
    this.autonomyGeneration = 0;
    this.pendingPlanTimer = null;
    this.onSpeech = options.onSpeech || null;
    this.onStatus = options.onStatus || null;
    this.getEngine = options.getEngine || (() => "fast");
    this.getHistory = options.getHistory || (() => []);
    this.getListener = options.getListener || (() => null);
    this.prepareSpeech = options.prepareSpeech || null;
    this.recentPlanSummaries = [];
    this.lastUnreachableReport = null;
    this.planCompletionWaiters = new Map();
    this.completedPlanIds = new Set();
    this.pendingPlannedPlan = null;
    this.refinementInFlight = false;

    if (this.scheduler) {
      this.scheduler.onPlanCompleted = (plan) => {
        this.completedPlanIds.add(plan?.planId);
        this.planCompletionWaiters.get(plan?.planId)?.({ completed: true, plan });
        this.planCompletionWaiters.delete(plan?.planId);
        if (plan?.intent === "listening_acknowledgement") return;
        this.recentPlanSummaries.push({
          intent: String(plan?.intent || "").slice(0, 180),
          speech: Array.isArray(plan?.speech)
            ? plan.speech.map(line => String(line?.text || "").slice(0, 180)).filter(Boolean).slice(0, 3)
            : [],
          parts: Array.isArray(plan?.tracks)
            ? [...new Set(plan.tracks.map(track => track?.part).filter(Boolean))].slice(0, 12)
            : []
        });
        if (this.recentPlanSummaries.length > 6) this.recentPlanSummaries.shift();
        if (this.onStatus) this.onStatus(`行動完了: ${plan.intent || plan.planId}`);
        if (this.autoLoopEnabled) {
          if (this.pendingPlannedPlan && !this.conversationSuspended) {
            if (this._isIdleExpired()) {
              this._releasePlanSpeech(this.pendingPlannedPlan.plan);
              this.pendingPlannedPlan = null;
              if (this.onStatus) this.onStatus("30秒間反応がないため自律動作を一時休止しています");
              return;
            }
            const next = this.pendingPlannedPlan;
            this.pendingPlannedPlan = null;
            clearTimeout(this.pendingPlanTimer);
            this.pendingPlanTimer = null;
            if (!this._shouldAllowSpontaneousSpeech()) {
              this._releasePlanSpeech(next.plan);
              next.plan.speech = [];
            }
            this._enqueuePlan(next.plan, next.source, next.engine);
            return;
          }
          // Do not flood the conversation with successive local fallback
          // utterances while the real AI plan is still being generated.
          // The avatar can return to its idle breathing pose until the
          // refinement arrives; _prepareNextAiPlan schedules a retry on failure.
          if (this.refinementInFlight) {
            if (this.onStatus) this.onStatus("AIが次の自律動作を準備中です…");
            return;
          }
          // Keep a short pause after each action while honoring the minimum
          // interval between spontaneous plans.
          const elapsedMs = performance.now() - this.lastPlanTime;
          this._schedulePlan(Math.max(1200, this.planIntervalMs - elapsedMs), "action_completed");
        }
      };

      this.scheduler.onSpeechTrigger = (speech) => {
        if (this.onSpeech) {
          return this.onSpeech(speech.text, speech.expression, speech);
        }
      };
    }
  }

  setRig(rig) {
    this.rig = rig;
  }

  markUserInteraction() {
    this.lastUserInteractionAt = performance.now();
    if (this.autoLoopEnabled && !this.conversationSuspended && !this.isPlanning && !this.scheduler?.currentPlan) {
      this._schedulePlan(1200, "user_interaction_resumed");
    }
  }

  _isIdleExpired(now = performance.now()) {
    return (now - this.lastUserInteractionAt) > this.silenceAfterIdleMs;
  }

  _shouldAllowSpontaneousSpeech(now = performance.now()) {
    const withinUserWindow = !this._isIdleExpired(now);
    const cooldownElapsed = (now - this.lastSpontaneousSpeechAt) >= this.minSpeechCooldownMs;
    return withinUserWindow && cooldownElapsed;
  }

  _schedulePlan(delayMs, reason) {
    if (!this.autoLoopEnabled || this.conversationSuspended) return;
    if (this._isIdleExpired()) {
      if (this.onStatus) this.onStatus("30秒間反応がないため自律動作を一時休止しています");
      return;
    }
    clearTimeout(this.pendingPlanTimer);
    this.pendingPlanTimer = setTimeout(() => {
      this.pendingPlanTimer = null;
      this.requestPlan(reason);
    }, Math.max(0, delayMs));
  }

  setWorldState(ws) {
    this.worldState = ws;
  }

  setScheduler(sch) {
    this.scheduler = sch;
  }

  _releasePlanSpeech(plan) {
    for (const speech of plan?.speech || []) {
      if (!speech?.audioUrl) continue;
      URL.revokeObjectURL(speech.audioUrl);
      speech.audioUrl = null;
    }
  }

  _enqueuePlan(plan, source, engine) {
    const state = this.worldState.capture({
      lastResult: this.lastUnreachableReport ? "unreachable" : "success",
      lastUnreachableReport: this.lastUnreachableReport
    });
    const initialPositions = {};
    const root = this.rig.avatar?.scene;
    if (state.avatar.root?.position) initialPositions.root = state.avatar.root.position;
    const initialLandmarks = {
      rightHand: "rightHand", leftHand: "leftHand",
      rightElbowHint: "rightElbow", leftElbowHint: "leftElbow"
    };
    for (const [part, landmark] of Object.entries(initialLandmarks)) {
      const position = state.avatar.landmarksWorld?.[landmark];
      if (!position) continue;
      const local = root ? root.worldToLocal(new THREE.Vector3().fromArray(position)) : null;
      initialPositions[part] = local ? local.toArray() : position;
    }
    for (const name of ["headTop"]) {
      const position = state.avatar.landmarksWorld?.[name];
      if (!position) continue;
      const local = root ? root.worldToLocal(new THREE.Vector3().fromArray(position)) : null;
      initialPositions[`landmark:${name}`] = local ? local.toArray() : position;
    }
    const initialRotations = {};
    for (const part of ["hips", "chest", "head", "leftWrist", "rightWrist"]) {
      const boneName = part === "leftWrist" ? "leftHand" : part === "rightWrist" ? "rightHand" : part;
      const bone = this.rig.getBone(boneName);
      if (!bone) continue;
      const relative = this.rig.getRestRotation(boneName).invert().multiply(bone.quaternion.clone());
      const euler = new THREE.Euler().setFromQuaternion(relative, "YXZ");
      initialRotations[part] = [euler.x, euler.y, euler.z];
    }
    this.scheduler.enqueue(plan, performance.now() / 1000, initialPositions, initialRotations, state.avatar.root?.yawRad ?? 0);
    this.lastPlanTime = performance.now();
    if (Array.isArray(plan?.speech) && plan.speech.some(s => s?.text)) {
      this.lastSpontaneousSpeechAt = this.lastPlanTime;
    }
    this.lastUnreachableReport = null;
    if (this.onStatus) {
      const sourceLabel = source === "fallback" ? "ローカル候補"
        : source === "agentapi-fallback" ? "Fast Agent fallback" : `${engine} AI`;
      this.onStatus(`実行中 (${sourceLabel}): ${plan.intent || plan.planId}`);
    }
  }

  async _prepareNextAiPlan(payload, state, engine, generation) {
    this.refinementInFlight = true;
    try {
      const res = await fetch("/api/agent/plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok || !data.plan || data.source === "fallback") return;
      if (generation !== this.autonomyGeneration || !this.autoLoopEnabled || this.conversationSuspended) {
        this._releasePlanSpeech(data.plan);
        return;
      }
      const validation = ActionProtocol.validate(data.plan, state);
      if (!validation.ok) {
        this._releasePlanSpeech(data.plan);
        console.warn("[AutonomousAgent] Background action plan validation failed:", validation.reason);
        return;
      }
      if (this.prepareSpeech && validation.plan.speech.length) {
        await Promise.all(validation.plan.speech.map(async speech => {
          try {
            const asset = await this.prepareSpeech(speech);
            if (asset?.audioUrl) speech.audioUrl = asset.audioUrl;
            if (Number.isFinite(asset?.durationSec) && asset.durationSec > 0) speech.durationSec = asset.durationSec;
          } catch (error) {
            console.warn("Background action speech prefetch failed:", error);
          }
        }));
        const speechEnd = validation.plan.speech.reduce((end, speech) =>
          Math.max(end, speech.startSec + (speech.durationSec || 0) + 0.15), 0);
        validation.plan.durationSec = Math.min(60, Math.max(validation.plan.durationSec, speechEnd));
      }
      if (generation !== this.autonomyGeneration || !this.autoLoopEnabled || this.conversationSuspended) {
        this._releasePlanSpeech(validation.plan);
        return;
      }
      this.pendingPlannedPlan = { plan: validation.plan, source: data.source, engine };
      if (this.onStatus) this.onStatus(`次のAI動作を準備しました: ${validation.plan.intent || validation.plan.planId}`);
      if (!this.scheduler?.currentPlan) {
        this.pendingPlannedPlan = null;
        clearTimeout(this.pendingPlanTimer);
        this.pendingPlanTimer = null;
        this._enqueuePlan(validation.plan, data.source, engine);
      }
    } catch (error) {
      console.warn("[AutonomousAgent] Background AI planning failed:", error);
    } finally {
      this.refinementInFlight = false;
      if (this.autoLoopEnabled && !this.conversationSuspended
        && !this.scheduler?.currentPlan && !this.pendingPlannedPlan && !this.pendingPlanTimer) {
        this._schedulePlan(1200, "ai_plan_retry");
      }
    }
  }

  waitForPlanCompletion(planId, timeoutMs = 35000) {
    if (this.completedPlanIds.has(planId)) return Promise.resolve({ completed: true });
    if (this.scheduler?.currentPlan?.planId !== planId) return Promise.resolve({ completed: false, cancelled: true });
    const durationMs = ((this.scheduler?.currentPlan?.durationSec || 5) * 1000) + 6000;
    const limitMs = Math.max(timeoutMs, durationMs);
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        if (this.planCompletionWaiters.has(planId)) {
          this.planCompletionWaiters.delete(planId);
          resolve({ completed: true, timedOut: true });
        }
      }, limitMs);
      this.planCompletionWaiters.set(planId, (result) => {
        clearTimeout(timer);
        resolve(result);
      });
    });
  }

  cancelPlanWaiters() {
    for (const resolve of this.planCompletionWaiters.values()) resolve({ completed: false, cancelled: true });
    this.planCompletionWaiters.clear();
  }

  setAutoLoop(enabled) {
    this.autoLoopEnabled = enabled;
    if (!enabled) {
      this.planRequestVersion++;
      this.autonomyGeneration++;
      this.isPlanning = false;
      clearTimeout(this.pendingPlanTimer);
      this.pendingPlanTimer = null;
      this._releasePlanSpeech(this.pendingPlannedPlan?.plan);
      this.pendingPlannedPlan = null;
      return;
    }
    // If an action is already running or a plan is in flight, let it finish
    // and start the loop from onPlanCompleted instead of replacing it.
    if (!this.isPlanning && !this.scheduler?.currentPlan) {
      this.requestPlan("autonomy_started");
    }
  }

  suspendForConversation() {
    this.conversationSuspended = true;
    this.planRequestVersion++;
    this.autonomyGeneration++;
    this.isPlanning = false;
    clearTimeout(this.pendingPlanTimer);
    this.pendingPlanTimer = null;
    this._releasePlanSpeech(this.pendingPlannedPlan?.plan);
    this.pendingPlannedPlan = null;
  }

  resumeAfterConversation() {
    this.conversationSuspended = false;
    if (this.autoLoopEnabled && !this.scheduler?.currentPlan) {
      this.requestPlan("conversation_ended");
    }
  }

  async requestPlan(reason = "spontaneous", userText = null, engine = null, history = null, conversationReply = null) {
    const allowSuspendedConversation = reason === "user_conversation";
    if (this.isPlanning || (this.conversationSuspended && !allowSuspendedConversation)) return;
    if (!this.worldState || !this.rig) return;

    const selectedEngine = engine || this.getEngine();
    const selectedHistory = history || this.getHistory();
    const requestVersion = ++this.planRequestVersion;

    this.isPlanning = true;
    if (this.onStatus) this.onStatus(`AIが行動を思考中 (${reason})...`);

    try {
      const state = this.worldState.capture({
        reason,
        userText,
        lastResult: this.lastUnreachableReport ? "unreachable" : "success",
        lastUnreachableReport: this.lastUnreachableReport
      });

      const allowSpeech = allowSuspendedConversation ? true : this._shouldAllowSpontaneousSpeech();
      const requestPayload = {
        state,
        reason,
        userText,
        conversationReply,
        allowSpeech,
        engine: selectedEngine,
        history: Array.isArray(selectedHistory) ? selectedHistory.slice(-8) : [],
        listener: this.getListener(),
        recentPlans: this.recentPlanSummaries.slice(-4)
      };
      const quickStart = this.autoLoopEnabled && !allowSuspendedConversation;
      let data = null;
      try {
        const res = await fetch("/api/agent/plan", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...requestPayload, ...(quickStart ? { quick: true } : {}) })
        });
        if (res.ok) data = await res.json().catch(() => null);
      } catch {}
      if (!data || !data.ok || !data.plan) {
        data = await generateDirectBrowserAutonomousPlan(requestPayload);
      }
      if (requestVersion !== this.planRequestVersion || (this.conversationSuspended && !allowSuspendedConversation)) return null;
      if (!data.ok || !data.plan) {
        throw new Error(data.error || "No plan returned from agent");
      }

      const validation = ActionProtocol.validate(data.plan, state);
      if (!validation.ok) {
        console.warn("[AutonomousAgent] ActionPlan validation failed:", validation.reason, data.plan);
        if (this.onStatus) this.onStatus(`動作計画の検証エラー: ${validation.reason}`);
        this._schedulePlan(this.planIntervalMs, "plan_validation_retry");
        return null;
      }

      if (this.prepareSpeech && validation.plan.speech.length) {
        let nextSpeechIndex = 0;
        const prepareWorker = async () => {
          while (nextSpeechIndex < validation.plan.speech.length) {
            const index = nextSpeechIndex++;
            const speech = validation.plan.speech[index];
            try {
              const asset = await this.prepareSpeech(speech);
              if (asset?.audioUrl) speech.audioUrl = asset.audioUrl;
              if (Number.isFinite(asset?.durationSec) && asset.durationSec > 0) speech.durationSec = asset.durationSec;
            } catch (error) {
              console.warn("ActionPlan speech prefetch failed; using estimated timing:", error);
            }
          }
        };
        await Promise.all(Array.from({ length: Math.min(2, validation.plan.speech.length) }, prepareWorker));
        if (requestVersion !== this.planRequestVersion || (this.conversationSuspended && !allowSuspendedConversation)) {
          for (const speech of validation.plan.speech) if (speech.audioUrl) URL.revokeObjectURL(speech.audioUrl);
          return null;
        }
        const actualSpeechEnd = validation.plan.speech.reduce((end, speech) =>
          Math.max(end, speech.startSec + (speech.durationSec || 0) + 0.15), 0);
        validation.plan.durationSec = Math.min(60, Math.max(validation.plan.durationSec, actualSpeechEnd));
      }

      this._enqueuePlan(validation.plan, data.source, selectedEngine);
      if (quickStart && !this.refinementInFlight) {
        void this._prepareNextAiPlan({
          ...requestPayload,
          allowSpeech: this._shouldAllowSpontaneousSpeech(performance.now() + 8000),
          background: true
        }, state, selectedEngine, this.autonomyGeneration);
      }
      return validation.plan;
    } catch (err) {
      if (requestVersion !== this.planRequestVersion || (this.conversationSuspended && !allowSuspendedConversation)) return null;
      console.error("[AutonomousAgent] Planning error:", err);
      if (this.onStatus) this.onStatus(`自律思考エラー: ${err.message}`);
      this._schedulePlan(this.planIntervalMs, "planning_retry");
      return null;
    } finally {
      if (requestVersion === this.planRequestVersion) this.isPlanning = false;
    }
  }
}
