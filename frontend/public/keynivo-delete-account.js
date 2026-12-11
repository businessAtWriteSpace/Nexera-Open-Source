const accountApi = '/public/api/v1/keynivo/account';
const challengePattern = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const requestForm = document.getElementById('request-code');
const confirmForm = document.getElementById('confirm-deletion');
const emailInput = document.getElementById('registered-email');
const codeInput = document.getElementById('deletion-code');
const confirmation = document.getElementById('confirm-permanent');
const resend = document.getElementById('resend-code');
const status = document.getElementById('status');

let challenge = null;
let busy = false;
let resendTimer;

function feedback(message = '', error = false) {
  status.textContent = message;
  status.toggleAttribute('data-error', error);
}

async function post(operation, data) {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), 15000);
  try {
    const response = await fetch(`${accountApi}/delete-account/${operation}`, {
      method: 'POST',
      mode: 'same-origin',
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
      signal: timeout.signal,
    });
    return { status: response.status, body: response.status === 202 ? await response.json() : undefined };
  } finally {
    clearTimeout(timer);
  }
}

async function run(form, pendingMessage, failureMessage, action) {
  if (busy) return;
  const fieldset = form.querySelector('fieldset');
  busy = true;
  fieldset.disabled = true;
  form.setAttribute('aria-busy', 'true');
  feedback(pendingMessage);
  try {
    await action();
  } catch {
    feedback(failureMessage, true);
  } finally {
    busy = false;
    fieldset.disabled = false;
    form.removeAttribute('aria-busy');
  }
}

function responseError(response, message) {
  feedback(response.status === 429 ? 'Too many requests. Wait and try again.' : message, true);
}

function resetCode() {
  codeInput.value = '';
  confirmation.checked = false;
}

function focusCode() {
  // Wait for the fieldset to be enabled when requesting a replacement code.
  requestAnimationFrame(() => codeInput.focus());
}

function requestCode(form) {
  return run(form, 'Requesting a code…', 'We couldn’t request a code. Try again or contact support.', async () => {
    const response = await post('start', { email: emailInput.value.trim() });
    if (response.status !== 202) {
      responseError(response, 'We couldn’t request a code. Try again later or contact support.');
      return;
    }
    const payload = response.body;
    if (typeof payload?.challenge !== 'string' || !challengePattern.test(payload.challenge)) {
      throw new Error('Invalid response');
    }
    challenge = payload.challenge;
    resetCode();
    requestForm.hidden = true;
    confirmForm.hidden = false;
    feedback('If the address is registered and eligible, a six-digit code will be sent. Check your inbox and spam folder.');
    clearTimeout(resendTimer);
    resend.disabled = true;
    resendTimer = setTimeout(() => { resend.disabled = false; }, 60000);
    focusCode();
  });
}

requestForm.addEventListener('submit', (event) => {
  event.preventDefault();
  void requestCode(requestForm);
});

resend.addEventListener('click', () => { void requestCode(confirmForm); });

document.getElementById('start-over').addEventListener('click', () => {
  challenge = null;
  clearTimeout(resendTimer);
  emailInput.value = '';
  resetCode();
  confirmForm.hidden = true;
  requestForm.hidden = false;
  feedback();
  emailInput.focus();
});

confirmForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!challenge || !confirmation.checked || !/^[0-9]{6}$/.test(codeInput.value)) return;
  const code = codeInput.value;
  void run(confirmForm, 'Deleting your account…', 'We couldn’t confirm the result. Try again or contact support.', async () => {
    const response = await post('confirm', { challenge, code });
    if (response.status !== 204) {
      if (response.status === 400) {
        codeInput.value = '';
        responseError(response, 'The code is incorrect or expired. Check the code or request a new one.');
        focusCode();
      } else {
        responseError(response, 'We couldn’t complete deletion. Try again later or contact support.');
      }
      return;
    }
    challenge = null;
    clearTimeout(resendTimer);
    emailInput.value = '';
    resetCode();
    confirmForm.hidden = true;
    feedback();
    document.getElementById('deleted').hidden = false;
    document.getElementById('deleted-title').focus();
  });
});

async function showCodeRequestIfAvailable() {
  try {
    const response = await fetch(`${accountApi}/capabilities`, {
      mode: 'same-origin', credentials: 'omit', redirect: 'error', cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
    if (response.ok && (await response.json()).accountDeletion === true) requestForm.hidden = false;
  } catch {
    // The public email request option is available independently of the account API.
  }
}

void showCodeRequestIfAvailable();
