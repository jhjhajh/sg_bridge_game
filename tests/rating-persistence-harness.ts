// Real, independent local D1 databases. A Vitest timeout rejects the test but
// cannot cancel a batch already in flight. Never recycle its tables or triggers.
import { afterAll, beforeAll, test } from 'vitest';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { cachedStatements } from './d1-statements';

export function ratingTests(migration: string) {
  let mf: Miniflare;
  let schema: string;
  let next = 0;
  beforeAll(async ({}, suite) => {
    const sql = await readFile(path.resolve(import.meta.dirname, '../migrations', migration), 'utf8');
    // D1 exec accepts one statement per line. These migrations contain only
    // CREATE TABLE / INDEX, with the groups foreign key supplied by the fixture.
    schema = [
      'CREATE TABLE groups (group_id TEXT PRIMARY KEY)',
      "INSERT INTO groups (group_id) VALUES ('-100')",
      ...sql.replace(/--[^\n]*/g, '').split(';').map(s => s.trim().replace(/\r?\n/g, ' ')).filter(Boolean),
    ].join('\n');

    // Reserve up to two bindings per attempt (actual and sequential oracle).
    // Retries/repeats share a Vitest task ID but must never share a database.
    const attempts = suite.tasks.reduce((n, task) => {
      const retries = typeof task.retry === 'number' ? task.retry : task.retry?.count ?? 0;
      return n + (retries + 1) * ((task.repeats ?? 0) + 1);
    }, 0);
    mf = new Miniflare(convertV4MiniflareOptions({
      modules: true,
      script: 'export default { fetch() { return new Response("not used"); } }',
      compatibilityDate: '2024-12-01',
      compatibilityFlags: ['nodejs_compat'],
      d1Databases: Array.from({ length: 2 * attempts }, (_, i) => `DB_${i}`),
    }));
    await mf.ready;
  }, 30000);
  afterAll(async () => { await mf?.dispose(); });

  async function open() {
    const db = await mf.getD1Database(`DB_${next++}`);
    await db.exec(schema);
    return cachedStatements(db);
  }

  return test.extend('db', open).extend('oracle', open);
}
