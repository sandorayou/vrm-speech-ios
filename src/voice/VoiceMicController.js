/**
 * Real-time hands-free Voice Activity Detection (VAD) + MediaRecorder + /api/stt controller.
 * Works reliably in all modern browsers including Antigravity's built-in Chromium, Edge, Chrome, and Firefox
 * without depending on Google Chrome's proprietary webkitSpeechRecognition cloud endpoint.
 */
export class VoiceMicController {
  constructor({ onTranscript, onAudioUtterance, onStatus, onListeningChange, onSpeechStart, isBusy } = {}) {
    this.onTranscript = onTranscript;
    this.onAudioUtterance = onAudioUtterance;
    this.onStatus = onStatus;
    this.onListeningChange = onListeningChange;
    this.onSpeechStart = onSpeechStart;
    this.isBusy = isBusy || (() => false);

    this.active = false;
    this.pausedForTts = false;
    this.transcribing = false;

    this.stream = null;
    this.audioCtx = null;
    this.analyser = null;
    this.timeData = null;
    this.rafId = null;

    this.recorder = null;
    this.chunks = [];
    this.isSpeaking = false;
    this.speechStartedAt = 0;
    this.lastVoiceAt = 0;
    this.voicedFrameCount = 0;
    this.peakRms = 0;
    this.noiseFloor = 0.014;
    this.resumeTimer = null;
  }

