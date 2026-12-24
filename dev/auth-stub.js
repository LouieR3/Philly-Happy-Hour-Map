// Stands in for public/js/auth.js in the local preview only (served by dev/app-local.js).
// Any name signs in, with no password. Never ship this.
(function () {
  const uidOf = name => name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  let user = null;
  const set = name => {
    user = name ? { uid: uidOf(name), displayName: name, photoURL: '' } : null;
    name ? sessionStorage.setItem('dev-user', name) : sessionStorage.removeItem('dev-user');
    window.currentUser = user;
    document.dispatchEvent(new CustomEvent('auth-changed', { detail: { user } }));
  };
  window.getIdToken = async () => (user ? `test:${user.uid}:${encodeURIComponent(user.displayName)}` : null);
  window.authedFetch = async (url, options = {}) => {
    const token = await window.getIdToken();
    return fetch(url, { ...options, headers: { ...(options.headers || {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
  };
  window.signInWithGoogle = () => set('Local Tester');
  window.signOutUser = async () => { await new Promise(r => setTimeout(r, 50)); set(null); };   // slow, like the real one
  document.getElementById('auth-google-modal-btn')?.addEventListener('click', () => window.signInWithGoogle());
  document.getElementById('auth-email-form')?.addEventListener('submit', e => {
    e.preventDefault();
    set(document.getElementById('auth-email').value.split('@')[0] || 'Local Tester');
    e.target.reset();
  });
  set(sessionStorage.getItem('dev-user'));
})();
