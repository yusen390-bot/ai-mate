/**
 * 文件说明：数据库结构分析器：从 Workspace SQL 迁移与 package.json 识别表、字段和数据库依赖。
 * 所属范围：后端源码
 * 阅读提示：关键分支和边界处理在具体代码位置配有中文行内注释。
 */
import { listWorkspaceFiles, readTextFile, type Workspace } from '../workspace/workspaceManager.ts';

export type DatabaseTableInfo = { name: string; columns: string[] };
export type WorkspaceDatabaseAnalysis = {
  migrationFiles: string[];
  tables: DatabaseTableInfo[];
  databaseLibraries: string[];
  summary: string;
};

export function analyzeWorkspaceDatabase(workspace: Workspace): WorkspaceDatabaseAnalysis {
  const files = listWorkspaceFiles(workspace);
  const migrationFiles = files
    .map((file) => file.path)
    .filter((file) => /\.sql$/i.test(file) || /(^|\/)(migrations?|schema)(\/|$)/i.test(file))
    .filter((file) => /\.(sql|prisma)$/i.test(file) || /migration/i.test(file));
  const tables = new Map<string, Set<string>>();

  for (const file of migrationFiles.filter((item) => /\.sql$/i.test(item))) {
    let sql = '';
    try {
      sql = readTextFile(workspace, file);
    } catch {
      continue;
    }
    const tableRegex = /CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?\s+["`]?([A-Za-z_][A-Za-z0-9_]*)["`]?\s*\(([\s\S]*?)\);/gi;
    for (const match of sql.matchAll(tableRegex)) {
      const name = match[1];
      const columns = (tables.get(name) ?? new Set<string>());
      for (const line of match[2].split(/\r?\n/)) {
        const trimmed = line.trim().replace(/,$/, '');
        if (!trimmed || /^(PRIMARY|FOREIGN|UNIQUE|CHECK|CONSTRAINT|--)/i.test(trimmed)) continue;
        const columnMatch = /^["`]?([A-Za-z_][A-Za-z0-9_]*)["`]?\s+([A-Za-z0-9_()]+)/.exec(trimmed);
        if (columnMatch) columns.add(`${columnMatch[1]} ${columnMatch[2]}`);
      }
      tables.set(name, columns);
    }
  }

  let databaseLibraries: string[] = [];
  try {
    const pkg = JSON.parse(readTextFile(workspace, 'package.json')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const all = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
    databaseLibraries = Object.keys(all).filter((name) =>
      /(sqlite|sqlite3|prisma|drizzle|typeorm|sequelize|pg|mysql|mariadb|mongodb|mongoose)/i.test(name),
    );
  } catch {
    /* 没有 package.json 时仍可分析 SQL */
  }

  const tableList: DatabaseTableInfo[] = [...tables.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, columns]) => ({ name, columns: [...columns] }));

  const summary =
    tableList.length > 0 || migrationFiles.length > 0
      ? `识别到 ${migrationFiles.length} 个迁移/结构文件、${tableList.length} 张表` +
        (databaseLibraries.length ? `，数据库相关依赖：${databaseLibraries.join('、')}` : '')
      : 'Workspace 中尚未发现 SQL 迁移或数据库结构文件';
  return { migrationFiles, tables: tableList, databaseLibraries, summary };
}
