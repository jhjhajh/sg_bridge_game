import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';

// Miniflare proxies prepare() and method lookups synchronously to workerd.
// Reuse only unbound statements, never bindings or results. bind() returns a
// new statement, so concurrent completions keep their own arguments.
export function cachedStatements(db: D1Database) {
  const statements = new Map<string, D1PreparedStatement>();
  return {
    prepare(sql) {
      let statement = statements.get(sql);
      if (!statement) {
        statement = db.prepare(sql);
        statements.set(sql, statement);
      }
      return statement;
    },
    batch: db.batch.bind(db),
    exec: db.exec.bind(db),
    withSession: db.withSession.bind(db),
    dump: db.dump.bind(db),
  } satisfies D1Database;
}
