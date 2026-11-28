import { formitable } from './formitable.js';
import { frank } from './frank.js';
import { guestplan } from './guestplan.js';
import { sevenrooms } from './sevenrooms.js';
import { tablecheck } from './tablecheck.js';
import { tebi } from './tebi.js';
import { zenchef } from './zenchef.js';
import type { Platform } from './types.js';

/** Every booking system Seated can read. The key is the `platform` value in data/restaurants.json. */
export function createPlatforms({
  onUidChange,
  maxDepositCents = 0,
  payCard = '',
}: { onUidChange?: (restaurantId: string, uid: string) => void; maxDepositCents?: number; payCard?: string } = {}): Record<string, Platform> {
  return {
    formitable: formitable(),
    tebi: tebi({ onUidChange, maxDepositCents, payCard }),
    sevenrooms: sevenrooms(),
    guestplan: guestplan(),
    zenchef: zenchef(),
    frank: frank(),
    tablecheck: tablecheck(),
  };
}

/** Demo mode: the same systems, all answered by the fake platform. Only Formitable can "book", as in real life. */
export function demoPlatforms(demo: Platform): Record<string, Platform> {
  const readOnly = (id: string, label: string): Platform => ({ ...demo, id, label: `${label} (demo)`, book: undefined });
  return {
    formitable: demo,
    tebi: readOnly('tebi', 'Tebi'),
    sevenrooms: readOnly('sevenrooms', 'SevenRooms'),
    guestplan: readOnly('guestplan', 'Guestplan'),
    zenchef: readOnly('zenchef', 'Zenchef'),
    frank: readOnly('frank', 'Frank'),
    tablecheck: readOnly('tablecheck', 'TableCheck'),
  };
}
