// Control characters (C0 except tab, DEL and C1). Raw newlines let a logged value
// forge extra log lines in line-oriented formats, and ESC sequences let it drive the
// terminal that displays the log.
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const CONTROL_CHARS = /[\u0000-\u0008\u000a-\u001f\u007f-\u009f]/g;
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const HAS_CONTROL_CHARS = /[\u0000-\u0008\u000a-\u001f\u007f-\u009f]/;

const NAMED_ESCAPES: Record<string, string> = {
  '\n': '\\n',
  '\r': '\\r',
  '\b': '\\b',
  '\f': '\\f',
  '\v': '\\v',
};

function escapeChar(char: string): string {
  return NAMED_ESCAPES[char] ?? '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0');
}

/**
 * Replaces control characters (newlines, carriage returns, ANSI escape sequences, ...)
 * with visible escape sequences such as `\n` or `\u001b`, so that a logged value can
 * neither start a new log line nor inject terminal control sequences.
 * Tabs are kept.
 */
export function escapeControlChars(value: string): string {
  if (!HAS_CONTROL_CHARS.test(value)) return value;
  return value.replace(CONTROL_CHARS, escapeChar);
}
