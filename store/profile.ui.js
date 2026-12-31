(function (root) {
  'use strict';

  let bridge = null;
  let editing = false;

  const $ = (id) => document.getElementById(id);

  function setEditing(on) {
    editing = on;
    $('profileRoleView').hidden = on;
    $('profileRoleForm').hidden = !on;
    $('profileRoleError').textContent = '';
    if (on) {
      const user = bridge.getUser();
      const input = $('profileRoleInput');
      input.value = (user && user.role) || '';
      input.focus();
    }
  }

  function render() {
    if (!bridge) return;
    const user = bridge.getUser();
    if (!user) {
      if (document.body.classList.contains('is-profile-view')) root.KhuttaDashboard.showView('planner');
      return;
    }
    const name = String(user.name || '').trim();
    const role = String(user.role || '').trim();
    $('profileAvatar').textContent = name ? name.charAt(0) : '؟';
    $('profileHeading').textContent = name || 'الملف الشخصي';
    $('profileRoleBadge').textContent = role;
    $('profileRoleBadge').hidden = !role;
    $('profileName').textContent = name || '—';
    $('profileEmail').textContent = user.email || '—';
    $('profileRole').textContent = role || 'غير محدد';
    $('profileRole').classList.toggle('is-unset', !role);
    $('profileRoleEdit').textContent = role ? 'تعديل' : 'إضافة الدور';
    if (root.KhuttaAccount) root.KhuttaAccount.render();
  }

  function open() {
    if (!bridge) return;
    setEditing(false);
    render();
    if (root.KhuttaMcp) root.KhuttaMcp.refresh();
    bridge.refresh().then(() => {
      if (!editing) render();
    }).catch(() => {});
  }

  async function save(event) {
    event.preventDefault();
    const btn = $('profileRoleSave');
    const error = $('profileRoleError');
    btn.disabled = true;
    error.textContent = '';
    try {
      await bridge.saveRole($('profileRoleInput').value.trim());
      setEditing(false);
      render();
      $('profileRoleEdit').focus();
      bridge.toast('تم حفظ الدور الوظيفي ✓');
    } catch (err) {
      error.textContent = (err && err.message) || 'تعذّر حفظ الدور الوظيفي.';
    } finally {
      btn.disabled = false;
    }
  }

  function init(nextBridge) {
    bridge = nextBridge;
    $('openProfileBtn').addEventListener('click', () => {
      bridge.closeMenu();
      root.KhuttaDashboard.showView('profile');
    });
    $('profileBack').addEventListener('click', () => root.KhuttaDashboard.showView('planner'));
    $('profileRoleEdit').addEventListener('click', () => setEditing(true));
    $('profileRoleCancel').addEventListener('click', () => {
      setEditing(false);
      render();
      $('profileRoleEdit').focus();
    });
    $('profileRoleForm').addEventListener('submit', save);
    $('profileRoleForm').addEventListener('keydown', (event) => {
      if (event.key === 'Escape') $('profileRoleCancel').click();
    });
  }

  root.KhuttaProfile = { init, open, render };
})(typeof globalThis !== 'undefined' ? globalThis : this);
