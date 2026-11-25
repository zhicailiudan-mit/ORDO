'use strict';
(async () => {
  const ticket = location.hash.slice(1);
  history.replaceState(null,'','/desktop');
  try {
    if (!/^[a-f0-9]{64}$/.test(ticket)) throw Error();
    const res = await fetch('/api/desktop-login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({ticket}),cache:'no-store'});
    if (!res.ok) throw Error();
    location.replace('/');
  } catch {
    document.getElementById('status').textContent = '桌面入口已过期。请在本机再次运行 ordo。';
  }
})();
