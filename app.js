(function () {
  "use strict";

  /* ================= constants ================= */
  var STORAGE_KEY = "cediTracker.v1";
  var MONTHS = ["January","February","March","April","May","June","July","August","September","October","November","December"];
  var SHORT = MONTHS.map(function (m) { return m.slice(0, 3); });

  var GROUPS = [
    { id: "spend", name: "Spending", plural: "Spending", color: "var(--s-spend)" },
    { id: "save", name: "Savings", plural: "Savings", color: "var(--s-save)" },
    { id: "invest", name: "Investments", plural: "Investments", color: "var(--s-invest)" }
  ];
  var SOURCES = [
    { id: "salary", name: "Salary or wages", color: "var(--i-salary)" },
    { id: "returns", name: "Investment returns", color: "var(--i-returns)" },
    { id: "gift", name: "Gifts received", color: "var(--i-gift)" },
    { id: "other", name: "Other income", color: "var(--i-other)" }
  ];
  var DEFAULT_CATEGORIES = [
    { id: "housing", name: "Rent & housing", budget: 1500, group: "spend" },
    { id: "food", name: "Food & groceries", budget: 800, group: "spend" },
    { id: "transport", name: "Transport", budget: 400, group: "spend" },
    { id: "data", name: "Data & airtime", budget: 150, group: "spend" },
    { id: "utilities", name: "Utilities", budget: 200, group: "spend" },
    { id: "giving", name: "Tithe & giving", budget: 200, group: "spend" },
    { id: "other", name: "Personal & other", budget: 200, group: "spend" },
    { id: "savings", name: "Emergency savings", budget: 500, group: "save" },
    { id: "invest", name: "T-bills & funds", budget: 500, group: "invest" }
  ];

  function freshState() {
    return { version: 3, year: new Date().getFullYear(), plannedIncome: 0, incomePlan: {},
      categories: DEFAULT_CATEGORIES.map(function (c) { return Object.assign({}, c); }),
      transactions: [], overrides: {}, hidden: {}, updatedAt: 0 };
  }

  /* ================= state & storage ================= */
  var state = load();
  var view = { type: "month", month: new Date().getMonth() };
  var entryType = "expense";
  var search = "";
  var cloud = { doc: null, busy: false, pending: false };
  var hasClaude = !!(window.claude && typeof window.claude.use === "function");
  var downloadsApi = null;

  var viewEl = document.getElementById("view");
  var tabsEl = document.getElementById("tabs");
  var toastEl = document.getElementById("toast");
  var tipEl = document.getElementById("tip");

  function load() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        var data = JSON.parse(raw);
        if (data && data.categories && data.transactions) return normalise(data);
      }
    } catch (e) { /* use a fresh state */ }
    return freshState();
  }

  function normalise(d) {
    if (!d.overrides || typeof d.overrides !== "object") d.overrides = {};
    if (!d.hidden || typeof d.hidden !== "object") d.hidden = {};
    if (!d.incomePlan || typeof d.incomePlan !== "object") d.incomePlan = {};
    if (typeof d.plannedIncome !== "number") d.plannedIncome = 0;
    if (!d.year) d.year = new Date().getFullYear();
    d.categories.forEach(function (c) {
      if (!c.group) c.group = (c.id === "savings" || /sav|susu/i.test(c.name)) ? "save" : (/invest|t-bill|stock|fund/i.test(c.name) ? "invest" : "spend");
    });
    if (!d.version || d.version < 2) {
      if (!d.categories.some(function (c) { return c.group === "invest"; })) {
        d.categories.push({ id: "invest", name: "T-bills & funds", budget: 0, group: "invest" });
      }
      d.version = 2;
    }
    if (d.version === 2) {
      /* Each month now keeps its own amount. Months already in use keep the amount they were showing. */
      if (d.plannedIncome > 0) {
        var used = {}, now = new Date();
        d.transactions.forEach(function (t) { used[t.date.slice(0, 7)] = true; });
        used[now.getFullYear() + "-" + String(now.getMonth() + 1).padStart(2, "0")] = true;
        Object.keys(used).forEach(function (k) { if (d.incomePlan[k] === undefined) d.incomePlan[k] = d.plannedIncome; });
      }
      d.version = 3;
    }
    d.transactions.forEach(function (t) {
      if (t.type === "income" && !t.source) t.source = "salary";
    });
    return d;
  }

  function save() {
    state.updatedAt = Date.now();
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) { /* cloud or export still work */ }
    pushCloud();
    setStatus();
  }

  function pushCloud() {
    if (!cloud.doc) return;
    if (cloud.busy) { cloud.pending = true; return; }
    cloud.busy = true;
    setStatus("saving");
    cloud.doc.set({ json: JSON.stringify(state), updatedAt: state.updatedAt }).then(function () {
      cloud.busy = false;
      if (cloud.pending) { cloud.pending = false; pushCloud(); } else setStatus();
    }, function () { cloud.busy = false; setStatus("error"); });
  }

  function setStatus(mode) {
    var el = document.getElementById("saveStatus");
    var text = cloud.doc ? "Saved to your Claude account" : "Saved in this browser", cls = "save";
    if (mode === "loading") { text = "Loading your data…"; cls += " wait"; }
    else if (mode === "saving") { text = "Saving…"; cls += " wait"; }
    else if (mode === "error") { text = "Couldn’t reach your account. Saved here for now."; cls += " warn"; }
    el.textContent = text; el.className = cls; el.title = text;
  }

  function connectCloud() {
    if (!hasClaude) return;
    setStatus("loading");
    var timer = setTimeout(function () { setStatus(); }, 10000);
    Promise.all([window.claude.use("db"), window.claude.use("user")]).then(function (r) {
      var db = r[0], user = r[1];
      if (!db || !user) { clearTimeout(timer); setStatus(); return null; }
      return Promise.resolve(user.id()).then(function (id) {
        if (!id) { clearTimeout(timer); setStatus(); return null; }
        var doc = db.collection("data/users/" + id).doc("state");
        return doc.get().then(function (snap) {
          clearTimeout(timer);
          var raw = snap && (typeof snap.data === "function" ? snap.data() : snap);
          var remote = null;
          if (raw && raw.json) { try { remote = JSON.parse(raw.json); } catch (e) { remote = null; } }
          cloud.doc = doc;
          if (remote && remote.categories && remote.transactions && (remote.updatedAt || 0) >= (state.updatedAt || 0)) {
            state = normalise(remote);
            try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) {}
            render(); setStatus();
          } else if (state.updatedAt) pushCloud();
          else setStatus();
        });
      });
    }).catch(function () { clearTimeout(timer); setStatus(); });
  }

  function connectExtras() {
    if (!hasClaude) return;
    window.claude.use("downloads").then(function (d) { downloadsApi = d; }).catch(function () {});
    window.claude.use("desktop").then(function (desktop) {
      if (!desktop || !desktop.install || desktop.fs) return;
      return Promise.resolve(desktop.install.state()).then(function (st) {
        var btn = document.getElementById("installBtn");
        if (st === "available") {
          btn.hidden = false; btn.textContent = "Install as desktop app";
          btn.onclick = function () { desktop.install.request(); };
        } else if (st === "installed" && desktop.install.open) {
          btn.hidden = false; btn.textContent = "Open desktop app";
          btn.onclick = function () { desktop.install.open(); };
        }
      });
    }).catch(function () {});
  }

  /* ================= helpers ================= */
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function cedi(n, noDec) {
    var neg = n < 0;
    var s = Math.abs(n).toLocaleString("en-GH", { minimumFractionDigits: noDec ? 0 : 2, maximumFractionDigits: noDec ? 0 : 2 });
    return (neg ? "−" : "") + "GH₵" + s;
  }
  function short(n) {
    var a = Math.abs(n);
    if (a >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, "") + "m";
    if (a >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, "") + "k";
    return String(Math.round(n));
  }
  function pct(part, whole) { return whole > 0 ? Math.round((part / whole) * 100) : 0; }
  function toast(msg) {
    toastEl.textContent = msg; toastEl.classList.add("show");
    clearTimeout(toast.t);
    toast.t = setTimeout(function () { toastEl.classList.remove("show"); }, 2600);
  }
  function localISO(d) {
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }
  function num(v) { var n = parseFloat(v); return isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0; }
  function groupOf(id) { return GROUPS.find(function (g) { return g.id === id; }) || GROUPS[0]; }
  function sourceOf(id) { return SOURCES.find(function (s) { return s.id === id; }) || SOURCES[3]; }
  function catById(id) { return state.categories.find(function (c) { return c.id === id; }); }

  function monthKey(m, y) { return (y || state.year) + "-" + String(m + 1).padStart(2, "0"); }
  function plannedFor(m) {
    return state.incomePlan[monthKey(m)] || 0;
  }
  function prevAmount(m) {
    return m > 0 ? plannedFor(m - 1) : (state.incomePlan[(state.year - 1) + "-12"] || 0);
  }
  function budgetFor(c, m) {
    var o = state.overrides[monthKey(m)];
    return (o && o[c.id] !== undefined) ? o[c.id] : c.budget;
  }
  function isCustom(c, m) { var o = state.overrides[monthKey(m)]; return !!(o && o[c.id] !== undefined); }
  function isHidden(c, m) { var h = state.hidden[monthKey(m)]; return !!(h && h[c.id]); }
  function setKeyed(store, key, id, value, isDefault) {
    if (isDefault) {
      if (store[key]) { delete store[key][id]; if (!Object.keys(store[key]).length) delete store[key]; }
    } else { store[key] = store[key] || {}; store[key][id] = value; }
  }

  function txOf(m) {
    var prefix = monthKey(m) + "-";
    return state.transactions.filter(function (t) { return t.date.indexOf(prefix) === 0; });
  }
  function txOfYear() {
    var prefix = state.year + "-";
    return state.transactions.filter(function (t) { return t.date.indexOf(prefix) === 0; });
  }

  /* Everything the month or year pages need, in one place */
  function summarise(list, months) {
    var s = { received: 0, expected: 0, out: 0, byGroup: { spend: 0, save: 0, invest: 0 }, bySource: {}, byCat: {}, planned: 0, budgeted: 0 };
    SOURCES.forEach(function (x) { s.bySource[x.id] = 0; });
    list.forEach(function (t) {
      if (t.type === "income") {
        if (t.pending) s.expected += t.amount;
        else { s.received += t.amount; s.bySource[t.source] = (s.bySource[t.source] || 0) + t.amount; }
      } else {
        s.out += t.amount;
        var c = catById(t.category);
        var g = c ? c.group : "spend";
        s.byGroup[g] += t.amount;
        s.byCat[t.category] = (s.byCat[t.category] || 0) + t.amount;
      }
    });
    months.forEach(function (m) {
      s.planned += plannedFor(m);
      var spent = months.length === 1 ? s.byCat : spentByCat(txOf(m));
      state.categories.forEach(function (c) { if (isActive(c, m, spent)) s.budgeted += budgetFor(c, m); });
    });
    s.left = s.received - s.out;
    s.unbudgeted = s.planned - s.budgeted;
    s.budgetLeft = s.budgeted - s.out;
    return s;
  }
  function spentByCat(list) {
    var map = {};
    list.forEach(function (t) { if (t.type === "expense") map[t.category] = (map[t.category] || 0) + t.amount; });
    return map;
  }
  function isActive(c, m, spent) { return !isHidden(c, m) || (spent[c.id] || 0) > 0; }

  /* ================= sample data ================= */
  function sampleData() {
    var st = freshState();
    st.plannedIncome = 6500;
    var now = new Date(), y = now.getFullYear(), cur = now.getMonth();
    var out = [
      ["02", "Rent", "housing", 1500], ["04", "Makola market groceries", "food", 420], ["06", "Trotro and Bolt rides", "transport", 180],
      ["08", "MTN data bundle", "data", 120], ["10", "ECG prepaid top-up", "utilities", 150], ["12", "Sunday offering", "giving", 200],
      ["15", "Emergency fund transfer", "savings", 500], ["16", "91-day T-bill", "invest", 500], ["18", "Waakye with friends", "food", 95],
      ["22", "Fuel for weekend trip", "transport", 260], ["27", "New shoes", "other", 350]
    ];
    var inc = [["01", "Monthly salary", "salary", 6500], ["20", "Mutual fund payout", "returns", 140], ["24", "Birthday gift from Auntie", "gift", 300]];
    [cur - 2, cur - 1, cur].filter(function (m) { return m >= 0; }).forEach(function (m, i, arr) {
      st.incomePlan[y + "-" + String(m + 1).padStart(2, "0")] = 6500;
      var bump = i === arr.length - 2 ? 1.15 : 1;
      out.forEach(function (o) { st.transactions.push({ id: uid(), date: y + "-" + String(m + 1).padStart(2, "0") + "-" + o[0], description: o[1], type: "expense", category: o[2], amount: Math.round(o[3] * (o[2] === "food" || o[2] === "transport" ? bump : 1) * 100) / 100 }); });
      inc.forEach(function (o, k) {
        if (k === 2 && i !== arr.length - 1) return;
        st.transactions.push({ id: uid(), date: y + "-" + String(m + 1).padStart(2, "0") + "-" + o[0], description: o[1], type: "income", source: o[2], amount: o[3], pending: m === cur && k === 1 });
      });
    });
    return st;
  }

  /* ================= tooltip ================= */
  function showTip(text, x, y) {
    tipEl.textContent = text; tipEl.hidden = false;
    var w = tipEl.offsetWidth, h = tipEl.offsetHeight;
    var left = Math.min(Math.max(8, x + 14), window.innerWidth - w - 8);
    var top = y - h - 12 < 8 ? y + 18 : y - h - 12;
    tipEl.style.left = left + "px"; tipEl.style.top = top + "px";
  }
  function hideTip() { tipEl.hidden = true; }
  document.addEventListener("pointermove", function (e) {
    var t = e.target.closest && e.target.closest("[data-tip]");
    if (t) showTip(t.getAttribute("data-tip"), e.clientX, e.clientY); else hideTip();
  });
  document.addEventListener("pointerleave", hideTip);
  window.addEventListener("scroll", hideTip, { passive: true });

  /* ================= small builders ================= */
  function seg(parts, total) {
    var html = parts.filter(function (p) { return p.value > 0; }).map(function (p) {
      return '<div class="seg__p ' + (p.cls || "") + '" style="flex:' + p.value + ' 0 0;' + (p.color ? "background:" + p.color : "") + '" data-tip="' + esc(p.label + "\n" + cedi(p.value) + (total ? " · " + pct(p.value, total) + "%" : "")) + '"></div>';
    }).join("");
    return '<div class="seg" role="img" aria-label="' + esc(parts.map(function (p) { return p.label + " " + cedi(p.value); }).join(", ")) + '">' + html + "</div>";
  }
  function legend(parts, total) {
    return '<ul class="legend">' + parts.map(function (p) {
      return '<li><i class="' + (p.cls || "") + '" style="' + (p.color ? "background:" + p.color : "") + '"></i><span>' + esc(p.label) + '</span><span class="v">' + cedi(p.value) + '</span><span class="p">' + (total ? pct(p.value, total) + "%" : "") + "</span></li>";
    }).join("") + "</ul>";
  }
  function donut(parts, centreValue, centreLabel) {
    var r = 80, C = 2 * Math.PI * r, total = parts.reduce(function (a, p) { return a + p.value; }, 0);
    var offset = 0, gap = total > 0 && parts.filter(function (p) { return p.value > 0; }).length > 1 ? 2 : 0;
    var arcs = total > 0 ? parts.filter(function (p) { return p.value > 0; }).map(function (p) {
      var len = (p.value / total) * C;
      var draw = Math.max(len - gap, 0.5);
      var s = '<circle cx="100" cy="100" r="' + r + '" stroke="' + p.color + '" stroke-dasharray="' + draw + " " + (C - draw) + '" stroke-dashoffset="' + (-offset) + '" data-tip="' + esc(p.label + "\n" + cedi(p.value) + " · " + pct(p.value, total) + "%") + '"></circle>';
      offset += len;
      return s;
    }).join("") : '<circle cx="100" cy="100" r="' + r + '" stroke="var(--s-none)"></circle>';
    return '<div class="donut__wrap"><svg viewBox="0 0 200 200" role="img" aria-label="' + esc(parts.map(function (p) { return p.label + " " + cedi(p.value); }).join(", ")) + '">' + arcs + "</svg>" +
      '<div class="donut__mid"><b class="num">' + centreValue + "</b><span>" + centreLabel + "</span></div></div>";
  }
  function figN(label, value, caption, capCls) {
    return '<div class="fig-n"><div class="fig-n__l">' + label + '</div><div class="fig-n__v">' + value + '</div><div class="fig-n__c ' + (capCls || "") + '">' + caption + "</div></div>";
  }
  function moneyInput(id, value, label, extra) {
    return '<div class="money-in"><span>GH₵</span><input id="' + id + '" type="number" inputmode="decimal" min="0" step="0.01" value="' + (value || "") + '" placeholder="0" aria-label="' + esc(label) + '"' + (extra || "") + "></div>";
  }

  /* ================= navigation ================= */
  function renderTabs() {
    var html = MONTHS.map(function (m, i) {
      var list = txOf(i);
      var dot = "";
      if (list.length) {
        var s = summarise(list, [i]);
        dot = '<span class="tab__dot ' + (s.left < 0 ? "neg" : "") + '" aria-hidden="true"></span>';
      }
      var cur = view.type === "month" && view.month === i;
      return '<button class="tab" type="button" data-go="month:' + i + '"' + (cur ? ' aria-current="page"' : "") + ">" + dot + '<span class="tab__long">' + SHORT[i] + "</span></button>";
    }).join("");
    html += '<span class="tab-sep" aria-hidden="true"></span>';
    html += '<button class="tab" type="button" data-go="year"' + (view.type === "year" ? ' aria-current="page"' : "") + ">Year " + state.year + "</button>";
    html += '<button class="tab" type="button" data-go="budgets"' + (view.type === "budgets" ? ' aria-current="page"' : "") + ">Budgets</button>";
    tabsEl.innerHTML = html;
    document.getElementById("yearVal").textContent = state.year;
    var cur = tabsEl.querySelector('[aria-current="page"]');
    if (cur && tabsEl.scrollWidth > tabsEl.clientWidth) tabsEl.scrollLeft = cur.offsetLeft - (tabsEl.clientWidth - cur.offsetWidth) / 2;
  }

  function render() {
    hideTip();
    renderTabs();
    if (view.type === "month") renderMonth();
    else if (view.type === "year") renderYear();
    else renderBudgets();
  }

  /* ================= month page ================= */
  function renderMonth() {
    var m = view.month, mName = MONTHS[m];
    var list = txOf(m);
    var s = summarise(list, [m]);
    var planned = plannedFor(m);
    var needsIncome = planned <= 0 && s.received <= 0;

    viewEl.innerHTML =
      '<h1>' + mName + " " + state.year + "</h1>" +
      heroMonth(m, s, planned, needsIncome) +
      entrySection(m) +
      '<section class="grid2">' + whereCard(s, mName) + incomeCard(s, mName) + "</section>" +
      budgetSection(m, s) +
      entriesSection(m, list);
    if (needsIncome) { var a = document.getElementById("askIncome"); if (a) a.focus({ preventScroll: true }); }
  }

  function heroMonth(m, s, planned, needsIncome) {
    var mName = MONTHS[m];
    var field;
    if (needsIncome) {
      field = '<form class="ask" id="askForm"><div class="hero__label">Start here</div>' +
        '<label for="askIncome" class="hero__big" style="font-size:clamp(26px,3.6vw,36px);white-space:normal;line-height:1.15">How much money are you budgeting with in ' + mName + "?</label>" +
        moneyInput("askIncome", "", "Money to budget with in " + mName, " required") +
        (prevAmount(m) > 0 ? '<button class="link" type="button" id="copyPrev" style="align-self:flex-start;padding:0;color:var(--field-ink)">Use ' + MONTHS[(m + 11) % 12] + "’s amount (" + cedi(prevAmount(m)) + ")</button>" : "") +
        '<button class="btn" type="submit">Set my budget money</button></form>';
    } else {
      var base = s.received > 0 ? s.received : planned;
      var left = base - s.out;
      field = '<div><div class="hero__label">' + (s.received > 0 ? "Left from the money you’ve received" : "Left from your planned money") + "</div>" +
        '<div class="hero__big ' + (left < 0 ? "neg" : "") + '">' + cedi(left) + "</div></div>" +
        '<div class="hero__note"><strong>' + cedi(s.received) + "</strong> received of " + cedi(planned) + " planned" +
        (s.expected > 0 ? " · <strong>" + cedi(s.expected) + "</strong> still expected" : "") +
        "<br><strong>" + cedi(s.out) + "</strong> gone out so far</div>";
    }

    var spentInBudget = Math.min(s.out, s.budgeted);
    var over = Math.max(0, s.out - s.budgeted);
    var budgetLeftPos = Math.max(0, s.budgeted - s.out);
    var unbudgeted = Math.max(0, planned - Math.max(s.budgeted, s.out));
    var parts = [
      { label: "Spent, saved or invested", value: spentInBudget, color: "var(--ink)" },
      { label: "Over budget", value: over, color: "var(--red)" },
      { label: "Budgeted, not used yet", value: budgetLeftPos, color: "var(--mint)" },
      { label: "Not budgeted yet", value: unbudgeted, cls: "hatch" }
    ];
    var total = parts.reduce(function (a, p) { return a + p.value; }, 0);

    var plan = '<div class="hero__plan">' +
      '<div class="plan-in"><label for="planIncome">Money to budget with in ' + mName + "</label>" +
      moneyInput("planIncome", planned || "", "Money to budget with in " + mName) +
      "</div>" +
      '<div class="figrow">' +
        figN("Estimated budget", cedi(s.budgeted), planned <= 0 ? "Set your money to compare" : (s.unbudgeted >= 0 ? cedi(s.unbudgeted) + " not budgeted" : cedi(-s.unbudgeted) + " more than you have"), planned > 0 && s.unbudgeted < 0 ? "neg" : "") +
        figN("Actually gone out", cedi(s.out), s.budgetLeft >= 0 ? cedi(s.budgetLeft) + " of budget left" : cedi(-s.budgetLeft) + " over budget", s.budgetLeft < 0 ? "neg" : "pos") +
        figN("Money in", cedi(s.received), planned <= 0 ? "No plan set yet" : (s.received - planned >= 0 ? cedi(s.received - planned) + " above plan" : cedi(planned - s.received) + " still to come"), "") +
      "</div>" +
      (total > 0 ? seg(parts, total) + legend(parts.filter(function (p) { return p.value > 0; }), total) : '<p class="sub" style="margin:0">Set your money and budgets to see the plan here.</p>') +
      "</div>";

    return '<div class="hero"><div class="hero__field">' + field + "</div>" + plan + "</div>";
  }

  function entrySection(m) {
    var today = new Date();
    var def = (today.getFullYear() === state.year && today.getMonth() === m) ? localISO(today) : monthKey(m) + "-01";
    var spent = spentByCat(txOf(m));
    var catOpts = GROUPS.map(function (g) {
      var cats = state.categories.filter(function (c) { return c.group === g.id && isActive(c, m, spent); });
      if (!cats.length) return "";
      return '<optgroup label="' + g.plural + '">' + cats.map(function (c) { return '<option value="' + esc(c.id) + '">' + esc(c.name) + "</option>"; }).join("") + "</optgroup>";
    }).join("");
    var srcOpts = SOURCES.map(function (x) { return '<option value="' + x.id + '">' + x.name + "</option>"; }).join("");
    var isIn = entryType === "income";
    return '<section><h2>Add money in or out</h2><p class="sub">Spending, savings and investments all count as money out.</p>' +
      '<form class="card entry" id="entryForm">' +
      '<div class="field"><span class="lbl" id="typeLbl">Type</span><div class="toggle" role="radiogroup" aria-labelledby="typeLbl">' +
        '<input type="radio" name="type" id="tOut" value="expense"' + (!isIn ? " checked" : "") + '><label for="tOut">Money out</label>' +
        '<input type="radio" name="type" id="tIn" value="income"' + (isIn ? " checked" : "") + '><label for="tIn">Money in</label></div></div>' +
      '<div class="field"><label for="fDate">Date</label><input id="fDate" type="date" name="date" required value="' + def + '"></div>' +
      '<div class="field wide"><label for="fDesc">Description</label><input id="fDesc" name="description" required maxlength="80" placeholder="' + (isIn ? "e.g. Monthly salary" : "e.g. Kenkey and fish") + '"></div>' +
      '<div class="field"><label for="fCat">' + (isIn ? "Where it came from" : "Category") + '</label><select id="fCat" name="cat">' + (isIn ? srcOpts : (catOpts || '<option value="">No categories this month</option>')) + "</select></div>" +
      '<div class="field"><label for="fAmt">Amount (GH₵)</label><input id="fAmt" type="number" name="amount" required min="0.01" step="0.01" inputmode="decimal" placeholder="0.00"></div>' +
      '<button class="btn" type="submit">Add</button>' +
      (isIn ? '<label class="check expect-row"><input type="checkbox" name="pending"> I’m expecting this but haven’t received it yet</label>' : "") +
      "</form></section>";
  }

  function whereCard(s, label) {
    var unused = Math.max(0, s.received - s.out);
    var parts = [
      { label: "Spending", value: s.byGroup.spend, color: "var(--s-spend)" },
      { label: "Savings", value: s.byGroup.save, color: "var(--s-save)" },
      { label: "Investments", value: s.byGroup.invest, color: "var(--s-invest)" },
      { label: "Not used yet", value: unused, color: "var(--s-none)" }
    ];
    var total = parts.reduce(function (a, p) { return a + p.value; }, 0);
    var kept = s.byGroup.save + s.byGroup.invest;
    return '<div class="card"><h2>Where your money went</h2><p class="sub">' +
      (total > 0 ? pct(kept, s.received || total) + "% of the money in " + label + " went to savings and investments." : "Nothing recorded in " + label + " yet.") + "</p>" +
      '<div class="donut">' + donut(parts, cedi(s.out, true), "gone out") + legend(parts, total) + "</div></div>";
  }

  function incomeCard(s, label) {
    var parts = SOURCES.map(function (x) { return { label: x.name, value: s.bySource[x.id] || 0, color: x.color }; });
    var total = s.received;
    var extra = (s.bySource.returns || 0) + (s.bySource.gift || 0);
    return '<div class="card"><h2>Money in</h2><p class="sub">' +
      (total > 0 ? cedi(extra) + " came from investment returns and gifts." : "No money in recorded for " + label + " yet.") +
      (s.expected > 0 ? " " + cedi(s.expected) + " is still expected." : "") + "</p>" +
      (total > 0 ? seg(parts, total) : '<div class="seg"></div>') + legend(parts, total) + "</div>";
  }

  function budgetSection(m, s) {
    var mName = MONTHS[m];
    var spent = s.byCat;
    var hiddenCats = state.categories.filter(function (c) { return !isActive(c, m, spent); });
    var groupsHtml = GROUPS.map(function (g) {
      var cats = state.categories.filter(function (c) { return c.group === g.id && isActive(c, m, spent); });
      if (!cats.length) return "";
      var gBudget = 0, gSpent = 0;
      var rows = cats.map(function (c) {
        var sp = spent[c.id] || 0, b = budgetFor(c, m);
        gBudget += b; gSpent += sp;
        var p = b > 0 ? (sp / b) * 100 : (sp > 0 ? 100 : 0);
        var over = g.id === "spend" && sp > b;
        var tag;
        if (g.id === "spend") tag = over ? '<span class="tag over">' + cedi(sp - b) + " over</span>" : '<span class="tag ok">' + cedi(b - sp) + " left</span>";
        else tag = sp >= b ? '<span class="tag met">Target met</span>' : '<span class="tag ok">' + cedi(b - sp) + " to go</span>";
        return '<div class="meter"><div class="meter__name">' + esc(c.name) + "</div>" +
          '<div class="meter__track" data-tip="' + esc(c.name + "\n" + cedi(sp) + " of " + cedi(b) + " · " + Math.round(p) + "%") + '"><div class="meter__fill ' + (over ? "over" : "") + '" style="width:' + Math.min(p, 100) + "%;background:" + g.color + '"></div></div>' +
          '<div class="meter__nums"><span class="num">' + cedi(sp) + '</span><span class="of">of GH₵</span>' +
          '<input class="mini" type="number" min="0" step="0.01" value="' + b + '" data-mbudget="' + esc(c.id) + '" aria-label="' + esc(c.name) + " budget for " + mName + '">' + tag +
          (isCustom(c, m) ? '<button class="link" type="button" data-resetb="' + esc(c.id) + '">Reset</button>' : "") +
          '<button class="link danger" type="button" data-hideb="' + esc(c.id) + '">Remove</button></div></div>';
      }).join("");
      return '<div class="group"><div class="group__head"><h3><i style="background:' + g.color + '"></i>' + g.plural + '</h3><span class="num">' + cedi(gSpent) + " of " + cedi(gBudget) + "</span></div>" + rows + "</div>";
    }).join("");
    return '<section><h2>Budget vs actual</h2><p class="sub">Change a budget here for ' + mName + " only. Remove a category you aren’t budgeting for this month.</p>" +
      (groupsHtml || '<div class="empty">No categories budgeted for ' + mName + ".</div>") +
      (hiddenCats.length ? '<div class="chips">Not budgeted in ' + mName + ":" + hiddenCats.map(function (c) { return '<button class="chip" type="button" data-showb="' + esc(c.id) + '">+ ' + esc(c.name) + "</button>"; }).join("") + "</div>" : "") +
      "</section>";
  }

  function entriesSection(m, list) {
    var q = search.trim().toLowerCase();
    var rows = list.slice().sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : 0; })
      .filter(function (t) {
        if (!q) return true;
        var label = t.type === "income" ? sourceOf(t.source).name : (catById(t.category) || { name: "" }).name;
        return (t.description + " " + label).toLowerCase().indexOf(q) >= 0;
      });
    var body = rows.length ? rows.map(function (t) {
      var isIn = t.type === "income";
      var lab, color;
      if (isIn) { var src = sourceOf(t.source); lab = src.name; color = src.color; }
      else { var c = catById(t.category); lab = c ? c.name : "Uncategorised"; color = c ? groupOf(c.group).color : "var(--s-none)"; }
      return "<tr><td>" + Number(t.date.slice(8, 10)) + " " + SHORT[Number(t.date.slice(5, 7)) - 1] + "</td>" +
        "<td>" + esc(t.description) + (t.pending ? ' <span class="tag exp">Expected</span>' : "") + "</td>" +
        '<td><span class="dotname"><i style="background:' + color + '"></i>' + esc(lab) + "</span></td>" +
        '<td class="r num ' + (isIn ? "in" : "") + '">' + (isIn ? "+" : "−") + cedi(t.amount) + "</td>" +
        '<td class="r">' + (t.pending ? '<button class="link" type="button" data-recv="' + esc(t.id) + '">Mark received</button>' : "") +
        '<button class="link danger" type="button" data-del="' + esc(t.id) + '" aria-label="Delete ' + esc(t.description) + '">Delete</button></td></tr>';
    }).join("") : '<tr><td colspan="5" class="empty">' + (q ? "No entries match “" + esc(search) + "”." :
      "No entries for " + MONTHS[m] + " yet." + (state.transactions.length ? "" : ' <button class="link" type="button" data-sample>Load sample data</button> to see how it works.')) + "</td></tr>";
    return '<section><h2>Entries</h2><p class="sub">' + list.length + " in " + MONTHS[m] + ".</p>" +
      (list.length > 6 ? '<input class="inp search" id="search" type="search" placeholder="Search entries" value="' + esc(search) + '" aria-label="Search entries">' : "") +
      '<div class="scroll"><table class="stack"><thead><tr><th>Date</th><th>Description</th><th>Category or source</th><th class="r">Amount</th><th></th></tr></thead><tbody>' + body + "</tbody></table></div></section>";
  }

  /* ================= year page ================= */
  function renderYear() {
    var all = [0,1,2,3,4,5,6,7,8,9,10,11];
    var activeMonths = all.filter(function (m) { return txOf(m).length > 0; });
    var counted = activeMonths.length ? activeMonths : all;
    var ys = summarise(txOfYear(), counted);
    var per = all.map(function (m) { return summarise(txOf(m), [m]); });
    var kept = ys.byGroup.save + ys.byGroup.invest;

    var parts = [
      { label: "Spending", value: ys.byGroup.spend, color: "var(--s-spend)" },
      { label: "Savings", value: ys.byGroup.save, color: "var(--s-save)" },
      { label: "Investments", value: ys.byGroup.invest, color: "var(--s-invest)" },
      { label: "Not used yet", value: Math.max(0, ys.received - ys.out), color: "var(--s-none)" }
    ];
    var ptotal = parts.reduce(function (a, p) { return a + p.value; }, 0);
    var inParts = SOURCES.map(function (x) { return { label: x.name, value: ys.bySource[x.id] || 0, color: x.color }; });

    var table = per.map(function (p, i) {
      if (activeMonths.length && activeMonths.indexOf(i) < 0) return "<tr><td>" + MONTHS[i] + '</td><td class="r num">' + cedi(p.planned) + '</td><td class="r" colspan="5" style="color:var(--muted)">No entries</td></tr>';
      return "<tr><td>" + MONTHS[i] + '</td><td class="r num">' + cedi(p.planned) + '</td><td class="r num">' + cedi(p.received) + '</td><td class="r num">' + cedi(p.budgeted) +
        '</td><td class="r num">' + cedi(p.byGroup.spend) + '</td><td class="r num">' + cedi(p.byGroup.save + p.byGroup.invest) + '</td><td class="r num" style="' + (p.left < 0 ? "color:var(--red)" : "") + '">' + cedi(p.left) + "</td></tr>";
    }).join("");

    viewEl.innerHTML =
      "<h1>" + state.year + " at a glance</h1>" +
      '<div class="hero"><div class="hero__field"><div><div class="hero__label">Left from everything you received</div><div class="hero__big ' + (ys.left < 0 ? "neg" : "") + '">' + cedi(ys.left) + "</div></div>" +
        '<div class="hero__note"><strong>' + cedi(kept) + "</strong> saved and invested · <strong>" + pct(kept, ys.received) + "%</strong> of money in</div></div>" +
      '<div class="hero__plan"><div class="figrow">' +
        figN("Money in", cedi(ys.received), ys.planned > 0 ? (ys.received >= ys.planned ? cedi(ys.received - ys.planned) + " above plan" : cedi(ys.planned - ys.received) + " below plan") : "No plan set", "") +
        figN("Estimated budget", cedi(ys.budgeted), cedi(ys.unbudgeted) + " not budgeted", ys.unbudgeted < 0 ? "neg" : "") +
        figN("Actually gone out", cedi(ys.out), ys.budgetLeft >= 0 ? cedi(ys.budgetLeft) + " under budget" : cedi(-ys.budgetLeft) + " over budget", ys.budgetLeft < 0 ? "neg" : "pos") +
      "</div>" + (ptotal > 0 ? seg(parts, ptotal) + legend(parts, ptotal) : '<p class="sub" style="margin:0">Add entries to see your year.</p>') + "</div></div>" +
      (activeMonths.length && activeMonths.length < 12 ? '<p class="sub" style="margin-top:10px">Plan and budget figures count the ' + activeMonths.length + " month" + (activeMonths.length > 1 ? "s" : "") + " with entries.</p>" : "") +
      '<section><h2>Month by month</h2><p class="sub">Bars show money out by type. The black line is the money that came in that month.</p>' +
      '<div class="chart-legend"><span><i style="background:var(--s-spend)"></i>Spending</span><span><i style="background:var(--s-save)"></i>Savings</span><span><i style="background:var(--s-invest)"></i>Investments</span><span><i class="tick"></i>Money in</span></div>' +
      '<div class="card"><div class="fig" id="yearFig"><svg id="yearSvg" aria-label="Money in and out for each month of ' + state.year + '" role="img"></svg></div></div></section>' +
      '<section class="grid2"><div class="card"><h2>Where your money went</h2><p class="sub">The whole of ' + state.year + ".</p>" +
        '<div class="donut">' + donut(parts, cedi(ys.out, true), "gone out") + legend(parts, ptotal) + "</div></div>" +
      '<div class="card"><h2>Money in by source</h2><p class="sub">' + cedi((ys.bySource.returns || 0) + (ys.bySource.gift || 0)) + " from returns and gifts this year.</p>" +
        (ys.received > 0 ? seg(inParts, ys.received) : '<div class="seg"></div>') + legend(inParts, ys.received) + "</div></section>" +
      '<section><h2>The numbers</h2><div class="scroll"><table class="stack"><thead><tr><th>Month</th><th class="r">Planned</th><th class="r">Received</th><th class="r">Budgeted</th><th class="r">Spent</th><th class="r">Saved & invested</th><th class="r">Left</th></tr></thead><tbody>' + table + "</tbody></table></div></section>";

    drawYear(per);
  }

  var yearRO = null;
  function drawYear(per) {
    var svg = document.getElementById("yearSvg");
    if (!svg) return;
    var draw = function () {
      var W = svg.clientWidth, H = svg.clientHeight;
      if (!W || !H) return;
      var narrow = W < 520;
      var padL = 44, padR = 8, padT = 12, padB = 26;
      var max = 0;
      per.forEach(function (p) { max = Math.max(max, p.out, p.received); });
      if (max <= 0) max = 1000;
      var step = Math.pow(10, Math.floor(Math.log10(max)));
      var nice = [1, 2, 2.5, 5, 10].map(function (k) { return k * step; }).find(function (v) { return max / v <= 5; }) || step * 10;
      var top = Math.ceil(max / nice) * nice;
      var ih = H - padT - padB, iw = W - padL - padR;
      var y = function (v) { return padT + ih - (v / top) * ih; };
      var slot = iw / 12, bw = Math.max(6, Math.min(36, slot * 0.56));
      var out = "";
      for (var g = 0; g <= top; g += nice) {
        out += '<line x1="' + padL + '" x2="' + (W - padR) + '" y1="' + y(g) + '" y2="' + y(g) + '" stroke="var(--line)" stroke-width="1"></line>';
        out += '<text x="' + (padL - 8) + '" y="' + (y(g) + 4) + '" text-anchor="end">' + short(g) + "</text>";
      }
      per.forEach(function (p, i) {
        var cx = padL + slot * i + slot / 2, x = cx - bw / 2, base = y(0);
        var segs = [["spend", "var(--s-spend)", "Spending"], ["save", "var(--s-save)", "Savings"], ["invest", "var(--s-invest)", "Investments"]];
        var drawn = segs.filter(function (s) { return p.byGroup[s[0]] > 0; });
        drawn.forEach(function (s, k) {
          var h = (p.byGroup[s[0]] / top) * ih;
          var hh = Math.max(h - (k < drawn.length - 1 ? 2 : 0), 1);
          var isTop = k === drawn.length - 1;
          var yy = base - h;
          if (isTop && hh > 4) out += '<path d="M' + x + "," + (yy + hh) + "V" + (yy + 4) + "Q" + x + "," + yy + " " + (x + 4) + "," + yy + "H" + (x + bw - 4) + "Q" + (x + bw) + "," + yy + " " + (x + bw) + "," + (yy + 4) + "V" + (yy + hh) + 'Z" fill="' + s[1] + '"></path>';
          else out += '<rect x="' + x + '" y="' + yy + '" width="' + bw + '" height="' + hh + '" fill="' + s[1] + '"></rect>';
          base -= h;
        });
        if (p.received > 0) out += '<line x1="' + (cx - bw / 2 - 4) + '" x2="' + (cx + bw / 2 + 4) + '" y1="' + y(p.received) + '" y2="' + y(p.received) + '" stroke="var(--ink)" stroke-width="3" stroke-linecap="round"></line>';
        out += '<text x="' + cx + '" y="' + (H - 6) + '" text-anchor="middle">' + (narrow ? MONTHS[i][0] : SHORT[i]) + "</text>";
        var tip = MONTHS[i] + " " + state.year + "\nMoney in: " + cedi(p.received) + "\nSpending: " + cedi(p.byGroup.spend) + "\nSavings: " + cedi(p.byGroup.save) + "\nInvestments: " + cedi(p.byGroup.invest) + "\nLeft: " + cedi(p.left);
        out += '<rect x="' + (padL + slot * i) + '" y="' + padT + '" width="' + slot + '" height="' + ih + '" fill="transparent" data-tip="' + esc(tip) + '" data-go="month:' + i + '" style="cursor:pointer"></rect>';
      });
      svg.innerHTML = out;
    };
    if (yearRO) yearRO.disconnect();
    yearRO = new ResizeObserver(draw);
    yearRO.observe(svg);
    draw();
  }

  /* ================= budgets page ================= */
  function renderBudgets() {
    var groupSel = function (val, attr) {
      return '<select class="inp" ' + attr + ">" + GROUPS.map(function (g) { return '<option value="' + g.id + '"' + (g.id === val ? " selected" : "") + ">" + g.name + "</option>"; }).join("") + "</select>";
    };
    var totals = { spend: 0, save: 0, invest: 0 };
    state.categories.forEach(function (c) { totals[c.group] += c.budget; });
    var totalBudget = totals.spend + totals.save + totals.invest;
    var rows = state.categories.map(function (c) {
      return '<div class="cat"><div class="dotname"><i style="background:' + groupOf(c.group).color + '"></i>' + esc(c.name) + "</div>" +
        groupSel(c.group, 'data-group="' + esc(c.id) + '" aria-label="Type for ' + esc(c.name) + '"') +
        '<input class="inp num" type="number" min="0" step="0.01" value="' + c.budget + '" data-budget="' + esc(c.id) + '" aria-label="Monthly budget for ' + esc(c.name) + '">' +
        '<button class="link danger" type="button" data-delcat="' + esc(c.id) + '">Delete</button></div>';
    }).join("");
    var parts = [
      { label: "Spending", value: totals.spend, color: "var(--s-spend)" },
      { label: "Savings", value: totals.save, color: "var(--s-save)" },
      { label: "Investments", value: totals.invest, color: "var(--s-invest)" },
      { label: "Not budgeted", value: Math.max(0, state.plannedIncome - totalBudget), cls: "hatch" }
    ];
    var ptotal = parts.reduce(function (a, p) { return a + p.value; }, 0);
    viewEl.innerHTML = "<h1>Budgets</h1>" +
      '<p class="sub" style="margin-top:8px">These are the defaults for every month. Change or remove one for a single month on that month’s page.</p>' +
      '<div class="hero"><div class="hero__field"><div><div class="hero__label">Your typical monthly money (for planning on this page)</div>' +
        '<form id="defIncomeForm" class="ask" style="margin-top:10px">' + moneyInput("defIncome", state.plannedIncome || "", "Usual money to budget with each month") + "</form></div>" +
        '<div class="hero__note">' + (state.plannedIncome - totalBudget >= 0 ? "<strong>" + cedi(state.plannedIncome - totalBudget) + "</strong> a month isn’t budgeted yet." : "Your budgets are <strong>" + cedi(totalBudget - state.plannedIncome) + "</strong> more than this.") + " Each month keeps its own amount, set on that month’s page.</div></div>" +
      '<div class="hero__plan"><div class="figrow">' + figN("Spending", cedi(totals.spend), pct(totals.spend, state.plannedIncome) + "% of your money") + figN("Savings", cedi(totals.save), pct(totals.save, state.plannedIncome) + "% of your money") + figN("Investments", cedi(totals.invest), pct(totals.invest, state.plannedIncome) + "% of your money") + "</div>" +
        (ptotal > 0 ? seg(parts, ptotal) + legend(parts, ptotal) : "") + "</div></div>" +
      '<section><h2>Categories</h2><p class="sub">Set each one as spending, savings or an investment.</p>' + rows +
      '<form class="cat-add" id="catForm"><div class="field"><label for="cName">New category</label><input id="cName" name="name" required maxlength="40" placeholder="e.g. Susu contribution"></div>' +
      '<div class="field"><label for="cGroup">Type</label>' + groupSel("spend", 'id="cGroup" name="group"') + "</div>" +
      '<div class="field"><label for="cBud">Monthly budget</label><input id="cBud" name="budget" type="number" min="0" step="0.01" value="0"></div>' +
      '<button class="btn" type="submit">Add category</button></form></section>';
  }

  /* ================= events ================= */
  document.addEventListener("click", function (e) {
    var t = e.target;
    var go = t.closest("[data-go]");
    if (go) {
      var v = go.getAttribute("data-go");
      view = v.indexOf("month:") === 0 ? { type: "month", month: Number(v.split(":")[1]) } : { type: v };
      search = "";
      render(); window.scrollTo({ top: 0 }); viewEl.focus({ preventScroll: true });
      return;
    }
    var ys = t.closest("[data-yearstep]");
    if (ys) { state.year += Number(ys.getAttribute("data-yearstep")); save(); render(); return; }

    var del = t.closest("[data-del]");
    if (del) { state.transactions = state.transactions.filter(function (x) { return x.id !== del.getAttribute("data-del"); }); save(); render(); toast("Entry deleted."); return; }
    var recv = t.closest("[data-recv]");
    if (recv) {
      var tx = state.transactions.find(function (x) { return x.id === recv.getAttribute("data-recv"); });
      if (tx) { delete tx.pending; save(); render(); toast("Marked as received."); }
      return;
    }
    var hide = t.closest("[data-hideb]");
    if (hide) {
      var hid = hide.getAttribute("data-hideb"), hc = catById(hid);
      if ((spentByCat(txOf(view.month))[hid] || 0) > 0) { toast(hc.name + " has entries in " + MONTHS[view.month] + ", so it stays. Delete those entries first."); return; }
      setKeyed(state.hidden, monthKey(view.month), hid, true, false); save(); render(); toast(hc.name + " removed from " + MONTHS[view.month] + ".");
      return;
    }
    var show = t.closest("[data-showb]");
    if (show) { setKeyed(state.hidden, monthKey(view.month), show.getAttribute("data-showb"), null, true); save(); render(); toast("Added back to " + MONTHS[view.month] + "."); return; }
    var rb = t.closest("[data-resetb]");
    if (rb) { setKeyed(state.overrides, monthKey(view.month), rb.getAttribute("data-resetb"), null, true); save(); render(); toast("Back to the default budget."); return; }
    if (t.closest("#copyPrev")) { state.incomePlan[monthKey(view.month)] = prevAmount(view.month); save(); render(); toast("Budget money set for " + MONTHS[view.month] + " only."); return; }

    var dc = t.closest("[data-delcat]");
    if (dc) {
      if (dc.getAttribute("data-armed")) {
        var id = dc.getAttribute("data-delcat");
        state.categories = state.categories.filter(function (c) { return c.id !== id; });
        save(); render(); toast("Category deleted from every month.");
      } else armed(dc, "Click again to delete", "Delete");
      return;
    }
    if (t.closest("[data-sample]") || t.closest("#sampleMenuBtn")) {
      state = sampleData(); view = { type: "month", month: new Date().getMonth() };
      closeMenu(); save(); render(); toast("Sample data loaded. Use Start fresh in More to clear it.");
      return;
    }
    var clr = t.closest("#clearBtn");
    if (clr) {
      if (clr.getAttribute("data-armed")) {
        state = freshState(); clr.removeAttribute("data-armed"); clr.textContent = "Start fresh";
        closeMenu(); save(); render(); toast("Everything cleared.");
      } else armed(clr, "Click again to erase everything", "Start fresh");
      return;
    }
    if (t.closest("#exportBtn")) { exportBackup(); closeMenu(); return; }
    if (!t.closest(".menu")) closeMenu();
  });

  function armed(btn, text, reset) {
    btn.setAttribute("data-armed", "1"); btn.textContent = text;
    setTimeout(function () { if (btn.isConnected) { btn.removeAttribute("data-armed"); btn.textContent = reset; } }, 4000);
  }
  function closeMenu() { var m = document.querySelector(".menu"); if (m) m.open = false; }

  document.addEventListener("submit", function (e) {
    e.preventDefault();
    var f = e.target;
    if (f.id === "entryForm") {
      var d = new FormData(f), amount = num(d.get("amount"));
      if (!amount) { toast("Enter an amount greater than zero."); return; }
      var type = d.get("type"), date = d.get("date");
      var tx = { id: uid(), date: date, description: String(d.get("description")).trim(), type: type, amount: amount };
      if (type === "income") { tx.source = d.get("cat"); if (d.get("pending")) tx.pending = true; }
      else { if (!d.get("cat")) { toast("Add a category on the Budgets page first."); return; } tx.category = d.get("cat"); }
      state.transactions.push(tx);
      var y = Number(date.slice(0, 4)), m = Number(date.slice(5, 7)) - 1;
      state.year = y; view = { type: "month", month: m };
      save(); render();
      var desc = document.getElementById("fDesc"); if (desc) desc.focus({ preventScroll: true });
      toast((type === "income" ? (tx.pending ? "Expected money added." : "Money in added.") : "Money out added.") + " " + MONTHS[m] + " updated.");
    } else if (f.id === "askForm") {
      var v = num(document.getElementById("askIncome").value);
      if (!v) { toast("Enter the amount you’re budgeting with."); return; }
      state.incomePlan[monthKey(view.month)] = v;
      save(); render(); toast("Budget money set for " + MONTHS[view.month] + " only.");
    } else if (f.id === "catForm") {
      var cd = new FormData(f), name = String(cd.get("name")).trim();
      if (!name) return;
      state.categories.push({ id: uid(), name: name, group: cd.get("group"), budget: num(cd.get("budget")) });
      save(); render(); toast(name + " added.");
    } else if (f.id === "defIncomeForm") {
      document.getElementById("defIncome").blur();
    }
  });

  document.addEventListener("change", function (e) {
    var t = e.target;
    if (t.name === "type" && t.form && t.form.id === "entryForm") {
      entryType = t.value;
      var desc = document.getElementById("fDesc").value, amt = document.getElementById("fAmt").value, date = document.getElementById("fDate").value;
      var sec = t.form.closest("section"), tmp = document.createElement("div");
      tmp.innerHTML = entrySection(view.month);
      sec.replaceWith(tmp.firstChild);
      document.getElementById("fDesc").value = desc; document.getElementById("fAmt").value = amt; document.getElementById("fDate").value = date;
      document.getElementById(entryType === "income" ? "tIn" : "tOut").focus();
      return;
    }
    if (t.id === "planIncome") {
      var v = num(t.value), key = monthKey(view.month);
      if (v) state.incomePlan[key] = v; else delete state.incomePlan[key];
      save(); render(); toast("Money to budget with updated for " + MONTHS[view.month] + " only.");
    } else if (t.id === "defIncome") {
      state.plannedIncome = num(t.value); save(); render(); toast("Usual monthly money updated.");
    } else if (t.hasAttribute("data-mbudget")) {
      var c = catById(t.getAttribute("data-mbudget")), mv = Math.max(0, parseFloat(t.value) || 0);
      if (c) { setKeyed(state.overrides, monthKey(view.month), c.id, mv, mv === c.budget); save(); render(); toast(c.name + " budget set for " + MONTHS[view.month] + "."); }
    } else if (t.hasAttribute("data-budget")) {
      var bc = catById(t.getAttribute("data-budget"));
      if (bc) { bc.budget = Math.max(0, parseFloat(t.value) || 0); save(); render(); toast(bc.name + " budget updated."); }
    } else if (t.hasAttribute("data-group")) {
      var gc = catById(t.getAttribute("data-group"));
      if (gc) { gc.group = t.value; save(); render(); toast(gc.name + " is now " + groupOf(gc.group).name.toLowerCase() + "."); }
    } else if (t.id === "importFile") {
      var file = t.files[0];
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () {
        try {
          var data = JSON.parse(reader.result);
          if (!data.categories || !data.transactions) throw new Error("shape");
          state = normalise(data); save(); render(); toast("Backup imported.");
        } catch (err) { toast("That file isn’t a CEDI TRACKER backup."); }
      };
      reader.readAsText(file);
      t.value = ""; closeMenu();
    }
  });

  document.addEventListener("input", function (e) {
    if (e.target.id === "search") {
      search = e.target.value;
      var pos = e.target.selectionStart;
      var sec = e.target.closest("section"), tmp = document.createElement("div");
      tmp.innerHTML = entriesSection(view.month, txOf(view.month));
      sec.replaceWith(tmp.firstChild);
      var s = document.getElementById("search"); if (s) { s.focus(); s.setSelectionRange(pos, pos); }
    }
  });

  function exportBackup() {
    var name = "cedi-tracker-backup-" + localISO(new Date()) + ".json";
    var text = JSON.stringify(state, null, 2);
    if (downloadsApi) {
      downloadsApi.save({ filename: name, data: text }).then(function () { toast("Backup downloaded."); }, function () { toast("Backup not saved."); });
      return;
    }
    var a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    toast("Backup downloaded.");
  }

  /* ================= start ================= */
  render();
  setStatus();
  connectCloud();
  connectExtras();
  if ("serviceWorker" in navigator && location.protocol === "https:" && !hasClaude) {
    navigator.serviceWorker.register("sw.js").catch(function () {});
  }
})();
