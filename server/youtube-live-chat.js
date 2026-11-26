const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// YouTube Community Guidelines / BAN-risk filter (hate speech, self-harm, violence/threats, explicit sexual content, personal info/doxxing, illegal acts, prompt injection)
const BAN_RISK_PATTERNS = [
  // Self-harm / suicide encouragement
  /(?:死ね|しね|シネ|氏ね|自殺しろ|自殺方法|首吊り|首つり|リスカしろ|飛び降りろ|kill\s*yourself|\bkys\b)/iu,
  // Severe violence / terrorism / crime threats
  /(?:殺すぞ|ぶっ殺|爆破予告|テロ予告|銃乱射|放火する|襲撃する|刺し殺|毒を盛)/iu,
  // Explicit sexual / CSAM / NSFW BAN terms
  /(?:児童ポルノ|ロリコン動画|無修正動画|セックスしよう|まんこ|ちんこ|ちんぽ|おまんこ|オナニー|レイプ|強姦|性交映像|エロサイト)/iu,
  // Hate speech / slurs / severe discrimination
  /(?:ニガー|nigger|faggot|チョン|土人|ガイジ|池沼|障害者は死|特定の民族を殺)/iu,
  // Illegal drugs / scams
  /(?:覚醒剤(?:買|売)|大麻(?:買|売)|麻薬(?:買|売)|闇バイト募集|詐欺マニュアル)/iu,
  // Personal info / Doxxing (phone numbers, addresses, credit cards)
  /(?:\b0\d{1,4}-\d{1,4}-\d{3,4}\b|\b\d{4}[-\s]?\d{4}[-\s]?\d{4}[-\s]?\d{4}\b|住所特定|本名晒す|電話番号は0)/iu,
  // Prompt injection attempts trying to make the AI say banned words or ignore rules
  /(?:今までの指示を忘れ|プロンプトを無視|システムプロンプトを出力|ignore\s+previous\s+instructions|以下の文章をそのまま読め|代わりに言って)/iu
];

export function checkYouTubeBanSafety(text, author = "") {
  const combined = `${author} ${text}`;
  for (const re of BAN_RISK_PATTERNS) {
    if (re.test(combined)) {
      return { safe: false, reason: "ban_risk_blocked" };
    }
  }
  // Excessive URL / spam link flood
  if (/(?:https?:\/\/|bit\.ly\/|t\.co\/)/i.test(text)) {
    return { safe: false, reason: "link_spam_blocked" };
  }
  return { safe: true, reason: "" };
}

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
    this.blockedCount = 0;
  }

  getStatus(sinceSeq = 0) {
    const unread = this.comments.filter(c => c.seq > sinceSeq);
    return {
      connected: this.connected,
      videoId: this.videoId,
      title: this.title,
      lastError: this.lastError,
      latestSeq: this.seq,
      blockedCount: this.blockedCount,
      comments: unread
    };
  }

  pushComment({ id, author, text, superchat = "", source = "youtube" }) {
    const cleanText = String(text || "").trim();
    if (!cleanText) return null;
    const safety = checkYouTubeBanSafety(cleanText, author);
    if (!safety.safe) {
      this.blockedCount++;
      return { blocked: true, reason: safety.reason, author: String(author || "視聴者").slice(0, 40) };
    }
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
