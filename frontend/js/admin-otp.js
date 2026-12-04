/* Customize -> "OTP verification": the switch (OFF out of the box) for asking customers to confirm their mobile number with an SMS code,
 * and the SMS provider details (MSG91 Auth Key + Template id - kept on the server, entered here, never in the code - so another MSG91
 * account is just new values on this card). Sits right after "Edit orders" (admin-customize.js leaves an empty #otpRoot there and announces
 * "freshcutz:customize-built"). Nothing is read from the server until the card is opened.
 *   - the switch (off = the customer website works exactly as before);
 *   - MSG91 details: Auth Key (never shown again once saved), Template id, country code;
 *   - the code: length, how long it stays valid (long by default so a late SMS still works), seconds before "Resend code",
 *     how many days a verified number is trusted on a device (each number has its own days);
 *   - "Send a test SMS" + "Check the code": tries the saved details with a real SMS (also while the switch is off);
 *   - what went wrong last (if MSG91 could not be used, customers are let in without a code and it is shown here).
 * Talks to /api/admin/site/otp. To remove the feature: see _revert_otp/MANIFEST.txt. */

window.AdminOtp = (() => {
  const Kit = window.AdminNotifyKit;
  const esc = (t) => (Kit && Kit.esc ? Kit.esc(t) : String(t == null ? "" : t).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])));

  const URL = "/api/admin/site/otp";
  const FRESH_MS = 10 * 60 * 1000;
  const LENGTHS = [4, 5, 6, 7, 8];
  const EXPIRIES = [5, 10, 15, 30, 60, 120, 360, 720, 1440];
  const RESENDS = [15, 30, 45, 60, 90, 120];
  const REMEMBER = [1, 7, 14, 30, 60, 90, 180, 365];
  const GRACE = [0, 7, 14, 30, 60, 90];
  const GIVE_HOURS = [1, 6, 24, 72, 168]; // "Give a code": how long a code made here stays valid (default 1 day)

  let server = null;
  let savedJson = "";
  let loadedAt = 0;
  let loading = false;
  let wasOpen = false;
  let testSent = false;

  const host = () => document.getElementById("otpRoot");
  const allowed = () => !window.AdminAccess || AdminAccess.can("customize");
  const $ = (sel) => host().querySelector(sel);

  const minLabel = (m) => (m < 60 ? `${m} minutes` : m === 60 ? "1 hour" : m % 60 === 0 ? `${m / 60} hours` : `${m} minutes`);
  const hoursLabel = (h) => (h < 24 ? (h === 1 ? "1 hour" : `${h} hours`) : h === 24 ? "1 day" : `${h / 24} days`);
  const dayLabel = (d) => (d === 1 ? "1 day" : `${d} days`);
  const when = (ts) => {
    try { return new Date(ts).toLocaleString([], { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }); } catch (_) { return ""; }
  };

  const options = (list, current, fmt) => {
    const all = list.includes(current) ? list : list.concat(current).sort((a, b) => a - b);
    return all.map((v) => `<option value="${v}" ${v === current ? "selected" : ""}>${fmt(v)}</option>`).join("");
  };

  // ---- reading the form ---------------------------------------------------------------------------

  function read() {
    const h = host();
    const v = (sel) => h.querySelector(sel).value;
    const out = {
      enabled: h.querySelector("[data-enabled]").checked,
      testMode: h.querySelector("[data-testmode]").checked,
      templateId: v("[data-template]").trim(),
      countryCode: v("[data-cc]").trim(),
      otpLength: parseInt(v("[data-length]"), 10),
      expiryMinutes: parseInt(v("[data-expiry]"), 10),
      resendSeconds: parseInt(v("[data-resend]"), 10),
      rememberDays: parseInt(v("[data-remember]"), 10),
      graceDays: parseInt(v("[data-grace]"), 10),
    };
    const key = v("[data-key]").trim();
    if (key) out.authKey = key;
    if (clearKey) out.clearAuthKey = true;
    return out;
  }
  let clearKey = false;

  const isDirty = () => !!server && !!host() && !!host().querySelector("[data-enabled]") && JSON.stringify(read()) !== savedJson;

  function paint() {
    const h = host();
    if (!h || !h.querySelector("[data-enabled]")) return;
    const on = h.querySelector("[data-enabled]").checked;
    h.querySelector("[data-onlabel]").textContent = on ? "On" : "Off";
    h.querySelector("[data-testlabel]").textContent = h.querySelector("[data-testmode]").checked ? "On" : "Off";
    const dirty = isDirty();
    h.querySelector("[data-save]").disabled = !dirty;
    if (dirty) h.querySelector("[data-status]").textContent = "";
    // the test uses what is SAVED: only possible once the details are saved
    const canTest = !dirty && server.configured;
    h.querySelectorAll("[data-test-send],[data-test-check]").forEach((b) => { b.disabled = !canTest; });
    h.querySelector("[data-test-note]").textContent = canTest ? "" : dirty ? "Save first - the test uses the saved details." : "Save the Auth Key and Template ID first (or switch Test mode on).";
  }

  // ---- drawing ------------------------------------------------------------------------------------

  function stateLine() {
    const hl = server.health || {};
    if (server.enabled && server.testMode) return `<div class="ot-state ot-warn"><b>TEST MODE is on</b> until ${esc(when(server.testUntil))} - no SMS is sent; the code is printed in the backend console (the Run window of your IDE). It switches itself off after that.</div>`;
    if (!server.enabled) return `<div class="ot-state">OTP is <b>off</b> - the website works as before.</div>`;
    if (!server.configured) return `<div class="ot-state ot-warn">OTP is on, but the Auth Key / Template ID are missing - customers are NOT asked for a code.</div>`;
    if (hl.paused) return `<div class="ot-state ot-warn">OTP is <b>paused for a few minutes</b> because MSG91 kept failing - customers continue without a code.</div>`;
    return `<div class="ot-state ot-good">OTP is <b>on</b> - customers confirm their number with an SMS code.</div>`;
  }

  function problemLine() {
    const hl = server.health || {};
    if (!hl.lastError) return "";
    const later = hl.lastOkAt && hl.lastOkAt > hl.lastErrorAt ? ` Working again since ${esc(when(hl.lastOkAt))}.` : " Customers were let in without a code.";
    return `<div class="ot-problem"><b>Last MSG91 problem (${esc(when(hl.lastErrorAt))}):</b> ${esc(hl.lastError)}.${later}</div>`;
  }

  function build() {
    const s = server;
    host().innerHTML = `
      <details class="cz-card ot-wrap" ${wasOpen ? "open" : ""}>
        <summary><h3>OTP verification</h3></summary>
        <div class="cz-card-body">
          <p class="nm-hint">Ask customers to confirm their mobile number with an SMS code (sent through MSG91) after they type it - when ordering and when signing in. Switched off, the website works exactly as before. If MSG91 can't send the SMS, customers simply continue without a code and the problem shows here.</p>
          <div class="nm-bhead">
            <span class="nm-bname">OTP verification</span>
            <label class="nm-on"><span data-onlabel>Off</span>
              <span class="switch"><input type="checkbox" data-enabled ${s.enabled ? "checked" : ""} /><span class="track"></span></span>
            </label>
          </div>
          ${stateLine()}
          ${problemLine()}

          <div class="ot-sec">Customer didn't get the SMS?</div>
          <div class="ot-give">
            <input type="text" data-give-phone inputmode="numeric" maxlength="14" autocomplete="off" placeholder="Customer's mobile number" />
            <select class="cc-select" data-give-hours aria-label="Valid for">${options(GIVE_HOURS, 24, (v) => `valid ${hoursLabel(v)}`)}</select>
            <button type="button" class="nm-chip" data-give>Give a code</button>
          </div>
          <div class="ot-given" data-given hidden>
            <div class="ot-given-for" data-given-for></div>
            <div class="ot-code" data-given-code></div>
            <div class="ot-given-until" data-given-until></div>
            <button type="button" class="nm-chip" data-give-copy>Copy message</button>
          </div>
          <div class="ot-result" data-give-result aria-live="polite"></div>
          <p class="nm-hint">Makes a code for that number that works like the SMS code - even when MSG91 is down. Tell it to the customer; they type it into the same "Verify your mobile number" pop-up. It works once, for the time you choose; a new code for the same number replaces the old one.</p>

          <div class="nm-bhead ot-testrow">
            <span class="nm-bname">Test mode (no SMS needed)</span>
            <label class="nm-on"><span data-testlabel>${s.testMode ? "On" : "Off"}</span>
              <span class="switch"><input type="checkbox" data-testmode ${s.testMode ? "checked" : ""} /><span class="track"></span></span>
            </label>
          </div>
          <p class="nm-hint">For trying OTP before MSG91 is ready: the website asks for a code as usual, but no SMS is sent - the code appears in the backend console. Switches itself off after 2 hours. Not for real customers.</p>

          <div class="ot-sec">MSG91 details</div>
          <label class="nm-field">Auth Key
            <input type="text" class="ot-secret" data-key autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="${s.authKeySet ? "Saved - type a new key to replace it" : "Paste your MSG91 Auth Key"}" value="" />
            ${s.authKeySet ? `<span class="nm-hint ot-keyrow">A key is saved. <button type="button" class="ot-link ot-link-plain" data-show-key>Show it</button> · <button type="button" class="ot-link" data-clear-key>Remove it</button></span><code class="ot-keyshown" data-key-shown hidden></code>` : ""}
          </label>
          <label class="nm-field">Template ID
            <input type="text" data-template autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="OTP template id from MSG91" value="${esc(s.templateId)}" />
          </label>
          <label class="nm-field">Country code
            <input type="text" data-cc inputmode="numeric" autocomplete="off" maxlength="4" value="${esc(s.countryCode)}" />
          </label>
          <p class="nm-hint">MSG91: Auth Key is under your profile → <i>Authkey</i>. Template ID is under <i>SendOTP → Templates</i> (a template with ##OTP## in it; for India it must be approved by DLT). A different MSG91 account later = just paste its new values here and Save.</p>

          <div class="ot-sec">The code</div>
          <div class="ot-grid">
            <label class="nm-field">Code length
              <select class="cc-select" data-length>${options(LENGTHS, s.otpLength, (v) => `${v} digits`)}</select>
            </label>
            <label class="nm-field">Code valid for
              <select class="cc-select" data-expiry>${options(EXPIRIES, s.expiryMinutes, minLabel)}</select>
            </label>
            <label class="nm-field">"Resend code" after
              <select class="cc-select" data-resend>${options(RESENDS, s.resendSeconds, (v) => `${v} seconds`)}</select>
            </label>
            <label class="nm-field">Remember a verified number
              <select class="cc-select" data-remember>${options(REMEMBER, s.rememberDays, dayLabel)}</select>
            </label>
            <label class="nm-field">Customers already signed in
              <select class="cc-select" data-grace>${options(GRACE, s.graceDays == null ? 30 : s.graceDays, (v) => (v === 0 ? "ask them too" : `not asked for ${dayLabel(v)}`))}</select>
            </label>
          </div>
          <p class="nm-hint">Every code sent to a customer stays valid for this time (at least 15 minutes), so if SMS arrive late - or several arrive together after the customer asked again - any of them works. A repeat request sends the same code again. A verified number is remembered per number on that device; a different number is verified on its own. "Customers already signed in" = those who were already signed in on their phone when you switched OTP on stay signed in without a code for that many days after switching on (then they verify once like everyone); choose "ask them too" to ask everybody straight away. During those days anyone using a signed-in phone is trusted, so keep it short if customer privacy matters more than convenience.</p>

          <div class="ot-sec">Test</div>
          <div class="ot-test">
            <input type="text" data-test-phone inputmode="numeric" maxlength="14" autocomplete="off" placeholder="Mobile number" />
            <button type="button" class="nm-chip" data-test-send>Send test SMS</button>
          </div>
          <div class="ot-test" data-test-code-row hidden>
            <input type="text" data-test-code inputmode="numeric" maxlength="9" autocomplete="off" placeholder="Code from SMS" />
            <button type="button" class="nm-chip" data-test-check>Check code</button>
          </div>
          <div class="nm-hint" data-test-note></div>
          <div class="ot-result" data-test-result aria-live="polite"></div>

          <div class="nm-foot">
            <button type="button" class="btn btn-gold" data-save disabled>Save</button>
            <span class="nm-status" data-status aria-live="polite"></span>
          </div>
        </div>
      </details>`;
    clearKey = false;
    testSent = false;
    savedJson = JSON.stringify(read());
    paint();
  }

  // ---- events (the host is rebuilt whenever Customize is built, so listen once on the document) -------

  const inside = (e) => e.target.closest && e.target.closest("#otpRoot");

  document.addEventListener("input", (e) => { if (inside(e)) paint(); });
  document.addEventListener("change", (e) => { if (inside(e)) paint(); });
  document.addEventListener("toggle", (e) => {
    const t = e.target;
    if (!(t.matches && t.matches("#otpRoot > details.cz-card"))) return;
    wasOpen = t.open;
    if (t.hasAttribute("data-failed")) {
      if (!t.open) t.removeAttribute("data-failed");
      return;
    }
    if (t.open) load();
  }, true);

  document.addEventListener("click", async (e) => {
    if (!inside(e)) return;
    if (e.target.closest("[data-show-key]")) return toggleKey(e.target.closest("[data-show-key]"));
    if (e.target.closest("[data-clear-key]")) {
      clearKey = true;
      const row = e.target.closest(".ot-keyrow");
      if (row) row.textContent = "The saved key will be removed when you tap Save.";
      paint();
      return;
    }
    if (e.target.closest("[data-save]")) return save();
    if (e.target.closest("[data-give]")) return giveCode(e.target.closest("[data-give]"));
    if (e.target.closest("[data-give-copy]")) return copyGiven(e.target.closest("[data-give-copy]"));
    if (e.target.closest("[data-test-send]")) return testSend(e.target.closest("[data-test-send]"));
    if (e.target.closest("[data-test-check]")) return testCheck(e.target.closest("[data-test-check]"));
  });

  // "Show it": the saved Auth Key is fetched only now (never part of the card's normal data) and shown under the box; "Hide it" removes it again.
  async function toggleKey(btn) {
    const out = $("[data-key-shown]");
    if (!out) return;
    if (!out.hidden) { out.hidden = true; out.textContent = ""; btn.textContent = "Show it"; return; }
    btn.disabled = true;
    try {
      const a = await Api.get(`${URL}/key`);
      out.textContent = (a && a.authKey) || "(no key saved)";
      out.hidden = false;
      btn.textContent = "Hide it";
    } catch (err) {
      out.textContent = err.message || "Couldn't read the key";
      out.hidden = false;
    } finally {
      btn.disabled = false;
    }
  }

  async function save() {
    const btn = $("[data-save]");
    const st = $("[data-status]");
    const wanted = read();
    const bad = (t) => { st.className = "nm-status is-bad"; st.textContent = t; };
    const willHaveKey = !!wanted.authKey || (server.authKeySet && !clearKey);
    if (wanted.enabled && !wanted.testMode && (!willHaveKey || !wanted.templateId)) return bad("Add the Auth Key and the Template ID first, or keep OTP off.");
    btn.disabled = true;
    st.className = "nm-status";
    st.textContent = "Saving…";
    try {
      server = await Api.put(URL, wanted);
      loadedAt = Date.now();
      build();
      const s = $("[data-status]");
      s.className = "nm-status is-ok";
      s.textContent = "Saved ✓";
    } catch (err) {
      btn.disabled = false;
      st.className = "nm-status is-bad";
      st.textContent = err.message || "Couldn't save";
    }
  }

  // "Give a code": the server makes a code for that number (one use, valid for the chosen hours); it is shown here to be told to the customer
  let givenText = "";
  function giveResult(text, kind) {
    const r = $("[data-give-result]");
    r.className = `ot-result ${kind || ""}`;
    r.textContent = text || "";
  }

  async function giveCode(btn) {
    const phone = $("[data-give-phone]").value.replace(/\D/g, "");
    if (phone.length < 10) return giveResult("Type the customer's 10-digit mobile number.", "is-bad");
    btn.disabled = true;
    giveResult("Making the code…", "");
    $("[data-given]").hidden = true;
    try {
      const a = await Api.post(`${URL}/give-code`, { phone, hours: parseInt($("[data-give-hours]").value, 10) });
      const until = when(a.expiresAt);
      $("[data-given-for]").textContent = `For +91 ${String(a.phone).slice(-10, -5)} ${String(a.phone).slice(-5)}`;
      $("[data-given-code]").textContent = a.code;
      $("[data-given-until]").textContent = `Valid until ${until} · works once`;
      givenText = `Your verification code is ${a.code}. It is valid until ${until}.`;
      $("[data-given]").hidden = false;
      giveResult("", "");
    } catch (err) {
      giveResult(err.message || "Couldn't make the code", "is-bad");
    } finally {
      btn.disabled = false;
    }
  }

  async function copyGiven(btn) {
    const done = (ok) => { const t = btn.textContent; btn.textContent = ok ? "Copied ✓" : "Select the code and copy it"; setTimeout(() => { btn.textContent = "Copy message"; }, 1800); };
    try {
      await navigator.clipboard.writeText(givenText);
      done(true);
    } catch (_) {
      try {
        const r = document.createRange();
        r.selectNodeContents($("[data-given-code]"));
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
        done(document.execCommand("copy"));
      } catch (__) { done(false); }
    }
  }

  function result(text, kind) {
    const r = $("[data-test-result]");
    r.className = `ot-result ${kind || ""}`;
    r.textContent = text;
  }

  async function testSend(btn) {
    const phone = $("[data-test-phone]").value.replace(/\D/g, "");
    if (phone.length < 10) return result("Type your 10-digit mobile number.", "is-bad");
    btn.disabled = true;
    result("Sending…", "");
    try {
      const a = await Api.post(`${URL}/test-send`, { phone });
      if (a && a.ok) {
        testSent = true;
        $("[data-test-code-row]").hidden = false;
        result("MSG91 accepted it - the SMS should arrive in a moment. Type the code below.", "is-ok");
      } else {
        result(`MSG91 said: ${(a && a.message) || "no reason given"}`, "is-bad");
      }
    } catch (err) {
      result(err.message || "Couldn't send", "is-bad");
    } finally {
      btn.disabled = false;
      paint();
    }
  }

  async function testCheck(btn) {
    const phone = $("[data-test-phone]").value.replace(/\D/g, "");
    const otp = $("[data-test-code]").value.replace(/\D/g, "");
    if (!otp) return result("Type the code from the SMS.", "is-bad");
    btn.disabled = true;
    try {
      const a = await Api.post(`${URL}/test-verify`, { phone, otp });
      result(a && a.ok ? "Code is right - OTP works with these details ✓" : `MSG91 said: ${(a && a.message) || "not right"}`, a && a.ok ? "is-ok" : "is-bad");
    } catch (err) {
      result(err.message || "Couldn't check", "is-bad");
    } finally {
      btn.disabled = false;
      paint();
    }
  }

  // ---- loading: the closed card stands in until it is opened --------------------------------------

  function shell(body, open, failed) {
    const h = host();
    if (h) h.innerHTML = `<details class="cz-card" ${open ? "open" : ""} ${failed ? "data-failed" : ""}><summary><h3>OTP verification</h3></summary><div class="cz-card-body"><p class="nm-hint">${body}</p></div></details>`;
  }

  function draw() {
    const h = host();
    if (!h) return;
    if (!allowed()) { h.innerHTML = ""; return; }
    if (server) build();
    else shell("Loading…", wasOpen);
  }

  async function load() {
    const h = host();
    if (!h || !allowed() || loading) return;
    if (server && h.firstElementChild && (isDirty() || Date.now() - loadedAt < FRESH_MS)) return;
    loading = true;
    if (!server) shell("Loading…", true);
    try {
      const answer = await Api.get(URL);
      if (!host()) return;
      server = answer;
      loadedAt = Date.now();
      build();
    } catch (err) {
      if (host() && !server) shell(`Couldn't load (${esc(err.message || "error")}). Close this section and open it again to retry.`, true, true);
    } finally {
      loading = false;
    }
  }

  document.addEventListener("freshcutz:customize-built", draw);
  document.addEventListener("freshcutz:access", () => {
    const h = host();
    if (!h) return;
    if (!allowed()) h.innerHTML = "";
    else if (!h.firstElementChild) draw();
  });
  document.addEventListener("freshcutz:logout", () => {
    server = null; loadedAt = 0; wasOpen = false; clearKey = false;
    const h = host();
    if (h) h.innerHTML = "";
  });

  return { refresh: () => { const h = host(); if (h && !h.firstElementChild) draw(); } };
})();
