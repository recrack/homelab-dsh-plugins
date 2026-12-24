// A Cookie header may contain several independently sensitive values. Handle
// the complete list before the assignment filter consumes its first pair.
const COOKIE_PAIR = /[^\s;="'<>]+=(?:"[^"\r\n]*(?:"|$)|[^\s;"']*)/;
const COOKIE_HEADER = new RegExp(
  /(\b(?:set-)?cookie[ \t]*[:=][ \t]*)/.source + COOKIE_PAIR.source + "(?:;[ \\t]*" + COOKIE_PAIR.source + ")*",
  "gim",
);

// JSON inside a log message can be escaped once more than regular JSON.
const SECRET_FIELD = /((?:(?<![\w-])(?:[a-z0-9]+[_-])*(?:api[ _-]?key|(?:access|refresh|auth|api|id)?token|password|passwd|(?:client)?secret|(?:secret)?access[_-]?key(?:[_-]?id)?|authorization|cookie)|密码|口令|密钥|令牌)(?:\\?["'])?\s*[:=：]\s*)/;
const SECRET_VALUE = /(?:\\"(?:\\\\\\"|[^"\n])*(?:"|$)|"(?:\\.|[^"\\\n])*(?:"|\\?$)|'(?:\\.|[^'\\\n])*(?:'|\\?$)|[^\s,;&}"']+)/;
const SECRET_ASSIGNMENT = new RegExp(SECRET_FIELD.source + SECRET_VALUE.source, "gim");

// Automatic analysis only. Keep the original session and local evidence
// intact. Mask before clipping so a length limit cannot split a credential.
export function analysisText(value) {
  return String(value ?? "")
    .replace(/-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----|$)/g, "[…]")
    .replace(COOKIE_HEADER, "$1[…]")
    .replace(/(\bauthorization[ \t]*[:=][ \t]*)digest[ \t]+[^\r\n']+/gi, "$1[…]")
    .replace(/((?:^|\s)(?:-u|--user)(?:[ \t]+|=))(?:"[^\r\n"]*:[^\r\n"]*(?:"|$)|'[^\r\n']*:[^\r\n']*(?:'|$)|[^\s:"']+:[^\s]+)/gm, "$1[…]")
    .replace(/(\bauthorization[ \t]*[:=][ \t]*)(?:token|api[-_]?key|bearer|basic)[ \t]+[^\s;"']+/gi, "$1[…]")
    .replace(/(\b(?:Bearer|Basic)[ \t]+)[\w.+/=_~-]+/gi, "$1[…]")
    .replace(/(--(?:api[-_]?key|(?:(?:access|refresh|auth|api|id|with)[-_]?)?token|password|client[-_]?secret|cookie)(?:[ \t]*=[ \t]*|[ \t]+))(?:"(?:\\.|[^"\\\n])*(?:"|\\?$)|'(?:\\.|[^'\\\n])*(?:'|\\?$)|[^\s;]+)/gim, "$1[…]")
    .replace(SECRET_ASSIGNMENT, "$1[…]")
    .replace(/([?&](?:(?:x-amz-|x-goog-)?(?:signature|credential)|sig)=)[^\s&#"']+/gi, "$1[…]")
    .replace(/(\b[a-z][a-z0-9+.-]{0,31}:\/\/)(?:[^/:?#\s@]*:[^/\s]*|[^/?#\s]+)@/gi, "$1[…]@")
    .replace(/\b(?:sk-[\w-]{12,}|gh[pousr]_[a-zA-Z0-9]{12,}|github_pat_[\w]{12,}|xox[baprs]-[\w-]{12,})/g, "[…]");
}
