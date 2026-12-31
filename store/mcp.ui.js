(function (root) {
  'use strict';

  let bridge = null;
  let connected = false;
  const $ = (id) => document.getElementById(id);
  const api = () => root.KhuttaStoreClient;

  function render() {
    $('mcpStatus').textContent = connected ? 'مفعّل ✓' : 'غير مفعّل';
    $('mcpStatus').classList.toggle('is-ok', connected);
    $('mcpCreate').textContent = connected ? 'إنشاء رابط جديد' : 'إنشاء رابط الربط';
    $('mcpRevoke').hidden = !connected;
  }

  async function refresh() {
    if (!bridge) return;
    $('mcpSecret').hidden = true;
    $('mcpUrl').value = '';
    $('mcpError').textContent = '';
    try {
      connected = !!(await api().get('mcp/connector', bridge.getToken())).connected;
    } catch (_err) {
      connected = false;
    }
    render();
  }

  async function create() {
    if (connected && !window.confirm('الرابط الحالي بيتوقف. ننشئ رابط جديد؟')) return;
    const btn = $('mcpCreate');
    btn.disabled = true;
    $('mcpError').textContent = '';
    try {
      const { token } = await api().post('mcp/connector', {}, bridge.getToken());
      connected = true;
      $('mcpUrl').value = `${location.origin}/api/mcp/${token}`;
      $('mcpSecret').hidden = false;
      render();
    } catch (err) {
      $('mcpError').textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  }

  async function revoke() {
    if (!window.confirm('نوقف ربط Claude؟')) return;
    try {
      await api().post('mcp/connector/revoke', {}, bridge.getToken());
      connected = false;
      $('mcpSecret').hidden = true;
      $('mcpUrl').value = '';
      render();
      bridge.toast('تم إيقاف ربط Claude');
    } catch (err) {
      $('mcpError').textContent = err.message;
    }
  }

  function open() {
    if ($('mcpBox') && $('mcpBox').hidden) return;
    bridge.closeMenu();
    if (!bridge.isLoggedIn()) {
      bridge.login();
      return;
    }
    root.KhuttaDashboard.showView('profile');
    requestAnimationFrame(() => {
      $('mcpBox').scrollIntoView({ behavior: 'smooth', block: 'start' });
      $('mcpCreate').focus({ preventScroll: true });
    });
  }

  function init(nextBridge) {
    bridge = nextBridge;
    document.querySelectorAll('[data-open-mcp]').forEach(btn => btn.addEventListener('click', open));
    $('mcpCreate').addEventListener('click', create);
    $('mcpRevoke').addEventListener('click', revoke);
    $('mcpCopy').addEventListener('click', async () => {
      const ok = await bridge.copy($('mcpUrl').value);
      bridge.toast(ok ? 'تم نسخ الرابط ✓' : 'تعذّر النسخ');
    });
    $('mcpLocalNote').hidden = !/^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  }

  root.KhuttaMcp = { init, refresh, open };
})(window);