  async start() {
    if (this.active) return true;
    if (!navigator.mediaDevices?.getUserMedia) {
      this.onStatus?.("このブラウザはマイク入力に対応していません。");
      return false;
    }
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        },
        video: false
      });
    } catch (err) {
      this.onStatus?.(`マイクの許可が得られませんでした: ${err.message}`);
      return false;
    }

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    this.audioCtx = new AudioCtx();
    if (this.audioCtx.state === "suspended") {
      try { await this.audioCtx.resume(); } catch {}
    }
    const source = this.audioCtx.createMediaStreamSource(this.stream);
    this.analyser = this.audioCtx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.timeData = new Float32Array(this.analyser.fftSize);
    source.connect(this.analyser);

    this.active = true;
    this.pausedForTts = false;
    this.isSpeaking = false;
    this.noiseFloor = 0.012;
    this.onListeningChange?.(true, "waiting");
    this.onStatus?.("🎙️ マイクON：そのまま話しかけてください…");
    this._loop();
    return true;
  }

  stop() {
    this.active = false;
    this.pausedForTts = false;
    this.isSpeaking = false;
    clearTimeout(this.resumeTimer);
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this._abortRecorder();
    if (this.stream) {
      for (const t of this.stream.getTracks()) {
        try { t.stop(); } catch {}
      }
      this.stream = null;
    }
    if (this.audioCtx) {
      try { void this.audioCtx.close(); } catch {}
      this.audioCtx = null;
    }
    this.analyser = null;
    this.onListeningChange?.(false, "off");
    this.onStatus?.("音声入力をオフにしました。");
  }

  pauseForTts() {
    if (!this.active) return;
    this.pausedForTts = true;
    clearTimeout(this.resumeTimer);
    if (this.isSpeaking) {
      this.isSpeaking = false;
      this._abortRecorder();
    }
    this.onListeningChange?.(true, "paused");
  }

  resumeAfterTts() {
    if (!this.active) return;
    clearTimeout(this.resumeTimer);
    const waitQuiet = () => {
      if (!this.active) return;
      if (this.isBusy()) {
        this.resumeTimer = setTimeout(waitQuiet, 220);
        return;
      }
      this.pausedForTts = false;
      this.isSpeaking = false;
      this.onListeningChange?.(true, "waiting");
      this.onStatus?.("🎙️ 待機中：続けて話しかけてください…");
    };
    this.resumeTimer = setTimeout(waitQuiet, 320);
  }

  _pickMimeType() {
    const candidates = [
      "audio/webm;codecs=opus",
      "audio/webm",
      "audio/mp4",
      "audio/ogg;codecs=opus"
    ];
    if (typeof MediaRecorder === "undefined") return "";
    return candidates.find(m => MediaRecorder.isTypeSupported(m)) || "";
  }

  _startRecording() {
    if (!this.stream || this.recorder) return;
    const mimeType = this._pickMimeType();
    try {
      this.chunks = [];
      this.recorder = mimeType
        ? new MediaRecorder(this.stream, { mimeType })
        : new MediaRecorder(this.stream);
      this.recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) this.chunks.push(e.data);
      };
      this.recorder.start(120);
    } catch (err) {
      this.recorder = null;
      this.onStatus?.(`録音開始エラー: ${err.message}`);
    }
  }

  _abortRecorder() {
    if (!this.recorder) return;
    const rec = this.recorder;
    this.recorder = null;
    this.chunks = [];
    try {
      rec.ondataavailable = null;
      rec.onstop = null;
      if (rec.state !== "inactive") rec.stop();
    } catch {}
  }

  _finishRecordingAndTranscribe() {
    if (!this.recorder) return;
    const rec = this.recorder;
    this.recorder = null;
    const mimeType = rec.mimeType || "audio/webm";

    rec.onstop = async () => {
      const blobs = this.chunks.slice();
      this.chunks = [];
      if (!blobs.length || !this.active) return;
      const blob = new Blob(blobs, { type: mimeType });
      if (blob.size < 2400) return; // Ignore tiny click/silence

      this.transcribing = true;
      try {
        const base64 = await this._blobToBase64(blob);
        if (this.onAudioUtterance) {
          // 1-hop direct audio-to-reply streaming (no separate "認識中…" round-trip!)
          this.onListeningChange?.(true, "paused");
          await this.onAudioUtterance({ audioBase64: base64, mimeType });
        } else {
          this.onListeningChange?.(true, "transcribing");
          this.onStatus?.("📝 音声を認識中…");
          const resp = await fetch("/api/stt", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ audioBase64: base64, mimeType })
          });
          const data = await resp.json();
          if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
          const text = String(data.text || "").trim();
          if (text && this.active && !this.pausedForTts) {
            this.onTranscript?.(text);
          } else if (this.active && !this.pausedForTts) {
            this.onListeningChange?.(true, "waiting");
            this.onStatus?.("🎙️ 待機中：そのまま話しかけてください…");
          }
        }
      } catch (err) {
        if (this.active) {
          this.onStatus?.(`音声エラー: ${err.message}`);
          this.onListeningChange?.(true, "waiting");
        }
      } finally {
        this.transcribing = false;
        if (this.active && !this.pausedForTts && !this.isBusy()) {
          this.onListeningChange?.(true, "waiting");
        }
      }
    };

    try {
      if (rec.state !== "inactive") rec.stop();
    } catch {}
  }

  _blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const result = String(reader.result || "");
        const idx = result.indexOf(",");
        resolve(idx >= 0 ? result.slice(idx + 1) : result);
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }

  _loop() {
    if (!this.active) return;
    this.rafId = requestAnimationFrame(() => this._loop());
    if (!this.analyser || !this.timeData) return;
    if (this.pausedForTts || this.transcribing || this.isBusy()) return;

    this.analyser.getFloatTimeDomainData(this.timeData);
    let sum = 0;
    for (let i = 0; i < this.timeData.length; i++) {
      const v = this.timeData[i];
      sum += v * v;
    }
    const rms = Math.sqrt(sum / this.timeData.length);
    const now = performance.now();

    // Adaptive noise floor when idle
    if (!this.isSpeaking) {
      this.noiseFloor = this.noiseFloor * 0.96 + Math.min(rms, 0.04) * 0.04;
    }
    const startThreshold = Math.max(0.030, this.noiseFloor * 2.8);
    const keepThreshold = Math.max(0.020, this.noiseFloor * 1.9);

    if (!this.isSpeaking) {
      if (rms > startThreshold) {
        this.isSpeaking = true;
        this.speechStartedAt = now;
        this.lastVoiceAt = now;
        this.voicedFrameCount = 1;
        this.peakRms = rms;
        this._startRecording();
        this.onListeningChange?.(true, "speaking");
        this.onStatus?.("🗣️ 聞き取り中…");
        this.onSpeechStart?.();
      }
    } else {
      if (rms > this.peakRms) this.peakRms = rms;
      if (rms > keepThreshold) {
        this.lastVoiceAt = now;
        this.voicedFrameCount++;
      }
      const speechMs = now - this.speechStartedAt;
      const silenceMs = now - this.lastVoiceAt;
      const isRealVoice = this.voicedFrameCount >= 8 && this.peakRms >= Math.max(0.034, this.noiseFloor * 3.0);
      // Snappy 420ms end-of-speech turn-taking (or cap at 12s continuous speech)
      if ((silenceMs >= 420 && speechMs >= 320 && isRealVoice) || speechMs >= 12000) {
        this.isSpeaking = false;
        this._finishRecordingAndTranscribe();
      } else if (silenceMs >= 420) {
        // Brief noise/click/room hum — discard without calling server
        this.isSpeaking = false;
        this._abortRecorder();
        this.onListeningChange?.(true, "waiting");
        this.onStatus?.("🎙️ 待機中：そのまま話しかけてください…");
      }
    }
  }
}
