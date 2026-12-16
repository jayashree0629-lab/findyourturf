// Add-ons and coupons: the choices a player makes and what is sent to the server. The SERVER prices everything; these
// helpers only build the request and show the numbers it returned. No React and no storage, so they can be tested.

export type AddonType = 'photography' | 'videography' | 'coach' | 'equipment';

export const ADDON_TYPE_LABEL: Record<AddonType, string> = {
  photography: 'Photography',
  videography: 'Videography',
  coach: 'Coach',
  equipment: 'Equipment',
};

export type Addon = {
  id: string;
  type: AddonType;
  name: string;
  description: string;
  price: number;
  priceUnit: string;
  sport: string;
};

const ADDON_TYPES: readonly string[] = ['photography', 'videography', 'coach', 'equipment'];
const text = (value: unknown) => (typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '');

export function toAddon(raw: Record<string, unknown>): Addon | null {
  const id = text(raw._id);
  const type = text(raw.type);
  const price = Number(raw.price);
  if (!id || !ADDON_TYPES.includes(type) || !Number.isFinite(price) || price < 0) return null;
  return {
    id,
    type: type as AddonType,
    name: text(raw.name) || 'Add-on',
    description: text(raw.description),
    price,
    priceUnit: text(raw.priceUnit),
    sport: text(raw.sport),
  };
}

// serviceId -> quantity. Photography, videography and coach are one each; only equipment can be more than one.
export type AddonSelection = Record<string, number>;

export const MAX_EQUIPMENT_QUANTITY = 20;

export function toggleAddon(selection: AddonSelection, addon: Addon): AddonSelection {
  const next = { ...selection };
  if (next[addon.id]) {
    delete next[addon.id];
    return next;
  }
  next[addon.id] = 1;
  return next;
}

export function setEquipmentQuantity(selection: AddonSelection, id: string, quantity: number): AddonSelection {
  const next = { ...selection };
  const q = Math.min(MAX_EQUIPMENT_QUANTITY, Math.max(0, Math.floor(quantity)));
  if (q <= 0) delete next[id];
  else next[id] = q;
  return next;
}

// Choosing a second photographer replaces the first (one per kind), so the selection stays valid.
export function chooseAddon(selection: AddonSelection, addon: Addon, all: readonly Addon[]): AddonSelection {
  if (addon.type === 'equipment' || selection[addon.id]) return toggleAddon(selection, addon);
  const sameKind = all.filter((a) => a.type === addon.type).map((a) => a.id);
  const next = { ...selection };
  for (const id of sameKind) delete next[id];
  next[addon.id] = 1;
  return next;
}

export function addonPayload(selection: AddonSelection): { serviceId: string; quantity: number }[] {
  return Object.entries(selection)
    .filter(([, quantity]) => quantity > 0)
    .map(([serviceId, quantity]) => ({ serviceId, quantity }))
    .sort((a, b) => a.serviceId.localeCompare(b.serviceId));
}

// Keep only add-ons that still exist (the list can change while the screen is open).
export function pruneSelection(selection: AddonSelection, available: readonly Addon[]): AddonSelection {
  const ids = new Set(available.map((a) => a.id));
  return Object.fromEntries(Object.entries(selection).filter(([id]) => ids.has(id)));
}

export type Discount = { code: string; label: string; discount: number };

// The coupon can never take the price below zero, whatever the server sent.
export function payableTotal(total: number, discount: number): number {
  const d = Number.isFinite(discount) ? Math.max(0, discount) : 0;
  return Math.max(0, Math.round(total - Math.min(d, total)));
}

export function normaliseCode(value: string): string {
  return value.trim().toUpperCase().replace(/\s+/g, '');
}
