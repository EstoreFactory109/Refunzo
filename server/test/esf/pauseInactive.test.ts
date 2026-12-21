import { describe, expect, it } from 'vitest';
import { planPause, type PauseRow } from '../../src/esf/pauseInactive.js';

const row = (id: string, over: Partial<PauseRow> = {}): PauseRow => ({ id, name: id, fetchedOk: 0, served: 0, dataOnly: 0, ...over });

describe('planPause (one-time cleanup of existing accounts)', () => {
  it('keeps people fetched OK in the last 2 days, served people and data-only people; pauses the rest', () => {
    const plan = planPause([
      row('fetched', { fetchedOk: 1 }),
      row('served', { served: '1' }),
      row('data-only', { dataOnly: 1 }),
      row('served-and-fetched', { served: 1, fetchedOk: 1 }),
      row('idle'),
      row('idle-2', { fetchedOk: '0' }),
    ]);
    expect(plan).toEqual({ withConnection: 6, keptFetched: 1, keptServed: 2, keptDataOnly: 1, pause: ['idle', 'idle-2'] });
  });

  it('pauses nobody when there is nobody', () => {
    expect(planPause([])).toEqual({ withConnection: 0, keptFetched: 0, keptServed: 0, keptDataOnly: 0, pause: [] });
  });
});
