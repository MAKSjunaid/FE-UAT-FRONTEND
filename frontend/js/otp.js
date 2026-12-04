/* Phone-number verification (OTP) on the customer website.
 *
 * The admin switches it on in Customize -> "OTP verification" (OFF out of the box). While it is off, PhoneOtp.ensure(phone) answers "true"
 * at once and nothing else here does anything - the website behaves exactly as before.
 *
 * When it is on, PhoneOtp.ensure(phone) is called right after the customer types a mobile number (the sign-in sheet, and the first step of
 * checkout for new and returning customers). It resolves
 *   true  - the number is verified (an SMS code was entered now, or this device verified this number less than N days ago), or OTP is not
 *           in use right now (switched off, or MSG91 could not send - the server says "fallback" and the customer simply continues as before);
 *   false - the customer closed the pop-up (the form stays as it is).
 *
 * A verified number is remembered per number on this device (the server's signed proof + its expiry, in localStorage). The proof goes with the
 * requests that identify a customer (api.js adds the X-Phone-Proof header; ?proof= for the live connection). If the server ever answers
 * "OTP_REQUIRED" (the 30 days ended, or OTP was switched on while the customer was signed in) api.js announces "freshcutz:otp-required" and the
 * customer is asked for a code once; if they close it they are signed out.
 *
 * To remove the feature: see _revert_otp/MANIFEST.txt (restore the listed files, delete the new ones). */

