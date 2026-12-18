import { describe, expect, it } from 'vitest';
import { receiveDataState } from '../../src/esf/dataThrough.js';
import { MemoryEsfStore } from '../../src/esf/store.js';

const SF = '6f1c2d3e-4b5a-4c6d-8e9f-0a1b2c3d4e5f';
const repos = { persons: { getBySfUserId: async (id: string) => (id === SF ? { id: 'P-1' } : null) } } as never;

describe('central fetch: the shared "data up to" day', () => {
  it('keeps the day per person and marketplace', async () => {
    const store = new MemoryEsfStore();
    expect(await receiveDataState({ repos, store }, { sfUserId: SF, marketplaceId: 'ATVPDKIKX0DER', through: '2026-12-16', windows: { ads: 60 } })).toEqual({ stored: true });
    await receiveDataState({ repos, store }, { sfUserId: SF, marketplaceId: 'A1F83G8C2ARO7P', through: '2026-12-15' });
    expect(await store.dataThrough('P-1')).toEqual({ ATVPDKIKX0DER: '2026-12-16', A1F83G8C2ARO7P: '2026-12-15' });
  });

  it('ignores an unknown person and refuses a bad day', async () => {
    const store = new MemoryEsfStore();
    expect(await receiveDataState({ repos, store }, { sfUserId: '00000000-0000-4000-8000-000000000000', marketplaceId: 'M', through: '2026-12-16' })).toMatchObject({ stored: false });
    await expect(receiveDataState({ repos, store }, { sfUserId: SF, marketplaceId: 'M', through: '16/12/2026' })).rejects.toThrow(/through/);
  });
});
