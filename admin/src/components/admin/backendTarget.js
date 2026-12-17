const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export function describeBackend(apiUrl) {
  try {
    const url = new URL(apiUrl);
    const local = LOCAL_HOSTS.has(url.hostname);
    return { host: url.host, local, label: local ? "Local computer (development / test)" : "Remote server" };
  } catch {
    return { host: String(apiUrl || ""), local: false, label: "Unknown" };
  }
}
