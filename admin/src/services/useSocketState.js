import { useEffect, useState } from "react";
import { socket } from "./socket";

// The real state of the Socket.IO connection: "connected", "connecting" or "disconnected".
export function useSocketState() {
  const [state, setState] = useState(socket.connected ? "connected" : "connecting");
  useEffect(() => {
    const on = () => setState("connected");
    const off = () => setState("disconnected");
    socket.on("connect", on);
    socket.on("disconnect", off);
    socket.on("connect_error", off);
    return () => {
      socket.off("connect", on);
      socket.off("disconnect", off);
      socket.off("connect_error", off);
    };
  }, []);
  return state;
}
