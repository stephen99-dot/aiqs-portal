/* ============================================================
   AI QS — shared light/dark theme controller
   Load with `defer` so the toggle buttons exist in the DOM.
   The no-flash inline snippet in <head> sets the initial theme
   before paint; this file wires up the toggle + OS-preference sync.
   ============================================================ */
(function () {
  var root = document.documentElement;
  var metaTheme = document.getElementById('metaThemeColor');
  var colors = { dark: '#0A0F1C', light: '#FFFFFF' };

  function current() {
    return root.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
  }

  function apply(theme) {
    root.setAttribute('data-theme', theme);
    if (metaTheme) metaTheme.setAttribute('content', colors[theme] || colors.dark);
    var next = theme === 'light' ? 'dark' : 'light';
    var label = 'Switch to ' + next + ' theme';
    var toggles = document.querySelectorAll('.theme-toggle');
    for (var i = 0; i < toggles.length; i++) {
      toggles[i].setAttribute('aria-label', label);
      toggles[i].setAttribute('title', label);
    }
  }

  // Sync meta/labels with the theme the no-flash script already set
  apply(current());

  // Wire up every toggle on the page
  var toggles = document.querySelectorAll('.theme-toggle');
  for (var i = 0; i < toggles.length; i++) {
    toggles[i].addEventListener('click', function () {
      var next = current() === 'light' ? 'dark' : 'light';
      apply(next);
      try { localStorage.setItem('aiqs_theme', next); } catch (e) {}
    });
  }

  // Follow the OS preference until the visitor makes an explicit choice
  if (window.matchMedia) {
    var mq = window.matchMedia('(prefers-color-scheme: light)');
    var onChange = function (e) {
      var stored;
      try { stored = localStorage.getItem('aiqs_theme'); } catch (err) {}
      if (stored !== 'light' && stored !== 'dark') apply(e.matches ? 'light' : 'dark');
    };
    if (mq.addEventListener) mq.addEventListener('change', onChange);
    else if (mq.addListener) mq.addListener(onChange);
  }
})();

/* ============================================================
   AI QS — "Affiliates" in the top menu and the footer
   (theme.css hides the less-used menu links on desktop; they
   stay in the footer and the phone menu)
   Every page that loads this file gets the link, in the desktop
   menu and the phone menu (both are .nav-links), just before FAQ
   (or before Log In where a page has no FAQ link). Pages whose
   footer has a "Service" column get it there too. Nothing is
   added twice, and a page that already links to /affiliates is
   left alone. Change AFF_PCT if the commission changes.
   ============================================================ */
(function () {
  var AFF_URL = 'https://aiqs-portal.onrender.com/affiliates';
  var AFF_PCT = 20;

  function addStyle() {
    if (document.getElementById('aiqsAffStyle')) return;
    var st = document.createElement('style');
    st.id = 'aiqsAffStyle';
    st.textContent =
      '.nav-aff-tag{display:inline-block;margin-left:6px;padding:1px 7px;border-radius:100px;' +
      'background:rgba(245,158,11,0.14);border:1px solid rgba(245,158,11,0.4);color:#F59E0B;' +
      'font-size:0.6rem;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;vertical-align:middle;white-space:nowrap;}' +
      '.nav-aff--tight .nav-aff-tag{display:none;}';
    (document.head || document.documentElement).appendChild(st);
  }

  function addToMenus() {
    var menus = document.querySelectorAll('.nav-links');
    for (var i = 0; i < menus.length; i++) {
      var menu = menus[i];
      if (menu.querySelector('a[href*="/affiliates"]')) continue;
      var a = document.createElement('a');
      a.href = AFF_URL;
      a.className = 'nav-aff';
      a.appendChild(document.createTextNode('Affiliates'));
      var tag = document.createElement('span');
      tag.className = 'nav-aff-tag';
      tag.textContent = 'Earn ' + AFF_PCT + '%';
      a.appendChild(tag);
      var before = menu.querySelector('a[href$="#faq"]') || menu.querySelector('.nav-login, .portal-login');
      if (before && before.parentNode === menu) menu.insertBefore(a, before);
      else menu.appendChild(a);
    }
  }

  // The footer's Service column also carries the links theme.css takes out of
  // the desktop menu; the blog is the one it did not already have.
  function addToFooter() {
    var heads = document.querySelectorAll('.footer-col h4');
    for (var i = 0; i < heads.length; i++) {
      if ((heads[i].textContent || '').trim().toLowerCase() !== 'service') continue;
      var col = heads[i].parentNode;
      if (!col.querySelector('a[href="/blog/"], a[href$="theaiqs.co.uk/blog/"]')) {
        var blog = document.createElement('a');
        blog.href = '/blog/';
        blog.textContent = 'Blog';
        col.appendChild(blog);
      }
      if (!col.querySelector('a[href*="/affiliates"]')) {
        var a = document.createElement('a');
        a.href = AFF_URL;
        a.textContent = 'Affiliate programme: earn ' + AFF_PCT + '%';
        col.appendChild(a);
      }
    }
  }

  // A full desktop menu (the home page's) has no room for the badge at some
  // widths: then show plain "Affiliates" so nothing is pushed off the edge.
  function overflows(menu) {
    var bar = (menu.closest && menu.closest('nav')) || menu.parentNode;
    if (bar.scrollWidth > bar.clientWidth + 1) return true;
    if (document.documentElement.scrollWidth > window.innerWidth + 1) return true;
    var kids = bar.querySelectorAll('*');
    for (var i = 0; i < kids.length; i++) {
      var r = kids[i].getBoundingClientRect();
      if (r.width && r.right > window.innerWidth + 1) return true;
    }
    return false;
  }
  function fit() {
    var links = document.querySelectorAll('a.nav-aff');
    for (var i = 0; i < links.length; i++) {
      var a = links[i], menu = a.parentNode;
      a.className = 'nav-aff';
      if (menu.className.indexOf('open') !== -1 || window.getComputedStyle(menu).display === 'none') continue;
      if (overflows(menu)) a.className = 'nav-aff nav-aff--tight';
    }
  }

  function run() {
    try { addStyle(); addToMenus(); addToFooter(); fit(); } catch (e) { /* never break the page */ }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run);
  else run();
  var timer = null;
  function refit() { clearTimeout(timer); timer = setTimeout(function () { try { fit(); } catch (e) {} }, 150); }
  window.addEventListener('resize', refit);
  window.addEventListener('load', refit);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(refit);
})();
