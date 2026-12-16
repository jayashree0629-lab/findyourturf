import { useCallback, useRef, useState, type ReactElement } from 'react';
import { ActivityIndicator, Linking, Modal, Platform, StatusBar, StyleSheet, View } from 'react-native';
import { WebView } from 'react-native-webview';

import { AppText, Button } from '@/components/ui';
import { ApiError } from '@/services/http';
import { createPaymentOrder, fetchPaymentStatus, verifyPayment, type OrderReply } from '@/services/payments';
import { colors, spacing } from '@/theme';
import { actionMessage } from '@/utils/describeError';
import { buildCheckoutHtml, isWebUrl, parseWebEvent, resultFromStatus, type PayResult, type WebEvent } from '@/utils/payment';

type Attempt = { phone: string; orderId: string; resolve: (r: PayResult) => void; settled: boolean; verifying: boolean };

// Razorpay Standard Checkout inside a WebView (works in Expo Go and in a built app, no native change needed).
//   const { pay, element } = usePayOnline();   ...   const result = await pay(bookingId, phone);   ...   {element}
// The result is decided by OUR server (verify / status), never by what the page says. TEST MODE keys only: the server refuses live keys.
export function usePayOnline(): { pay: (bookingId: string, phone: string) => Promise<PayResult>; element: ReactElement | null } {
  const [order, setOrder] = useState<OrderReply | null>(null);
  const attempt = useRef<Attempt | null>(null);

  const finish = useCallback((result: PayResult) => {
    const a = attempt.current;
    if (!a || a.settled) return;
    a.settled = true;
    attempt.current = null;
    setOrder(null);
    a.resolve(result);
  }, []);

  const askServer = useCallback(
    async (fallback: PayResult) => {
      const a = attempt.current;
      if (!a) return;
      try {
        finish(resultFromStatus(await fetchPaymentStatus(a.orderId, a.phone), fallback));
      } catch {
        finish(fallback);
      }
    },
    [finish],
  );

  const onEvent = useCallback(
    async (event: WebEvent) => {
      const a = attempt.current;
      if (!a || a.settled) return;
      const waiting: PayResult = { state: 'pending', orderId: a.orderId, message: 'We could not confirm your payment yet. If money was deducted it is checked automatically; check again in a minute and do not pay twice.' };
      if (event.type === 'success') {
        a.verifying = true; // the page closes itself after a success: that is not a cancel
        try {
          const out = await verifyPayment({ orderId: event.orderId, paymentId: event.paymentId, signature: event.signature, phone: a.phone });
          finish(resultFromStatus(out, waiting));
        } catch (error) {
          if (error instanceof ApiError && error.code === 'PAYMENT_MISMATCH') finish({ state: 'failed', message: 'The payment did not match this booking, so it was not counted.' });
          else await askServer(waiting); // the money may have been taken even though our answer was lost: ask, never assume
        }
      } else if (event.type === 'dismissed') {
        if (!a.verifying) await askServer({ state: 'cancelled', message: 'Payment cancelled. Your slot is held for a few minutes: you can try again.' });
      } else if (event.type === 'loaderror') {
        finish({ state: 'error', message: 'The payment window could not be loaded. Check your connection and try again.' });
      }
      // 'failed' only informs: Razorpay lets the player retry inside the window; the final answer comes from the server.
    },
    [askServer, finish],
  );

  const pay = useCallback(async (bookingId: string, phone: string): Promise<PayResult> => {
    let reply: OrderReply;
    try {
      reply = await createPaymentOrder(bookingId, phone);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'ALREADY_PAID') return { state: 'paid' };
      if (error instanceof ApiError && error.code === 'HOLD_EXPIRED') return { state: 'expired', message: 'The payment window for this booking ended and the slot was released. Please book again.' };
      return { state: 'error', message: actionMessage(error) };
    }
    return new Promise<PayResult>((resolve) => {
      attempt.current = { phone, orderId: reply.orderId, resolve, settled: false, verifying: false };
      setOrder(reply);
    });
  }, []);

  const close = useCallback(() => void onEvent({ type: 'dismissed' }), [onEvent]);

  const element = order ? (
    <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={close}>
      <View style={styles.screen}>
        <View style={styles.bar}>
          <AppText variant="subheading" style={styles.grow}>
            Secure payment
          </AppText>
          <Button title="Close" variant="ghost" size="sm" onPress={close} />
        </View>
        <WebView
          style={styles.grow}
          source={{ html: buildCheckoutHtml(order), baseUrl: 'https://checkout.razorpay.com' }}
          originWhitelist={['*']}
          javaScriptEnabled
          domStorageEnabled
          setSupportMultipleWindows={false}
          startInLoadingState
          renderLoading={() => (
            <View style={styles.loading}>
              <ActivityIndicator color={colors.primary} />
            </View>
          )}
          onMessage={(e) => {
            const event = parseWebEvent(e.nativeEvent.data);
            if (event) void onEvent(event);
          }}
          onShouldStartLoadWithRequest={(request) => {
            if (isWebUrl(request.url)) return true;
            void Linking.openURL(request.url).catch(() => undefined); // UPI / bank apps open outside the window
            return false;
          }}
          onError={() => void onEvent({ type: 'loaderror' })}
        />
      </View>
    </Modal>
  ) : null;

  return { pay, element };
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background, paddingTop: Platform.OS === 'android' ? StatusBar.currentHeight ?? 0 : 44 },
  bar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.lg, paddingVertical: spacing.sm },
  grow: { flex: 1 },
  loading: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
});
