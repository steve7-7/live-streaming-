const blockedTerms = new Set(["spamlink", "scam", "hateword"]);

export function moderationViolation(text: string) {
  const normalized = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  const hit = normalized.find((word) => blockedTerms.has(word));
  return hit ? `Message blocked by moderation (${hit})` : null;
}

export function assertAllowedText(text: string) {
  const violation = moderationViolation(text);
  if (violation) throw Object.assign(new Error(violation), { statusCode: 422 });
}
