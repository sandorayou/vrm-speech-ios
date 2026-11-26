import { getGeminiApiKey } from "./gemini-voice.js";

const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function cleanSearchQuery(message) {
  let q = String(message || "").trim();
  // Strip polite Japanese request tails to extract core search keywords
  q = q
    .replace(/[！!？?。、.,]+$/gu, "")
    .replace(/(?:を|の|について)?(?:ネットで|ウェブで|webで|YouTubeで|ユーチューブで|グーグルで|Googleで)?(?:検索して|調べて|探して|見せて|教えて|出して|開いて|流して|再生して)(?:ほしい|欲しい|ください|くれ|くれる|みて|ね|よ|！|!)?$/giu, "")
    .replace(/(?:の)?(?:動画|ビデオ|MV|画像|写真|イラスト|絵|ニュース|情報|記事|まとめ)(?:を)?$/giu, "")
    .replace(/^(?:YouTube|ユーチューブ|動画|画像|写真|ネット|Web)(?:で|の)?/giu, "")
    .trim();
  return q || String(message || "").trim();
}

export function detectMediaIntent(message) {
  const text = String(message || "").trim();
  if (!text) return { shouldSearch: false, wantsYouTube: false, wantsImages: false, wantsWeb: false, query: "" };

  // Pure tablet positioning / hide commands should not trigger a web search
  const isPureTabletControl = /タブレット|パネル|画面/u.test(text)
    && /動か|移動|ずらし|寄せ|しまっ|片付|閉じ|消し|隠|左|右|上|下|近く|遠く|真ん中|中央/u.test(text)
    && !/youtube|ユーチューブ|動画|画像|写真|検索|調べ|ニュース/iu.test(text);
  if (isPureTabletControl) {
    return { shouldSearch: false, wantsYouTube: false, wantsImages: false, wantsWeb: false, query: "" };
  }

  const wantsYouTube = /youtube|ユーチューブ|ようつべ|動画|ビデオ|ミュージックビデオ|\bmv\b|\bpv\b|曲を流|歌を流/iu.test(text);
  const wantsImages = /画像|写真|イラスト|絵を見せ|どんな見た目|ビジュアル|フォト|pic|photo|image/iu.test(text);
  const wantsWeb = /検索|調べ|ググ|ぐぐ|ニュース|最新|天気|株価|速報|wiki|ウィキ|おすすめ|ランキング|リンク|サイト|url|ホームページ|って(?:何|なに|だれ|誰|どこ)|とは(?:\?|？|$)/iu.test(text);
  const wantsShow = /見せて|出して|開いて|探して/iu.test(text) && !/カメラ|これ見|手|足|ダンス|踊|ポーズ|ウインク/iu.test(text);

  const shouldSearch = wantsYouTube || wantsImages || wantsWeb || wantsShow;
  const query = cleanSearchQuery(text);
  return {
    shouldSearch,
    wantsYouTube,
    wantsImages: wantsImages || (wantsShow && !wantsYouTube),
    wantsWeb: wantsWeb || (!wantsYouTube && !wantsImages && wantsShow),
    query
  };
}

