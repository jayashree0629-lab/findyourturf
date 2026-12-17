import { type Addon, type Discount, toAddon } from '@/utils/extras';
import { apiGet, apiPost } from './http';

export async function fetchAddons(turfSports: string[] = []): Promise<Addon[]> {
  const query = turfSports.length ? `?turfSports=${encodeURIComponent(turfSports.join(','))}` : '';
  const data = await apiGet<unknown>(`/api/addons${query}`);
  if (!Array.isArray(data)) return [];
  return data.map((row) => toAddon((row ?? {}) as Record<string, unknown>)).filter((a): a is Addon => a !== null);
}

// Coupons belong to a phone number. The server checks the code, the minimum order and whether it was already used.
export async function validateCoupon(code: string, phone: string, subtotal: number): Promise<Discount> {
  const data = await apiPost<{ code?: string; label?: string; discount?: number }>('/api/coupons/validate', {
    code,
    phone,
    subtotal,
  });
  return { code: String(data.code ?? code), label: String(data.label ?? ''), discount: Number(data.discount) || 0 };
}

export type MyCoupon = { code: string; label: string; minOrder: number; expiresAt: string | null };

export async function fetchMyCoupons(phone: string): Promise<MyCoupon[]> {
  const data = await apiGet<{ coupons?: Record<string, unknown>[] }>(`/api/coupons/mine?phone=${encodeURIComponent(phone)}`);
  return (data.coupons ?? []).map((c) => ({
    code: String(c.code ?? ''),
    label: String(c.label ?? ''),
    minOrder: Number(c.minOrder) || 0,
    expiresAt: typeof c.expiresAt === 'string' ? c.expiresAt : null,
  }));
}
