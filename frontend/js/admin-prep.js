/* Item groups (admin). Three small screens, all fed by /api/admin/prep (see PrepService on the backend):
 *   - Products > Catalog tools > "Item groups": make groups (Boneless, With bone, Eggs ...), tick the products that belong to each, give each size an amount
 *     (0.5 kg, 1 tray, 6 pcs). The amount is filled in from the size name when it can be read; the rest are asked once.
 *   - Orders > ⋯ > "Group totals": how much of each group the open orders need.
 *   - Sales > "By Group": how much of each group was sold in the Sales tab's period and status box (All / New / Delivered / Cancelled).
 * Nothing is fetched until one of them is opened, and every answer holds only what is shown. To remove the feature: _revert_category/MANIFEST.txt. */

window.AdminPrep = (() => {
  const API = "/api/admin/prep";
  const esc = (s) => Utils.escapeHtml(String(s == null ? "" : s));
  const sheetRoot = document.getElementById("sheetRoot");
  // g, ml and dozen are converted when saved (to kg, litre and pcs); "other" lets the admin type any unit of his own (box, bunch, packet ...)
  const UNITS = [["kg", "kg"], ["g", "gram"], ["pcs", "pcs"], ["dozen", "dozen"], ["tray", "tray"], ["l", "litre"], ["ml", "ml"]];
  const STD_UNITS = new Set(UNITS.map((u) => u[0]));
  const COLORS = ["#c0623b", "#7a5aa6", "#d6a800", "#2e7d6b", "#3b6fb5", "#b5446e", "#7a8a3b", "#8a6a4a"];

  // ---- amounts as words ------------------------------------------------------------------------------------------
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const fmt = (v) => String(Math.round(n(v) * 1000) / 1000);
  function unitWord(u, amount) {
    if (u === "tray") return n(amount) === 1 ? "tray" : "trays";
    if (u === "l") return "L";
    return u;
  }
  const amountText = (amount, u) => `${fmt(amount)} ${unitWord(u, amount)}`;
  const totalsText = (totals) => (totals || []).map((t) => amountText(t.amount, t.unit)).join(" + ");
  const itemsText = (q) => `${q} item${q === 1 ? "" : "s"}`;
  const dot = (c) => `<span class="pg-dot" style="background:${esc(c || "#8a8a8a")}"></span>`;
  const skeleton = `<div class="skeleton" style="height:56px;margin-bottom:10px;"></div>`.repeat(3);

  // ================================================================================================================
  // Products > Catalog tools > Item groups (a sheet with a few screens)
  // ================================================================================================================
  let seq = 0; // bumped on every screen change: an answer that arrives for an older screen is dropped
  const $ = (sel) => sheetRoot.querySelector(sel);
  const alive = (my) => my === seq && !!$(".pg-sheet");

  /** Groups or amounts changed: what Sales and Orders showed before is out of date. They fetch again the next time they are looked at. */
  function changed() {
    clearCache();
    salesStale = true;
  }

  function closeSheet() {
    seq++;
    sheetRoot.innerHTML = "";
  }

  function openShell() {
    sheetRoot.innerHTML = `
      <div class="overlay" data-role="overlay"></div>
      <div class="sheet pg-sheet" role="dialog" aria-modal="true">
        <div class="sheet-header"><h2 data-role="title"></h2><button class="sheet-close" data-role="close" aria-label="Close">✕</button></div>
        <div class="sheet-body" data-role="body"></div>
        <div class="sheet-footer" data-role="foot" hidden></div>
      </div>`;
    $('[data-role="overlay"]').addEventListener("click", closeSheet);
    $('[data-role="close"]').addEventListener("click", closeSheet);
  }

  function screen(title, bodyHtml, footHtml) {
    $('[data-role="title"]').textContent = title;
    const body = $('[data-role="body"]');
    body.innerHTML = bodyHtml;
    body.scrollTop = 0;
    const foot = $('[data-role="foot"]');
    foot.innerHTML = footHtml || "";
    foot.hidden = !footHtml;
    return body;
  }

  function failScreen(my, err, retry) {
    if (!alive(my)) return;
    const body = screen("Item groups", `<div class="empty-state"><p>${esc(err && err.message ? err.message : "Could not load")}</p><button class="btn btn-ghost btn-sm" data-act="retry">Try again</button></div>`);
    body.querySelector('[data-act="retry"]').addEventListener("click", retry);
  }

  function open() {
    openShell();
    viewGroups();
  }

  // ---- the list of groups ---------------------------------------------------------------------------------------
  async function viewGroups() {
    const my = ++seq;
    screen("Item groups", skeleton);
    let d;
    try {
      d = await Api.get(`${API}/groups`);
    } catch (err) {
      return failScreen(my, err, viewGroups);
    }
    if (!alive(my)) return;
    const rows = d.groups
      .map((g) => `<button type="button" class="pg-row" data-g="${g.id}">${dot(g.color)}<span class="pg-rname">${esc(g.name)}</span><span class="pg-rcount">${itemsText(g.count)}</span><span class="pg-chev">›</span></button>`)
      .join("");
    const body = screen(
      "Item groups",
      `<p class="pg-hint">Groups are only for you. Customers never see them. Open a group and tick the items that belong to it.</p>
       ${d.needs ? `<button type="button" class="pg-row pg-row-warn" data-act="needs"><span class="pg-rname">Amounts to check</span><span class="pg-rcount">${d.needs} item${d.needs === 1 ? "" : "s"}</span><span class="pg-chev">›</span></button>` : ""}
       <div class="pg-list">${rows || `<p class="pg-hint">No groups yet. Add your first one below.</p>`}</div>
       <div class="pg-row pg-row-plain">${dot("#8a8a8a")}<span class="pg-rname">Ungrouped</span><span class="pg-rcount">${itemsText(d.ungrouped)}</span></div>
       <form class="pg-new" data-role="new"><input name="name" maxlength="40" placeholder="New group name, e.g. Boneless" autocomplete="off" /><button class="btn btn-gold btn-sm" type="submit">Add</button></form>`
    );
    const byId = new Map(d.groups.map((g) => [String(g.id), g]));
    body.querySelectorAll("[data-g]").forEach((b) => b.addEventListener("click", () => viewGroup(byId.get(b.dataset.g))));
    body.querySelector('[data-act="needs"]')?.addEventListener("click", viewNeeds);
    body.querySelector('[data-role="new"]').addEventListener("submit", async (e) => {
      e.preventDefault();
      const input = e.target.elements.name;
      const btn = e.target.querySelector("button");
      const name = input.value.trim();
      if (!name) return;
      btn.disabled = true;
      try {
        const g = await Api.post(`${API}/groups`, { name });
        changed();
        if (alive(my)) viewGroup({ id: g.id, name: g.name, color: g.color, count: 0 });
      } catch (err) {
        Toast.show(err.message, "error");
        btn.disabled = false;
      }
    });
  }

  // ---- size amounts: one editor used by "choose items" and "amounts to check" -----------------------------------
  function sizesHtml(sizes) {
    return sizes
      .map((s, i) => {
        const need = s.amount == null || s.amount === "";
        const custom = !!s.unit && !STD_UNITS.has(s.unit);
        return `<div class="pg-size${need ? " is-need" : ""}" data-i="${i}">
          <span class="pg-slabel">${esc(s.label)}</span>
          <input class="pg-amt" type="number" inputmode="decimal" step="any" min="0" value="${need ? "" : esc(fmt(s.amount))}" placeholder="amount" aria-label="Amount for ${esc(s.label)}" />
          <select class="pg-unit" aria-label="Unit">${UNITS.map(([v, l]) => `<option value="${v}"${!custom && (s.unit || "kg") === v ? " selected" : ""}>${l}</option>`).join("")}<option value="other"${custom ? " selected" : ""}>other</option></select>
          <input class="pg-cunit" maxlength="8" placeholder="unit, e.g. box" aria-label="Your own unit" value="${custom ? esc(s.unit) : ""}"${custom ? "" : " hidden"} />
        </div>`;
      })
      .join("");
  }

  /** The unit chosen in one size's row: the list's value, or the word typed under "other". */
  const unitOf = (el) => {
    const v = el.querySelector(".pg-unit").value;
    return v === "other" ? el.querySelector(".pg-cunit").value.trim().toLowerCase() : v;
  };

  /** The sizes as they are on screen now (for one product's box). */
  function readSizes(box, sizes) {
    return [...box.querySelectorAll(".pg-size")].map((el, i) => ({
      label: sizes[i] ? sizes[i].label : "",
      amount: el.querySelector(".pg-amt").value.trim(),
      unit: unitOf(el),
    }));
  }

  /** Keeps what was typed in st.edit while the list is on screen. */
  function wireSizes(listEl, st) {
    const onEdit = (e) => {
      if (e.target.classList.contains("pg-unit")) {
        const c = e.target.parentElement.querySelector(".pg-cunit");
        c.hidden = e.target.value !== "other";
        if (!c.hidden) c.focus();
      }
      const item = e.target.closest(".pg-item");
      if (!item || !e.target.closest(".pg-sizes")) return;
      const id = item.dataset.id;
      const row = st.rows.get(id);
      st.edit.set(id, readSizes(item, row.sizes));
      st.dirty.add(id);
      item.querySelectorAll(".pg-size").forEach((el) => el.classList.toggle("is-need", el.querySelector(".pg-amt").value.trim() === ""));
    };
    listEl.addEventListener("input", onEdit);
    listEl.addEventListener("change", onEdit);
  }

  const sendSizes = (id, st) => {
    const row = st.rows.get(id);
    return (st.edit.get(id) || row.sizes).map((s) => ({ amount: s.amount == null || s.amount === "" ? null : s.amount, unit: s.unit || "kg" }));
  };

  // ---- one group: choose its items ------------------------------------------------------------------------------
  let categoriesCache = null;

  async function viewGroup(g) {
    const my = ++seq;
    const st = { g, color: g.color, q: "", cat: "", view: "all", rows: new Map(), shown: [], ticked: new Set(), orig: new Set(), edit: new Map(), dirty: new Set(), after: null, more: false, busy: false, version: 0 };
    const body = screen(
      g.name,
      `<div class="field"><label>Group name</label><input data-f="name" maxlength="40" value="${esc(g.name)}" /></div>
       <div class="pg-colors" data-role="colors">${COLORS.map((c) => `<button type="button" class="pg-sw${c === g.color ? " is-on" : ""}" data-c="${c}" style="background:${c}" aria-label="Colour"></button>`).join("")}</div>
       <div class="pg-tools">
         <input type="search" data-f="q" placeholder="Search items…" autocomplete="off" />
         <select data-f="cat" aria-label="Category"><option value="">All categories</option></select>
         <select data-f="view" aria-label="Show"><option value="all">All items</option><option value="free">Not in a group</option></select>
       </div>
       <div class="pg-selrow"><button type="button" class="btn btn-ghost btn-sm" data-act="all">Select all shown</button><span class="pg-rcount" data-role="count"></span></div>
       <div class="pg-items" data-role="list"></div>
       <div data-role="more"></div>`,
      `<button class="btn btn-gold btn-block" data-act="save">Save</button><button type="button" class="pg-link pg-link-danger" data-act="del">Delete this group</button>`
    );
    const foot = $('[data-role="foot"]');
    const listEl = body.querySelector('[data-role="list"]');
    const moreEl = body.querySelector('[data-role="more"]');
    const countEl = body.querySelector('[data-role="count"]');
    const updateCount = () => (countEl.textContent = `${st.ticked.size} selected`);

    function itemHtml(r) {
      const on = st.ticked.has(String(r.id));
      const other = r.group && r.group.id !== g.id ? `<span class="pg-chip">In ${esc(r.group.name)}</span>` : "";
      const sizes = st.edit.get(String(r.id)) || r.sizes;
      return `<div class="pg-item${on ? " is-on" : ""}" data-id="${r.id}">
        <label class="pg-pick"><input type="checkbox"${on ? " checked" : ""} /><span class="pg-iname">${esc(r.name)}</span>${other}</label>
        <div class="pg-icat">${esc(r.category || "")}</div>
        <div class="pg-sizes"${on ? "" : " hidden"}>${sizesHtml(sizes)}</div>
      </div>`;
    }

    async function load(reset) {
      if (st.busy) return;
      st.busy = true;
      const ver = reset ? ++st.version : st.version;
      if (reset) {
        st.after = null;
        listEl.innerHTML = skeleton;
        moreEl.innerHTML = "";
      } else {
        moreEl.innerHTML = `<div class="orders-load-more"><span class="spinner spinner-dark"></span></div>`;
      }
      try {
        const p = new URLSearchParams({ view: st.view, limit: "30" });
        if (st.q) p.set("q", st.q);
        if (st.cat) p.set("category", st.cat);
        if (st.after != null) p.set("after", st.after);
        const d = await Api.get(`${API}/items?${p}`);
        if (!alive(my) || ver !== st.version) return;
        if (reset) listEl.innerHTML = "";
        let html = "";
        d.items.forEach((r) => {
          const id = String(r.id);
          if (!st.rows.has(id)) {
            st.rows.set(id, r);
            if (r.group && r.group.id === g.id) {
              st.ticked.add(id);
              st.orig.add(id);
            }
          }
          html += itemHtml(st.rows.get(id));
        });
        listEl.insertAdjacentHTML("beforeend", html);
        if (d.items.length) st.after = d.items[d.items.length - 1].id;
        st.more = d.hasMore;
        moreEl.innerHTML = d.hasMore ? `<button type="button" class="btn btn-ghost btn-sm pg-more" data-act="more">Show more</button>` : "";
        if (!listEl.children.length) listEl.innerHTML = `<p class="pg-hint">No items found.</p>`;
        updateCount();
      } catch (err) {
        if (alive(my)) {
          moreEl.innerHTML = "";
          if (reset) listEl.innerHTML = `<p class="pg-hint">${esc(err.message)}</p>`;
          else Toast.show(err.message, "error");
        }
      } finally {
        st.busy = false;
      }
    }

    wireSizes(listEl, st);
    listEl.addEventListener("change", (e) => {
      const cb = e.target.closest('.pg-pick input[type="checkbox"]');
      if (!cb) return;
      const item = cb.closest(".pg-item");
      const id = item.dataset.id;
      if (cb.checked) st.ticked.add(id);
      else st.ticked.delete(id);
      item.classList.toggle("is-on", cb.checked);
      item.querySelector(".pg-sizes").hidden = !cb.checked;
      updateCount();
    });
    moreEl.addEventListener("click", (e) => {
      if (e.target.closest('[data-act="more"]')) load(false);
    });
    body.querySelector('[data-act="all"]').addEventListener("click", () => {
      listEl.querySelectorAll(".pg-item").forEach((item) => {
        st.ticked.add(item.dataset.id);
        item.classList.add("is-on");
        item.querySelector('.pg-pick input[type="checkbox"]').checked = true;
        item.querySelector(".pg-sizes").hidden = false;
      });
      updateCount();
    });
    body.querySelector('[data-role="colors"]').addEventListener("click", (e) => {
      const b = e.target.closest("[data-c]");
      if (!b) return;
      st.color = b.dataset.c;
      body.querySelectorAll(".pg-sw").forEach((x) => x.classList.toggle("is-on", x === b));
    });
    let timer = null;
    body.querySelector('[data-f="q"]').addEventListener("input", (e) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        st.q = e.target.value.trim();
        load(true);
      }, 300);
    });
    body.querySelector('[data-f="cat"]').addEventListener("change", (e) => {
      st.cat = e.target.value;
      load(true);
    });
    body.querySelector('[data-f="view"]').addEventListener("change", (e) => {
      st.view = e.target.value;
      load(true);
    });

    foot.querySelector('[data-act="del"]').addEventListener("click", async () => {
      const ok = await AdminConfirm.ask({ title: "Delete this group?", message: `The items in ${g.name} become Ungrouped. Orders and sales are not changed.`, confirmText: "Delete", tone: "danger" });
      if (!ok) return;
      try {
        await Api.del(`${API}/groups/${g.id}`);
        Toast.show("Group deleted", "success");
        changed();
        if (alive(my)) viewGroups();
      } catch (err) {
        Toast.show(err.message, "error");
      }
    });
    foot.querySelector('[data-act="save"]').addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      const name = body.querySelector('[data-f="name"]').value.trim();
      const adds = [];
      st.ticked.forEach((id) => {
        if (!st.orig.has(id) || st.dirty.has(id)) adds.push({ productId: Number(id), groupId: g.id, sizes: sendSizes(id, st) });
      });
      const removeIds = [...st.orig].filter((id) => !st.ticked.has(id)).map(Number);
      btn.disabled = true;
      try {
        if (name !== g.name || st.color !== g.color) await Api.put(`${API}/groups/${g.id}`, { name, color: st.color });
        let res = { saved: 0 };
        if (adds.length || removeIds.length) res = await Api.post(`${API}/assign`, { items: adds, removeIds });
        Toast.show("Saved", "success");
        changed();
        if (alive(my)) viewGroups();
      } catch (err) {
        Toast.show(err.message, "error");
        btn.disabled = false;
      }
    });

    load(true);
    if (!categoriesCache) {
      Api.get(`${API}/categories`).then((c) => (categoriesCache = c)).catch(() => (categoriesCache = [])).then(fill);
    } else fill();
    function fill() {
      if (!alive(my)) return;
      const sel = body.querySelector('[data-f="cat"]');
      sel.insertAdjacentHTML("beforeend", (categoriesCache || []).map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join(""));
    }
  }

  // ---- amounts to check -------------------------------------------------------------------------------------------
  async function viewNeeds() {
    const my = ++seq;
    screen("Amounts to check", skeleton);
    let d;
    try {
      d = await Api.get(`${API}/needs`);
    } catch (err) {
      return failScreen(my, err, viewNeeds);
    }
    if (!alive(my)) return;
    const st = { rows: new Map(d.items.map((r) => [String(r.id), r])), edit: new Map(), dirty: new Set() };
    const body = screen(
      "Amounts to check",
      d.items.length
        ? `<p class="pg-hint">These sizes have no amount yet, or the size name was changed. Type the amount once and tap Save.</p>
           <div class="pg-items" data-role="list">${d.items
             .map(
               (r) => `<div class="pg-item is-on" data-id="${r.id}"><div class="pg-pick"><span class="pg-iname">${esc(r.name)}</span>${r.group ? `<span class="pg-chip">${esc(r.group.name)}</span>` : ""}</div><div class="pg-sizes">${sizesHtml(r.sizes)}</div></div>`
             )
             .join("")}</div>${d.hasMore ? `<p class="pg-hint">More will show after you save these.</p>` : ""}`
        : `<div class="empty-state"><p>Everything has an amount.</p></div>`,
      d.items.length ? `<button class="btn btn-gold btn-block" data-act="save">Save amounts</button>` : ""
    );
    if (!d.items.length) return;
    wireSizes(body.querySelector('[data-role="list"]'), st);
    // the amounts shown were read from the size names: they count as typed once saved
    d.items.forEach((r) => {
      if (r.sizes.some((s) => s.state === "guess")) {
        st.edit.set(String(r.id), r.sizes.map((s) => ({ label: s.label, amount: s.amount == null ? "" : s.amount, unit: s.unit || "kg" })));
        st.dirty.add(String(r.id));
      }
    });
    $('[data-act="save"]').addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      const items = [...st.dirty].map((id) => ({ productId: Number(id), groupId: st.rows.get(id).group.id, sizes: sendSizes(id, st) }));
      if (!items.length) {
        Toast.show("Type an amount first", "error");
        return;
      }
      btn.disabled = true;
      try {
        await Api.post(`${API}/assign`, { items, removeIds: [] });
        Toast.show("Saved", "success");
        changed();
        if (alive(my)) viewGroups();
      } catch (err) {
        Toast.show(err.message, "error");
        btn.disabled = false;
      }
    });
  }

  /** A tile in Products > Catalog tools, next to Update prices: it takes no room on the Products screen itself. */
  function initProducts() {
    const add = () => {
      const grid = document.querySelector("#piMenu .pt-grid");
      if (!grid) return false;
      if (document.getElementById("pgOpenBtn")) return true;
      const tile = document.createElement("button");
      tile.className = "pi-item";
      tile.type = "button";
      tile.setAttribute("role", "menuitem");
      tile.id = "pgOpenBtn";
      tile.innerHTML = `<span class="pi-ico">🗂</span><b>Item groups</b><span class="pi-sub">Boneless, with bone, eggs…</span>`;
      grid.appendChild(tile);
      tile.addEventListener("click", () => {
        const toggle = document.getElementById("piBulkBtn");
        if (toggle && !document.getElementById("piMenu").hidden) toggle.click(); // closes the Catalog tools menu
        open();
      });
      return true;
    };
    if (!add()) window.addEventListener("load", add);
  }

  // ================================================================================================================
  // Orders > ⋯ > Group totals
  // ================================================================================================================
  let ordScope = "NEW";
  let ordSeq = 0;

  function ordersHtml(d) {
    if (!d.groups.length) return `<div class="empty-state"><p>No open orders to prepare.</p></div>`;
    const onlyUngrouped = d.groups.length === 1 && d.groups[0].id === 0;
    const cards = d.groups
      .map((g) => {
        const tot = totalsText(g.totals);
        const head = g.id === 0 ? itemsText(g.qty) : tot || itemsText(g.qty);
        const lines = g.lines
          .map(
            (l) => `<div class="pg-line"><span class="pg-lname">${esc(l.name)}</span><span class="pg-lsize">${esc(l.label)} × ${l.qty}</span><span class="pg-lamt">${l.amount != null ? esc(amountText(l.amount, l.unit)) : ""}</span></div>`
          )
          .join("");
        const note = g.id !== 0 && g.unmeasured ? `<div class="pg-note">${g.unmeasured} without an amount – add it under Products › Catalog tools › Item groups</div>` : "";
        return `<div class="pg-card${g.lines.length > 8 ? "" : " is-open"}"><button type="button" class="pg-chead" data-role="toggle">${dot(g.color)}<span class="pg-cname">${esc(g.name)}</span><span class="pg-ctot">${esc(head)}</span><span class="pg-chev">›</span></button><div class="pg-lines">${lines}${note}</div></div>`;
      })
      .join("");
    return `<div class="pg-pmeta">${d.orders} order${d.orders === 1 ? "" : "s"}</div>${cards}${onlyUngrouped ? `<p class="pg-hint">Make groups under Products › Catalog tools › Item groups to see the weights here.</p>` : ""}${d.truncated ? `<p class="pg-hint">Showing the first lines only.</p>` : ""}`;
  }

  async function loadOrders() {
    const content = document.querySelector('#prepPanel [data-role="content"]');
    if (!content) return;
    const my = ++ordSeq;
    if (!content.children.length) content.innerHTML = skeleton;
    try {
      const d = await Api.get(`${API}/summary?scope=${ordScope}`);
      if (my !== ordSeq) return;
      content.innerHTML = ordersHtml(d);
    } catch (err) {
      if (my !== ordSeq) return;
      content.innerHTML = `<div class="empty-state"><p>${esc(err.message)}</p></div>`;
    }
  }

  /** A small ⋯ button at the end of the Orders search box. Its menu holds Group totals, which opens (and closes) a panel on the Orders page itself. */
  function initOrders() {
    const row = document.querySelector("#view-orders .search-row");
    const list = document.getElementById("ordersList");
    if (!row || !list || row.querySelector(".pg-more-btn")) return;
    row.classList.add("pg-orow");
    row.insertAdjacentHTML(
      "beforeend",
      `<button type="button" class="pg-more-btn" aria-label="More" aria-haspopup="menu" aria-expanded="false"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg></button>
       <div class="pg-menu" role="menu" hidden><button type="button" role="menuitem" data-act="totals">Group totals</button></div>`
    );
    list.insertAdjacentHTML(
      "beforebegin",
      `<div class="pg-panel" id="prepPanel" hidden>
         <div class="pg-ptop"><div class="pg-seg"><button type="button" data-scope="NEW" class="is-on">New orders</button><button type="button" data-scope="OPEN">New + Packed</button></div><span class="pg-ptools"><button type="button" class="pg-refresh" data-act="refresh" aria-label="Refresh"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.6-5.9"/><path d="M20 4v5h-5"/></svg></button><button type="button" class="pg-refresh" data-act="hide" aria-label="Close"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></span></div>
         <div data-role="content"></div>
       </div>`
    );
    const btn = row.querySelector(".pg-more-btn");
    const menu = row.querySelector(".pg-menu");
    const item = menu.querySelector("[data-act=totals]");
    const panel = document.getElementById("prepPanel");
    const setMenu = (on) => {
      menu.hidden = !on;
      btn.setAttribute("aria-expanded", String(on));
    };
    const setPanel = (on) => {
      panel.hidden = !on;
      item.textContent = on ? "Hide group totals" : "Group totals";
      if (on) loadOrders();
    };
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      setMenu(menu.hidden);
    });
    item.addEventListener("click", () => {
      setMenu(false);
      setPanel(panel.hidden);
    });
    document.addEventListener("click", (e) => {
      if (!menu.hidden && !menu.contains(e.target)) setMenu(false);
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") setMenu(false);
    });
    panel.addEventListener("click", (e) => {
      const seg = e.target.closest("[data-scope]");
      if (seg) {
        ordScope = seg.dataset.scope;
        panel.querySelectorAll("[data-scope]").forEach((x) => x.classList.toggle("is-on", x === seg));
        loadOrders();
        return;
      }
      if (e.target.closest('[data-act="refresh"]')) {
        loadOrders();
        return;
      }
      if (e.target.closest('[data-act="hide"]')) {
        setPanel(false);
        return;
      }
      const head = e.target.closest('[data-role="toggle"]');
      if (head) head.parentElement.classList.toggle("is-open");
    });
  }

  // ================================================================================================================
  // Sales > By Group (the Sales tab's period and status box)
  // ================================================================================================================
  const salesList = document.getElementById("groupsList");
  let salesSeq = 0;
  let salesCache = null; // { key, data }
  const itemsCache = new Map(); // key|group -> { items, hasMore }
  const salesOpen = new Set();
  let salesStale = false; // groups changed since By Group last fetched
  let salesBusy = null; // the key being fetched right now

  const rangeNow = () => window.AdminStats?.getRange() || null;
  const statusNow = () => window.AdminStats?.getStatus() || "ALL";
  const rangeKey = () => {
    const r = rangeNow();
    return `${r ? `${r.from}|${r.to}` : "all"}|${statusNow()}`;
  };
  const rangeQuery = () => {
    const r = rangeNow();
    return `${r ? `from=${encodeURIComponent(r.from)}&to=${encodeURIComponent(r.to)}&` : ""}status=${statusNow()}`;
  };

  function salesLineHtml(l) {
    return `<div class="item-variant-row"><span>${esc(l.name)} · ${esc(l.label)}</span><span>${l.qty} ${qtyWord()}${l.amount != null ? ` · ${esc(amountText(l.amount, l.unit))}` : ""} · ${Utils.formatMoney(l.revenue)}</span></div>`;
  }

  function salesCardHtml(g) {
    const open = salesOpen.has(g.id);
    const head = totalsText(g.totals) || itemsText(g.qty);
    const sub = g.totals.length ? `${g.qty} ${qtyWord()}` : "";
    return `<div class="item-card pg-scard${open ? " is-open" : ""}" data-g="${g.id}">
      <button type="button" class="item-card-head" data-role="toggle">
        <span class="item-card-name pg-sname"><span class="item-card-chevron">▸</span>${dot(g.color)}${esc(g.name)}</span>
        <span class="item-card-stats"><span class="item-card-revenue pg-srev">${Utils.formatMoney(g.revenue)}</span><span class="item-card-qty">${esc(head)}${sub ? ` · ${sub}` : ""}${g.unmeasured && g.id !== 0 ? ` · ${g.unmeasured} without amount` : ""}</span></span>
      </button>
      <div class="item-variant-list" ${open ? "" : "hidden"}></div>
    </div>`;
  }

  // "120 sold" for sales; "120 cancelled" / "120 ordered" when the New or Cancelled box is chosen
  const QTY_WORD = { ALL: "sold", NEW: "ordered", DELIVERED: "sold", CANCELLED: "cancelled" };
  const qtyWord = () => QTY_WORD[statusNow()] || "sold";
  const NO_SALES = { ALL: "No orders in this period.", NEW: "No new orders in this period.", DELIVERED: "No delivered orders in this period.", CANCELLED: "No cancelled orders in this period." };

  function renderSales(data) {
    if (!data.groups.length) {
      salesList.innerHTML = `<div class="empty-state"><div class="icon">📦</div><p>${NO_SALES[statusNow()] || NO_SALES.ALL}</p></div>`;
      return;
    }
    salesList.innerHTML = data.groups.map(salesCardHtml).join("");
    salesOpen.forEach((id) => fillItems(id, false));
  }

  async function fillItems(gid, more) {
    const card = salesList.querySelector(`.pg-scard[data-g="${gid}"]`);
    if (!card) return;
    const panel = card.querySelector(".item-variant-list");
    const key = `${rangeKey()}|${gid}`;
    let c = itemsCache.get(key);
    if (c && !more) {
      paintItems(panel, c, gid);
      return;
    }
    const my = salesSeq;
    if (!c) panel.innerHTML = `<div class="daily-sales-row-loading"><span class="spinner spinner-dark"></span> Loading…</div>`;
    try {
      const offset = c ? c.items.length : 0;
      const q = rangeQuery();
      const d = await Api.get(`${API}/sales/${gid}?offset=${offset}&${q}`);
      if (my !== salesSeq) return;
      c = c ? { items: c.items.concat(d.items), hasMore: d.hasMore } : d;
      itemsCache.set(key, c);
      paintItems(panel, c, gid);
    } catch (err) {
      if (my === salesSeq) panel.innerHTML = `<div class="daily-sales-row-loading">${esc(err.message)}</div>`;
    }
  }

  function paintItems(panel, c, gid) {
    if (!document.contains(panel)) return;
    panel.innerHTML = c.items.map(salesLineHtml).join("") + (c.hasMore ? `<button type="button" class="btn btn-ghost btn-sm pg-more" data-act="more" data-g="${gid}">Show more</button>` : "");
  }

  async function refreshSales() {
    if (!salesList) return;
    const key = rangeKey();
    salesStale = false;
    if (salesCache && salesCache.key === key) {
      renderSales(salesCache.data);
      return;
    }
    if (salesBusy === key) return; // this very answer is already on its way
    salesBusy = key;
    const my = ++salesSeq;
    const had = salesList.children.length > 0;
    if (!had) salesList.innerHTML = skeleton;
    try {
      const q = rangeQuery();
      const data = await Api.get(`${API}/sales?${q}`);
      if (my !== salesSeq) return;
      salesCache = { key, data };
      renderSales(data);
    } catch (err) {
      if (my !== salesSeq) return;
      if (had) Toast.show(err.message, "error");
      else salesList.innerHTML = `<div class="empty-state"><p>${esc(err.message)}</p></div>`;
    } finally {
      if (salesBusy === key) salesBusy = null;
    }
  }

  /** Called by the Sales tab whenever its numbers may have changed. */
  function clearCache() {
    salesSeq++; // an answer still on its way is for the old groups
    salesBusy = null;
    salesCache = null;
    itemsCache.clear();
  }

  function initSales() {
    if (!salesList) return;
    // Opening By Group after groups were changed: the Sales tab itself would show what it already has, so ask again here.
    document.querySelector('.sales-subtab[data-pane="groups"]')?.addEventListener("click", () => {
      if (salesStale) refreshSales();
    });
    salesList.addEventListener("click", (e) => {
      const more = e.target.closest('[data-act="more"]');
      if (more) {
        fillItems(Number(more.dataset.g), true);
        return;
      }
      const head = e.target.closest('[data-role="toggle"]');
      if (!head) return;
      const card = head.closest(".pg-scard");
      const gid = Number(card.dataset.g);
      const open = !card.classList.contains("is-open");
      card.classList.toggle("is-open", open);
      card.querySelector(".item-variant-list").hidden = !open;
      if (open) {
        salesOpen.add(gid);
        fillItems(gid, false);
      } else salesOpen.delete(gid);
    });
  }

  initProducts();
  initOrders();
  initSales();

  return { open, refreshSales, clearCache };
})();
