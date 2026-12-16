import { bookingHeaders } from './bookingKey';
import { apiGet, apiPost } from './http';
import { type CheckoutOrder } from '@/utils/payment';

// Talks to the server's Razorpay routes. The app only ever receives the PUBLIC key id; amounts are made by the server.

export type PaymentConfig = { enabled: boolean; mode: string; holdSeconds: number };

export async function fetchPaymentConfig(): Promise<PaymentConfig> {
  const data = await apiGet<{ enabled?: boolean; mode?: string; holdSeconds?: number }>('/api/payments/razorpay/config');
  return { enabled: data.enabled === true, mode: String(data.mode ?? ''), holdSeconds: Number(data.holdSeconds) || 600 };
}

export type OrderReply = CheckoutOrder & { bookingId: string; reused: boolean; hold: { remainingSeconds: number } };

export async function createPaymentOrder(bookingId: string, phone: string): Promise<OrderReply> {
  return apiPost<OrderReply>('/api/payments/razorpay/order', { bookingId, phone }, await bookingHeaders());
}

export type ServerPaymentState = { state: string; payment?: { error?: { description?: string } | null } | null };

export async function verifyPayment(input: { orderId: string; paymentId: string; signature: string; phone: string }): Promise<ServerPaymentState> {
  return apiPost<ServerPaymentState>('/api/payments/razorpay/verify', input, await bookingHeaders());
}

export async function fetchPaymentStatus(orderId: string, phone: string): Promise<ServerPaymentState> {
  return apiGet<ServerPaymentState>(
    `/api/payments/razorpay/status?orderId=${encodeURIComponent(orderId)}&phone=${encodeURIComponent(phone)}`,
    await bookingHeaders(),
  );
}

export type PaymentLine = { id: string; amount: number; status: string; counted: boolean; receiptNo: string; method: string; capturedAt: string | null; refunded: number };

export async function fetchBookingPayments(bookingId: string, phone: string): Promise<PaymentLine[]> {
  const data = await apiGet<{ payments?: Record<string, unknown>[] }>(
    `/api/payments/razorpay/booking/${encodeURIComponent(bookingId)}/payments?phone=${encodeURIComponent(phone)}`,
    await bookingHeaders(),
  );
  return (data.payments ?? []).map((p) => ({
    id: String(p.id ?? ''),
    amount: Number(p.amount) || 0,
    status: String(p.status ?? ''),
    counted: p.counted === true,
    receiptNo: String(p.receiptNo ?? ''),
    method: String(p.method ?? ''),
    capturedAt: typeof p.capturedAt === 'string' ? p.capturedAt : null,
    refunded: Array.isArray(p.refunds) ? (p.refunds as { amount?: number }[]).reduce((t, r) => t + (Number(r.amount) || 0), 0) : 0,
  }));
}
