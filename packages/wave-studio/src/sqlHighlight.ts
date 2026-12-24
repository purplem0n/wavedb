const KEYWORDS = new Set(
  [
    "SELECT",
    "FROM",
    "WHERE",
    "JOIN",
    "LEFT",
    "RIGHT",
    "INNER",
    "OUTER",
    "ON",
    "GROUP",
    "BY",
    "ORDER",
    "ASC",
    "DESC",
    "LIMIT",
    "INSERT",
    "INTO",
    "VALUES",
    "UPDATE",
    "SET",
    "DELETE",
    "CREATE",
    "TABLE",
    "INDEX",
    "AND",
    "OR",
    "NOT",
    "NULL",
    "IS",
    "IN",
    "AS",
    "DISTINCT",
    "COUNT",
    "EXPLAIN",
    "WITH",
    "HAVING",
    "UNION",
    "ALL",
    "CASE",
    "WHEN",
    "THEN",
    "ELSE",
    "END",
  ].map((k) => k.toLowerCase()),
);

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const STR_RE = /'(?:[^']|'')*'/y;
const NUM_RE = /-?\d+(?:\.\d+)?/y;
const ID_RE = /"[^"]*"|\w+/y;

/** HTML for a syntax-highlighted SQL overlay (Studio dark theme tokens, O(n) scanner). */
export function highlightSql(sql: string): string {
  const parts: string[] = [];
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const ch = sql.charCodeAt(i);
    if (ch === 45 /* '-' */ && i + 1 < n && sql.charCodeAt(i + 1) === 45) {
      const end = sql.indexOf("\n", i + 2);
      const stop = end === -1 ? n : end;
      parts.push(`<span class="sql-hl-comment">${escapeHtml(sql.slice(i, stop))}</span>`);
      i = stop;
      continue;
    }
    if (ch === 47 /* '/' */ && i + 1 < n && sql.charCodeAt(i + 1) === 42 /* '*' */) {
      const end = sql.indexOf("*/", i + 2);
      const stop = end === -1 ? n : end + 2;
      parts.push(`<span class="sql-hl-comment">${escapeHtml(sql.slice(i, stop))}</span>`);
      i = stop;
      continue;
    }
    if (ch === 39 /* "'" */) {
      STR_RE.lastIndex = i;
      const m = STR_RE.exec(sql);
      if (m) {
        parts.push(`<span class="sql-hl-string">${escapeHtml(m[0])}</span>`);
        i += m[0].length;
        continue;
      }
    }
    if ((ch >= 48 && ch <= 57) || ch === 45 /* '-' */) {
      NUM_RE.lastIndex = i;
      const m = NUM_RE.exec(sql);
      if (m) {
        parts.push(`<span class="sql-hl-number">${escapeHtml(m[0])}</span>`);
        i += m[0].length;
        continue;
      }
    }
    if (ch === 34 /* '"' */ || (ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122) || ch === 95 /* '_' */) {
      ID_RE.lastIndex = i;
      const m = ID_RE.exec(sql);
      if (m) {
        const raw = m[0];
        const kw = ch !== 34 && KEYWORDS.has(raw.toLowerCase());
        parts.push(
          kw
            ? `<span class="sql-hl-keyword">${escapeHtml(raw)}</span>`
            : `<span class="sql-hl-plain">${escapeHtml(raw)}</span>`,
        );
        i += raw.length;
        continue;
      }
    }
    parts.push(escapeHtml(sql[i]!));
    i += 1;
  }
  parts.push("\n");
  return parts.join("");
}
