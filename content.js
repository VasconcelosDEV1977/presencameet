/**
 * Meet Lista de Presença — Content Script v2.4
 *
 * Melhorias v2:
 *   - Filtro robusto de nomes inválidos (frame_person, snake_case, etc.)
 *   - Captura de email como identificador único do participante
 *   - Chave do registro: email (único) → fallback para nome
 *   - Atualização de email quando encontrado em scan posterior
 *   - Abertura/observação do painel Pessoas para captura de emails
 *
 * Correções v2.4:
 *   - Bloqueio semântico de estados de microfone, câmera, vídeo, som e áudio
 *   - Ignora tooltips, mensagens de status e regiões aria-live do Meet
 *   - Examina todos os candidatos de nome, não apenas o primeiro seletor
 *   - Corrige a busca alternativa do botão Pessoas
 */

// ─── Regex de email ───────────────────────────────────────────────────────────
const EMAIL_RE = /[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/;

// ─── Nomes/textos bloqueados (lista explícita) ───────────────────────────────
// IMPORTANTE: TODAS as entradas DEVEM estar em lowercase.
// O check é: BLOCKED_NAMES.has(s.toLowerCase())
// Entradas com maiúsculas NUNCA serão encontradas!
const BLOCKED_NAMES = new Set([
  // Ícones Material Design (jsname/textContent do Meet)
  "frame_person", "tile_person", "person_add", "mic", "mic_off",
  "videocam", "videocam_off", "push_pin", "more_vert", "more_horiz",
  "star", "close", "expand_more", "expand_less", "screen_share",
  "stop_screen_share", "pan_tool", "thumb_up", "favorite",

  // Ações / botões do Meet — pt-BR (todos lowercase)
  "reenquadrar",
  "fixar", "desafixar", "fixar vídeo", "desafixar vídeo",
  "silenciar", "reativar",
  "ativar som", "desativar som",               // barra inferior
  "ativar microfone", "desativar microfone",
  "ativar câmera", "desativar câmera",
  "ativar vídeo", "desativar vídeo",
  "remover", "expulsar", "reportar", "bloquear",
  "ocultar", "mostrar", "apresentar", "parar de apresentar",
  "mais opções do participante", "mais opções",
  "levantar a mão", "abaixar a mão", "enviar mensagem",
  "efeitos visuais", "planos de fundo",
  "planos de fundo e efeitos",                 // botão da barra inferior
  "atividades", "enquetes", "perguntas e respostas",
  "quadro de avisos", "transcrição", "gravação",
  "legendas", "ativar legendas", "desativar legendas",
  "participantes", "bate-papo", "segurança",
  "configurações do host", "configurações",
  "sair da chamada", "encerrar chamada para todos",
  "compartilhar tela", "parar de compartilhar",
  "levantar mão", "emoji", "reagir",

  // Ações / botões do Meet — en (todos lowercase)
  "reframe", "pin", "unpin", "pin video", "unpin video",
  "mute", "unmute", "mute mic", "unmute mic",
  "turn off camera", "turn on camera",
  "remove", "kick", "report", "block",
  "hide", "show", "present", "stop presenting",
  "send a message", "raise hand", "lower hand",
  "more participant options", "more options",
  "backgrounds", "visual effects",
  "backgrounds and effects",                   // toolbar button
  "activities", "polls", "q&a",
  "whiteboard", "transcription", "recording",
  "captions", "turn on captions", "turn off captions",
  "people", "chat", "security",
  "host controls", "settings",
  "leave call", "end call for everyone",
  "present now", "stop sharing",
  "raise hand", "emoji", "react",

  // Marcadores genéricos
  "you", "você", "screen", "tela", "menu",
  "options", "opções", "people", "pessoas",
  "hand raised", "mão levantada",
]);

// ─── Padrões de nomes técnicos (regex) ───────────────────────────────────────
const BLOCKED_PATTERNS = [
  /^[a-z][a-z0-9]*(_[a-z0-9]+)+$/,           // snake_case  (frame_person)
  /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)+$/,           // SCREAMING_SNAKE
  /^[a-z]+[A-Z][a-zA-Z]+\.[a-z]/,            // namespace.method
  /^\d+$/,                                    // só números
  /^[^a-zA-ZÀ-ÖØ-öø-ÿ]+$/,                  // zero letras
  /^[a-z]{1,3}[0-9]{3,}$/,                   // tokens curtos ab123456
  /^https?:\/\//,                             // URLs
  /^[A-Z][a-z]+[A-Z]/,                       // CamelCase de código (BrZMDf)

  // Verbos de ação do Meet — pt-BR
  /^(fixar|desafixar|reenquadrar|silenciar|reativar|remover|expulsar|reportar|bloquear|ocultar|mostrar)\b/i,
  /^(ativar|desativar)\b/i,                   // "Desativar som", "Ativar câmera"
  /^(compartilhar|parar de compartilhar)\b/i,
  /^(levantar|abaixar)\b/i,
  /^(encerrar|sair da|iniciar|parar)\b/i,
  /^planos de fundo/i,
  /^efeitos visuais/i,
  /^mais op/i,                                // "Mais opções para X" — início comum

  // Verbos de ação do Meet — en
  /^(pin|unpin|reframe|mute|unmute|remove|kick|report|block|hide|show)\b/i,
  /^(turn on|turn off|start|stop|share|present)\b/i,
  /^(raise|lower)\b/i,
  /^(leave|end call)\b/i,
  /^backgrounds?\b/i,
  /^more opt/i,                               // "More options for X"

  // Padrões de UI com preposições
  /\bna tela\b/i,
  /\b(principal|secundária)\b/i,
  /\b(da reunião|do meet|de vídeo|do vídeo)\b/i,
  /\be efeitos\b/i,

  // Estados e ações de mídia. O Meet pode inverter a ordem das palavras:
  // "microfone desativado", "câmera ligada", "Luis: microphone off" etc.
  /\b(microfone|mic(?:rophone)?|c[aâ]mera|camera|v[ií]deo|video|som|[aá]udio|audio)\b.*\b(ativad[oa]|desativad[oa]|ligad[oa]|desligad[oa]|silenciad[oa]|reativad[oa]|muted|unmuted|enabled|disabled|on|off)\b/i,
  /\b(ativar|desativar|ligar|desligar|silenciar|reativar|mute|unmute|turn on|turn off|enable|disable)\b.*\b(microfone|mic(?:rophone)?|c[aâ]mera|camera|v[ií]deo|video|som|[aá]udio|audio)\b/i,

  // Mensagens completas de interface/status
  /^you (can|are|can'?t|cannot|do)\b/i,
  /^você (não )?pode\b/i,
  /\bsomeone else\b/i,
  /\boutra pessoa\b/i,

  // Avisos de privacidade/vídeo exibidos sobre os mosaicos do Meet.
  // Ex.: "Others might still see your full video while you switch tabs".
  /^others?\s+(might|may|can|will)\b/i,
  /^outras?\s+pessoas?\s+(ainda\s+)?(podem|poderão|conseguem)\b/i,
  /\b(your|seu|sua)\s+(full\s+|completo[oa]?\s+)?(video|vídeo|camera|câmera)\b/i,
  /\bwhile you (switch|change)\b/i,
  /\benquanto você (troca|muda|alterna)\b/i,

  /'(t|s|re|ll|ve|m|d)\b/,

  // ── Padrão semântico central ───────────────────────────────────────────────
  // Detecta labels de botão do tipo "Ação para NomeDoParticipante"
  // Exemplos: "Mais opções para Luis", "Silenciar para Maria", "Pin for John"
  // Funciona independente do nome — nunca precisa de lista fixa
  /\bpara\s+[A-Z]/,                           // pt-BR: "... para Nome"
  /\bfor\s+[A-Z]/,                            // en:    "... for Name"
];

/**
 * Verifica se a string pode ser um nome humano real.
 * Rejeita nomes técnicos, tokens, snake_case, etc.
 */
function isValidName(name) {
  if (!name || typeof name !== "string") return false;
  const s = name.trim();
  if (s.length < 2 || s.length > 100) return false;
  if (BLOCKED_NAMES.has(s.toLowerCase())) return false;
  for (const re of BLOCKED_PATTERNS) {
    if (re.test(s)) return false;
  }
  // Deve conter pelo menos uma letra
  if (!/[a-zA-ZÀ-ÖØ-öø-ÿ]/.test(s)) return false;
  // Não pode ser um email (emails são coletados separadamente)
  if (EMAIL_RE.test(s)) return false;
  return true;
}

// ─── Seletores DOM ────────────────────────────────────────────────────────────
const SELECTORS = {
  participantContainers: [
    "[data-participant-id]",
    "[data-requested-participant-id]",
  ],
  participantListItem: [
    "li[data-participant-id]",
    "[jsmodel][data-participant-id]",
    "[role='listitem'][data-participant-id]",
  ],
  // Candidatos a nome (dentro do container).
  // IMPORTANTE: NÃO incluir "[aria-label]" genérico — ele captura aria-labels
  // de botões de ação ("Reenquadrar", "Fixar X na tela", etc.).
  // Usar apenas seletores estruturais conhecidos + span[dir='auto'].
  nameInContainer: [
    "[data-self-name]",
    "[jsname='B3HGE']",
    "[jsname='hEkffc']",
    "[jsname='rxTVof']",
    ".zWGUib",
    "span[dir='auto']:not([role])",       // exclui spans com role de botão
    "div[data-display-name]",
  ],
  // Candidatos a email (dentro do container)
  // O Meet mostra o email como subtítulo no painel "Pessoas"
  emailInContainer: [
    "[data-member-email]",
    "[jsname='MBpj1e']",
    "[jsname='S8ksWe']",
    ".d93O2d",   // subtítulo histórico no painel Pessoas
    ".KF4T6b",
    "span[aria-label*='@']",
    "div[aria-label*='@']",
  ],
};

// ─── Padrões de notificação toast ────────────────────────────────────────────
const NOTIFICATION_PATTERNS = {
  join: [
    /^(.+?)\s+entrou(\s+na reunião)?$/i,
    /^(.+?)\s+joined(\s+the meeting)?$/i,
    /^(.+?)\s+se\s+juntou/i,
  ],
  leave: [
    /^(.+?)\s+saiu(\s+da reunião)?$/i,
    /^(.+?)\s+left(\s+the meeting)?$/i,
  ],
};

// ─── Classe principal ─────────────────────────────────────────────────────────
class AttendanceTracker {
  constructor() {
    /**
     * Chave do Map: email (preferencial, único) ou nome normalizado.
     * Valor: { key, name, email, sessions: [{in, out}] }
     */
    this.registry = new Map();

    /**
     * Último snapshot da varredura DOM.
     * Armazena Set de chaves (email ou nome).
     */
    this.lastScan = new Set();

    /**
     * Emails capturados pelo interceptor de rede, aguardando associação.
     * Set de strings de email em lowercase.
     */
    this.pendingEmails = new Set();

    /**
     * Pares {name, email} capturados pelo interceptor — associação imediata.
     */
    this.interceptedPairs = new Map(); // nome_lowercase → email

    this.meetingStart = null;
    this.meetingTitle = "";
    this.meetingCode  = "";

    this._domObserver       = null;
    this._panelObserver     = null;
    this._scanTimer         = null;
    this._endTimer          = null;
    this._interceptorTimer  = null;
    this._panelScanTimer    = null;
    this._started           = false;
  }

  // ── Inicialização ──────────────────────────────────────────────────────────

  start() {
    if (this._started) return;
    this._started    = true;
    this.meetingStart = new Date();
    this.meetingCode  = this._extractMeetingCode();
    this.meetingTitle =
      document.title.replace("Google Meet", "").replace(/-/g, "").trim() ||
      this.meetingCode ||
      "Reunião Meet";

    console.log("[MeetPresença] v2.3 iniciado:", this.meetingTitle);
    this._setupInterceptorListener();
    this._setupDomObserver();
    this._setupPanelObserver();       // detecta abertura do painel de Pessoas
    this._startPeriodicScan();
    this._watchMeetingEnd();
    this._saveState();
    // Varredura de email 3 s após entrar (painel pode estar pré-aberto)
    setTimeout(() => this._deepEmailScan(), 3000);
  }

  stop() {
    if (!this._started) return;
    this._started = false;
    for (const rec of this.registry.values()) {
      const last = rec.sessions[rec.sessions.length - 1];
      if (last && !last.out) last.out = new Date();
    }
    this._domObserver?.disconnect();
    this._panelObserver?.disconnect();
    window.removeEventListener("__meetPresença_data", this._onInterceptorData);
    clearInterval(this._scanTimer);
    clearInterval(this._endTimer);
    clearInterval(this._interceptorTimer);
    clearTimeout(this._panelScanTimer);
    this._saveState();
    console.log("[MeetPresença] encerrado.");
  }

  // ── Registro de entrada / saída ────────────────────────────────────────────

  /**
   * @param {string} name  - Nome de exibição
   * @param {string|null} email - Email do participante (se disponível)
   */
  recordEntry(name, email = null) {
    name  = this._normalizeName(name);
    email = email ? email.trim().toLowerCase() : null;

    if (!isValidName(name)) return;

    // Tenta encontrar email no cache do interceptor se não vier do DOM
    if (!email) {
      email = this._resolveEmailByName(name);
    }

    // Chave única: email > nome
    const key = email || name;

    if (!this.registry.has(key)) {
      this.registry.set(key, { key, name, email, sessions: [] });
    } else {
      const rec = this.registry.get(key);
      if (email && !rec.email) rec.email = email;
      if (name && name !== rec.name && name.length > rec.name.length) rec.name = name;
    }

    const rec  = this.registry.get(key);
    const last = rec.sessions[rec.sessions.length - 1];
    if (last && !last.out) return; // sessão já aberta

    rec.sessions.push({ in: new Date(), out: null });
    console.log(`[MeetPresença] ▶ Entrada: ${name} ${email ? "<" + email + ">" : ""}`);
    this._saveState();
  }

  /**
   * @param {string} nameOrEmail - Nome ou email do participante
   */
  recordExit(nameOrEmail) {
    nameOrEmail = nameOrEmail.trim();

    // Tenta encontrar pelo email
    let rec = this.registry.get(nameOrEmail.toLowerCase());

    // Fallback: procura por nome
    if (!rec) {
      const norm = this._normalizeName(nameOrEmail);
      rec = this.registry.get(norm) ||
            [...this.registry.values()].find(r => r.name === norm);
    }

    if (!rec) return;

    const last = rec.sessions[rec.sessions.length - 1];
    if (!last || last.out) return;

    last.out = new Date();
    console.log(`[MeetPresença] ◀ Saída: ${rec.name} ${rec.email ? "<" + rec.email + ">" : ""}`);
    this._saveState();
  }

  // ── Estratégia 1: MutationObserver (toasts de notificação) ────────────────

  _setupDomObserver() {
    this._domObserver = new MutationObserver((mutations) => {
      for (const mut of mutations) {
        for (const node of mut.addedNodes) {
          if (node.nodeType !== Node.ELEMENT_NODE) continue;
          this._checkNodeForNotification(node);
        }
      }
    });
    this._domObserver.observe(document.body, { childList: true, subtree: true });
  }

  _checkNodeForNotification(node) {
    // Ignora botões — notificações de entrada/saída podem usar role=status
    // ou aria-live, então aqui mantemos o filtro pelos padrões exatos abaixo.
    if (node.tagName === "BUTTON" || node.getAttribute("role") === "button") return;

    const text = (node.innerText || node.textContent || "").trim();
    if (!text || text.length > 140) return;

    if (this._matchNotification(text)) return;

    // Verifica filhos (excluindo botões)
    for (const child of node.querySelectorAll("*")) {
      if (child.tagName === "BUTTON" || child.getAttribute("role") === "button") continue;
      const ct = (child.innerText || child.textContent || "").trim();
      if (ct && ct !== text && ct.length <= 140) {
        if (this._matchNotification(ct)) return;
      }
    }
  }

  _matchNotification(text) {
    for (const p of NOTIFICATION_PATTERNS.join) {
      const m = text.match(p);
      if (m) { this.recordEntry(m[1]); return true; }
    }
    for (const p of NOTIFICATION_PATTERNS.leave) {
      const m = text.match(p);
      if (m) { this.recordExit(m[1]); return true; }
    }
    return false;
  }

  // ── Estratégia 2: Varredura periódica do DOM ───────────────────────────────

  _startPeriodicScan() {
    this._scanTimer = setInterval(() => this._scanCurrentParticipants(), 6000);
    setTimeout(() => this._scanCurrentParticipants(), 2000);
  }

  _scanCurrentParticipants() {
    // Map: chave (email|nome) → {name, email}
    const found = new Map();

    const collect = (el) => {
      const info = this._extractParticipantInfo(el);
      if (info) {
        const key = info.email || info.name;
        if (!found.has(key)) found.set(key, info);
      }
    };

    for (const sel of SELECTORS.participantContainers)
      document.querySelectorAll(sel).forEach(collect);
    for (const sel of SELECTORS.participantListItem)
      document.querySelectorAll(sel).forEach(collect);

    if (found.size === 0) return; // painel fechado, não faz diff

    // Quem entrou desde o último scan
    for (const [key, info] of found) {
      if (!this.lastScan.has(key)) {
        this.recordEntry(info.name, info.email);
      } else if (info.email) {
        // Atualiza email mesmo para quem já estava
        const rec = this.registry.get(key) ||
                    [...this.registry.values()].find(r => r.name === info.name);
        if (rec && !rec.email) rec.email = info.email;
      }
    }

    // Quem saiu
    for (const key of this.lastScan) {
      if (!found.has(key)) this.recordExit(key);
    }

    this.lastScan = new Set(found.keys());
  }

  /**
   * Extrai {name, email} de um container DOM de participante.
   * Retorna null se não encontrar nome válido.
   *
   * Regras de extração de nome:
   *   1. Seletores estruturais conhecidos (excluindo botões)
   *   2. Fallback: varredura de spans de texto diretos (não herdados de botões)
   *   3. NUNCA usa aria-label genérico (captura textos de botões de ação)
   */
  _extractParticipantInfo(container) {
    let name  = null;
    let email = null;

    // ── Tenta extrair nome via seletores estruturais ────────────────────────
    // O primeiro elemento pode ser um anúncio de microfone/câmera; por isso
    // examinamos todos os candidatos até encontrar um nome humano válido.
    outer:
    for (const sel of SELECTORS.nameInContainer) {
      for (const el of container.querySelectorAll(sel)) {
        if (this._isInsideButton(el)) continue;
        if (el.getAttribute("aria-hidden") === "true") continue;

        // innerText exclui textos CSS-hidden usados apenas para acessibilidade.
        const t = (el.innerText || "").trim();
        if (isValidName(t)) {
          name = t;
          break outer;
        }
      }
    }

    // ── Fallback: varredura de spans de texto (excluindo botões) ───────────
    if (!name) {
      // Pega apenas spans/divs folha (sem filhos) fora de botões
      const textEls = container.querySelectorAll("span, div");
      for (const el of textEls) {
        if (this._isInsideButton(el)) continue;
        // Pula elementos aria-hidden (spans de acessibilidade com labels de botão)
        if (el.getAttribute("aria-hidden") === "true") continue;
        if (el.children.length > 0) continue; // apenas folhas
        // innerText APENAS — exclui spans CSS-hidden que contêm "Mais opções para X"
        const t = (el.innerText || "").trim();
        if (isValidName(t)) { name = t; break; }
      }
    }

    if (!name) return null;

    // ── Tenta extrair email ─────────────────────────────────────────────────

    // Estratégia A: seletores específicos
    for (const sel of SELECTORS.emailInContainer) {
      const el = container.querySelector(sel);
      if (!el) continue;
      const t = sel.includes("aria-label")
        ? (el.getAttribute("aria-label") || "").trim()
        : (el.innerText || "").trim();
      if (EMAIL_RE.test(t)) { email = EMAIL_RE.exec(t)[0]; break; }
    }

    // Estratégia B: regex em todo o texto do container
    if (!email) {
      const allText = container.innerText || container.textContent || "";
      const m = allText.match(EMAIL_RE);
      if (m) email = m[0];
    }

    // Estratégia C: data-participant-id às vezes é o email
    if (!email) {
      const pid =
        container.getAttribute("data-participant-id") ||
        container.getAttribute("data-requested-participant-id") || "";
      if (EMAIL_RE.test(pid)) email = pid;
    }

    return {
      name:  this._normalizeName(name),
      email: email ? email.toLowerCase() : null,
    };
  }

  // ── Painel de Pessoas: abertura e varredura de email ──────────────────────

  /**
   * Tenta clicar o botão "Pessoas / Participantes" da barra do Meet.
   * Retorna true se encontrou e clicou o botão.
   */
  _openPeoplePanel() {
    // Aria-labels conhecidos em pt-BR e en para o botão de Pessoas
    const labels = [
      'Mostrar todos os participantes', 'Mostrar participantes',
      'Pessoas', 'Participantes',
      'Show everyone', 'People', 'Participants', 'Show participants',
    ];

    // Busca exata por aria-label
    for (const label of labels) {
      const el = document.querySelector(`[aria-label="${label}"]`);
      const clickable = el?.closest("button,[role='button']") || el;
      if (clickable) { clickable.click(); return true; }
    }

    // Busca parcial apenas em elementos clicáveis. A versão anterior usava
    // !this._isInsideButton(el), o que descartava justamente o botão correto.
    for (const el of document.querySelectorAll('[aria-label]')) {
      const lbl = (el.getAttribute('aria-label') || '').toLowerCase();
      const clickable = el.closest("button,[role='button']");
      if (/participante|pessoas|people/.test(lbl) && clickable) {
        clickable.click(); return true;
      }
    }

    return false;
  }

  /**
   * Varredura profunda de emails: tenta abrir o painel de Pessoas, aguarda
   * renderização e extrai emails de todos os itens de participante visíveis.
   * Mais confiável que o scan periódico porque garante que o painel está aberto.
   *
   * @returns {Promise<number>} - quantidade de emails novos encontrados
   */
  async _deepEmailScan() {
    const panelAlreadyOpen = document.querySelectorAll(
      "[role='listitem'][data-participant-id], li[data-participant-id]"
    ).length > 0;

    if (!panelAlreadyOpen) {
      const clicked = this._openPeoplePanel();
      // Aguarda o painel renderizar (1.5 s se clicamos, 200 ms se já estava aberto)
      await new Promise(r => setTimeout(r, clicked ? 1500 : 200));
    }

    return this._harvestEmailsFromDOM();
  }

  /**
   * Percorre TODOS os containers de participante visíveis no DOM e tenta
   * extrair emails — usando três estratégias em cascata.
   *
   * Estratégia 1 – seletores de email conhecidos
   * Estratégia 2 – regex no textContent do container (texto bruto, inclui hidden)
   * Estratégia 3 – segunda linha de texto do container (padrão "nome / email" do Meet)
   */
  _harvestEmailsFromDOM() {
    let found = 0;

    // Itens do painel de Pessoas têm role="listitem" OU são <li>
    // Tiles de vídeo usam [data-participant-id] sem role="listitem"
    // Varre ambos mas prioriza os com role
    const candidates = [
      ...document.querySelectorAll("[role='listitem'][data-participant-id]"),
      ...document.querySelectorAll("li[data-participant-id]"),
      ...document.querySelectorAll("[data-participant-id]"),
    ];

    const seen = new Set();

    for (const el of candidates) {
      const pid = el.getAttribute('data-participant-id') ||
                  el.getAttribute('data-requested-participant-id') || '';
      if (seen.has(pid)) continue;
      seen.add(pid);

      // ── Extrai nome ──────────────────────────────────────────────────────
      const info = this._extractParticipantInfo(el);
      if (!info?.name) continue;

      // ── Estratégia 1: seletores específicos de email ─────────────────────
      let email = info.email; // já tentado em _extractParticipantInfo

      // ── Estratégia 2: regex no textContent cru (inclui elementos hidden) ─
      if (!email) {
        const raw = el.textContent || '';
        const m   = raw.match(EMAIL_RE);
        if (m) email = m[0].toLowerCase();
      }

      // ── Estratégia 3: segunda linha de texto ─────────────────────────────
      // No painel de Pessoas o layout é: [nome]
[email]
      // Pega spans/divs folha fora de botões, descarta o nome, pega o próximo
      if (!email) {
        const leaves = [];
        el.querySelectorAll('span, div').forEach(node => {
          if (this._isInsideButton(node)) return;
          if (node.getAttribute('aria-hidden') === 'true') return;
          if (node.children.length > 0) return;
          // innerText exclui spans CSS-hidden (labels de acessibilidade de botões)
          const t = (node.innerText || '').trim();
          if (t.length > 1) leaves.push(t);
        });
        // Remove a primeira ocorrência do nome e procura email no restante
        const nameIdx = leaves.findIndex(t =>
          t.toLowerCase() === info.name.toLowerCase() ||
          this._namesMatch(t, info.name)
        );
        const rest = nameIdx >= 0 ? leaves.slice(nameIdx + 1) : leaves.slice(1);
        const emailLine = rest.find(t => EMAIL_RE.test(t));
        if (emailLine) {
          const m = emailLine.match(EMAIL_RE);
          if (m) email = m[0].toLowerCase();
        }
      }

      if (!email) continue;

      // ── Associa email ao participante ─────────────────────────────────────
      const wasNew = !this.interceptedPairs.has(info.name.toLowerCase());
      this.interceptedPairs.set(info.name.toLowerCase(), email);
      this._updateEmailInRegistry(info.name, email);
      if (wasNew) {
        found++;
        console.log(`[MeetPresença] 📧 Email: ${info.name} → ${email}`);
      }
    }

    if (found > 0) this._saveState();
    return found;
  }

  /**
   * Observa o DOM para detectar quando o painel de Pessoas é aberto
   * (itens com role=listitem + data-participant-id aparecem) e faz
   * varredura de email automaticamente.
   */
  _setupPanelObserver() {
    this._panelObserver = new MutationObserver(mutations => {
      for (const mut of mutations) {
        for (const node of mut.addedNodes) {
          if (node.nodeType !== 1) continue;
          // Painel de Pessoas adicionou itens?
          const hasListItems =
            (node.getAttribute?.('data-participant-id') && node.getAttribute?.('role') === 'listitem') ||
            node.querySelector?.("[role='listitem'][data-participant-id]") ||
            node.querySelector?.("li[data-participant-id]");

          if (hasListItems) {
            // Pequeno delay para todos os itens renderizarem
            clearTimeout(this._panelScanTimer);
            this._panelScanTimer = setTimeout(() => this._harvestEmailsFromDOM(), 800);
            return;
          }
        }
      }
    });
    this._panelObserver.observe(document.body, { childList: true, subtree: true });
  }

  // ── Listener do interceptor de rede ───────────────────────────────────────

  /**
   * Escuta o CustomEvent disparado por interceptor.js (MAIN world).
   * Processa pares nome+email e emails avulsos, atualizando o registro.
   */
  _setupInterceptorListener() {
    this._onInterceptorData = (event) => {
      const { pairs = [], emails = [], source } = event.detail || {};

      // 1. Pares nome+email: associação direta e confiável
      for (const { name, email } of pairs) {
        const normName = this._normalizeName(name);
        if (!normName || !email) continue;
        const normEmail = email.toLowerCase();

        // Salva no cache de interceptação
        this.interceptedPairs.set(normName.toLowerCase(), normEmail);

        // Se o participante já está no registro, atualiza o email
        this._updateEmailInRegistry(normName, normEmail);
      }

      // 2. Emails avulsos: guarda como pending para correlacionar depois
      for (const email of emails) {
        if (email && email.includes("@")) {
          this.pendingEmails.add(email.toLowerCase());
        }
      }

      // 3. Tenta correlacionar emails pendentes com participantes conhecidos
      if (this.pendingEmails.size > 0) {
        this._correlateEmails();
      }

      if (pairs.length || emails.length) {
        console.log(`[MeetPresença] Interceptor (${source}): ${pairs.length} pares, ${emails.length} emails`);
        this._saveState();
      }
    };

    window.addEventListener("__meetPresença_data", this._onInterceptorData);

    // Periodicamente tenta correlacionar emails pendentes com novos participantes
    this._interceptorTimer = setInterval(() => this._correlateEmails(), 15000);
  }

  /**
   * Atualiza o email de um participante no registry pelo nome.
   */
  _updateEmailInRegistry(name, email) {
    const normLower = name.toLowerCase();

    for (const rec of this.registry.values()) {
      if (rec.email) continue; // já tem email

      const recNameLower = rec.name.toLowerCase();
      // Match exato ou match parcial (primeiro nome + sobrenome)
      if (recNameLower === normLower || this._namesMatch(rec.name, name)) {
        // Muda a chave do Map para o email (mais único)
        this.registry.delete(rec.key);
        rec.key   = email;
        rec.email = email;
        if (!rec.name || name.length > rec.name.length) rec.name = name;
        this.registry.set(email, rec);
        console.log(`[MeetPresença] Email associado: ${rec.name} → ${email}`);
        return;
      }
    }
  }

  /**
   * Tenta correlacionar emails pendentes com participantes do registro
   * usando heurísticas de nome (o email geralmente contém parte do nome).
   */
  _correlateEmails() {
    if (this.pendingEmails.size === 0) return;

    let updated = false;

    for (const rec of this.registry.values()) {
      if (rec.email) continue;

      const found = this._findEmailForName(rec.name);
      if (found) {
        this.pendingEmails.delete(found);
        this.registry.delete(rec.key);
        rec.key   = found;
        rec.email = found;
        this.registry.set(found, rec);
        console.log(`[MeetPresença] Email correlacionado: ${rec.name} → ${found}`);
        updated = true;
      }
    }

    if (updated) this._saveState();
  }

  /**
   * Busca em pendingEmails + interceptedPairs o email mais provável para um nome.
   * Estratégias (em ordem de confiança):
   *   1. Cache do interceptor (par nome→email direto)
   *   2. Email cuja parte local contém o primeiro nome E sobrenome
   *   3. Email cuja parte local contém o primeiro nome
   *   4. Email cuja parte local contém alguma parte significativa do nome
   */
  _findEmailForName(displayName) {
    if (!displayName) return null;
    const lower = displayName.toLowerCase();

    // 1. Par direto do interceptor
    const cached = this.interceptedPairs.get(lower);
    if (cached) return cached;

    // Normaliza o nome para comparação com parte local do email
    const nameParts = lower
      .normalize("NFD").replace(/[̀-ͯ]/g, "") // remove acentos
      .split(/\s+/)
      .filter(p => p.length > 1);

    if (nameParts.length === 0) return null;

    const firstName = nameParts[0];
    const lastName  = nameParts[nameParts.length - 1];

    const allEmails = [...this.pendingEmails, ...this.interceptedPairs.values()];

    // 2. Email contém primeiro nome + sobrenome
    if (nameParts.length >= 2) {
      const exact = allEmails.find(e => {
        const local = e.split("@")[0].toLowerCase()
          .normalize("NFD").replace(/[̀-ͯ]/g, "");
        return (local.includes(firstName) && local.includes(lastName));
      });
      if (exact) return exact;
    }

    // 3. Email contém apenas o primeiro nome (pouco seguro — só usa se único match)
    const firstNameMatches = allEmails.filter(e => {
      const local = e.split("@")[0].toLowerCase()
        .normalize("NFD").replace(/[̀-ͯ]/g, "");
      return local.includes(firstName) || local.startsWith(firstName[0]);
    });
    if (firstNameMatches.length === 1) return firstNameMatches[0];

    return null;
  }

  /**
   * Resolve email para um nome usando o cache do interceptor.
   * Chamado pelo recordEntry quando não temos email do DOM.
   */
  _resolveEmailByName(name) {
    // Cache direto
    const cached = this.interceptedPairs.get(name.toLowerCase());
    if (cached) return cached;

    // Busca heurística
    return this._findEmailForName(name);
  }

  /**
   * Verifica se dois nomes de exibição referem-se à mesma pessoa.
   * Compara removendo acentos e verificando substrings de partes do nome.
   */
  _namesMatch(nameA, nameB) {
    const norm = s => s.toLowerCase()
      .normalize("NFD").replace(/[̀-ͯ]/g, "")
      .replace(/\s+/g, " ").trim();
    const a = norm(nameA);
    const b = norm(nameB);
    if (a === b) return true;
    // Um contém o outro (nome parcial vs completo)
    if (a.includes(b) || b.includes(a)) return true;
    return false;
  }

  // ── Utilitário: detecta elementos de interface que não são nomes ─────────

  /**
   * Retorna true se `el` for ou estiver dentro de botão, menu, tooltip,
   * mensagem de status/alerta ou região aria-live. O Meet usa essas regiões
   * para anunciar alterações de microfone e câmera.
   */
  _isInsideButton(el) {
    const INTERACTIVE_ROLES = new Set([
      "button", "menuitem", "menuitemcheckbox", "menuitemradio",
      "tab", "option", "radio", "checkbox", "switch",
      "link", "treeitem", "gridcell",
    ]);

    let node = el;
    while (node && node !== document.body) {
      const tag  = (node.tagName || "").toLowerCase();
      const role = (node.getAttribute?.("role") || "").toLowerCase();

      if (tag === "button" || INTERACTIVE_ROLES.has(role)) return true;
      if (role === "tooltip" || role === "status" || role === "alert") return true;
      if (node.getAttribute?.("aria-haspopup")) return true;
      if (node.getAttribute?.("data-tooltip") != null) return true;

      const ariaLive = (node.getAttribute?.("aria-live") || "").toLowerCase();
      if (ariaLive && ariaLive !== "off") return true;

      node = node.parentElement;
    }
    return false;
  }

  // ── Detecção de fim de reunião ─────────────────────────────────────────────

  _watchMeetingEnd() {
    this._endTimer = setInterval(() => {
      const inMeeting = /\/[a-z]{3}-[a-z]{4}-[a-z]{3}/i.test(location.pathname);
      if (!inMeeting && this._started) this.stop();
    }, 3000);
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  _normalizeName(name) {
    if (!name) return "";
    return name
      .replace(/\s+/g, " ")
      .replace(/\(você\)/i, "")
      .replace(/\(you\)/i, "")
      .replace(/\(apresentando\)/i, "")
      .replace(/\(presenting\)/i, "")
      .trim();
  }

  _extractMeetingCode() {
    const m = location.pathname.match(/\/([a-z]{3}-[a-z]{4}-[a-z]{3})/i);
    return m ? m[1] : "";
  }

  // ── Persistência ───────────────────────────────────────────────────────────

  _toSerializable() {
    return {
      meetingTitle: this.meetingTitle,
      meetingCode:  this.meetingCode,
      meetingStart: this.meetingStart?.toISOString(),
      savedAt:      new Date().toISOString(),
      // Segunda barreira: não envia ao popup/CSV registros que sejam textos
      // de interface, mesmo que tenham sido capturados antes de uma atualização.
      participants: Array.from(this.registry.values())
        .filter((r) => isValidName(r.name))
        .map((r) => ({
          name:    r.name,
          email:   r.email || null,
          sessions: r.sessions.map((s) => ({
            in:  s.in.toISOString(),
            out: s.out ? s.out.toISOString() : null,
          })),
        })),
    };
  }

  _saveState() {
    chrome.storage.local.set({ meetAttendance: this._toSerializable() });
  }

  getState() {
    return { ...this._toSerializable(), active: this._started };
  }
}

// ─── Bootstrap ────────────────────────────────────────────────────────────────

const tracker = new AttendanceTracker();

function tryStart() {
  if (/\/[a-z]{3}-[a-z]{4}-[a-z]{3}/i.test(location.pathname) && !tracker._started)
    tracker.start();
}

tryStart();

let lastPath = location.pathname;
new MutationObserver(() => {
  if (location.pathname !== lastPath) {
    lastPath = location.pathname;
    tryStart();
  }
}).observe(document.documentElement, { childList: true, subtree: true });

// ─── Mensagens do popup ───────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  switch (msg.type) {
    case "GET_STATE":
      sendResponse(tracker.getState());
      break;
    case "CLEAR":
      tracker.registry.clear();
      tracker.lastScan.clear();
      tracker._saveState();
      sendResponse({ ok: true });
      break;
    case "MANUAL_SCAN":
      tracker._scanCurrentParticipants();
      sendResponse(tracker.getState());
      break;

    case "SCAN_EMAILS":
      // Async: abre painel, varre, responde com estado + contagem de emails
      tracker._deepEmailScan().then(count => {
        sendResponse({ ...tracker.getState(), emailsFound: count });
      }).catch(() => sendResponse(tracker.getState()));
      break;
  }
  return true;
});
