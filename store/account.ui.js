(function (root) {
  'use strict';

  let bridge = null;
  let mail = false;
  let resetStep = 'email';
  let verifySent = false;

  const $ = (id) => document.getElementById(id);
  const api = () => root.KhuttaStoreClient;

  // ---- password reset in the auth dialog ----

  function setResetMode(on) {
    const modal = document.querySelector('#authOverlay .auth-modal');
    modal.classList.toggle('is-reset', on);
    $('resetForm').hidden = !on;
    $('resetBack').hidden = !on;
    if (!on) return;
    resetStep = 'email';
    $('authTitle').textContent = 'استرجاع كلمة المرور';
    $('authLead').textContent = mail
      ? 'بنرسل رمز من 6 أرقام على إيميلك.'
      : 'الرجاء التواصل مع إدارة خُطّة للحصول على رمز الاسترجاع.';
    $('resetEmail').value = $('authEmail').value;
    $('resetCode').value = '';
    $('resetPassword').value = '';
    $('resetError').textContent = '';
    if (!mail) showCodeStep();
    else {
      $('resetCodeFields').hidden = true;
      $('resetHaveCode').hidden = false;
      $('resetSubmit').textContent = 'إرسال الرمز';
    }
    $('resetEmail').focus();
  }

  function showCodeStep() {
    resetStep = 'code';
    $('resetCodeFields').hidden = false;
    $('resetHaveCode').hidden = true;
    $('resetSubmit').textContent = 'حفظ كلمة المرور الجديدة';
  }

  async function submitReset(event) {
    event.preventDefault();
    const email = $('resetEmail').value.trim();
    const error = $('resetError');
    const btn = $('resetSubmit');
    error.textContent = '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      error.textContent = 'الإيميل غير صحيح';
      return;
    }
    btn.disabled = true;
    try {
      if (resetStep === 'email') {
        const result = await api().post('account/reset/request', { email });
        $('authLead').textContent = result.mail
          ? 'إذا كان الإيميل مسجّل عندنا، بيوصله رمز من 6 أرقام.'
          : 'الرجاء التواصل مع إدارة خُطّة للحصول على رمز الاسترجاع.';
        showCodeStep();
        $('resetCode').focus();
      } else {
        const result = await api().post('account/reset', { email, code: $('resetCode').value.trim(), password: $('resetPassword').value });
        $('resetPassword').value = '';
        setResetMode(false);
        await bridge.signIn(result);
        bridge.toast('تم تغيير كلمة المرور ✓');
      }
    } catch (err) {
      error.textContent = err.message || 'تعذّر إكمال العملية';
    } finally {
      btn.disabled = false;
    }
  }

  // ---- profile security ----

  function render() {
    if (!bridge) return;
    const user = bridge.getUser();
    if (!user) return;
    const status = $('verifyStatus');
    status.textContent = user.emailVerified ? 'مؤكَّد ✓' : 'غير مؤكَّد';
    status.classList.toggle('is-ok', !!user.emailVerified);
    $('verifyBox').hidden = !!user.emailVerified || !mail;
    $('verifyForm').hidden = !verifySent;
    $('verifySend').textContent = verifySent ? 'إعادة إرسال الرمز' : 'إرسال رمز التأكيد';
  }

  async function sendVerify() {
    const btn = $('verifySend');
    btn.disabled = true;
    $('verifyError').textContent = '';
    try {
      await api().post('account/verify/send', {}, bridge.getToken());
      verifySent = true;
      render();
      $('verifyCode').focus();
      bridge.toast('تم إرسال رمز التأكيد على إيميلك');
    } catch (err) {
      if (err.status === 429) {
        verifySent = true;
        render();
      }
      $('verifyError').textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  }

  async function confirmVerify(event) {
    event.preventDefault();
    const token = bridge.getToken();
    $('verifyError').textContent = '';
    try {
      const result = await api().post('account/verify', { code: $('verifyCode').value.trim() }, token);
      bridge.updateSession(token, result.user);
      verifySent = false;
      $('verifyCode').value = '';
      render();
      bridge.toast('تم تأكيد الإيميل ✓');
    } catch (err) {
      $('verifyError').textContent = err.message;
    }
  }

  function togglePassword(on) {
    $('passwordForm').hidden = !on;
    $('passwordOpen').hidden = on;
    $('passwordError').textContent = '';
    $('passwordForm').reset();
    if (on) $('currentPassword').focus();
  }

  async function changePassword(event) {
    event.preventDefault();
    const error = $('passwordError');
    const next = $('newPassword').value;
    error.textContent = '';
    if (next !== $('newPasswordConfirm').value) {
      error.textContent = 'تأكيد كلمة المرور غير مطابق';
      return;
    }
    const token = bridge.getToken();
    const btn = $('passwordSave');
    btn.disabled = true;
    try {
      const result = await api().post('account/password', { currentPassword: $('currentPassword').value, newPassword: next }, token);
      bridge.updateSession(token, result.user, result.token);
      togglePassword(false);
      bridge.toast('تم تغيير كلمة المرور ✓');
    } catch (err) {
      error.textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  }

  function onRegistered(sent) {
    verifySent = !!sent;
    if (sent) bridge.showProfile();
  }

  function init(nextBridge) {
    bridge = nextBridge;
    $('forgotBtn').addEventListener('click', () => setResetMode(true));
    $('resetBackBtn').addEventListener('click', () => {
      setResetMode(false);
      bridge.backToLogin();
    });
    $('resetForm').addEventListener('submit', submitReset);
    $('resetHaveCode').addEventListener('click', () => {
      showCodeStep();
      $('resetCode').focus();
    });
    $('verifySend').addEventListener('click', sendVerify);
    $('verifyForm').addEventListener('submit', confirmVerify);
    $('passwordOpen').addEventListener('click', () => togglePassword(true));
    $('passwordCancel').addEventListener('click', () => togglePassword(false));
    $('passwordForm').addEventListener('submit', changePassword);
    api().get('account/config').then(cfg => {
      mail = !!cfg.mail;
      render();
    }).catch(() => {});
  }

  root.KhuttaAccount = { init, render, onRegistered, closeReset: () => setResetMode(false) };
})(window);
