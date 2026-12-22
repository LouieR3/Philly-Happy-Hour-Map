// ── Firebase client-side auth ─────────────────────────────────────────────────
// Uses the Firebase JS SDK (loaded via CDN in index.html as ES modules).
// This file is loaded as type="module".

import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js';
import {
  getAuth,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  sendPasswordResetEmail,
} from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js';

// ── Replace these values with your Firebase project's web app config ──────────
// Firebase Console → Project Settings → Your apps → Web app → Config snippet
const firebaseConfig = {
  apiKey:            "AIzaSyAK2bb2zN7ibRWsgc7SSU5ibUOHwpbksEI",
  authDomain:        "mappy-hour-39fb6.firebaseapp.com",
  projectId:         "mappy-hour-39fb6",
  storageBucket:     "mappy-hour-39fb6.appspot.com",
  messagingSenderId: "83158396400",
  appId:             "1:83158396400:web:63f5f70d82130c47068135",
};
// ─────────────────────────────────────────────────────────────────────────────

const firebaseApp = initializeApp(firebaseConfig);
const auth        = getAuth(firebaseApp);
const provider    = new GoogleAuthProvider();

// Expose current user + ID token globally so other scripts can use them
window.currentUser    = null;
window.getIdToken     = async () => auth.currentUser ? auth.currentUser.getIdToken() : null;

// Called by "Sign in" button
window.signInWithGoogle = async () => {
  try {
    await signInWithPopup(auth, provider);
  } catch (e) {
    console.error('[Auth] sign-in error:', e.message);
    // 2026-12-21: this used to only log. A blocked pop-up or a dropped connection looked
    // like the button did nothing. Closing the pop-up yourself is not an error.
    const msg = _friendlyAuthError(e && e.code, 'google');
    if (!msg) return;
    const modalOpen = document.getElementById('authModal')?.classList.contains('show');
    if (modalOpen) _setAuthError(msg);
    else if (typeof window.siteToast === 'function') window.siteToast(msg, 'error');
  }
};

// Sends Firebase's password-reset email. Resolves either way for an unknown address so
// the form cannot be used to find out which emails have accounts.
window.sendPasswordReset = async (email) => {
  try {
    await sendPasswordResetEmail(auth, email);
  } catch (e) {
    if (e && e.code === 'auth/user-not-found') return;
    throw e;
  }
};

// Email/password auth (SCOPE Phase 2). Resolve to the user on success or throw.
window.signInWithEmail = async (email, password) => {
  const cred = await signInWithEmailAndPassword(auth, email, password);
  return cred.user;
};

window.signUpWithEmail = async (email, password) => {
  const cred = await createUserWithEmailAndPassword(auth, email, password);
  return cred.user;
};

// Called by "Sign out" button
window.signOutUser = async () => {
  await signOut(auth);
};

// ── Authenticated fetch + submission gating ──────────────────────────────────
// Wraps fetch and attaches the current user's Firebase ID token as a Bearer
// header. The server verifies this token on gated routes (submissions), so the
// token — not a spoofable client flag — is what authorizes the write.
window.authedFetch = async (url, options = {}) => {
  const token = await window.getIdToken();
  const headers = { ...(options.headers || {}) };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return fetch(url, { ...options, headers });
};

// Opens the sign-in modal if present; otherwise falls back to a Google popup.
window.openAuthModal = () => {
  const el = document.getElementById('authModal');
  if (el && window.bootstrap && window.bootstrap.Modal) {
    window.bootstrap.Modal.getOrCreateInstance(el).show();
  } else {
    window.signInWithGoogle();
  }
};

// Returns true if a user is signed in; otherwise prompts sign-in and returns false.
// Submission forms call this before sending so anonymous users get a clear
// "sign in to contribute" path instead of a silent 401.
window.requireSignIn = (message) => {
  if (window.currentUser) return true;
  if (typeof window.siteToast === 'function') {
    window.siteToast(message || 'Please sign in to contribute.', 'error');
  }
  window.openAuthModal();
  return false;
};

