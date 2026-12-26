import { digest, Fault } from './common.ts';
import { normalizeSearch, webSearchCn } from './web-search-cn.ts';

type Page = Awaited<ReturnType<typeof webSearchCn>>;
export type Delivery = 'api' | 'merged' | 'cache';

// Scope includes the caller, current authorization version and exact task.
// Pending consumers re-check their own turn and grants before receiving data.
export class SearchCache {
  private readonly pages = new Map<string, { expires: number; page: Page }>();
  private readonly flights = new Map<string, Promise<Page>>();
  private readonly clock: () => number;

  constructor(clock: () => number) {
    this.clock = clock;
  }

  async read(
    scope: unknown[],
    args: ReturnType<typeof normalizeSearch>,
    seconds: number,
    usage: { delivery?: Delivery },
    load: () => Promise<Page>,
  ) {
    const key = digest([scope, { ...args, refresh: false }]);
    const now = this.clock();
    for (const [k, v] of this.pages) if (v.expires <= now) this.pages.delete(k);
    const cached = this.pages.get(key);
    if (!args.refresh && cached) {
      usage.delivery = 'cache';
      return cached.page;
    }
    const pending = this.flights.get(key);
    if (pending) {
      usage.delivery = 'merged';
      return pending;
    }
    if (this.flights.size >= 3) throw new Fault('mcp_busy', 409);
    usage.delivery = 'api';
    const request = load();
    this.flights.set(key, request);
    try {
      const page = await request;
      if (seconds && this.flights.get(key) === request) {
        if (this.pages.size >= 128) this.pages.delete(this.pages.keys().next().value!);
        this.pages.set(key, { page, expires: this.clock() + seconds * 1000 });
      }
      return page;
    } finally {
      if (this.flights.get(key) === request) this.flights.delete(key);
    }
  }

  clear() {
    this.pages.clear();
    this.flights.clear();
  }
}
