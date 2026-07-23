/**
 * Meet Lista de Presença — Popup Script
 * Comunicação com o content.js via chrome.tabs.sendMessage
 */

// ─── Helpers de data / hora ───────────────────────────────────────────────────

function fmt(isoStr) {
  if (!isoStr) return "—";
  return new Date(isoStr).toLocaleTimeString("pt-BR", {
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
}

function fmtDate(isoStr) {
  if (!isoStr) return "";
  return new Date(isoStr).toLocaleDateString("pt-BR", {
    day: "2-digit", month: "2-digit", year: "numeric",
  });
}

/** Duração legível entre dois ISO strings (ou até agora se out for null) */
function duration(inIso, outIso) {
  const ms = (outIso ? new Date(outIso) : new Date()) - new Date(inIso);
  if (ms < 0) return "—";
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${m.toString().padStart(2, "0")}m`;
  if (m > 0) return `${m}m ${s.toString().padStart(2, "0")}s`;
  return `${s}s`;
}

// ─── Toast ────────────────────────────────────────────────────────────────────

let toastTimer = null;
function showToast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 2200);
}

// ─── Render da tabela ─────────────────────────────────────────────────────────

function renderTable(participants) {
  const tbody = document.getElementById("participantBody");
  tbody.innerHTML = "";

  if (!participants || participants.length === 0) {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td colspan="6" style="text-align:center;padding:24px;color:var(--text-muted);font-size:12px;">
      Nenhum participante registrado ainda
    </td>`;
    tbody.appendChild(tr);
    return;
  }

  let idx = 1;

  for (const p of participants) {
    const sessions = p.sessions || [];
    const mainSession = sessions[0] || {};
    const emailHtml = p.email
      ? `<span class="email-tag">${escHtml(p.email)}</span>`
      : `<span class="email-unknown">—</span>`;

    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${idx++}</td>
      <td class="name" title="${escHtml(p.name)}">${escHtml(p.name)}</td>
      <td class="email-cell">${emailHtml}</td>
      <td class="time in">${fmt(mainSession.in)}</td>
      <td class="time out ${!mainSession.out ? 'still' : ''}">${mainSession.out ? fmt(mainSession.out) : 'na sala'}</td>
      <td class="duration">${mainSession.in ? duration(mainSession.in, mainSession.out) : "—"}</td>
    `;
    tbody.appendChild(tr);

    // Sessões adicionais
    for (let i = 1; i < sessions.length; i++) {
      const s = sessions[i];
      const sr = document.createElement("tr");
      sr.className = "session-row";
      sr.innerHTML = `
        <td></td>
        <td class="name"></td>
        <td class="email-cell"></td>
        <td class="time in">${fmt(s.in)}</td>
        <td class="time out ${!s.out ? 'still' : ''}">${s.out ? fmt(s.out) : 'na sala'}</td>
        <td class="duration">${s.in ? duration(s.in, s.out) : "—"}</td>
      `;
      tbody.appendChild(sr);
    }
  }
}

function escHtml(s) {
  return (s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}


/** Impede que avisos de interface do Meet sejam exibidos como participantes. */
function isIgnoredUiParticipant(participant) {
  const name = (participant?.name || "").trim();
  if (!name) return true;
  return (
    /^others?\s+(might|may|can|will)\b/i.test(name) ||
    /^outras?\s+pessoas?\s+(ainda\s+)?(podem|poderão|conseguem)\b/i.test(name) ||
    /\b(your|seu|sua)\s+(full\s+|completo[oa]?\s+)?(video|vídeo|camera|câmera)\b/i.test(name) ||
    /\bwhile you (switch|change)\b/i.test(name) ||
    /\benquanto você (troca|muda|alterna)\b/i.test(name)
  );
}

function getRealParticipants(participants) {
  return (participants || []).filter((p) => !isIgnoredUiParticipant(p));
}

// ─── Atualizar UI completa ────────────────────────────────────────────────────

function updateUI(state) {
  const noMeeting     = document.getElementById("noMeeting");
  const meetingContent = document.getElementById("meetingContent");
  const titleEl       = document.getElementById("meetingTitle");
  const metaEl        = document.getElementById("meetingMeta");
  const badgeEl       = document.getElementById("statusBadge");
  const countEl       = document.getElementById("participantCount");

  if (!state || !state.active) {
    noMeeting.classList.remove("hidden");
    meetingContent.classList.add("hidden");
    badgeEl.textContent = "Inativo";
    badgeEl.className   = "badge badge--idle";
    return;
  }

  noMeeting.classList.add("hidden");
  meetingContent.classList.remove("hidden");

  titleEl.textContent = state.meetingTitle || state.meetingCode || "Reunião";
  metaEl.textContent  = state.meetingStart
    ? `Iniciada em ${fmtDate(state.meetingStart)} às ${fmt(state.meetingStart)}`
    : "";

  badgeEl.textContent = "Ativo";
  badgeEl.className   = "badge badge--active";

  const realParticipants = getRealParticipants(state.participants);
  const total = realParticipants.length;
  const inRoom = realParticipants.filter(
    (p) => (p.sessions || []).some((s) => !s.out)
  ).length;

  countEl.textContent = `${total} participante${total !== 1 ? "s" : ""} · ${inRoom} na sala`;

  renderTable(realParticipants);
}

// ─── Comunicação com content.js ───────────────────────────────────────────────

async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0] || null;
}

async function sendMsg(type) {
  const tab = await getActiveTab();
  if (!tab) return null;
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tab.id, { type }, (response) => {
      if (chrome.runtime.lastError) resolve(null);
      else resolve(response);
    });
  });
}

async function refresh() {
  // Tenta pegar do content.js (aba ativa)
  const state = await sendMsg("GET_STATE");

  if (!state) {
    // Fallback: tenta do storage (reunião pode ter encerrado)
    chrome.storage.local.get("meetAttendance", ({ meetAttendance }) => {
      if (meetAttendance) {
        updateUI({ ...meetAttendance, active: false });
      } else {
        updateUI(null);
      }
    });
    return;
  }

  updateUI(state);
}

// ─── Export CSV ───────────────────────────────────────────────────────────────

function buildCSV(state) {
  const participants = getRealParticipants(state?.participants);
  if (!state || participants.length === 0) return null;

  const lines = [
    `"Lista de Presença — ${state.meetingTitle || "Meet"}"`,
    `"Código da reunião:","${state.meetingCode || "—"}"`,
    `"Data de início:","${state.meetingStart ? new Date(state.meetingStart).toLocaleString("pt-BR") : "—"}"`,
    `"Gerado em:","${new Date().toLocaleString("pt-BR")}"`,
    "",
    `"#","Nome","Email","Sessão","Entrada","Saída","Duração"`,
  ];

  let idx = 1;
  for (const p of participants) {
    const sessions = p.sessions || [];
    sessions.forEach((s, i) => {
      lines.push(
        [
          idx,
          `"${p.name}"`,
          `"${p.email || ""}"`,
          i + 1,
          `"${fmt(s.in)}"`,
          s.out ? `"${fmt(s.out)}"` : '"na sala"',
          `"${s.in ? duration(s.in, s.out) : "—"}"`,
        ].join(",")
      );
    });
    idx++;
  }

  return lines.join("\n");
}

async function exportCSV() {
  const state = await sendMsg("GET_STATE");
  const src   = state || await new Promise((r) =>
    chrome.storage.local.get("meetAttendance", ({ meetAttendance }) => r(meetAttendance))
  );

  const csv = buildCSV(src);
  if (!csv) { showToast("Nenhum dado para exportar"); return; }

  const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement("a");
  const fname = `presenca_meet_${new Date().toISOString().slice(0, 10)}.csv`;
  a.href = url; a.download = fname;
  a.click();
  URL.revokeObjectURL(url);
  showToast("✓ CSV baixado");
}

// ─── Copiar para área de transferência ───────────────────────────────────────

async function copyToClipboard() {
  const state = await sendMsg("GET_STATE");
  const src   = state || await new Promise((r) =>
    chrome.storage.local.get("meetAttendance", ({ meetAttendance }) => r(meetAttendance))
  );

  const participants = getRealParticipants(src?.participants);
  if (participants.length === 0) { showToast("Nenhum dado para copiar"); return; }

  const header = `Lista de Presença — ${src.meetingTitle || "Meet"}\n`
    + `Data: ${src.meetingStart ? new Date(src.meetingStart).toLocaleString("pt-BR") : "—"}\n`
    + `${"─".repeat(75)}\n`
    + `${"#".padEnd(4)} ${"Nome".padEnd(28)} ${"Email".padEnd(32)} ${"Entrada".padEnd(10)} ${"Saída".padEnd(10)} Tempo\n`
    + `${"─".repeat(75)}\n`;

  let idx = 1;
  const rows = participants.map((p) => {
    const sessions = p.sessions || [];
    return sessions.map((s, i) => {
      const line = [
        String(i === 0 ? idx : "").padEnd(4),
        (i === 0 ? p.name : "").padEnd(28),
        (i === 0 ? (p.email || "—") : "").padEnd(32),
        fmt(s.in).padEnd(10),
        (s.out ? fmt(s.out) : "na sala").padEnd(10),
        s.in ? duration(s.in, s.out) : "—",
      ].join(" ");
      if (i === sessions.length - 1) idx++;
      return line;
    }).join("\n");
  }).join("\n");

  const text = header + rows;
  await navigator.clipboard.writeText(text);
  showToast("✓ Copiado para a área de transferência");
}

// ─── Bind de eventos ──────────────────────────────────────────────────────────

document.getElementById("btnScan").addEventListener("click", async () => {
  const state = await sendMsg("MANUAL_SCAN");
  if (state) updateUI(state);
  showToast("Varredura realizada");
});

document.getElementById("btnEmails").addEventListener("click", async () => {
  const btn = document.getElementById("btnEmails");
  btn.disabled = true;
  btn.textContent = "…";
  showToast("Abrindo painel de participantes…");

  const state = await sendMsg("SCAN_EMAILS");
  btn.disabled = false;
  // Restaura conteúdo original
  btn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
    <path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/>
    <polyline points="22,6 12,13 2,6"/></svg> Emails`;

  if (state) {
    updateUI(state);
    const n = state.emailsFound ?? 0;
    showToast(n > 0 ? `✓ ${n} email${n > 1 ? "s" : ""} capturado${n > 1 ? "s" : ""}` : "Nenhum email novo encontrado");
  } else {
    showToast("Abra uma reunião do Meet primeiro");
  }
});

document.getElementById("btnCSV").addEventListener("click", exportCSV);

document.getElementById("btnCopy").addEventListener("click", copyToClipboard);

document.getElementById("btnClear").addEventListener("click", async () => {
  if (!confirm("Limpar toda a lista de presença?")) return;
  await sendMsg("CLEAR");
  showToast("Lista limpa");
  refresh();
});

// ─── Auto-refresh ─────────────────────────────────────────────────────────────
// Atualiza a cada 5 s enquanto o popup estiver aberto
refresh();
setInterval(refresh, 5000);
