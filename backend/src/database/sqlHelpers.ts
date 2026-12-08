import type { DatabaseEngine } from './types.ts';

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

/**
 * Detects unique constraint / duplicate key violations across both PostgreSQL (23505)
 * and SQLite (SQLITE_CONSTRAINT_UNIQUE / SQLITE_CONSTRAINT_PRIMARYKEY / message).
 */
export function isUniqueConstraintError(err: unknown): boolean {
  let current: unknown = err;
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
    const obj = current as { code?: unknown; message?: unknown; cause?: unknown };
    const code = typeof obj.code === 'string' ? obj.code : '';
    const message = typeof obj.message === 'string' ? obj.message : '';
    if (
      code === '23505' ||
      code === 'SQLITE_CONSTRAINT_UNIQUE' ||
      code === 'SQLITE_CONSTRAINT_PRIMARYKEY' ||
      message.includes('UNIQUE constraint failed') ||
      message.includes('duplicate key value violates unique constraint')
    ) {
      return true;
    }
    current = obj.cause;
  }
  return false;
}

/**
 * Returns a cross-engine SQL expression extracting the date part of a timestamp/date column.
 */
export function sqlDateOnlyExpr(engine: DatabaseEngine, column: string): string {
  return engine === 'postgres' ? `CAST(${column} AS DATE)` : `date(${column})`;
}

/**
 * Returns a cross-engine SQL expression extracting the integer year from a timestamp column.
 */
export function sqlYearExpr(engine: DatabaseEngine, column: string): string {
  return engine === 'postgres'
    ? `EXTRACT(YEAR FROM ${column})::INTEGER`
    : `CAST(strftime('%Y', ${column}) AS INTEGER)`;
}

/**
 * Returns a case-insensitive LIKE predicate compatible with both SQLite and PostgreSQL 16.
 */
export function sqlLowerLike(column: string): string {
  return `LOWER(${column}) LIKE LOWER(?)`;
}