window.PhoneOtp = (() => {
  const STORE = "freshcutz_otp_proofs"; // { "<last 10 digits>": { p: proof, e: expiresAtMs } }  (a few numbers at most)
  const MAX_KEPT = 5;
  const STATUS_MS = 60 * 1000;

  const key10 = (phone) => String(phone || "").replace(/\D/g, "").slice(-10);

  // ---- what this device has verified -------------------------------------------------------------

  function readAll() {
    try {
      const o = JSON.parse(localStorage.getItem(STORE) || "{}");
      return o && typeof o === "object" ? o : {};
    } catch (_) {
      return {};
    }
  }

  function writeAll(o) {
    try {
      localStorage.setItem(STORE, JSON.stringify(o));
    } catch (_) {
      /* storage blocked: the number is simply asked again next time */
    }
  }

  /** The saved proof for this number, or "" (none, or its days are over). */
  function proofFor(phone) {
    const k = key10(phone);
    if (!k) return "";
    const rec = readAll()[k];
    return rec && rec.p && rec.e > Date.now() ? rec.p : "";
  }

  function remember(phone, proof, expiresAt) {
    const k = key10(phone);
    if (!k || !proof) return;
    const all = readAll();
    const now = Date.now();
    Object.keys(all).forEach((n) => { if (!all[n] || !(all[n].e > now)) delete all[n]; });
    all[k] = { p: proof, e: expiresAt || now + 30 * 86400000 };
    const keys = Object.keys(all);
    if (keys.length > MAX_KEPT) {
      keys.sort((a, b) => all[a].e - all[b].e).slice(0, keys.length - MAX_KEPT).forEach((n) => delete all[n]);
    }
    writeAll(all);
  }

  function forget(phone) {
    const k = key10(phone);
    const all = readAll();
    if (all[k]) {
      delete all[k];
      writeAll(all);
    }
  }

  // ---- does the server ask for a code right now? -------------------------------------------------

  let st = null;
  let stAt = 0;
  let stPromise = null;

  /** {required, otpLength, resendSeconds, expiryMinutes}. Any problem reaching the server = "not required" (the old flow). */
  function status(force) {
    if (!force && st && Date.now() - stAt < STATUS_MS) return Promise.resolve(st);
    if (stPromise) return stPromise;
    stPromise = Api.get("/api/otp/status")
      .then((r) => { st = r && typeof r === "object" ? r : { required: false }; })
      .catch(() => { st = { required: false }; })
      .then(() => { stAt = Date.now(); stPromise = null; return st; });
    return stPromise;
  }

  // ---- the pop-up --------------------------------------------------------------------------------

  const inflight = new Map();

  /** Resolves true (verified / not needed) or false (closed). */
  function ensure(phone) {
    const k = key10(phone);
    if (!k) return Promise.resolve(true); // (nothing to verify; the form's own check handles it)
    if (proofFor(k)) return Promise.resolve(true);
    if (inflight.has(k)) return inflight.get(k);
    let p;
    if (st) {
      // What the server wants is already known (read when the page opened): decide right now, so the pop-up - and with it the
      // number keyboard - opens inside the very tap that asked for it. (A phone only opens a keyboard for a tap, not a moment later.)
      if (Date.now() - stAt > STATUS_MS) status(true);
      p = st.required ? ask(k, st) : Promise.resolve(true);
    } else {
      // (the page has not heard from the server yet - only in the first moments): a hidden number box is focused right now, inside the tap,
      // so the number keyboard is already up; the code box takes over from it as soon as the answer is in
      const warm = warmKeyboard();
      p = (async () => {
        let s;
        try { s = await status(); } catch (_) { s = { required: false }; }
        if (!s.required || proofFor(k)) { warm.drop(); return true; }
        return ask(k, s, warm);
      })();
    }
    p = p.finally(() => inflight.delete(k));
    inflight.set(k, p);
    return p;
  }

  const esc = (t) => (window.Utils && Utils.escapeHtml ? Utils.escapeHtml(t) : String(t).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])));
  const pretty = (k) => `+91 ${k.slice(0, 5)} ${k.slice(5)}`;

  function warmKeyboard() {
    const el = document.createElement("input");
    el.type = "text";
    el.setAttribute("inputmode", "numeric");
    el.setAttribute("aria-hidden", "true");
    el.tabIndex = -1;
    el.style.cssText = "position:fixed;top:40%;left:0;width:1px;height:1px;opacity:0;font-size:16px;border:0;padding:0;pointer-events:none;z-index:939";
    document.body.appendChild(el);
    try { el.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
    return { drop(blur = true) { if (blur) { try { el.blur(); } catch (_) { /* ignore */ } } el.remove(); } };
  }

  function ask(phone, s, warm) {
    return new Promise((resolve) => {
      let length = s.otpLength || 6;
      let waitLeft = 0;
      let timer = 0;
      let busy = false;
      let done = false;
      let sent = false;
      const prevFocus = document.activeElement;

      const ov = document.createElement("div");
      ov.className = "otp-ov";
      ov.innerHTML = `<div class="otp-card" role="dialog" aria-modal="true" aria-labelledby="otpTitle"></div>`;
      const card = ov.firstElementChild;
      document.body.appendChild(ov);
      document.documentElement.classList.add("otp-open");

      // The phone's keyboard covers the lower part of the screen without resizing the page: the pop-up follows the part that is really
      // visible (visualViewport), and gets compact when that part is small, so the code box and the Verify button stay above the keyboard.
      const vv = window.visualViewport;
      let fitting = false;
      function fit() {
        if (!vv || done || fitting) return;
        fitting = true;
        try {
          ov.style.top = `${vv.offsetTop}px`;
          ov.style.bottom = "auto";
          ov.style.height = `${vv.height}px`;
          // full size (with the icon) whenever it fits above the keyboard; compact only when the visible part is really small
          ov.classList.remove("is-tight");
          ov.style.paddingTop = "";
          const need = card.offsetHeight + 56;
          if (need > vv.height) {
            ov.classList.add("is-tight");
          } else {
            // sit a little above the middle of the visible part, never under the status bar / notch
            const gap = Math.round((vv.height - card.offsetHeight) * 0.38);
            ov.style.paddingTop = `max(calc(var(--safe-top, 0px) + 24px), ${gap}px)`;
            // below the status bar there may still be too little room: then the compact form
            if (card.getBoundingClientRect().bottom - ov.getBoundingClientRect().top > vv.height - 8) {
              ov.style.paddingTop = "";
              ov.classList.add("is-tight");
            }
          }
        } finally { fitting = false; }
      }
      if (vv) {
        vv.addEventListener("resize", fit);
        vv.addEventListener("scroll", fit);
        if (window.ResizeObserver) { try { new ResizeObserver(fit).observe(card); } catch (_) { /* ignore */ } }
        fit();
      }

      function finish(result) {
        if (done) return;
        done = true;
        clearInterval(timer);
        document.removeEventListener("keydown", onKey, true);
        if (vv) { vv.removeEventListener("resize", fit); vv.removeEventListener("scroll", fit); }
        ov.remove();
        document.documentElement.classList.remove("otp-open");
        try { if (prevFocus && prevFocus.focus && result === false) prevFocus.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
        resolve(result);
      }

      function onKey(e) {
        if (e.key === "Escape") { e.preventDefault(); finish(false); }
      }
      document.addEventListener("keydown", onKey, true);

      const close = `<button type="button" class="otp-x" data-close aria-label="Close">✕</button>`;

      // "Change" beside the number (the sub text is redrawn now and then, so this listens on the card)
      card.addEventListener("click", (e) => { if (e.target.closest && e.target.closest("[data-change]")) finish(false); });

      // Taps and swipes in this pop-up belong to the pop-up only: the page's own touch rules (the ones that hold the page still while a sheet is
      // open, see checkout.js) must not see them, or a tap on the box can be swallowed on a phone.
      ["touchstart", "touchmove", "touchend", "pointerdown", "mousedown"].forEach((t) => ov.addEventListener(t, (e) => e.stopPropagation(), { passive: true }));
      // a tap on the box (or on the empty space of the card around it) puts the cursor in it, whatever else is going on
      const wakeBox = (e) => {
        const box = card.querySelector("[data-code]");
        if (box && e.target === box && document.activeElement !== box && !busy) { try { box.focus({ preventScroll: true }); } catch (_) { /* ignore */ } }
      };
      ov.addEventListener("touchend", wakeBox, { passive: true });
      ov.addEventListener("click", wakeBox);

      function startWait(seconds) {
        waitLeft = seconds;
        clearInterval(timer);
        paintResend();
        timer = setInterval(() => {
          waitLeft -= 1;
          paintResend();
          if (waitLeft <= 0) clearInterval(timer);
        }, 1000);
      }

      function paintResend() {
        const b = card.querySelector("[data-resend]");
        if (!b) return;
        b.disabled = !sent || waitLeft > 0 || busy;
        b.textContent = sent && waitLeft > 0 ? `Resend OTP in ${waitLeft}s` : "Resend OTP";
      }

      /** The number, with "Change" right beside it (a wrong number is changed from there). */
      function numberHtml() {
        return `<span class="otp-num"><b>${esc(pretty(phone))}</b> <button type="button" class="otp-link otp-change" data-change>Change</button></span>`;
      }

      function subText() {
        return sent
          ? `We've sent a ${length}-digit OTP to ${numberHtml()}`
          : `Sending the OTP to ${numberHtml()}…`;
      }

      // The code box is there from the first moment (and focused inside the tap): the number keyboard opens at once while the SMS is being sent.
      function showCode() {
        card.innerHTML = `${close}
          <div class="otp-ico" aria-hidden="true">💬</div>
          <h3 class="otp-title" id="otpTitle">Verify your mobile number</h3>
          <p class="otp-sub" data-sub>${subText()}</p>
          <input class="otp-input" data-code type="text" inputmode="numeric" pattern="[0-9]*" enterkeyhint="done" autocomplete="one-time-code" autocapitalize="off" autocorrect="off" spellcheck="false" maxlength="${length}" placeholder="${"•".repeat(length)}" aria-label="OTP from the SMS" />
          <div class="otp-err" data-err role="alert" aria-live="polite"></div>
          <button type="button" class="btn btn-gold btn-block" data-verify>Verify</button>
          <div class="otp-row">Didn't receive the OTP? <button type="button" class="otp-link" data-resend disabled>Resend OTP</button></div>`;
        const input = card.querySelector("[data-code]");
        card.querySelector("[data-close]").addEventListener("click", () => finish(false));
        card.querySelector("[data-verify]").addEventListener("click", verify);
        card.querySelector("[data-resend]").addEventListener("click", resend);
        input.addEventListener("input", () => {
          input.value = input.value.replace(/\D/g, "").slice(0, length);
          err("");
          if (sent && input.value.length === length && !busy) verify(); // (the whole code is in: no need to tap Verify)
        });
        input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); verify(); } });
        // keep the box in view when the keyboard comes up (the pop-up itself follows the visible part, see fit())
        input.addEventListener("focus", () => setTimeout(() => { try { input.scrollIntoView({ block: "nearest" }); } catch (_) { /* ignore */ } }, 250));
        paintResend();
        try { input.focus({ preventScroll: true }); } catch (_) { /* ignore */ } // (inside the tap: the phone opens the keyboard)
        if (warm) warm.drop(false); // (the keyboard stays up: the cursor just moved to the real box)
        // once the pop-up has finished appearing, make sure the cursor really is in the code box
        const again = () => { if (!done && document.activeElement !== input && !busy) { try { input.focus({ preventScroll: true }); } catch (_) { /* ignore */ } } };
        requestAnimationFrame(again);
        setTimeout(again, 300);
      }

      function err(text) {
        const e = card.querySelector("[data-err]");
        if (e) e.textContent = text || "";
      }

      function setBusy(on) {
        busy = on;
        const v = card.querySelector("[data-verify]");
        const input = card.querySelector("[data-code]");
        if (v) {
          v.disabled = on;
          v.innerHTML = on ? `<span class="spinner"></span> Verifying...` : "Verify";
        }
        if (input) input.readOnly = on;
        paintResend();
      }

      async function verify() {
        if (busy) return;
        const input = card.querySelector("[data-code]");
        const code = (input.value || "").replace(/\D/g, "");
        if (!sent) return err("Your OTP is on its way. Please wait a moment.");
        if (code.length < 4) return err(code.length === 0 ? "Please enter the OTP" : "Please enter the complete OTP");
        setBusy(true);
        try {
          const r = await Api.post("/api/otp/verify", { phone, otp: code });
          if (r && r.verified && r.proof) {
            remember(phone, r.proof, r.expiresAt);
            return finish(true);
          }
          if (r && r.fallback) { status(true); return finish(true); } // (OTP is not usable right now: the old way; the page reads again what the server wants)
          err("Something went wrong. Please try again.");
        } catch (e) {
          err(e && e.message ? e.message : "Could not verify the OTP. Please try again.");
          if (!done) { input.readOnly = false; input.focus(); input.select(); }
        } finally {
          if (!done) setBusy(false);
        }
      }

      async function resend() {
        if (busy || waitLeft > 0 || !sent) return;
        busy = true;
        paintResend();
        err("");
        try {
          const r = await Api.post("/api/otp/resend", { phone });
          if (r && r.fallback) { status(true); return finish(true); }
          startWait((r && r.resendSeconds) || s.resendSeconds || 30);
          const sub = card.querySelector("[data-sub]");
          if (sub) sub.innerHTML = subText();
          const e = card.querySelector("[data-err]");
          if (e) { e.style.color = "var(--success)"; e.textContent = "A new OTP has been sent."; setTimeout(() => { if (e.isConnected) { e.style.color = ""; e.textContent = ""; } }, 3500); }
        } catch (e) {
          err(e && e.message ? e.message : "We could not send the OTP. Please try again.");
          const m = /wait (\d+) seconds/i.exec((e && e.message) || "");
          if (m) startWait(parseInt(m[1], 10));
        } finally {
          busy = false;
          if (!done) paintResend();
        }
      }

      // the SMS is asked for (again when "Try again" is tapped) while the code box is already open
      async function sendFirst() {
        sent = false;
        showCode();
        try {
          const r = await Api.post("/api/otp/send", { phone });
          if (done) return;
          if (r && r.fallback) { status(true); return finish(true); } // (OTP is off / MSG91 could not send: the customer continues as before)
          if (r && r.otpLength && r.otpLength !== length) {
            length = r.otpLength;
            const input = card.querySelector("[data-code]");
            input.maxLength = length;
            input.placeholder = "•".repeat(length);
          }
          sent = true;
          card.querySelector("[data-sub]").innerHTML = subText();
          startWait((r && r.resendSeconds) || s.resendSeconds || 30);
          const input = card.querySelector("[data-code]");
          if (input.value.length === length) verify(); // (typed or filled in while the SMS was on its way)
        } catch (e) {
          if (done) return;
          const m = /wait (\d+) seconds/i.exec((e && e.message) || "");
          if (m) {
            // a code was asked for a moment ago: it is on its way - the code box just stays
            sent = true;
            card.querySelector("[data-sub]").innerHTML = subText();
            startWait(parseInt(m[1], 10));
            return;
          }
          // the SMS could not be asked for (too many codes for this number, no connection, ...): the code box stays, because a code the shop
          // gives the customer (admin "Give a code") can still be typed in; "Resend code" is there to try again
          sent = true;
          const sub = card.querySelector("[data-sub]");
          if (sub) sub.innerHTML = `We couldn't send the OTP to ${numberHtml()}. If the shop gave you an OTP, please enter it below.`;
          err(e && e.message ? e.message : "We could not send the OTP. Please try again.");
          clearInterval(timer);
          waitLeft = 0;
          paintResend();
        }
      }
      sendFirst();
    });
  }

  // ---- signed in on this device, but the server wants a code ------------------------------------

  let rechecking = false;

  /** A customer who was already signed in when OTP was switched on: the server gives a proof for that number, once, quietly (only for the days the admin set). */
  async function keepQuietly(phone) {
    try {
      const r = await Api.post("/api/otp/keep", { phone: key10(phone) });
      if (r && r.kept && r.proof) {
        remember(key10(phone), r.proof, r.expiresAt);
        return true;
      }
    } catch (_) { /* the customer is asked for a code instead */ }
    return false;
  }

  /** A customer who is signed in (saved number) but has no valid proof is asked once; if they close it they are signed out. */
  async function recheckSignedIn(phone) {
    if (rechecking) return;
    rechecking = true;
    try {
      const P = window.ProfileSheet;
      const saved = P && P.getSavedPhone ? P.getSavedPhone() : "";
      if (!saved || (phone && key10(saved) !== key10(phone))) return;
      forget(saved);
      if (await keepQuietly(saved)) { // (signed in before OTP was switched on: kept signed in without a code, for the admin's number of days)
        try { window.dispatchEvent(new Event("freshcutz:who")); } catch (_) { /* ignore */ }
        return;
      }
      const ok = await ensure(saved);
      if (!ok) {
        if (P.signOut) P.signOut();
        return;
      }
      if (window.Toast && Toast.show) Toast.show("Mobile number verified", "success");
      // what is on screen was read before the number was verified: the page reads it again
      try { window.dispatchEvent(new Event("freshcutz:who")); } catch (_) { /* ignore */ }
    } finally {
      rechecking = false;
    }
  }

  window.addEventListener("freshcutz:otp-required", (e) => {
    const phone = e && e.detail && e.detail.phone;
    // (a new customer in checkout has no saved number: the order screen asks again when "Place order" says so)
    status(true).then((s) => { if (s.required) recheckSignedIn(phone); });
  });

  // once, a moment after the page opened: is a signed-in customer's number verified? (only while OTP is on)
  function bootCheck() {
    const P = window.ProfileSheet;
    const saved = P && P.getSavedPhone ? P.getSavedPhone() : "";
    if (!saved || proofFor(saved)) return;
    status().then((s) => { if (s.required && !proofFor(saved)) recheckSignedIn(saved); });
  }

  function init() {
    status().catch(() => {}); // (read now, so the first "Next" does not wait for it)
    setTimeout(bootCheck, 1500);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();

  return { ensure, proofFor, forget, status, requiredNow: () => !!(st && st.required) };
})();
