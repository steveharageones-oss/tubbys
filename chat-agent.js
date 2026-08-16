/* ============================================================
   chat-agent.js — Tubby's Tumblerz "Ask Tubbys" shopping agent
   Self-contained: injects its own CSS + HTML. Drop one <script>
   tag on any page to enable.

   Client-side query engine over products.json — no API, no keys.
   Match -> filter -> reply. Keeps lightweight conversation memory.
   ============================================================ */
(function () {
  'use strict';

  var PRODUCTS_URL = '/products.json';

  // ------------------------------------------------------------
  // Alias / synonym map for fandom terms not verbatim in copy
  // ------------------------------------------------------------
  var ALIASES = {
    'star wars': ['starwars', 'jedi', 'sith', 'star', 'wars', 'force', 'lightsaber', 'vader', 'mandalorian'],
    'vader': ['darth', 'darth vader', 'sith', 'star wars', 'dark side'],
    'mandalorian': ['mando', 'star wars', 'beskar', 'boba'],
    'peter pan': ['disney', 'neverland', 'hook', 'tinkerbell'],
    'nfl': ['football', 'sports', 'team', 'nfl teams', 'america'],
    'disney': ['peter pan', 'fairy', 'magic']
  };

  // ------------------------------------------------------------
  // Small DOM / text helpers
  // ------------------------------------------------------------
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  var STOPWORDS = new Set(('a an the and or of to for i you can we have does it is are do my in on this that what with at from be your there here any some all about').split(' '));

  function tokenize(text) {
    return text.toLowerCase()
      .replace(/[^a-z0-9 ]/g, ' ')
      .split(/\s+/)
      .filter(function (w) { return w.length > 1 && !STOPWORDS.has(w); });
  }

  // ── Fandom tags per product (kept here so products.json stays untouched) ──
  var PRODUCT_TAGS = {
    'Mandalorian': ['Star Wars', 'Disney+'],
    'Peter Pan': ['Disney', 'Peter Pan'],
    'Darth Vader': ['Star Wars', 'Villains'],
    'NFL Teams': ['NFL', 'Sports', 'Football'],
    'Minion': ['Minions', 'Despicable Me', 'Movies'],
    'Joker X-Mas': ['DC', 'Batman', 'Joker', 'Christmas', 'Holiday'],
    'Superman X-Mas': ['DC', 'Superman', 'Christmas', 'Holiday'],
    'Lucy & Marcy': ['Peanuts', 'Christmas'],
    'Snoopy': ['Peanuts'],
    'Charlie Brown X-Mas': ['Peanuts', 'Christmas'],
    'Grinch': ['Dr Seuss', 'Christmas', 'Holiday'],
    'Glinda': ['Wizard of Oz', 'Glinda'],
    'Beetlejuice Sandworm': ['Beetlejuice', 'Movies', 'Horror'],
    'Beetlejuice': ['Beetlejuice', 'Movies', 'Horror'],
    'Donkey Kong': ['Nintendo', 'Video Games', 'Arcade'],
    'Stay Puft Marshmallow Man': ['Ghostbusters', 'Movies'],
    'Pokemon Pikachu': ['Pokemon', 'Nintendo', 'Video Games'],
    'Dallas Cowboys QB': ['NFL', 'Dallas Cowboys', 'Football'],
    'Cookie Monster': ['Sesame Street'],
    'Slurpee': ['7-Eleven', 'Slurpee'],
    'Kool-Aid': ['Kool-Aid', 'Kool Aid Man']
  };

  function termMatch(term, token) {
    // term starts with token: handles plurals/stems ("minion"->"minions", "pika"->"pikachu")
    // One direction only — the reverse (token starts with term) makes "mando" match "man".
    return term.indexOf(token) === 0;
  }

  // Weighted search terms for a product: name (+3), fandom tags (+2), description (+1)
  function buildTerms(p) {
    var name = tokenize(p.name);
    var tags = (PRODUCT_TAGS[p.name] || []).reduce(function (acc, t) {
      return acc.concat(tokenize(t));
    }, []);
    var desc = tokenize([p.name, p.category, p.description || ''].join(' '));
    // alias expansion (synonyms not in the copy, e.g. "mando" -> Mandalorian)
    var base = (p.name + ' ' + (p.description || '')).toLowerCase();
    Object.keys(ALIASES).forEach(function (key) {
      if (base.indexOf(key) !== -1) {
        ALIASES[key].forEach(function (a) { tags = tags.concat(tokenize(a)); });
      }
    });
    return { name: name, tags: tags, desc: desc };
  }

  function scoreTerms(terms, token) {
    var s = 0;
    if (terms.name.some(function (t) { return termMatch(t, token); })) s += 3;
    if (terms.tags.some(function (t) { return termMatch(t, token); })) s += 2;
    if (terms.desc.some(function (t) { return termMatch(t, token); })) s += 1;
    return s;
  }

  // ------------------------------------------------------------
  // Query engine state
  // ------------------------------------------------------------
  var state = {
    products: [],
    ctx: null // { keywords, category, last: [products], priceMax }
  };

  // ------------------------------------------------------------
  // Core matching
  // ------------------------------------------------------------
  function matchProducts(query, limit) {
    limit = limit || 4;
    var q = query.toLowerCase();
    var tokens = tokenize(query);
    var priceMax = parsePriceFilter(q);
    var products = state.products;

    var scored = products.map(function (p) {
      var terms = buildTerms(p);
      var score = 0;
      tokens.forEach(function (t) {
        score += scoreTerms(terms, t);
      });
      return { p: p, score: score };
    });

    // Did any product actually match the words? If yes, drop non-matches.
    // If no word matched but a price filter is set, keep everything in range
    // (so "under $20" still returns the lineup, sorted by price).
    var anyTokenMatch = tokens.length && scored.some(function (s) { return s.score > 0; });
    var hasPrice = priceMax != null && priceMax !== Infinity;

    var filtered = scored.filter(function (s) {
      if (hasPrice && parseFloat(s.p.price) > priceMax) return false;
      // Only drop keyword non-matches when there's no price filter doing the work —
      // with a price band, keywords order results but never prune them.
      if (!hasPrice && anyTokenMatch && s.score === 0) return false;
      return true;
    });

    filtered.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      return parseFloat(a.p.price) - parseFloat(b.p.price);
    });

    // Dominance floor: when some product clearly matches, drop weak partial
    // matches (e.g. "star wars" shouldn't surface Peter Pan's one-word "star").
    if (anyTokenMatch && !hasPrice && filtered.length > 1) {
      var max = filtered.reduce(function (m, s) { return s.score > m ? s.score : m; }, 0);
      if (max > 0) {
        var floor = max * 0.5;
        filtered = filtered.filter(function (s) { return s.score >= floor; });
      }
    }

    // Store context so "cheaper" / "more like that" can refine
    if (priceMax != null) {
      state.ctx = state.ctx || {};
      state.ctx.priceMax = priceMax;
    }
    if (tokens.length) {
      state.ctx = state.ctx || {};
      state.ctx.keywords = tokens.slice(0, 4);
      state.ctx.last = filtered.map(function (s) { return s.p; }).slice(0, limit);
    }

    return filtered.slice(0, limit).map(function (s) { return s.p; });
  }

  function parsePriceFilter(q) {
    var m = q.match(/under\s*\$?([0-9]+(?:\.[0-9]+)?)/) ||
            q.match(/\$?([0-9]+(?:\.[0-9]+)?)\s*(?:or less|and under|max)/) ||
            q.match(/(?:under|below)\s*([0-9]+)/);
    if (m) return parseFloat(m[1]);
    if (/(cheapest|least expensive|under)/.test(q)) return Infinity; // sort path
    return null;
  }

  function sortCheapestFirst(products) {
    return products.slice().sort(function (a, b) { return parseFloat(a.price) - parseFloat(b.price); });
  }

  // ------------------------------------------------------------
  // Intent handlers — return { reply, products }
  // ------------------------------------------------------------
  function answer(query) {
    var q = query.toLowerCase().trim();
    if (!q) return { reply: 'Ask me anything, like "gift for a Star Wars fan", "do you have NFL?", or "cheapest option".', products: [] };

    // Compare intent: "compare A and B", "A vs B"
    var vs = q.split(/\s+vs\.?\s+|\s+versus\s+/);
    var cmp = q.match(/compare\s+(.+?)\s+(?:and|with|to)\s+(.+)/);
    var listTarget = [];
    if (cmp) { listTarget = [cmp[1], cmp[2]]; }
    else if (vs.length === 2 && vs[1]) { listTarget = vs; }

    if (listTarget.length === 2) {
      var left = findByName(listTarget[0].trim());
      var right = findByName(listTarget[1].trim());
      if (left && right) {
        return {
          reply: 'Here\u2019s how they stack up. ' + left.name + ' (\u2219' + price(left) + ') vs ' + right.name + ' (\u2219' + price(right) + '). Tap to add either to your cart.',
          products: [left, right]
        };
      }
    }

    // List intent
    if (/(what do you (have|sell)|show (me )?(everything|all)|all products|full collection|all tumblers|everything you)/.test(q)) {
      return { reply: 'Here\u2019s the whole lineup:', products: state.products.slice(0, 8) };
    }

    // "cheapest" / price sort
    if (/(cheapest|least expensive|most affordable)/.test(q)) {
      var catCtx = state.ctx && state.ctx.keywords ? matchProducts(state.ctx.keywords.join(' '), 100) : state.products;
      var cheapest = sortCheapestFirst(catCtx);
      return { reply: 'These are sorted cheapest first:', products: cheapest.slice(0, 4) };
    }

    // "cheaper" — refine last context
    if (/cheaper|less|more affordable|lowest price/.test(q) && state.ctx && state.ctx.last) {
      var refined = state.ctx.last.slice().sort(function (a, b) { return parseFloat(a.price) - parseFloat(b.price); });
      return { reply: 'Of what we just showed, these are the lower-priced picks:', products: refined.slice(0, 4) };
    }

    // "more like X" / "similar to X"
    if (/(more like|similar to|anything (like|else)|any others like|related)/.test(q)) {
      var theme = q.replace(/(more like|similar to|anything (like|else)|any others like|related to?)\s*/g, '').trim();
      var themeTokens = theme ? tokenize(theme) : (state.ctx ? state.ctx.keywords : []);
      if (themeTokens.length) {
        var like = matchProducts(themeTokens.join(' '), 5);
        return { reply: 'Maybe something in the same vein:', products: like };
      }
      if (state.ctx && state.ctx.last && state.ctx.last[0]) {
        var lastCat = state.ctx.last[0].category;
        var same = state.products.filter(function (p) { return p.category === lastCat; });
        return { reply: 'Here are others in the same collection:', products: same.slice(0, 4) };
      }
    }

    // Gift / "for X" intent — extract the theme, ignore generic gift words
    // ("gift for a Star Wars fan" -> match on "Star Wars", not on "fan"/"gift")
    var GIFT_NOISE = ['gift','gifts','present','presents','idea','ideas','for','a','an','my','the','fan','fans','someone','somebody','person','looking','want','need','get','buy','birthday','christmas','mom','dad','kid','kids'];
    if (/(gift|for a|for an|for my|for the|looking for|want a|need a)/.test(q)) {
      var theme = q.split(/\s+/).filter(function (w) {
        return GIFT_NOISE.indexOf(w.toLowerCase()) === -1;
      }).join(' ');
      var giftMatch = theme ? matchProducts(theme, 4) : matchProducts(q, 4);
      if (giftMatch.length) {
        return { reply: 'Here are great picks for that:', products: giftMatch };
      }
    }

    // Plain match
    var res = matchProducts(q, 4);
    if (res.length) {
      var pMax = parsePriceFilter(q);
      if (pMax === Infinity) {
        return { reply: 'These are our most affordable:', products: sortCheapestFirst(res).slice(0, 4) };
      }
      var intentLine;
      if (typeof pMax === 'number') {
        intentLine = 'Here\u2019s everything under $' + pMax + ':';
      } else if (/(gift|fandom|theme)/.test(q)) {
        intentLine = 'Here are great picks:';
      } else {
        intentLine = 'Here\u2019s what I found:';
      }
      return { reply: intentLine, products: res };
    }

    // No match — fall back to everything + a prompt
    return {
      reply: 'I couldn\u2019t pin down that one. Here\u2019s the whole lineup \u2014 tell me a fandom (Star Wars, NFL, Disney\u2026) or a price and I\u2019ll narrow it.',
      products: state.products.slice(0, 5)
    };
  }

  function findByName(term) {
    var t = tokenize(term).join(' ');
    return state.products.find(function (p) { return p.name.toLowerCase().indexOf(term) !== -1 || tokenize(p.name).join(' ').indexOf(t) !== -1; }) ||
           matchProducts(term, 1)[0] || null;
  }

  function price(p) { return '$' + parseFloat(p.price).toFixed(2); }

  // Short pitch: drop boilerplate "Great for hot/cold drinks..." tail
  function pitch(p) {
    var d = (p.description || '').replace(/great for hot and cold drinks and comes with a straw\.?/gi, '').trim();
    d = d.replace(/\.\s*$/, '');
    if (!d) d = p.highlights && p.highlights[0] ? (p.highlights[0].value + ' ' + p.highlights[0].label) : '';
    return d;
  }

  // ------------------------------------------------------------
  // UI
  // ------------------------------------------------------------
  var CSS = [
    '#ttw-btn{position:fixed;right:20px;bottom:20px;z-index:2000;width:60px;height:60px;border-radius:50%;border:2px solid #0E0E16;cursor:pointer;box-shadow:0 6px 20px rgba(0,0,0,.5);display:flex;align-items:center;justify-content:center;transition:transform .15s ease;background:#FF4D8D;color:#0E0E16}',
    '#ttw-btn:hover{transform:scale(1.06)}',
    '#ttw-btn svg{width:28px;height:28px}',
    '#ttw-panel{position:fixed;right:20px;bottom:88px;z-index:2001;width:380px;max-width:calc(100vw - 32px);height:min(600px,calc(100vh - 120px));background:#171724;border-radius:16px;overflow:hidden;display:none;flex-direction:column;box-shadow:0 18px 50px rgba(0,0,0,.6);border:3px solid #FFFFFF;font-family:Space Grotesk,system-ui,sans-serif}',
    '#ttw-panel.open{display:flex}',
    '#ttw-head{background:#0E0E16;color:#fff;padding:14px 16px;display:flex;align-items:center;justify-content:space-between;flex:none;border-bottom:2px solid #26263a}',
    '#ttw-head .ttw-title{font-family:Archivo Black,sans-serif;font-size:18px;letter-spacing:.5px;text-transform:uppercase;color:#FF4D8D}',
    '#ttw-head .ttw-sub{font-size:11px;opacity:.85;font-weight:500;color:#c6c6d8}',
    '#ttw-close{background:none;border:none;color:#fff;font-size:22px;line-height:1;cursor:pointer;opacity:.9}',
    '#ttw-close:hover{opacity:1}',
    '#ttw-body{flex:1;overflow-y:auto;padding:14px;display:flex;flex-direction:column;gap:10px;background:#0E0E16}',
    '.ttw-chiprow{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:2px}',
    '.ttw-chip{border:2px solid #FFFFFF;background:#171724;color:#fff;border-radius:999px;padding:5px 12px;font-size:12px;font-weight:600;cursor:pointer;transition:background .12s}',
    '.ttw-chip:hover{background:#FF4D8D;color:#0E0E16}',
    '.ttw-msg{max-width:85%;line-height:1.45;font-size:13.5px}',
    '.ttw-user{align-self:flex-end;background:#FF4D8D;color:#0E0E16;padding:8px 12px;border-radius:14px 14px 4px 14px;font-weight:600}',
    '.ttw-bot{align-self:flex-start;color:#fff;padding:2px 2px}',
    '.ttw-bot p{margin:0 0 6px}',
    '.ttw-status{display:flex;align-items:center;gap:8px;color:#9a9ab0;font-size:12.5px;padding:6px 2px}',
    '.ttw-dot{width:8px;height:8px;border-radius:50%;background:#3DD6FF;animation:ttwblink 1s infinite}',
    '.ttw-dot.grey{background:#6e6e88}',
    '@keyframes ttwblink{0%,100%{opacity:.3}50%{opacity:1}}',
    '.ttw-card{background:#171724;border:2px solid #FFFFFF;border-radius:12px;padding:10px;display:flex;gap:10px;margin:3px 0 2px;box-shadow:0 2px 8px rgba(0,0,0,.4)}',
    '.ttw-card img{width:64px;height:64px;object-fit:cover;border-radius:8px;flex:none;background:#222}',
    '.ttw-card .ttw-card-body{flex:1;min-width:0}',
    '.ttw-card .ttw-card-name{font-weight:700;font-size:13px;color:#fff;line-height:1.3}',
    '.ttw-card .ttw-card-meta{display:flex;align-items:center;gap:8px;margin-top:2px}',
    '.ttw-card .ttw-card-tag{font-size:10.5px;color:#0E0E16;font-weight:700;text-transform:uppercase;letter-spacing:.3px;background:#FFE14D;padding:1px 6px;border-radius:6px}',
    '.ttw-card .ttw-price{font-weight:800;font-size:14px;color:#FFE14D}',
    '.ttw-card .ttw-card-pitch{font-size:12px;color:#9a9ab0;margin-top:4px;line-height:1.4}',
    '.ttw-card .ttw-card-actions{display:flex;gap:8px;margin-top:8px}',
    '.ttw-add{background:#FF4D8D;color:#0E0E16;border:none;border-radius:8px;padding:6px 12px;font-size:12px;font-weight:700;cursor:pointer}',
    '.ttw-add:hover{background:#FF6FA0}',
    '.ttw-view{color:#3DD6FF;font-size:12px;font-weight:600;text-decoration:none;border:1px solid #3DD6FF;border-radius:8px;padding:6px 12px;display:inline-flex;align-items:center}',
    '.ttw-view:hover{background:#3DD6FF;color:#0E0E16}',
    '#ttw-foot{flex:none;border-top:2px solid #26263a;padding:10px;background:#171724;display:flex;gap:8px;align-items:center}',
    '#ttw-input{flex:1;border:2px solid #26263a;border-radius:999px;padding:10px 14px;font-size:13.5px;font-family:Space Grotesk,sans-serif;outline:none;color:#fff;background:#0E0E16}',
    '#ttw-input:focus{border-color:#3DD6FF}',
    '#ttw-send{width:36px;height:36px;border-radius:50%;border:none;background:#FFE14D;color:#0E0E16;cursor:pointer;flex:none;display:flex;align-items:center;justify-content:center}',
    '#ttw-send svg{width:16px;height:16px}',
    '.ttw-usermsg{align-self:flex-end;background:#FF4D8D;color:#0E0E16;padding:8px 12px;border-radius:14px 14px 4px 14px;max-width:85%;font-size:13.5px;line-height:1.45;font-weight:600}',
    '@media(max-width:520px){#ttw-panel{right:8px;bottom:76px;left:8px;width:auto;max-width:none}}'
  ].join('\n');

  var body = null, input = null;

  function showStatus(msg) {
    var el = document.createElement('div');
    el.className = 'ttw-status';
    el.innerHTML = '<span class="ttw-dot"></span>' + esc(msg);
    body.appendChild(el);
    body.scrollTop = body.scrollHeight;
    return el;
  }

  function addUser(text) {
    var el = document.createElement('div');
    el.className = 'ttw-usermsg';
    el.textContent = text;
    body.appendChild(el);
    body.scrollTop = body.scrollHeight;
  }

  function addBot(text) {
    var el = document.createElement('div');
    el.className = 'ttw-msg ttw-bot';
    el.innerHTML = '<p>' + esc(text) + '</p>';
    body.appendChild(el);
    body.scrollTop = body.scrollHeight;
  }

  function addProductCard(p) {
    var card = document.createElement('div');
    card.className = 'ttw-card';
    card.innerHTML =
      '<img src="' + esc(p.image) + '" alt="' + esc(p.name) + '" loading="lazy" onerror="this.src=\'https://placehold.co/200x200?text=No+Image\'">' +
      '<div class="ttw-card-body">' +
        '<div class="ttw-card-name">' + esc(p.name) + '</div>' +
        '<div class="ttw-card-meta"><span class="ttw-card-tag">' + esc(p.category || 'Tumbler') + '</span><span class="ttw-price">' + price(p) + '</span></div>' +
        '<div class="ttw-card-pitch">' + esc(pitch(p)) + '</div>' +
        '<div class="ttw-card-actions">' +
          '<button class="ttw-add" data-name="' + esc(p.name) + '" data-price="' + parseFloat(p.price) + '" data-img="' + esc(p.image) + '">Add to cart</button>' +
          '<a class="ttw-view" href="/products/' + esc(p.slug) + '">View details</a>' +
        '</div>' +
      '</div>';
    body.appendChild(card);
    body.scrollTop = body.scrollHeight;
  }

  function init() {
    var style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);

    // Floating button
    var btn = document.createElement('button');
    btn.id = 'ttw-btn';
    btn.setAttribute('aria-label', 'Open shopping assistant');
    btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M8 10h.01M12 10h.01M16 10h.01"/></svg>';
    document.body.appendChild(btn);

    // Panel
    var panel = document.createElement('div');
    panel.id = 'ttw-panel';
    panel.innerHTML =
      '<div id="ttw-head">' +
        '<div><div class="ttw-title">Ask Tubbys</div><div class="ttw-sub">Fandom Finder &middot; instant</div></div>' +
        '<button id="ttw-close" aria-label="Close">&times;</button>' +
      '</div>' +
      '<div id="ttw-body"></div>' +
      '<div id="ttw-foot">' +
        '<input id="ttw-input" placeholder="Ask a shopping question" autocomplete="off" />' +
        '<button id="ttw-send" aria-label="Send"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z"/></svg></button>' +
      '</div>';
    document.body.appendChild(panel);

    body = document.getElementById('ttw-body');
    input = document.getElementById('ttw-input');
    var send = document.getElementById('ttw-send');
    var close = document.getElementById('ttw-close');

    // Quick-action chips
    var chips = document.createElement('div');
    chips.className = 'ttw-chiprow';
    ['Gift for a Star Wars fan', 'Do you have NFL?', 'Cheapest option', 'More like Mandalorian'].forEach(function (c) {
      var b = document.createElement('button');
      b.className = 'ttw-chip';
      b.textContent = c;
      b.addEventListener('click', function () { ask(c); });
      chips.appendChild(b);
    });
    body.appendChild(chips);

    // Greeting
    addBot('Hey! I can find the right tumbler for you. Try asking about a fandom, a price, or what to gift someone.');

    function openPanel() { panel.classList.add('open'); input.focus(); }
    function closePanel() { panel.classList.remove('open'); }
    btn.addEventListener('click', openPanel);
    close.addEventListener('click', closePanel);
    send.addEventListener('click', function () { submit(); });
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter') submit(); });

    function submit() {
      var q = input.value.trim();
      if (!q) return;
      input.value = '';
      ask(q);
    }

    function ask(q) {
      addUser(q);
      var s1 = showStatus('Thinking');
      setTimeout(function () {
        s1.querySelector('.ttw-dot').classList.add('grey');
        s1.lastChild.textContent = 'Gathering products';
        setTimeout(function () {
          var r = answer(q);
          s1.remove();
          addBot(r.reply);
          r.products.forEach(addProductCard);
        }, 450);
      }, 450);
    }

    // Delegate add-to-cart clicks
    document.addEventListener('click', function (e) {
      var addBtn = e.target.closest('.ttw-add');
      if (!addBtn) return;
      var product = {
        name: addBtn.getAttribute('data-name'),
        price: parseFloat(addBtn.getAttribute('data-price')),
        image: addBtn.getAttribute('data-img'),
        quantity: 1
      };
      if (typeof Cart !== 'undefined' && typeof Cart.addToCart === 'function') {
        Cart.addToCart(product);
      }
    });

    // Load inventory
    fetch(PRODUCTS_URL)
      .then(function (r) { return r.ok ? r.json() : Promise.reject(r.status); })
      .then(function (data) { state.products = data || []; })
      .catch(function () { state.products = []; });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
