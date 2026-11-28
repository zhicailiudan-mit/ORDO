import { randomBytes } from 'node:crypto';

// Issued on the user's private control pipe, never by an HTTP requester.
export function desktopTickets() {
  const tickets = new Map();
  return {
    issue(local) {
      const now = Date.now();
      for (const [key,expiry] of tickets) if (expiry <= now) tickets.delete(key);
      if (tickets.size >= 8) tickets.delete(tickets.keys().next().value);
      const key = randomBytes(32).toString('hex');
      tickets.set(key,now + 60000);
      return local + '/desktop#' + key;
    },
    redeem(key) {
      const expiry = tickets.get(key);
      tickets.delete(key);
      return expiry > Date.now();
    },
  };
}

export function desktopRequest(req,local) {
  return req.headers.host === new URL(local).host && req.socket.remoteAddress === '127.0.0.1' &&
    (!req.headers.origin || req.headers.origin === local) &&
    !['forwarded','x-forwarded-for','x-forwarded-host','x-forwarded-proto','tailscale-user-login','tailscale-funnel-request']
      .some(key=>Object.hasOwn(req.headers,key));
}

export const desktopPage = `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark light">
<title>ORDO</title><p id="status">正在打开本机 ORDO…</p><script src="/desktop-login.js"></script></html>`;