// ── Sign-in modal wiring (email/password + Google) ───────────────────────────
let _authMode = 'signin'; // 'signin' | 'signup'
function _setAuthError(msg) {
  const e = document.getElementById('auth-error');
  if (e) e.textContent = msg || '';
}
function _setAuthInfo(msg) {
  const e = document.getElementById('auth-info');
  if (e) e.textContent = msg || '';
}
// Returns the message to show, or '' when nothing should be shown (the person simply
// closed the sign-in pop-up themselves).
function _friendlyAuthError(code, source) {
  switch (code) {
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request': return '';
    case 'auth/popup-blocked':        return 'Your browser blocked the sign-in window. Allow pop-ups for this site and try again.';
    case 'auth/network-request-failed': return 'Could not reach the sign-in service. Check your connection and try again.';
    case 'auth/too-many-requests':    return 'Too many attempts. Please wait a few minutes and try again.';
    case 'auth/user-disabled':        return 'This account has been disabled.';
    case 'auth/account-exists-with-different-credential': return 'An account already exists for that email with a different sign-in method. Try signing in with your email and password.';
    case 'auth/unauthorized-domain':  return 'Sign-in is not enabled for this web address.';
    case 'auth/invalid-email':        return 'That email address looks invalid.';
    case 'auth/missing-password':     return 'Please enter a password.';
    case 'auth/weak-password':        return 'Password should be at least 6 characters.';
    case 'auth/email-already-in-use': return 'An account already exists for that email. Try signing in.';
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':       return 'Email or password is incorrect.';
    default:                          return source === 'google'
                                        ? 'Google sign-in did not work. Please try again.'
                                        : 'Something went wrong. Please try again.';
  }
}
function initAuthModal() {
  const form = document.getElementById('auth-email-form');
  if (!form) return;
  const toggle    = document.getElementById('auth-toggle-mode');
  const submitBtn = document.getElementById('auth-submit-btn');
  const title     = document.getElementById('auth-modal-title');
  const googleBtn = document.getElementById('auth-google-modal-btn');

  function applyMode() {
    const signup = _authMode === 'signup';
    if (title)     title.textContent     = signup ? 'Create your account' : 'Sign in';
    if (submitBtn) submitBtn.textContent = signup ? 'Create account' : 'Sign in';
    if (toggle)    toggle.innerHTML = signup
      ? 'Already have an account? <a href="#" role="button">Sign in</a>'
      : 'New here? <a href="#" role="button">Create an account</a>';
    // "Forgot password?" only makes sense when signing in to an existing account.
    const forgot = document.getElementById('auth-forgot');
    if (forgot) forgot.style.display = signup ? 'none' : '';
    _setAuthError('');
    _setAuthInfo('');
  }
  applyMode();

  const forgotLink = document.getElementById('auth-forgot');
  if (forgotLink) forgotLink.addEventListener('click', async (e) => {
    if (e.target.tagName !== 'A') return;
    e.preventDefault();
    _setAuthError('');
    _setAuthInfo('');
    const email = document.getElementById('auth-email').value.trim();
    if (!email) { _setAuthError('Enter your email above, then tap "Forgot password?" again.'); return; }
    try {
      await window.sendPasswordReset(email);
      // Same wording whether or not the address has an account.
      _setAuthInfo('If an account exists for ' + email + ', a password reset link is on its way. Check your inbox and spam folder.');
    } catch (err) {
      _setAuthError(_friendlyAuthError(err && err.code));
    }
  });

  if (toggle) toggle.addEventListener('click', (e) => {
    if (e.target.tagName === 'A') { e.preventDefault(); _authMode = _authMode === 'signup' ? 'signin' : 'signup'; applyMode(); }
  });
  if (googleBtn) googleBtn.addEventListener('click', () => window.signInWithGoogle());

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    _setAuthError('');
    _setAuthInfo('');
    const email = document.getElementById('auth-email').value.trim();
    const pw    = document.getElementById('auth-password').value;
    if (submitBtn) { submitBtn.disabled = true; submitBtn.dataset._t = submitBtn.textContent; submitBtn.textContent = 'Please wait…'; }
    try {
      if (_authMode === 'signup') await window.signUpWithEmail(email, pw);
      else                        await window.signInWithEmail(email, pw);
      form.reset();
      // onAuthStateChanged closes the modal on success.
    } catch (err) {
      _setAuthError(_friendlyAuthError(err && err.code));
    } finally {
      if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = submitBtn.dataset._t || 'Sign in'; }
    }
  });
}
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initAuthModal);
} else {
  initAuthModal();
}

// Update navbar whenever auth state changes, broadcast for other pages, and
// close the sign-in modal once a user is signed in.
onAuthStateChanged(auth, async (user) => {
  window.currentUser = user;

  const btnSignIn   = document.getElementById('auth-signin-btn');
  const btnSignOut  = document.getElementById('auth-signout-btn');
  const authName    = document.getElementById('auth-user-name');
  const authAvatar  = document.getElementById('auth-user-avatar');
  const authAvatarFallback = document.getElementById('auth-user-avatar-fallback');
  const profileLink = document.getElementById('auth-profile-link');

  if (user) {
    if (btnSignIn)  btnSignIn.style.display  = 'none';
    if (btnSignOut) btnSignOut.style.display = '';
    if (authName)   authName.textContent     = user.displayName || user.email;
    // The whole avatar+name area is a link to the profile page.
    if (profileLink) profileLink.style.display = 'flex';
    if (authAvatar) {
      const showFallback = () => {
        authAvatar.style.display = 'none';
        if (authAvatarFallback) authAvatarFallback.style.display = '';
      };
      const showPhoto = () => {
        authAvatar.style.display = '';
        if (authAvatarFallback) authAvatarFallback.style.display = 'none';
      };
      if (user.photoURL) {
        // Fall back to the profile icon if the photo fails to load.
        authAvatar.onerror = showFallback;
        authAvatar.src = user.photoURL;
        showPhoto();
      } else {
        showFallback();
      }
    }
    // Close the auth modal if it's open.
    const modalEl = document.getElementById('authModal');
    if (modalEl && window.bootstrap && window.bootstrap.Modal) {
      const inst = window.bootstrap.Modal.getInstance(modalEl);
      if (inst) inst.hide();
    }
  } else {
    if (btnSignIn)  btnSignIn.style.display  = '';
    if (btnSignOut) btnSignOut.style.display = 'none';
    if (profileLink) profileLink.style.display = 'none';
  }

  // Broadcast so non-index pages (e.g. profile.html) can react.
  document.dispatchEvent(new CustomEvent('auth-changed', { detail: { user } }));
});
