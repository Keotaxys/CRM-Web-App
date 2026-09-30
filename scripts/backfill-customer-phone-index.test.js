import { describe, expect, it, vi } from 'vitest';

import { main } from './backfill-customer-phone-index.mjs';

const PROJECT = 'crm-web-app-97b91';

function services(customers, indexes = []) {
  return {
    listCustomers: vi.fn(async () => customers),
    listPhoneIndexes: vi.fn(async () => indexes),
    writePhoneIndexes: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
  };
}

describe('customer phone-index CLI', () => {
  it('defaults to dry-run and writes a PII-minimized private artifact without remote writes', async () => {
    const connected = services([
      { id: 'customer-secret', name: 'Private Person', phone: '020 5555 1111', branchId: '020', recordState: 'active' },
    ]);
    const writeArtifact = vi.fn(async () => undefined);
    const logger = { log: vi.fn(), error: vi.fn() };

    const result = await main([
      '--project', PROJECT,
      '--out', 'artifacts/private/customer-phone-index/reviewed.json',
    ], {}, {
      connect: async () => connected,
      writeArtifact,
      now: () => new Date('2026-10-01T03:00:00.000Z'),
      logger,
    });

    expect(result).toMatchObject({ mode: 'DRY_RUN', project: PROJECT, summary: { blocking: 0 } });
    expect(writeArtifact).toHaveBeenCalledOnce();
    const [artifact, output] = writeArtifact.mock.calls[0];
    expect(output).toMatch(/artifacts[\\/]private[\\/]customer-phone-index[\\/]reviewed\.json$/);
    expect(JSON.stringify(artifact)).not.toContain('customer-secret');
    expect(JSON.stringify(artifact)).not.toContain('Private Person');
    expect(JSON.stringify(artifact)).not.toContain('020 5555 1111');
    expect(connected.writePhoneIndexes).not.toHaveBeenCalled();
    expect(connected.close).toHaveBeenCalledOnce();
  });

  it('writes the dry-run artifact before failing non-zero for blocking records', async () => {
    const connected = services([{ id: 'bad-secret', phone: '5555', branchId: '020' }]);
    const writeArtifact = vi.fn(async () => undefined);

    await expect(main(['--project', PROJECT], {}, {
      connect: async () => connected,
      writeArtifact,
      logger: { log: vi.fn(), error: vi.fn() },
      now: () => new Date('2026-10-01T03:00:00.000Z'),
    })).rejects.toThrow(/blocking/i);
    expect(writeArtifact).toHaveBeenCalledOnce();
    expect(connected.writePhoneIndexes).not.toHaveBeenCalled();
    expect(connected.close).toHaveBeenCalledOnce();
  });

  it('applies only the exact live reviewed plan in bounded index-only batches', async () => {
    const connected = services([
      { id: 'customer-one', phone: '020 5555 2222', branchId: '020', recordState: 'active' },
      { id: 'customer-two', phone: '+856 20 5555 2222', branchId: '050', recordState: 'active' },
    ]);
    const dry = await main(['--project', PROJECT], {}, {
      connect: async () => connected,
      writeArtifact: vi.fn(async () => undefined),
      logger: { log: vi.fn(), error: vi.fn() },
      now: () => new Date('2026-10-01T03:00:00.000Z'),
    });
    connected.writePhoneIndexes.mockClear();

    const applied = await main([
      '--apply',
      '--project', PROJECT,
      '--confirm-project', PROJECT,
      '--confirm-plan-digest', dry.digest.value,
    ], { ALLOW_CUSTOMER_PHONE_INDEX: PROJECT }, {
      connect: async () => connected,
      logger: { log: vi.fn(), error: vi.fn() },
    });

    expect(applied).toMatchObject({ mode: 'APPLY', project: PROJECT, writes: 1 });
    expect(connected.writePhoneIndexes).toHaveBeenCalledOnce();
    expect(connected.writePhoneIndexes.mock.calls[0][1]).toEqual({ batchSize: 400 });
    expect(JSON.stringify(connected.writePhoneIndexes.mock.calls[0][0])).toContain('customer-one');
    expect(JSON.stringify(connected.writePhoneIndexes.mock.calls[0][0])).toContain('customer-two');
  });

  it('blocks apply before remote writes when a confirmation or digest is wrong', async () => {
    const connected = services([
      { id: 'customer-one', phone: '020 5555 3333', branchId: '020', recordState: 'active' },
    ]);

    await expect(main([
      '--apply', '--project', PROJECT, '--confirm-project', PROJECT,
      '--confirm-plan-digest', '0'.repeat(64),
    ], { ALLOW_CUSTOMER_PHONE_INDEX: PROJECT }, {
      connect: async () => connected,
      logger: { log: vi.fn(), error: vi.fn() },
    })).rejects.toThrow(/apply blocked/i);
    expect(connected.writePhoneIndexes).not.toHaveBeenCalled();
  });
});
