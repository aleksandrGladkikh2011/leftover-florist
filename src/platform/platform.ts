import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { startShop, type RunningShop, type ShopOptions } from '../app/shop.js';
import { ShopRegistry, shopSlug, type ShopRecord } from './registry.js';

/** Общие настройки, одинаковые для всех мастерских платформы */
export type ShopDefaults = Omit<ShopOptions, 'id' | 'name' | 'dbPath' | 'cabinetPort' | 'env'>;

const PAGE = readFileSync(new URL('./connect.html', import.meta.url), 'utf8');
const MAX_SHOPS = 20;

/**
 * Платформа на одном компьютере: реестр мастерских и страница «Подключить мастерскую».
 * Каждая мастерская работает в этом же процессе со своей базой, ботом и кабинетом на своём порту.
 */
export class Platform {
  readonly shops = new Map<string, RunningShop>();
  private registry: ShopRegistry;

  constructor(
    private dataDir: string,
    private basePort: number,
    private defaults: ShopDefaults,
  ) {
    this.registry = new ShopRegistry(join(dataDir, 'shops.json'));
  }

  records(): ShopRecord[] {
    return this.registry.list();
  }

  /** Мастерская по умолчанию: существующая база и значения из .env — так старый запуск продолжает работать */
  ensureDefault(rec: { name: string; dbPath: string }): void {
    if (this.registry.list().length) return;
    this.registry.add({ id: 'main', name: rec.name, dbPath: rec.dbPath, port: this.basePort });
  }

  async startAll(env: ShopOptions['env']): Promise<void> {
    for (const rec of this.registry.list()) {
      await this.launch(rec, rec.id === 'main' ? env : undefined);
    }
  }

  private async launch(rec: ShopRecord, env?: ShopOptions['env']): Promise<RunningShop> {
    const shop = await startShop({ ...this.defaults, id: rec.id, name: rec.name, dbPath: rec.dbPath, cabinetPort: rec.port, env });
    this.shops.set(rec.id, shop);
    console.log(`Мастерская «${shop.name()}»: кабинет ${shop.link()}`);
    return shop;
  }

  /** Новая мастерская: запись в реестр, своя база с демо-складом, кабинет поднимается сразу */
  async create(name: string): Promise<RunningShop> {
    const clean = name.trim().replace(/\s+/g, ' ').slice(0, 60);
    if (clean.length < 2) throw new Error('Назовите мастерскую — хотя бы два символа');
    const existing = this.registry.list();
    if (existing.length >= MAX_SHOPS) throw new Error('На этом компьютере уже много мастерских');
    const id = shopSlug(clean, existing.map((s) => s.id));
    const rec = this.registry.add({ id, name: clean, dbPath: join(this.dataDir, `${id}.db`), port: this.registry.nextPort(this.basePort) });
    return this.launch(rec);
  }

  async stopAll(): Promise<void> {
    for (const shop of this.shops.values()) await shop.stop().catch(() => undefined);
    this.shops.clear();
  }

  /** Страница подключения: название → мастерская поднята → переход в её кабинет */
  serve(port: number, host: string): Server {
    const server = createServer(async (req, res) => {
      const send = (status: number, data: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(data));
      };
      try {
        const url = new URL(req.url ?? '/', 'http://localhost');
        if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/connect')) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
          return res.end(PAGE);
        }
        if (req.method === 'GET' && url.pathname === '/api/info') {
          return send(200, { shops: this.records().length });
        }
        if (req.method === 'POST' && url.pathname === '/api/shops') {
          if (req.headers['x-connect'] !== '1') return send(403, { error: 'Запрос не со страницы подключения' });
          let raw = '';
          for await (const c of req) {
            raw += c;
            if (raw.length > 10_000) return send(413, { error: 'Слишком большой запрос' });
          }
          const name = String((JSON.parse(raw || '{}') as { name?: unknown }).name ?? '');
          const shop = await this.create(name);
          return send(200, { id: shop.id, name: shop.name(), link: shop.link() });
        }
        send(404, { error: 'Нет такой страницы' });
      } catch (e) {
        send(400, { error: (e as Error).message });
      }
    });
    server.listen(port, host);
    return server;
  }
}
