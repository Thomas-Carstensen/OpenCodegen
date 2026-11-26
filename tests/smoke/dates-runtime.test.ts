import {describe, test, expect, beforeAll, afterAll, afterEach} from 'bun:test';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import type {OpenAPIV3} from 'openapi-types';
import {generateCode, writeGeneratedFiles} from '../../src/codegen/index.js';

// Generates the 'Date' flavour client for the dates fixture through the real write path (Prettier included), imports
// it and drives it against a stubbed fetch. The only test that proves the generated date conversion runs correctly;
// every other date test compares generated text.

const FIXTURE_SPEC = join(import.meta.dir, '..', 'fixtures', 'dates-spec.json');

interface SentRequest {
  url: URL;
  init: RequestInit;
}

/** The parts of the generated clients this test calls, typed loosely because they are imported at runtime. */
interface GeneratedClient {
  [method: string]: (...args: unknown[]) => Promise<unknown>;
}
type ClientClass = new (config: {baseUrl: string; reviver?: (key: string, value: unknown) => unknown}) => GeneratedClient;

const realFetch = globalThis.fetch;
let sent: SentRequest[] = [];

/** Answers every request with one status and JSON body, recording what was sent. */
const stubFetch = (body: unknown, status = 200): void => {
  sent = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent.push({url: new URL(url), init});
    const payload = status === 204 ? null : JSON.stringify(body);
    return new Response(payload, {status, headers: {'content-type': 'application/json'}});
  }) as typeof fetch;
};

const lastSent = (): SentRequest => sent[sent.length - 1]!;

