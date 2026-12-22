import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import type { Server } from 'http';

// DATA_DIR przed importem modułów dotykających config
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ike-test-deposits-'));
process.env.DATA_DIR = tmpDir;

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  const { default: portfolioRouter } = await import('../portfolio.js');
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.portfolioId = 'default';
    next();
  });
  app.use('/api/portfolio', portfolioRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Brak portu testowego');
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((err) => (err ? reject(err) : resolve())),
  );
  const { closeDb } = await import('../../db/connection.js');
  closeDb('default');
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const postDeposit = (body: object) =>
  fetch(`${baseUrl}/api/portfolio/deposits`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ date: '2024-01-03', amount: 12.5, ...body }),
  });

describe('POST /deposits — waluta', () => {
  it('wpłata ze skrzynki zachowuje walutę wiersza, a bez waluty zostaje PLN', async () => {
    expect((await postDeposit({ currency: 'USD' })).ok).toBe(true);
    expect((await postDeposit({ type: 'withdrawal', currency: 'EUR' })).ok).toBe(true);
    expect((await postDeposit({})).ok).toBe(true);

    const { getAllOperations } = await import('../../db/operations-repo.js');
    const saved = getAllOperations('default').map((o) => `${o.amount} ${o.currency}`);
    expect(saved.sort()).toEqual(['-12.5 EUR', '12.5 PLN', '12.5 USD']);
  });

  it('kod spoza ISO → 400', async () => {
    expect((await postDeposit({ currency: 'zł' })).status).toBe(400);
  });
});
