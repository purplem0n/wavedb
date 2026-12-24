import { quote } from "./api";

export const COLUMN_TYPES = ["text", "integer", "real", "blob", "boolean", "timestamp"] as const;

export type ColumnTypeName = (typeof COLUMN_TYPES)[number];

function formatDefaultLiteral(type: ColumnTypeName, raw: string): string {
  const escaped = (s: string) => `'${s.replace(/'/g, "''")}'`;
  switch (type) {
    case "text":
      return escaped(raw);
    case "integer": {
      if (!/^-?\d+$/.test(raw.trim())) throw new Error("DEFAULT for INTEGER must be an integer");
      return raw.trim();
    }
    case "real": {
      const num = Number(raw.trim());
      if (!Number.isFinite(num)) throw new Error("DEFAULT for REAL must be a finite number");
      return raw.trim();
    }
    case "boolean": {
      const lower = raw.trim().toLowerCase();
      if (lower === "true" || lower === "1") return "TRUE";
      if (lower === "false" || lower === "0") return "FALSE";
      throw new Error("DEFAULT for BOOLEAN must be TRUE or FALSE");
    }
    case "timestamp": {
      if (raw.trim().toUpperCase() === "CURRENT_TIMESTAMP") return "CURRENT_TIMESTAMP";
      return escaped(raw.trim());
    }
    case "blob":
      return escaped(raw);
  }
}

export function addColumnSql(
  table: string,
  name: string,
  type: ColumnTypeName,
  nullable: boolean,
  defaultValue?: string,
): string {
  const n = name.trim();
  if (!n) throw new Error("Column name is required");
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(n)) throw new Error("Invalid column name");
  const hasDefault = defaultValue !== undefined && (type === "text" ? defaultValue.length >= 0 : defaultValue.trim().length > 0);
  if (!nullable && !hasDefault) {
    throw new Error("Adding a NOT NULL column requires a DEFAULT value");
  }
  const defClause = hasDefault ? ` DEFAULT ${formatDefaultLiteral(type, defaultValue!)}` : "";
  return `ALTER TABLE ${quote(table)} ADD COLUMN ${quote(n)} ${type.toUpperCase()}${nullable ? "" : " NOT NULL"}${defClause}`;
}

export function dropColumnSql(table: string, column: string): string {
  return `ALTER TABLE ${quote(table)} DROP COLUMN ${quote(column)}`;
}

export function dropTableSql(table: string): string {
  return `DROP TABLE ${quote(table)}`;
}

export function createTableSql(table: string, column: string, type: ColumnTypeName): string {
  const t = table.trim();
  const c = column.trim();
  if (!t || !c) throw new Error("Table and column names are required");
  return `CREATE TABLE ${quote(t)} (${quote(c)} ${type.toUpperCase()} PRIMARY KEY)`;
}