describe('generated client date conversion (dateType Date)', () => {
  let workDir: string;
  let clients: Record<string, ClientClass>;
  const client = (name: string, config: {reviver?: (key: string, value: unknown) => unknown} = {}) =>
    new clients[name]!({baseUrl: 'https://api.test', ...config});

  beforeAll(async () => {
    workDir = mkdtempSync(join(tmpdir(), 'opencodegen-dates-'));
    const doc = JSON.parse(readFileSync(FIXTURE_SPEC, 'utf-8')) as OpenAPIV3.Document;
    const files = generateCode(doc, {
      source: FIXTURE_SPEC,
      target: workDir,
      codegen: {dateType: 'Date', enumType: 'constObject', propertyNameStyle: 'original', nullableType: 'null'},
    });
    await writeGeneratedFiles(files, workDir);

    clients = {};
    for (const file of ['events-client.ts', 'shapes-client.ts', 'days-client.ts', 'uploads-client.ts']) {
      Object.assign(clients, await import(join(workDir, file)));
    }
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  afterAll(() => {
    rmSync(workDir, {recursive: true, force: true});
  });

  describe('reading a response', () => {
    test('date-time and date fields become Date instances, a date as local midnight of its day', async () => {
      stubFetch({at: '2026-11-26T10:30:00Z', day: '2026-11-26', note: 'x', time: '10:30:00'});

      const event = (await client('EventsClient').getEvent('1')) as Record<string, unknown>;

      expect(event.at).toBeInstanceOf(Date);
      expect((event.at as Date).toISOString()).toBe('2026-11-26T10:30:00.000Z');
      expect(event.day).toEqual(new Date(2026, 10, 26));
      expect(event.time).toBe('10:30:00');
    });

    test('strings that look like dates stay strings outside date positions', async () => {
      stubFetch({at: '2026-11-26T10:30:00Z', day: '2026-11-26', note: '2026-11-26'});
      const event = (await client('EventsClient').getEvent('1')) as Record<string, unknown>;

      stubFetch({name: 'x', looksLikeADate: '2026-11-26T10:30:00Z'});
      const plain = (await client('EventsClient').getPlain()) as Record<string, unknown>;

      expect(event.note).toBe('2026-11-26');
      expect(plain.looksLikeADate).toBe('2026-11-26T10:30:00Z');
    });

    test('null and absent date fields stay null and absent', async () => {
      stubFetch({legacy: null, nullFirst: null});

      const result = (await client('EventsClient').getNullableDates()) as Record<string, unknown>;

      expect(result).toEqual({legacy: null, nullFirst: null});
    });

    test('dates are converted through a generic instantiation', async () => {
      stubFetch({items: [{at: '2026-11-26T10:30:00Z', day: '2026-11-26'}], total: 1, generatedAt: '2026-11-27T00:00:00Z'});

      const page = (await client('EventsClient').getEventPage()) as {items: Record<string, unknown>[]; generatedAt: unknown};

      expect(page.items[0]!.at).toBeInstanceOf(Date);
      expect(page.items[0]!.day).toEqual(new Date(2026, 10, 26));
      expect(page.generatedAt).toBeInstanceOf(Date);
    });

    test('every allOf member applies to the same value', async () => {
      stubFetch({at: '2026-11-26T10:30:00Z', day: '2026-11-26', endsOn: '2026-11-28'});

      const derived = (await client('EventsClient').getDerivedEvent()) as Record<string, unknown>;

      expect(derived.at).toBeInstanceOf(Date);
      expect(derived.day).toEqual(new Date(2026, 10, 26));
      expect(derived.endsOn).toEqual(new Date(2026, 10, 28));
    });

    test('a union branch is picked by the exact discriminator value, and an unknown value is left unconverted', async () => {
      stubFetch([
        {kind: 'circle', drawnAt: '2026-11-26T10:30:00Z'},
        {kind: 'Square', drawnOn: '2026-11-26'},
        {kind: 'triangle', drawnAt: '2026-11-26T10:30:00Z'},
        {kind: 'square', drawnOn: '2026-11-26'},
      ]);

      const shapes = (await client('ShapesClient').listShapes()) as Record<string, unknown>[];

      expect(shapes[0]!.drawnAt).toBeInstanceOf(Date);
      expect(shapes[1]!.drawnOn).toEqual(new Date(2026, 10, 26));
      expect(shapes[2]!.drawnAt).toBe('2026-11-26T10:30:00Z');
      expect(shapes[3]!.drawnOn).toBe('2026-11-26');
    });

    test('a declared non-date property beside date additionalProperties is not read as an extra key', async () => {
      stubFetch({label: '2026-11-26', createdAt: '2026-11-26T10:30:00Z', other: '2026-11-27'});

      const mixed = (await client('EventsClient').getMixed()) as Record<string, unknown>;

      expect(mixed.label).toBe('2026-11-26');
      expect(mixed.createdAt).toBeInstanceOf(Date);
      expect(mixed.other).toEqual(new Date(2026, 10, 27));
    });

    test('the user reviver sees wire strings, and the dates are converted after it', async () => {
      stubFetch({at: '2026-11-26T10:30:00Z', day: '2026-11-26', note: 'x'});
      const seen: unknown[] = [];
      const reviver = (key: string, value: unknown) => {
        if (key === 'at') seen.push(value);
        return key === 'note' ? 'revived' : value;
      };

      const event = (await client('EventsClient', {reviver}).getEvent('1')) as Record<string, unknown>;

      expect(seen).toEqual(['2026-11-26T10:30:00Z']);
      expect(event.at).toBeInstanceOf(Date);
      expect(event.note).toBe('revived');
    });

    test('an error body is converted when every error response shares one schema', async () => {
      stubFetch({title: 'Bad', occurredAt: '2026-11-26T10:30:00Z'}, 400);

      const error = (await client('EventsClient')
        .createEvent({at: new Date(), day: new Date()})
        .catch((e: unknown) => e)) as {status: number; body: Record<string, unknown>};

      expect(error.status).toBe(400);
      expect(error.body.title).toBe('Bad');
      expect(error.body.occurredAt).toBeInstanceOf(Date);
    });
  });

  describe('sending a request', () => {
    test('a date is written as its local day, a date-time through toJSON, and the caller object is untouched', async () => {
      stubFetch({at: '2026-11-26T10:30:00Z', day: '2026-11-26'}, 201);
      const at = new Date(Date.UTC(2026, 10, 26, 10, 30));
      const day = new Date(2026, 10, 26);
      const body = {at, day, note: '2026-11-26'};

      await client('EventsClient').createEvent(body);

      expect(JSON.parse(lastSent().init.body as string)).toEqual({at: '2026-11-26T10:30:00.000Z', day: '2026-11-26', note: '2026-11-26'});
      expect(body).toEqual({at, day, note: '2026-11-26'});
      expect(body.day).toBe(day);
    });

    test('an invalid date at a date position is written as null, as toJSON would', async () => {
      stubFetch({at: '2026-11-26T10:30:00Z', day: '2026-11-26'}, 201);

      await client('EventsClient').createEvent({at: new Date(Number.NaN), day: new Date(Number.NaN)});

      expect(JSON.parse(lastSent().init.body as string)).toEqual({at: null, day: null});
    });

    test('multipart date fields carry the local day, date-time fields toISOString', async () => {
      stubFetch(null, 204);

      await client('UploadsClient').upload({day: new Date(2026, 10, 26), at: new Date(Date.UTC(2026, 10, 26, 10, 30))});

      const form = lastSent().init.body as FormData;
      expect(form.get('day')).toBe('2026-11-26');
      expect(form.get('at')).toBe('2026-11-26T10:30:00.000Z');
    });

    test('absent optional header and cookie params add no key, and present ones are sent', async () => {
      stubFetch({});

      await client('EventsClient').getMixed();
      const bare = lastSent().init.headers as Record<string, string>;

      await client('EventsClient').getMixed({'X-Trace': 'abc', 'X-Until': new Date(2026, 10, 26)}, {session: 's 1'});
      const full = lastSent().init.headers as Record<string, string>;

      expect(Object.keys(bare)).not.toContain('X-Trace');
      expect(Object.keys(bare)).not.toContain('X-Until');
      expect(Object.keys(bare)).not.toContain('Cookie');
      expect(full['X-Trace']).toBe('abc');
      expect(full['X-Until']).toBe('2026-11-26');
      expect(full.Cookie).toBe('session=s%201');
    });

    test('date parameters reach the path, query and headers as ISO strings', async () => {
      stubFetch([]);

      await client('DaysClient').listDayEvents(new Date(2026, 10, 26), new Date(Date.UTC(2026, 10, 25, 8)), {
        from: new Date(Date.UTC(2026, 10, 1)),
        days: [new Date(2026, 10, 26), new Date(2026, 10, 27)],
        stamps: [new Date(Date.UTC(2026, 0, 1)), new Date(Date.UTC(2026, 0, 2))],
      });

      const {url, init} = lastSent();
      expect(url.pathname).toBe('/days/2026-11-26/events');
      expect(url.searchParams.get('from')).toBe('2026-11-01T00:00:00.000Z');
      expect(url.searchParams.getAll('days')).toEqual(['2026-11-26', '2026-11-27']);
      expect(url.searchParams.get('stamps')).toBe('2026-01-01T00:00:00.000Z,2026-01-02T00:00:00.000Z');
      expect((init.headers as Record<string, string>)['X-Since']).toBe('2026-11-25T08:00:00.000Z');
    });
  });
});

describe('generated clients compile under tsc --strict', () => {
  const tsc = join(import.meta.dir, '..', '..', 'node_modules', 'typescript', 'bin', 'tsc');

  // `verbatimModuleSyntax` is the Vite react-ts default: a value import of a type is an error there (TS1484).
  const settings = {
    'strict': {},
    'strict with verbatimModuleSyntax and isolatedModules': {verbatimModuleSyntax: true, isolatedModules: true},
  };

  describe.each(Object.entries(settings))('%s', (_name, extra) => {
    const flavours = [
      {dateType: 'string', nullableType: 'null'},
      {dateType: 'Date', nullableType: 'null'},
      {dateType: 'Date', nullableType: 'undefined'},
    ] as const;

    test.each(flavours)('%o', async ({dateType, nullableType}) => {
      const dir = mkdtempSync(join(tmpdir(), `opencodegen-strict-${dateType}-`));
      try {
        const doc = JSON.parse(readFileSync(FIXTURE_SPEC, 'utf-8')) as OpenAPIV3.Document;
        const files = generateCode(doc, {
          source: FIXTURE_SPEC,
          target: dir,
          codegen: {dateType, enumType: 'constObject', propertyNameStyle: 'original', nullableType},
        });
        await writeGeneratedFiles(files, dir);
        const tsconfig = {
          compilerOptions: {target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', lib: ['ES2022', 'DOM'], strict: true, noEmit: true, skipLibCheck: true, types: [], ...extra},
          include: ['*.ts'],
        };
        writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify(tsconfig));

        const result = spawnSync(process.execPath, [tsc, '-p', join(dir, 'tsconfig.json')], {encoding: 'utf-8'});

        expect(result.stdout).toBe('');
        expect(result.status).toBe(0);
      } finally {
        rmSync(dir, {recursive: true, force: true});
      }
    }, 120_000);
  });
});
