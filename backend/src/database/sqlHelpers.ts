/**
 * Safely converts SQLite/generic `?` positional placeholders to PostgreSQL `$1, $2, ...`
 * while ignoring `?` characters inside single-quoted string literals, double-quoted identifiers,
 * and SQL line/block comments.
 */
export function convertQuestionPlaceholdersToPg(sql: string): string {
  let out = '';
  let paramIndex = 0;
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (inLineComment) {
      out += ch;
      if (ch === '\n') {
        inLineComment = false;
      }
      continue;
    }

    if (inBlockComment) {
      out += ch;
      if (ch === '*' && next === '/') {
        out += '/';
        i++;
        inBlockComment = false;
      }
      continue;
    }

    if (inSingleQuote) {
      out += ch;
      if (ch === "'" && next === "'") {
        out += "'";
        i++;
      } else if (ch === "'") {
        inSingleQuote = false;
      }
      continue;
    }

    if (inDoubleQuote) {
      out += ch;
      if (ch === '"' && next === '"') {
        out += '"';
        i++;
      } else if (ch === '"') {
        inDoubleQuote = false;
      }
      continue;
    }

    if (ch === '-' && next === '-') {
      out += '--';
      i++;
      inLineComment = true;
      continue;
    }

    if (ch === '/' && next === '*') {
      out += '/*';
      i++;
      inBlockComment = true;
      continue;
    }

    if (ch === "'") {
      inSingleQuote = true;
      out += ch;
      continue;
    }

    if (ch === '"') {
      inDoubleQuote = true;
      out += ch;
      continue;
    }

    if (ch === '?') {
      paramIndex += 1;
      out += `$${paramIndex}`;
      continue;
    }

    out += ch;
  }

  return out;
}

/**
 * Redacts user credentials from a PostgreSQL connection string for safe logging/diagnostics.
 */
export function redactDatabaseUrl(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    const hostPort = parsed.port
      ? `${parsed.hostname}:${parsed.port}`
      : parsed.hostname;
    const dbName = parsed.pathname.replace(/^\/+/, '') || '<db>';
    const protocol = parsed.protocol || 'postgresql:';
    return `${protocol}//***:***@${hostPort}/${dbName}`;
  } catch {
    return trimmed.replace(/:\/\/[^@]+@/g, '://***:***@');
  }
}

/**
 * Masks any embedded postgresql:// or postgres:// URLs inside an arbitrary error message.
 */
export function sanitizeDbErrorMessage(message: string): string {
  return String(message || 'Erreur base de données').replace(
    /postgres(?:ql)?:\/\/[^\s'"]+/gi,
    (match) => redactDatabaseUrl(match)
  );
}

/**
 * Parses PostgreSQL INT8 (OID 20) safely into a JS number when within safe integer bounds.
 */
export function parsePgInt8(value: string): number | string {
  const num = Number(value);
  if (Number.isSafeInteger(num)) {
    return num;
  }
  return value;
}

export function isValidPgIdentifier(identifier: string): boolean {
  return /^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/.test(identifier);
}
