const SENSITIVE = /(authorization|bearer|bot\s*id|secret|token|password|passwd|cookie|webhook)(\s*[:=]\s*|\s+)([^\s,;]+)/gi;

export function redact(value, exactSecrets = []) {
  let text = String(value ?? "").replace(SENSITIVE, "$1$2[REDACTED]");
  for (const secret of exactSecrets.filter(Boolean)) text = text.split(secret).join("[REDACTED]");
  return text.slice(0, 1000);
}

export function safeError(error, exactSecrets = []) {
  return redact(error instanceof Error ? error.message : error, exactSecrets);
}
