export function requestedTravel(message) {
  const text = String(message).normalize("NFKC").trim();
  const match = text.match(
    /^(?:もう|ちょっと|少し|もう少し|一歩|半歩|まっすぐ|そのまま|[、\s])*(前|前方|こっち|こちら|後ろ|うしろ|後方|右|左|横)(?:の方|側)?(?:に向かって|に向けて|の方向に|の方向へ|に|へ)?(?:ちょっと|少し|一歩|半歩|まっすぐ|[、\s])*(?:行って|いって|来て|きて|進んで|すすんで|歩いて|あるいて|移動して|動いて|出て|下がって|ずれて|近づいて|離れて|お願い)?(?:みて|ください|くれる|ほしい|ね|よ|[。！？!?\s])*$/u
  );
  const direction = match?.[1]
    ?? (/^(?:もう少し|少し|一歩|ちょっと)?下がって(?:みて|ください|くれる|ね|[。！？!?\s])*$/u.test(text) ? "後ろ"
      : /^(?:もう少し|少し|一歩|ちょっと)?(?:近づいて|前進して)(?:みて|ください|くれる|ね|[。！？!?\s])*$/u.test(text) ? "前"
      : /^(?:もう少し|少し|一歩|ちょっと)?(?:後退して|離れて)(?:みて|ください|くれる|ね|[。！？!?\s])*$/u.test(text) ? "後ろ"
      : null);
  if (!direction) return null;
  // Character-local (rootLocal) displacement:
  // forward (chest side) = -Z, back (spine side) = +Z, character right = +X, character left = -X
  const x = direction === "左" ? -1 : /右|横/u.test(direction) ? 1 : 0;
  const z = /^(?:前|前方|こっち|こちら)$/u.test(direction) ? -1 : x ? 0 : 1;
  const distance = /半歩/u.test(text) ? 0.17 : 0.35;
  return [x * distance, 0, z * distance];
}
