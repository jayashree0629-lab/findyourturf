import { io } from 'socket.io-client';

import { API_BASE_URL } from '@/config';

// One live connection for the whole app, opened the first time a screen needs it.
// The default transports are kept on purpose: the client starts with ordinary HTTP requests and upgrades to a
// WebSocket only if the server accepts it.
export const socket = io(API_BASE_URL, { autoConnect: false });
