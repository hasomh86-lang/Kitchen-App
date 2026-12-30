/**
 * Test harness: the real API (worker/index.ts) on the production storage shims
 * (server/shims.ts — node:sqlite + files on disk), in a throwaway directory.
 * Requests go straight into the Hono app; no port is opened.
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import app from '../worker/index';
import { DiskKV, SqliteD1, migrate } from '../server/shims';

const HOST = 'kitchen.test';
const ORIGIN = `http://${HOST}`;

export interface Reply<T = any> { status: number; body: T; headers: Headers }

/** One browser: keeps its own session cookie. */
export class Client {
  private cookie = '';
  constructor(private env: unknown) {}

  async call<T = any>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply<T>> {
    const res = await app.fetch(
      new Request(ORIGIN + path, {
        method,
        headers: {
          host: HOST,
          origin: ORIGIN,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(this.cookie ? { cookie: this.cookie } : {}),
          ...headers,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      }),
      this.env as any,
    );
    const set = res.headers.getSetCookie();
    if (set.length) this.cookie = set.map((c) => c.split(';')[0]).join('; ');
    const text = await res.text();
    let parsed: any = text;
    try { parsed = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, body: parsed, headers: res.headers };
  }

  get = <T = any>(path: string, headers?: Record<string, string>) => this.call<T>('GET', path, undefined, headers);
  post = <T = any>(path: string, body: unknown = {}) => this.call<T>('POST', path, body);
  patch = <T = any>(path: string, body: unknown = {}) => this.call<T>('PATCH', path, body);
  del = <T = any>(path: string) => this.call<T>('DELETE', path);

  /** Same as call(), but fails the test with the server's message when the status is not the expected one. */
  async ok<T = any>(method: string, path: string, body?: unknown, expect = method === 'POST' ? [200, 201] : [200]): Promise<T> {
    const r = await this.call<T>(method, path, body);
    if (!expect.includes(r.status)) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  }
}

export interface Kitchen {
  db: SqliteD1;
  admin: Client;
  /** A browser with no session. */
  guest(): Client;
  /** A signed-in member of staff with the given role, assigned to the given menus. */
  staff(role: 'sub-admin' | 'butler' | 'chef', menuIds: string[]): Promise<Client>;
  /** A fresh, empty menu with one category and one device code. */
  menu(): Promise<{ id: string; slug: string; categoryId: string; deviceToken: string }>;
  close(): void;
}

const migrationFiles = (upTo?: string) => {
  const dir = join(process.cwd(), 'migrations');
  return readdirSync(dir)
    .filter((f) => f.endsWith('.sql') && (!upTo || f <= upTo))
    .map((name) => ({ name, sql: readFileSync(join(dir, name), 'utf8') }));
};

/** Runs migrations quietly (the shim logs each one it applies). */
export function applyMigrations(db: SqliteD1, upTo?: string) {
  const log = console.log;
  console.log = () => {};
  try { migrate(db, migrationFiles(upTo)); } finally { console.log = log; }
}

let seq = 0;

export async function startKitchen(opts: { migrateUpTo?: string } = {}): Promise<Kitchen> {
  const dir = mkdtempSync(join(tmpdir(), 'kitchen-test-'));
  const db = new SqliteD1(join(dir, 'kitchen.db'));
  applyMigrations(db, opts.migrateUpTo);
  const env = {
    DB: db,
    IMAGES: new DiskKV(join(dir, 'images')),
    ASSETS: { fetch: () => new Response('Not found', { status: 404 }) },
    APP_NAME: 'Test Kitchen',
  };

  const admin = new Client(env);
  await admin.ok('POST', '/api/auth/setup', { email: 'owner@kitchen.test', password: 'correct-horse-1', firstName: 'Test', lastName: 'Owner' });
  const { client } = await admin.ok('POST', '/api/admin/clients', { name: 'Test House' });

  return {
    db,
    admin,
    guest: () => new Client(env),
    async staff(role, menuIds) {
      const n = ++seq;
      const email = `${role}-${n}@kitchen.test`;
      await admin.ok('POST', '/api/admin/users', { email, password: 'correct-horse-1', firstName: role, lastName: String(n), role, menuIds });
      const c = new Client(env);
      await c.ok('POST', '/api/auth/login', { email, password: 'correct-horse-1' });
      return c;
    },
    async menu() {
      const n = ++seq;
      const { menu } = await admin.ok('POST', '/api/admin/menus', { clientId: client.id, name: `Menu ${n}`, slug: `menu-${n}` });
      const { category } = await admin.ok('POST', `/api/catalog/menus/${menu.id}/categories`, { name: { en: 'Mains', ar: 'الأطباق الرئيسية' } });
      const { token } = await admin.ok('POST', `/api/admin/menus/${menu.id}/devices`, { name: 'Test tablet' });
      return { id: menu.id, slug: menu.slug, categoryId: category.id, deviceToken: token };
    },
    close() {
      db.db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
