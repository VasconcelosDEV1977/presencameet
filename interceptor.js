/**
 * Meet Lista de Presença — Network Interceptor
 *
 * Roda no MAIN world (contexto da página), não no contexto isolado da extensão.
 * Isso permite sobrescrever window.fetch e XMLHttpRequest para interceptar
 * as respostas das APIs internas do Google Meet / People API.
 *
 * Fontes de email que este script captura:
 *   1. Respostas JSON das APIs do Meet (roster, participants, people)
 *   2. HTML inicial da página (Google embeds account data no <script> de boot)
 *   3. Variáveis globais injetadas pelo Meet (AF_initDataCallback, WIZ_global_data)
 *   4. Chamadas à People API feitas pelo Meet para resolver perfis
 *
 * Comunicação com content.js: CustomEvent "__meetPresença_data"
 *   detail: {
 *     pairs: [{name, email}],   // pares nome→email encontrados juntos
 *     emails: [string],         // emails avulsos (sem nome associado no mesmo objeto)
 *     source: string
 *   }
 */
(function () {
  "use strict";

  const EMAIL_RE = /[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g;
  const EVENT_NAME = "__meetPresença_data";

  // Cache para não disparar duplicatas
  const seenPairs  = new Set(); // "nome|email"
  const seenEmails = new Set();

  // ─── Despacha dados para o content.js ──────────────────────────────────────
  function dispatch(pairs, emails, source) {
    const newPairs  = (pairs  || []).filter(p => !seenPairs.has(p.name + "|" + p.email));
    const newEmails = (emails || []).filter(e => !seenEmails.has(e));

    newPairs.forEach(p  => seenPairs.add(p.name + "|" + p.email));
    newEmails.forEach(e => seenEmails.add(e));

    if (newPairs.length === 0 && newEmails.length === 0) return;

    window.dispatchEvent(new CustomEvent(EVENT_NAME, {
      detail: { pairs: newPairs, emails: newEmails, source },
    }));
  }

  // ─── Extrai emails e pares nome+email de um objeto JS qualquer ─────────────
  function mineObject(obj, depth) {
    if (!obj || depth > 8 || typeof obj !== "object") return { pairs: [], emails: [] };

    const pairs  = [];
    const emails = [];

    // Campos conhecidos que contêm email nas APIs do Google/Meet
    const EMAIL_KEYS = [
      "email", "emailAddress", "emailAddresses",
      "mail", "address", "userEmail", "accountEmail",
      "primaryEmail", "emailId", "loginEmail",
    ];
    // Campos conhecidos que contêm nome de exibição
    const NAME_KEYS = [
      "displayName", "name", "fullName", "givenName",
      "formattedName", "value", "participant_display_name",
      "participantDisplayName",
    ];

    let localEmail = null;
    let localName  = null;

    for (const key of Object.keys(obj)) {
      const val = obj[key];

      if (typeof val === "string") {
        if (EMAIL_KEYS.includes(key) && EMAIL_RE.test(val)) {
          localEmail = val.match(EMAIL_RE)[0];
          emails.push(localEmail);
          EMAIL_RE.lastIndex = 0;
        }
        if (NAME_KEYS.includes(key) && val.length > 1 && val.length < 100) {
          localName = val;
        }
      }

      // emailAddresses é array em People API: [{value: "..."}]
      if (key === "emailAddresses" && Array.isArray(val)) {
        for (const entry of val) {
          if (entry && typeof entry.value === "string" && EMAIL_RE.test(entry.value)) {
            localEmail = entry.value.match(EMAIL_RE)[0];
            emails.push(localEmail);
            EMAIL_RE.lastIndex = 0;
          }
        }
      }

      // Recursão para objetos e arrays
      if (val && typeof val === "object") {
        const child = mineObject(val, depth + 1);
        pairs.push(...child.pairs);
        emails.push(...child.emails);
      }
    }

    // Se o mesmo objeto tem nome e email juntos → par confiável
    if (localName && localEmail) {
      pairs.push({ name: localName, email: localEmail });
    }

    return { pairs, emails };
  }

  // ─── Processa texto de resposta de rede ────────────────────────────────────
  function processResponseText(text, url) {
    if (!text || text.length < 10) return;

    // Não processa respostas binárias (protobuf)
    if (text.charCodeAt(0) < 32 && text.charCodeAt(0) !== 10) return;

    const pairs  = [];
    const emails = [];

    // Tenta parsear como JSON direto
    if (text.trimStart().startsWith("{") || text.trimStart().startsWith("[")) {
      try {
        const parsed = JSON.parse(text);
        const mined  = mineObject(parsed, 0);
        pairs.push(...mined.pairs);
        emails.push(...mined.emails);
      } catch (_) {}
    }

    // Varredura de fragmentos JSON inline (ex: respostas JSPB / XSS-safe)
    // O Meet usa o padrão ")]}'\n{...}" para proteção XSSI
    const stripped = text.replace(/^\)]\}'\n/, "").replace(/^\/\*"\*\*\//, "");
    if (stripped !== text) {
      try {
        const parsed = JSON.parse(stripped);
        const mined  = mineObject(parsed, 0);
        pairs.push(...mined.pairs);
        emails.push(...mined.emails);
      } catch (_) {}
    }

    // Extrai emails avulsos via regex como último recurso
    const rawEmails = text.match(EMAIL_RE) || [];
    EMAIL_RE.lastIndex = 0;
    emails.push(...rawEmails);

    if (pairs.length > 0 || emails.length > 0) {
      dispatch(pairs, emails, url);
    }
  }

  // ─── URLs que vale interceptar (whitelist) ─────────────────────────────────
  function shouldIntercept(url) {
    if (!url) return false;
    return (
      url.includes("meet.google.com") ||
      url.includes("people.googleapis.com") ||
      url.includes("contacts.googleapis.com") ||
      url.includes("directory.googleapis.com") ||
      url.includes("googleapis.com/v1/people") ||
      // Meet interno usa estes endpoints para resolver participantes
      url.includes("/$rpc/") ||
      url.includes("/rtc/") ||
      url.includes("/v2/") && url.includes("meetings")
    );
  }

  // ─── Patch fetch ───────────────────────────────────────────────────────────
  const _fetch = window.fetch;
  window.fetch = async function (input, init) {
    const response = await _fetch.apply(this, [input, init]);
    const url = (typeof input === "string" ? input : input?.url) || "";

    if (shouldIntercept(url)) {
      try {
        const ct    = response.headers.get("content-type") || "";
        const clone = response.clone();

        if (ct.includes("json") || ct.includes("text") || ct.includes("javascript")) {
          clone.text().then(t => processResponseText(t, url)).catch(() => {});
        }
      } catch (_) {}
    }

    return response;
  };

  // ─── Patch XMLHttpRequest ──────────────────────────────────────────────────
  const _XHR = window.XMLHttpRequest;

  function PatchedXHR() {
    const xhr = new _XHR();
    let _url  = "";

    const _open = xhr.open.bind(xhr);
    xhr.open = function (method, url, ...rest) {
      _url = url || "";
      return _open(method, url, ...rest);
    };

    xhr.addEventListener("load", function () {
      if (!shouldIntercept(_url)) return;
      try {
        processResponseText(xhr.responseText, _url);
      } catch (_) {}
    });

    return xhr;
  }
  // Manter prototype chain intacto
  Object.setPrototypeOf(PatchedXHR, _XHR);
  PatchedXHR.prototype = _XHR.prototype;
  window.XMLHttpRequest = PatchedXHR;

  // ─── Varredura do HTML inicial da página ────────────────────────────────────
  // O Meet embeds dados do usuário logado e de participantes iniciais
  // em blocos <script> do tipo AF_initDataCallback / WIZ_global_data
  function scanPageHTML() {
    const scripts = document.querySelectorAll("script:not([src])");
    for (const script of scripts) {
      const src = script.textContent || "";
      // Procura blocos de dados conhecidos
      if (
        src.includes("AF_initDataCallback") ||
        src.includes("WIZ_global_data") ||
        src.includes("initData") ||
        src.includes("meetingData") ||
        src.includes("@")
      ) {
        // Extrai objetos JSON de dentro dos scripts
        const jsonMatches = src.match(/\{[^<]{20,}\}/g) || [];
        for (const chunk of jsonMatches) {
          try {
            const obj   = JSON.parse(chunk);
            const mined = mineObject(obj, 0);
            if (mined.pairs.length || mined.emails.length) {
              dispatch(mined.pairs, mined.emails, "page_script");
            }
          } catch (_) {}
        }

        // Fallback: emails avulsos no script
        const rawEmails = src.match(EMAIL_RE) || [];
        EMAIL_RE.lastIndex = 0;
        if (rawEmails.length) dispatch([], rawEmails, "page_script_raw");
      }
    }
  }

  // ─── Varredura de variáveis globais do Meet ────────────────────────────────
  function scanGlobals() {
    const candidates = [
      "WIZ_global_data", "_wgd",
      "__GOOGLE_ACCOUNTS_DATA__",
      "meetState", "_meetState",
      "APP_INITIALIZATION_STATE",
    ];

    for (const key of candidates) {
      try {
        if (window[key]) {
          const mined = mineObject(window[key], 0);
          if (mined.pairs.length || mined.emails.length) {
            dispatch(mined.pairs, mined.emails, "global_" + key);
          }
        }
      } catch (_) {}
    }

    // WIZ_global_data às vezes está em frames ou iframes
    try {
      const wiz = JSON.parse(
        document.querySelector('script[data-id="_gd"]')?.textContent || "{}"
      );
      const mined = mineObject(wiz, 0);
      dispatch(mined.pairs, mined.emails, "wiz_script_tag");
    } catch (_) {}
  }

  // ─── Dispara varreduras no carregamento ───────────────────────────────────
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      scanPageHTML();
      setTimeout(scanGlobals, 1000);
      setTimeout(scanGlobals, 5000);
    });
  } else {
    scanPageHTML();
    setTimeout(scanGlobals, 500);
    setTimeout(scanGlobals, 4000);
  }

  // Re-varre quando Meet faz navegação SPA (código de reunião muda)
  let lastPath = location.pathname;
  new MutationObserver(() => {
    if (location.pathname !== lastPath) {
      lastPath = location.pathname;
      setTimeout(scanPageHTML, 1500);
      setTimeout(scanGlobals, 3000);
    }
  }).observe(document.documentElement, { childList: true, subtree: true });

})();
