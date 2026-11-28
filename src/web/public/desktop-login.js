'use strict';
(async () => {
  const ticket = location.hash.slice(1);
  history.replaceState(null,'','/desktop');
  const status = document.getElementById('status');
  try {
    if (!/^[a-f0-9]{64}$/.test(ticket)) throw Error('invalid');
    const res = await fetch('/api/desktop-login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({ticket}),cache:'no-store'});
    if (!res.ok) {
      let msg = '';
      try { msg = (await res.json())?.error || ''; } catch {}
      throw Error(res.status === 503 ? (msg || 'ORDO 正在安全重启，请稍后双击桌面 ORDO 或运行 ordo。') : 'expired');
    }
    location.replace('/');
  } catch (err) {
    status.textContent = err?.message && !/^(invalid|expired)$/.test(err.message)
      ? err.message
      : '桌面入口已过期。请双击桌面 ORDO，或在本机终端再次运行 ordo。';
  }
})();
