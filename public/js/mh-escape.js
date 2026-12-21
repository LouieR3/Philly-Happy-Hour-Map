// mh-escape.js: the one place that turns untrusted text into safe HTML.
//
// Why this exists: bar names, addresses, notes and websites come from public submissions
// (and from Yelp). Once an admin approves one, it is rendered on every map and in the admin
// tables. If it is dropped into innerHTML or a popup string as-is, a name like
//   <img src=x onerror=...>
// runs script for every visitor (and, in the admin tables, with the admin's session).
//
//   mhEsc(value)   text for HTML body or a quoted attribute: & < > " ' are escaped.
//   mhHref(url)    a link target: returns the URL only if it is http(s), else ''.
//                  "javascript:" and "data:" links are dropped. Still wrap it in mhEsc()
//                  when placing it inside href="...".
//
// Plain browser script (loaded before the map scripts). Each map script also carries a
// two-line fallback of these helpers, because the site has no cache-busting and a visitor
// can briefly hold a new map script with an older cached page that lacks this tag.
(function (root) {
  var MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

  root.mhEsc = function mhEsc(value) {
    if (value === undefined || value === null) return '';
    return String(value).replace(/[&<>"']/g, function (c) { return MAP[c]; });
  };

  root.mhHref = function mhHref(url) {
    try {
      var u = new URL(String(url || '').trim());
      return (u.protocol === 'http:' || u.protocol === 'https:') ? u.href : '';
    } catch (e) {
      return '';
    }
  };
})(window);
