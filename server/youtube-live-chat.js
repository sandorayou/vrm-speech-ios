const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function extractVideoId(input) {
  const s = String(input || "").trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(s)) return s;
  const m = s.match(/(?:v=|\/live\/|youtu\.be\/|\/embed\/)([a-zA-Z0-9_-]{11})/);
  return m ? m[1] : "";
}

export class YouTubeLiveChatBridge {
  constructor() {
    this.connected = false;
    this.videoId = "";
    this.title = "";
    this.apiKey = "";
    this.clientVersion = "2.20260101.00.00";
    this.continuation = "";
    this.pollTimer = null;
    this.lastError = "";
    this.seenIds = new Set();
    this.comments = []; // ring buffer of recent comments (max 100)
    this.seq = 0;
  }

  getStatus(sinceSeq = 0) {
    const unread = this.comments.filter(c => c.seq > sinceSeq);
    return {
      connected: this.connected,
      videoId: this.videoId,
      title: this.title,
      lastError: this.lastError,
      latestSeq: this.seq,
      comments: unread
    };
  }

  pushComment({ id, author, text, superchat = "", source = "youtube" }) {
    const cleanText = String(text || "").trim();
    if (!cleanText) return null;
    const dedupeId = id || `${source}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    if (this.seenIds.has(dedupeId)) return null;
    this.seenIds.add(dedupeId);
    if (this.seenIds.size > 600) {
      const first = this.seenIds.values().next().value;
      this.seenIds.delete(first);
    }
    const item = {
      seq: ++this.seq,
      id: dedupeId,
      author: String(author || "視聴者").trim().slice(0, 40),
      text: cleanText.slice(0, 300),
      superchat: String(superchat || "").trim(),
      source,
      timestamp: Date.now()
    };
    this.comments.push(item);
    if (this.comments.length > 100) this.comments.shift();
    return item;
  }

  async connect(urlOrId) {
    this.disconnect();
    const videoId = extractVideoId(urlOrId);
    if (!videoId) {
      throw new Error("有効なYouTubeライブのURLまたは11文字の動画IDを入力してください。");
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    try {
      const watchUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&hl=ja`;
      const resp = await fetch(watchUrl, {
        headers: { "User-Agent": USER_AGENT, "Accept-Language": "ja,en-US;q=0.9" },
        signal: controller.signal
      });
      if (!resp.ok) throw new Error(`YouTube HTTP ${resp.status}`);
      const html = await resp.text();

      const keyMatch = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/);
      const verMatch = html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/);
      const titleMatch = html.match(/<title>([^<]+)<\/title>/i);
      const contMatch = html.match(/"liveChatRenderer"[\s\S]{0,1200}?"continuation":"([^"]+)"/)
        || html.match(/"reloadContinuationData":\{"continuation":"([^"]+)"/)
        || html.match(/"invalidationContinuationData":\{[^}]*"continuation":"([^"]+)"/);

      if (!keyMatch || !contMatch) {
        throw new Error("この動画のライブチャットが見つかりません（配信中でないかチャット無効です）。");
      }

      this.videoId = videoId;
      this.title = (titleMatch?.[1] || videoId).replace(/\s*-\s*YouTube\s*$/i, "").trim();
      this.apiKey = keyMatch[1];
      this.clientVersion = verMatch?.[1] || this.clientVersion;
      this.continuation = contMatch[1];
      this.connected = true;
      this.lastError = "";

      // Prime initial batch without replaying ancient history
      await this._pollOnce(true);
      this._schedulePoll(3200);
      return this.getStatus(this.seq);
    } finally {
      clearTimeout(timer);
    }
  }

  disconnect() {
    clearTimeout(this.pollTimer);
    this.pollTimer = null;
    this.connected = false;
    this.videoId = "";
    this.title = "";
    this.continuation = "";
    this.lastError = "";
  }

  _schedulePoll(delayMs = 3500) {
    clearTimeout(this.pollTimer);
    if (!this.connected) return;
    this.pollTimer = setTimeout(async () => {
      if (!this.connected) return;
      const nextMs = await this._pollOnce(false);
      this._schedulePoll(nextMs);
    }, Math.max(1800, Math.min(8000, delayMs)));
  }

  async _pollOnce(isPrime = false) {
    if (!this.connected || !this.apiKey || !this.continuation) return 4000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    try {
      const url = `https://www.youtube.com/youtubei/v1/live_chat/get_live_chat?key=${encodeURIComponent(this.apiKey)}`;
      const resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "User-Agent": USER_AGENT },
        signal: controller.signal,
        body: JSON.stringify({
          context: {
            client: {
              clientName: "WEB",
              clientVersion: this.clientVersion,
              hl: "ja",
              gl: "JP"
            }
          },
          continuation: this.continuation
        })
      });
      if (!resp.ok) throw new Error(`LiveChat HTTP ${resp.status}`);
      const json = await resp.json();
      const chatCont = json?.continuationContents?.liveChatContinuation;
      if (!chatCont) return 4500;

      const conts = chatCont.continuations || [];
      let nextDelay = 3500;
      for (const c of conts) {
        const data = c.invalidationContinuationData || c.timedContinuationData || c.reloadContinuationData;
        if (data?.continuation) {
          this.continuation = data.continuation;
          if (Number(data.timeoutMs) > 0) nextDelay = Number(data.timeoutMs);
          break;
        }
      }

      const actions = chatCont.actions || [];
      for (const act of actions) {
        const item = act?.addChatItemAction?.item;
        const textMsg = item?.liveChatTextMessageRenderer;
        const paidMsg = item?.liveChatPaidMessageRenderer;
        const renderer = textMsg || paidMsg;
        if (!renderer) continue;
        const id = renderer.id;
        const author = renderer.authorName?.simpleText || "視聴者";
        const runs = renderer.message?.runs || [];
        const text = runs.map(r => r.text || r.emoji?.shortcuts?.[0] || "").join("").trim();
        const superchat = paidMsg?.purchaseAmountText?.simpleText || "";
        if (!text && !superchat) continue;
        if (isPrime) {
          this.seenIds.add(id);
        } else {
          this.pushComment({ id, author, text: text || `スパチャ ${superchat}`, superchat, source: "youtube" });
        }
      }
      this.lastError = "";
      return nextDelay;
    } catch (err) {
      this.lastError = err.message;
      return 5000;
    } finally {
      clearTimeout(timer);
    }
  }
}