export async function searchYouTubeVideos(query, limit = 4, timeoutMs = 5500) {
  const q = String(query || "").trim();
  if (!q) return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}&hl=ja&gl=JP`;
    const resp = await fetch(url, {
      headers: {
        "User-Agent": USER_AGENT,
        "Accept-Language": "ja,en-US;q=0.9,en;q=0.8"
      },
      signal: controller.signal
    });
    if (!resp.ok) return [];
    const html = await resp.text();
    const match = html.match(/var ytInitialData\s*=\s*(\{[\s\S]*?\});\s*<\/script>/)
      || html.match(/window\["ytInitialData"\]\s*=\s*(\{[\s\S]*?\});/);
    if (!match) return [];
    const data = JSON.parse(match[1]);

    const items = [];
    const seen = new Set();
    const walk = (node) => {
      if (!node || typeof node !== "object" || items.length >= limit) return;
      if (node.videoRenderer && node.videoRenderer.videoId) {
        const vr = node.videoRenderer;
        const id = String(vr.videoId);
        if (!seen.has(id) && /^[a-zA-Z0-9_-]{11}$/.test(id)) {
          seen.add(id);
          const title = vr.title?.runs?.map(r => r.text).join("") || vr.title?.simpleText || "YouTube 動画";
          const channel = vr.ownerText?.runs?.map(r => r.text).join("") || vr.longBylineText?.runs?.map(r => r.text).join("") || "";
          const duration = vr.lengthText?.simpleText || "";
          const views = vr.shortViewCountText?.simpleText || vr.viewCountText?.simpleText || "";
          items.push({
            type: "youtube",
            videoId: id,
            title,
            channel,
            duration,
            views,
            thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
            url: `https://www.youtube.com/watch?v=${id}`,
            embedUrl: `https://www.youtube.com/embed/${id}?rel=0`
          });
        }
        return;
      }
      if (Array.isArray(node)) {
        for (const child of node) {
          walk(child);
          if (items.length >= limit) break;
        }
      } else {
        for (const key of Object.keys(node)) {
          walk(node[key]);
          if (items.length >= limit) break;
        }
      }
    };
    walk(data);
    return items;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export async function searchImages(query, limit = 6, timeoutMs = 5500) {
  const q = String(query || "").trim();
  if (!q) return [];
  const results = [];
  const seen = new Set();

  const fetchWikiImages = async (lang) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const api = `https://${lang}.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(q)}&gsrlimit=${limit}&prop=pageimages|info&inprop=url&pithumbsize=640&format=json&origin=*`;
      const resp = await fetch(api, { headers: { "User-Agent": USER_AGENT }, signal: controller.signal });
      if (!resp.ok) return [];
      const json = await resp.json();
      const pages = Object.values(json?.query?.pages || {});
      return pages
        .filter(p => p?.thumbnail?.source)
        .map(p => ({
          type: "image",
          title: p.title || q,
          url: p.thumbnail.source,
          thumbUrl: p.thumbnail.source,
          sourceUrl: p.fullurl || `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(p.title || "")}`,
          credit: `Wikipedia (${lang.toUpperCase()})`
        }));
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  };

  const fetchCommonsImages = async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const api = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(q)}&gsrlimit=${limit}&prop=imageinfo&iiprop=url|mime&iiurlwidth=640&format=json&origin=*`;
      const resp = await fetch(api, { headers: { "User-Agent": USER_AGENT }, signal: controller.signal });
      if (!resp.ok) return [];
      const json = await resp.json();
      const pages = Object.values(json?.query?.pages || {});
      return pages
        .map(p => {
          const info = p?.imageinfo?.[0];
          if (!info) return null;
          const mime = String(info.mime || "");
          if (!mime.startsWith("image/") || mime.includes("svg") || mime.includes("tiff")) return null;
          const thumb = info.thumburl || info.url;
          if (!thumb) return null;
          return {
            type: "image",
            title: String(p.title || q).replace(/^File:/i, "").replace(/\.[a-z0-9]+$/i, ""),
            url: info.url || thumb,
            thumbUrl: thumb,
            sourceUrl: info.descriptionurl || info.url,
            credit: "Wikimedia Commons"
          };
        })
        .filter(Boolean);
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  };

  const [jaWiki, commons] = await Promise.all([fetchWikiImages("ja"), fetchCommonsImages()]);
  for (const item of [...jaWiki, ...commons]) {
    if (results.length >= limit) break;
    if (seen.has(item.thumbUrl)) continue;
    seen.add(item.thumbUrl);
    results.push(item);
  }
  return results;
}

export async function searchWebGeminiGrounding(query, limit = 5, timeoutMs = 6000) {
  const apiKey = getGeminiApiKey();
  if (!apiKey) return { summary: "", items: [] };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const model = "gemini-2.5-flash";
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: `「${query}」について最新情報を簡潔に2〜3文で日本語でまとめてください。` }] }],
        tools: [{ google_search: {} }],
        generationConfig: { temperature: 0.3, maxOutputTokens: 280 }
      })
    });
    if (!resp.ok) return { summary: "", items: [] };
    const json = await resp.json();
    const candidate = json?.candidates?.[0];
    const summary = (candidate?.content?.parts || [])
      .filter(p => typeof p?.text === "string" && !p.thought)
      .map(p => p.text)
      .join("")
      .trim();
    const chunks = candidate?.groundingMetadata?.groundingChunks || [];
    const items = [];
    const seen = new Set();
    for (const chunk of chunks) {
      const web = chunk?.web;
      if (!web?.uri || seen.has(web.uri)) continue;
      seen.add(web.uri);
      let domain = "";
      try { domain = new URL(web.uri).hostname; } catch {}
      items.push({
        type: "web",
        title: web.title || domain || "Webページ",
        url: web.uri,
        domain,
        snippet: ""
      });
      if (items.length >= limit) break;
    }
    return { summary, items };
  } catch {
    return { summary: "", items: [] };
  } finally {
    clearTimeout(timer);
  }
}

export async function searchWebWikipediaFallback(query, limit = 4, timeoutMs = 4500) {
  const q = String(query || "").trim();
  if (!q) return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const api = `https://ja.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&srlimit=${limit}&format=json&origin=*`;
    const resp = await fetch(api, { headers: { "User-Agent": USER_AGENT }, signal: controller.signal });
    if (!resp.ok) return [];
    const json = await resp.json();
    const list = json?.query?.search || [];
    return list.map(item => ({
      type: "web",
      title: item.title,
      url: `https://ja.wikipedia.org/wiki/${encodeURIComponent(item.title)}`,
      domain: "ja.wikipedia.org",
      snippet: String(item.snippet || "").replace(/<[^>]+>/g, "")
    }));
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export function extractMediaFromText(text) {
  const raw = String(text || "");
  const items = [];
  const seen = new Set();

  // Extract YouTube URLs
  const ytRegex = /https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/watch\?[^\s]*?v=|youtu\.be\/|youtube\.com\/shorts\/)([a-zA-Z0-9_-]{11})/gi;
  let m;
  while ((m = ytRegex.exec(raw)) !== null) {
    const id = m[1];
    if (seen.has(`yt:${id}`)) continue;
    seen.add(`yt:${id}`);
    items.push({
      type: "youtube",
      videoId: id,
      title: "YouTube 動画",
      channel: "",
      thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
      url: `https://www.youtube.com/watch?v=${id}`,
      embedUrl: `https://www.youtube.com/embed/${id}?rel=0`
    });
  }

  // Extract direct image URLs
  const imgRegex = /https?:\/\/[^\s"'<>)]+\.(?:png|jpe?g|webp|gif)(?:\?[^\s"'<>)]*)?/gi;
  while ((m = imgRegex.exec(raw)) !== null) {
    const url = m[0];
    if (seen.has(`img:${url}`)) continue;
    seen.add(`img:${url}`);
    items.push({
      type: "image",
      title: "画像",
      url,
      thumbUrl: url,
      sourceUrl: url,
      credit: ""
    });
  }

  return items;
}

