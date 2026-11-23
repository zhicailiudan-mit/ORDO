import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const checker = fileURLToPath(new URL('../adapters/windows-serve-peer.ps1', import.meta.url));
const options = { windowsHide:true, timeout:5000, maxBuffer:512*1024 };
const program = (...parts) => join(process.env.SystemRoot, 'System32', ...parts);

async function loadRegistration() {
  if (process.platform !== 'win32' || !process.env.LOCALAPPDATA) return;
  return JSON.parse(await readFile(join(process.env.LOCALAPPDATA, 'ORDO', 'trusted-iphone.json'), 'utf8'));
}

async function fromServe(socket) {
  const { stdout } = await execute(program('WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoLogo','-NoProfile','-NonInteractive','-File',checker,String(socket.remotePort),String(socket.localPort)], options);
  return stdout.trim() === 'verified';
}

async function lookup(address) {
  const exe = join(process.env.ProgramW6432 || process.env.ProgramFiles, 'Tailscale', 'tailscale.exe');
  const { stdout } = await execute(exe, ['whois','--json',address], options);
  const { Node:node, UserProfile:user } = JSON.parse(stdout);
  if (node?.StableID && Number.isSafeInteger(user?.ID) && user.ID > 0 && node.User === user.ID)
    return { nodeId:node.StableID, userId:String(user.ID) };
}

// The proxy may reuse a backend socket for different phones. Only its Windows
// process identity is connection-scoped. The source node is verified per request.
export function iphoneAccess({ registration=loadRegistration, proxy=fromServe, whois=lookup }={}) {
  const verifiedProxy = new WeakMap();
  const lookups = new Map();
  let checking = 0;
  function trustedSocket(socket) {
    const cached = verifiedProxy.get(socket);
    if (cached && cached.expires > Date.now()) return cached.promise;
    if (checking >= 6) return false;
    checking++;
    const item = { expires:Infinity };
    item.promise = Promise.resolve().then(() => proxy(socket)).catch(() => false).then(ok => {
      checking--;
      if (!ok) item.expires = Date.now()+3000; // a slow service startup is not a permanent rejection
      return ok;
    });
    verifiedProxy.set(socket,item);
    return item.promise;
  }
  function identify(address) {
    if (lookups.has(address)) return lookups.get(address);
    if (lookups.size >= 12) return;
    const task = Promise.resolve().then(()=>whois(address)).finally(()=>lookups.delete(address));
    lookups.set(address,task); // coalesce simultaneous requests only; never cache source identity on a proxy socket
    return task;
  }
  return async (req, origin) => {
    try {
      const h = req.headers, socket = req.socket;
      if (!origin || h.host !== new URL(origin).host || (h.origin && h.origin !== origin) ||
          h['x-forwarded-host'] !== h.host || h['x-forwarded-proto'] !== 'https' ||
          !h['tailscale-user-login'] || Object.hasOwn(h,'tailscale-funnel-request') ||
          socket.localAddress !== '127.0.0.1' || socket.remoteAddress !== '127.0.0.1') return;
      const address = h['x-forwarded-for'];
      if (typeof address !== 'string' || !isIP(address) || address.includes('%')) return;
      const allowed = await registration();
      if (typeof allowed?.nodeId !== 'string' || !allowed.nodeId || !/^[1-9]\d*$/u.test(allowed.userId)) return;
      if (!await trustedSocket(socket) || socket.destroyed) return;
      const node = await identify(address);
      if (!socket.destroyed && node?.nodeId === allowed.nodeId && node.userId === allowed.userId)
        return 'iphone:' + allowed.nodeId;
    } catch { /* Pairing remains available when trust cannot be established. */ }
  };
}
