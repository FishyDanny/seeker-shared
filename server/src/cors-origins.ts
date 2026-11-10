// Which browser origins may make credentialed requests to this API.
//
// Any `localhost` or `127.0.0.1` port was allowed, so every local app and dev
// server on the host was a trusted origin that could call the API with the
// person's session cookie. The Vite dev server is one known port and the
// server's own port is another; anything else is named in SEEKER_DASHBOARD_URL.

const DEV_SERVER_PORT = 5173;

export function originAllowed(
  origin: string,
  allowed: ReadonlySet<string>,
  localPorts: readonly number[] = [DEV_SERVER_PORT, Number(process.env.PORT ?? 4321)],
): boolean {
  if (allowed.has(origin)) return true;
  const match = /^https?:\/\/(?:localhost|127\.0\.0\.1):(\d+)$/.exec(origin);
  if (match === null) return false;
  const port = Number(match[1]);
  return port === DEV_SERVER_PORT || localPorts.includes(port);
}