export async function searchMediaForMessage(message, { types = null } = {}) {
  const intent = detectMediaIntent(message);
  const query = intent.query || String(message || "").trim();
  const wantYt = types ? types.includes("youtube") : intent.wantsYouTube;
  const wantImg = types ? types.includes("image") : intent.wantsImages;
  const wantWeb = types ? types.includes("web") : intent.wantsWeb;

  if (!query || (!wantYt && !wantImg && !wantWeb)) {
    return { query, summary: "", items: [] };
  }

  const tasks = [];
  if (wantYt) tasks.push(searchYouTubeVideos(query, 4).then(list => ({ kind: "youtube", list })));
  if (wantImg) tasks.push(searchImages(query, 6).then(list => ({ kind: "image", list })));
  if (wantWeb) {
    tasks.push(
      searchWebGeminiGrounding(query, 5).then(async (res) => {
        if (res.items.length > 0 || res.summary) return { kind: "web", list: res.items, summary: res.summary };
        const wiki = await searchWebWikipediaFallback(query, 4);
        return { kind: "web", list: wiki, summary: wiki[0]?.snippet || "" };
      })
    );
  }

  const settled = await Promise.allSettled(tasks);
  const items = [];
  let summary = "";
  for (const r of settled) {
    if (r.status !== "fulfilled" || !r.value) continue;
    if (r.value.summary && !summary) summary = r.value.summary;
    if (Array.isArray(r.value.list)) items.push(...r.value.list);
  }

  return { query, summary, items };
}
