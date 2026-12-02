(() => {
const $ = (s) => document.querySelector(s);
const svg = (p, f) => `<svg viewBox="0 0 24 24"${f ? ' style="fill:currentColor;stroke:none"' : ''}>${p}</svg>`;
const I = {
  copy: svg('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>'),
  redo: svg('<path d="M20 12a8 8 0 1 1-3-6.2"/><path d="M20 4v5h-5"/>'),
  send: svg('<path d="M12 19V5M5 12l7-7 7 7"/>'),
  stop: svg('<rect x="6" y="6" width="12" height="12" rx="2"/>', 1),
  x: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
  menu: svg('<path d="M4 6h16M4 12h16M4 18h16"/>'),
  gear: svg('<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"/>')
};
const STARTERS = [
  'Find the eigenvalues of a 3×3 matrix',
  "Solve $y'' - 4y' + 4y = e^{2x}$",
  String.raw`Plot $\sin(x)/x$ and explain its limit at $0$`,
  'Find the Laplace transform of $t e^{2t}$'
];

const SESSION_STORAGE_KEY = 'ema_sessions';
const CURRENT_SESSION_KEY = 'ema_current_session';
const DELETED_SESSION_KEY = 'ema_deleted_sessions';
const MAX_SAVED_SESSIONS = 30;
function readStoredSessions() {
  try {
    const saved = JSON.parse(localStorage.getItem(SESSION_STORAGE_KEY) || '[]');
    return Array.isArray(saved) ? normalizeSessions(saved) : [];
  } catch (error) {
    return [];
  }
}
function readStoredCurrentSession() {
  try { return localStorage.getItem(CURRENT_SESSION_KEY); } catch (error) { return null; }
}
function readDeletedSessions() {
  try {
    const saved = JSON.parse(localStorage.getItem(DELETED_SESSION_KEY) || '[]');
    return new Set(Array.isArray(saved) ? saved.filter((id) => typeof id === 'string') : []);
  } catch (error) {
    return new Set();
  }
}
let S = { sessions: readStoredSessions(), cur: null };
const storedCurrentSession = readStoredCurrentSession();
if (storedCurrentSession && S.sessions.some((session) => session.id === storedCurrentSession)) S.cur = storedCurrentSession;
const deletedSessionIds = readDeletedSessions();
const pendingConversationWrites = new Map();
let historyLoadPromise = Promise.resolve();
let busy = false, ctrl = null, key = '', ERR = null, attachment = null, docxLibraryPromise = null;
const cid = (() => { try { let c = localStorage.getItem('ema_cid'); if (!c) { c = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(''); localStorage.setItem('ema_cid', c); } return c; } catch (e) { return 'anonymous-session-id'; } })();
const FRESH = new WeakSet(), PLOTS = [], MESSAGE_IMAGES = new WeakMap();
let PRACTICE_HISTORY = [], PRACTICE_SESSION = null, PRACTICE_BUSY = false, PRACTICE_ERROR = null;
try { PRACTICE_HISTORY = JSON.parse(localStorage.getItem('ema_practice_history') || '[]').slice(0, 30); } catch (e) {}
const PRACTICE_ACTIVE_KEY = 'ema_practice_active';
function setHistoryStatus(message) {
  const status = $('#historyStatus');
  if (!status) return;
  status.textContent = message || '';
  status.hidden = !message;
}
function persistHistory() {
  try {
    S.sessions.sort((a, b) => (b.updated || 0) - (a.updated || 0));
    if (S.sessions.length > MAX_SAVED_SESSIONS) S.sessions.length = MAX_SAVED_SESSIONS;
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(S.sessions.slice(0, MAX_SAVED_SESSIONS)));
    localStorage.setItem(DELETED_SESSION_KEY, JSON.stringify([...deletedSessionIds]));
    if (S.cur) localStorage.setItem(CURRENT_SESSION_KEY, S.cur);
    else localStorage.removeItem(CURRENT_SESSION_KEY);
    return true;
  } catch (error) {
    setHistoryStatus('Chat history remains available in this tab but could not be saved in this browser.');
    return false;
  }
}
function setCurrentSession(id) {
  S.cur = id;
  try {
    if (id) localStorage.setItem(CURRENT_SESSION_KEY, id);
    else localStorage.removeItem(CURRENT_SESSION_KEY);
  } catch (error) {
    setHistoryStatus('The current chat could not be saved for the next visit.');
  }
}
function remoteConversation(session) {
  return {
    title: session.title,
    category: session.category,
    updated: session.updated,
    messages: session.messages.map((message) => message.role === 'user'
      ? { role: 'user', text: message.text }
      : { role: 'assistant', data: message.data })
  };
}
function push(session) {
  if (deletedSessionIds.has(session.id)) return Promise.resolve();
  const payload = remoteConversation(session);
  const previous = pendingConversationWrites.get(session.id) || Promise.resolve();
  const write = previous.catch(() => {}).then(() => api('PUT', '/api/v1/conversations/' + session.id, payload));
  pendingConversationWrites.set(session.id, write);
  const clearPending = () => {
    if (pendingConversationWrites.get(session.id) === write) pendingConversationWrites.delete(session.id);
  };
  write.then(clearPending, clearPending);
  return write;
}
function save(session) {
  if (session) {
    session.title = conversationTitle(session.messages);
    session.updated = Math.max(Date.now(), Number(session.updated || 0) + 1);
  }
  persistHistory();
  if (session && session.messages.length) {
    push(session).then(() => setHistoryStatus('')).catch(() => {
      setHistoryStatus('Chat history is saved in this browser but could not be synced to the server.');
    });
  }
}
const cur = () => S.sessions.find((s) => s.id === S.cur);
const small = () => matchMedia('(max-width:800px)').matches;
function newConversationId() {
  const token = window.crypto?.randomUUID ? window.crypto.randomUUID().replace(/-/g, '') : Array.from(
    window.crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')
  ).join('');
  return `c${token}`;
}

function readableTitleText(value) {
  let text = String(value ?? '').trim();
  if (!text) return '';
  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text);
      const candidates = ['question', 'problem', 'text', 'message', 'prompt'];
      text = candidates.map((key) => parsed && parsed[key]).find((item) => typeof item === 'string' && item.trim()) || '';
    } catch (error) {
      return '';
    }
  } else if (text.startsWith('[')) {
    try {
      const parsed = JSON.parse(text);
      text = Array.isArray(parsed) ? parsed.find((item) => typeof item === 'string' && item.trim()) || '' : '';
    } catch (error) {
      // Square-bracketed mathematics is not necessarily JSON.
    }
  }
  text = text.replace(/```[\s\S]*?```/g, ' ')
    .replace(/\$\$?([\s\S]*?)\$\$?/g, '$1')
    .replace(/\\\(([\s\S]*?)\\\)|\\\[([\s\S]*?)\\\]/g, (_, inline, display) => inline || display || '')
    .replace(/\\(?:dfrac|tfrac|frac)\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '$1/$2')
    .replace(/\\sqrt(?:\[[^\]]*\])?\s*\{([^{}]*)\}/g, '√($1)')
    .replace(/\\(?:text|mathrm|operatorname)\s*\{([^{}]*)\}/g, '$1')
    .replace(/\\begin\{[^}]*\}|\\end\{[^}]*\}/g, '')
    .replace(/\\\\/g, '; ').replace(/&/g, ', ');
  const symbols = {
    iint: '∬', iiint: '∭', int: '∫', sum: '∑', prod: '∏', lim: 'lim',
    alpha: 'α', beta: 'β', gamma: 'γ', theta: 'θ', pi: 'π', sigma: 'σ',
    omega: 'ω', mu: 'μ', lambda: 'λ', phi: 'φ', epsilon: 'ε', Delta: 'Δ', delta: 'δ',
    cdot: '·', times: '×', div: '÷', leq: '≤', geq: '≥', neq: '≠', approx: '≈',
    pm: '±', to: '→', infty: '∞', partial: '∂', nabla: '∇', left: '', right: '',
    quad: ' ',qquad: ' ', displaystyle: ''
  };
  text = text.replace(/\\([A-Za-z]+)/g, (_, command) => symbols[command] ?? '');
  text = text.replace(/\\([{}%])/g, '$1').replace(/[{}$]/g, '')
    .replace(/\^\{?([0-9+\-]+)\}?/g, (_, value) => value.replace(/[0-9+\-]/g, (c) => ({ '0':'⁰','1':'¹','2':'²','3':'³','4':'⁴','5':'⁵','6':'⁶','7':'⁷','8':'⁸','9':'⁹','+':'⁺','-':'⁻' })[c]))
    .replace(/_\{?([0-9+\-]+)\}?/g, (_, value) => value.replace(/[0-9+\-]/g, (c) => ({ '0':'₀','1':'₁','2':'₂','3':'₃','4':'₄','5':'₅','6':'₆','7':'₇','8':'₈','9':'₉','+':'₊','-':'₋' })[c]))
    .replace(/\b(?:undefined|null|NaN)\b/gi, '')
    .replace(/\\/g, '').replace(/\s+/g, ' ').trim();
  return text;
}
function conversationTitle(messages) {
  const firstUserMessage = Array.isArray(messages) && messages.find((message) => message?.role === 'user');
  let title = readableTitleText(firstUserMessage?.text);
  if (!title || /^(?:undefined|null|\[object object\]|\{\}|\[\])$/i.test(title)) return 'Math question';
  if (title.length > 72) {
    const shortened = title.slice(0, 69);
    const boundary = shortened.lastIndexOf(' ');
    title = (boundary > 40 ? shortened.slice(0, boundary) : shortened).trimEnd() + '…';
  }
  return title;
}
function normalizeImage(image) {
  if (!image || !['image/png', 'image/jpeg'].includes(image.mimeType) ||
      typeof image.data !== 'string' || image.data.length > 4 * 1024 * 1024 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(image.data)) return null;
  return { mimeType: image.mimeType, data: image.data, name: String(image.name || 'mathematics-image').slice(0, 120) };
}
function normalizeConversation(candidate) {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return null;
  const id = String(candidate.id || '');
  if (!/^[\w-]{1,40}$/.test(id)) return null;
  const messages = Array.isArray(candidate.messages) ? candidate.messages.slice(0, 60).flatMap((message) => {
    if (!message || !['user', 'assistant'].includes(message.role)) return [];
    if (message.role === 'user') {
      const normalized = { role: 'user', text: String(message.text || '').slice(0, 2000) };
      const image = normalizeImage(message.image);
      if (image) normalized.image = image;
      return [normalized];
    }
    return [{ role: 'assistant', data: message.data && typeof message.data === 'object' && !Array.isArray(message.data) ? message.data : {} }];
  }) : [];
  return {
    id,
    title: conversationTitle(messages),
    category: String(candidate.category || '').slice(0, 40),
    updated: Number.isFinite(candidate.updated) ? candidate.updated : 0,
    messages
  };
}
function normalizeSessions(sessions) {
  const unique = new Map();
  (Array.isArray(sessions) ? sessions : []).forEach((session) => {
    const normalized = normalizeConversation(session);
    if (!normalized?.messages.length) return;
    const previous = unique.get(normalized.id);
    if (!previous || normalized.updated >= previous.updated) unique.set(normalized.id, normalized);
  });
  return [...unique.values()].sort((a, b) => b.updated - a.updated).slice(0, MAX_SAVED_SESSIONS);
}
function sameConversationMessage(a, b) {
  if (!a || !b || a.role !== b.role) return false;
  return a.role === 'user' ? a.text === b.text : JSON.stringify(a.data) === JSON.stringify(b.data);
}
function isMessagePrefix(prefix, messages) {
  return prefix.length <= messages.length && prefix.every((message, index) => sameConversationMessage(message, messages[index]));
}
function mergeConversation(local, remote) {
  const newer = local.updated >= remote.updated ? local : remote;
  const older = newer === local ? remote : local;
  const messages = isMessagePrefix(local.messages, remote.messages) ? remote.messages.slice()
    : isMessagePrefix(remote.messages, local.messages) ? local.messages.slice()
      : newer.messages.slice();
  const mergedMessages = messages.map((message, index) => {
    if (message.role !== 'user' || message.image) return message;
    const sources = [local.messages, remote.messages];
    const imageMessage = sources.map((source) => source[index]).find((candidate) =>
      candidate?.role === 'user' && candidate.text === message.text && candidate.image
    ) || sources.flat().find((candidate) =>
      candidate.role === 'user' && candidate.text === message.text && candidate.image
    );
    return imageMessage?.image ? { ...message, image: imageMessage.image } : message;
  });
  return normalizeConversation({
    ...(newer.updated >= older.updated ? newer : older),
    updated: Math.max(local.updated, remote.updated),
    messages: mergedMessages
  });
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const inl = (s) => s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/`(.+?)`/g, '<code>$1</code>');
const mathDelimiters = /(?:\$\$[\s\S]*?\$\$|\$(?!\$)[^$\n]*\$(?!\$)|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\])/;
function formulaMarkup(value) {
  const formula = String(value || '').trim();
  if (!formula) return '';
  return mathDelimiters.test(formula) ? esc(formula) : '$' + esc(formula) + '$';
}
function markdownMath(value) {
  const text = String(value || '').replace(/\\\\(?=[A-Za-z])/g, '\\');
  const segments = text.split(/(\$\$[\s\S]*?\$\$|\$(?!\$)[^$\n]*\$(?!\$)|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\])/g);
  return segments.map((segment) => mathDelimiters.test(segment) ? esc(segment) : markdownMathSegment(segment)).join('');
}
function markdownMathSegment(text) {
  const command = /\\([A-Za-z]+)/g;
  const allowed = new Set(['frac','dfrac','tfrac','sqrt','lim','int','iint','iiint','sum','prod','Delta','delta','alpha','beta','gamma','theta','pi','sigma','omega','mu','lambda','phi','epsilon','cdot','times','div','leq','geq','neq','to','infty','partial','nabla','log','ln','sin','cos','tan','arcsin','arccos','arctan','arccot','arcsec','arccsc','sinh','cosh','tanh','sec','csc','cot','exp','mathrm','text','operatorname','mathbf','mathcal','mathbb','vec','det','Re','Im','pm','approx','equiv','forall','exists','in','notin','subset','cup','cap','perp','parallel','angle','degree','oint','to','mapsto','overline','bar','hat','tilde','underbrace','overbrace','begin','end']);
  const withoutCommands = text.replace(/\\[A-Za-z]+/g, ' ').replace(/\b(?:sin|cos|tan|exp|ln|log|sqrt)\b/g, ' ');
  const mathOnly = !/\b[A-Za-z]{3,}\b/.test(withoutCommands) && /[\\^_{}=+*/-]/.test(text);
  if (!command.test(text) && mathOnly) return '$' + esc(text) + '$';
  command.lastIndex = 0;
  if (!command.test(text)) return esc(text);
  command.lastIndex = 0;

  const readArgument = (source, start) => {
    let index = start;
    while (/\s/.test(source[index] || '') && index < source.length) index++;
    const opening = source[index];
    const closing = opening === '{' ? '}' : opening === '(' ? ')' : opening === '[' ? ']' : '';
    if (closing) {
      let depth = 1;
      for (index++; index < source.length && depth; index++) {
        if (source[index] === '\\') { index++; continue; }
        if (source[index] === opening) depth++;
        if (source[index] === closing) depth--;
      }
      return index;
    }
    if (source[index] === '\\') {
      index++;
      while (/[A-Za-z]/.test(source[index] || '')) index++;
      return index;
    }
    return Math.min(index + 1, source.length);
  };
  let result = '', last = 0, match;
  while ((match = command.exec(text))) {
    const name = match[1];
    if (!allowed.has(name)) {
      result += esc(text.slice(last, match.index)) + '<span class="math-render-error" role="note">Mathematical notation could not be rendered.</span>';
      last = command.lastIndex;
      continue;
    }
    let end = command.lastIndex;
    if (name === 'begin') {
      const envEnd = readArgument(text, end);
      const environment = text.slice(end, envEnd);
      const envName = /^\s*\{([^}]+)\}/.exec(environment)?.[1];
      const closing = envName ? text.indexOf(`\\end{${envName}}`, envEnd) : -1;
      end = closing >= 0 ? closing + `\\end{${envName}}`.length : envEnd;
    }
    const args = name === 'frac' || name === 'dfrac' || name === 'tfrac' ? 2 :
      ['sqrt','mathrm','text','operatorname','mathbf','mathcal','mathbb','vec','det','overline','bar','hat','tilde','underbrace','overbrace'].includes(name) ? 1 :
      ['arcsin','arccos','arctan','arccot','arcsec','arccsc','sin','cos','tan','sec','csc','cot','sinh','cosh','tanh','log','ln','exp'].includes(name) ? 1 : 0;
    for (let i = 0; i < args; i++) end = readArgument(text, end);
    while (text[end] === '_' || text[end] === '^') {
      end = readArgument(text, end + 1);
    }
    result += esc(text.slice(last, match.index)) + '$' + esc(text.slice(match.index, end)) + '$';
    last = end;
    command.lastIndex = end;
  }
  return result + esc(text.slice(last));
}
function md(t) {
  return String(t || '').split(/\n{2,}/).filter(Boolean).map((p) => {
    const L = p.split('\n');
    if (L.every((l) => /^\s*[-*] /.test(l))) return '<ul>' + L.map((l) => '<li>' + inl(markdownMath(l.replace(/^\s*[-*] /, ''))) + '</li>').join('') + '</ul>';
    return '<p>' + inl(markdownMath(p)).replace(/\n/g, '<br>') + '</p>';
  }).join('');
}
function math(node) {
  if (window.renderMathInElement) renderMathInElement(node, { throwOnError: false, ignoredTags: ['script','noscript','style','textarea','pre','code','option'], delimiters: [
    { left: '$$', right: '$$', display: true }, { left: '$', right: '$', display: false },
    { left: '\\(', right: '\\)', display: false }, { left: '\\[', right: '\\]', display: true }] });
}
function plain(d) {
  if (!d) return '';
  const p = [d.reply];
  if (Array.isArray(d.solutions) && d.solutions.length) {
    d.solutions.forEach((solution, questionIndex) => {
      p.push(`Question ${questionIndex + 1}: ${solution.question || ''}`);
      if (solution.reply) p.push(solution.reply);
      (solution.steps || []).forEach((s, i) => p.push(`${i + 1}. ${s.title}: ${s.explanation}`));
      (solution.formulas || []).forEach((formula) => p.push('Formula: ' + formula));
      if (solution.answer) p.push('Answer: ' + solution.answer);
    });
  } else {
    (d.steps || []).forEach((s, i) => p.push(`${i + 1}. ${s.title}: ${s.explanation}`));
    if (d.answer) p.push('Answer: ' + d.answer);
  }
  return p.filter(Boolean).join('\n');
}

function fallbackCopy(text) {
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  textarea.style.pointerEvents = 'none';
  document.body.appendChild(textarea);
  textarea.select();
  textarea.setSelectionRange(0, textarea.value.length);
  let copied = false;
  try { copied = document.execCommand('copy'); } catch (err) { copied = false; }
  textarea.remove();
  if (!copied) throw new Error('Clipboard copy was not permitted.');
}

function safeFilename(value) {
  const name = String(value || 'mathematics-solution').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
  return name || 'mathematics-solution';
}
function escapeTexText(value) {
  const replacements = { '\\': '\\textbackslash{}', '#': '\\#', '$': '\\$', '%': '\\%', '&': '\\&', '_': '\\_', '{': '\\{', '}': '\\}', '^': '\\textasciicircum{}', '~': '\\textasciitilde{}' };
  return String(value || '').replace(/[\\#$%&_{}^~]/g, (character) => replacements[character]);
}
function texifyText(value) {
  const text = String(value || '');
  const delimiters = /(\$\$[\s\S]*?\$\$|\$[^$\n]+\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\))/g;
  let output = '', position = 0, match;
  while ((match = delimiters.exec(text))) {
    output += escapeTexText(text.slice(position, match.index)).replace(/\n/g, '\\par\n');
    const token = match[0];
    if (token.startsWith('$$')) output += `\\[\n${token.slice(2, -2)}\n\\]`;
    else if (token.startsWith('$')) output += `\\(${token.slice(1, -1)}\\)`;
    else output += token;
    position = delimiters.lastIndex;
  }
  return output + escapeTexText(text.slice(position)).replace(/\n/g, '\\par\n');
}
function texMath(value) {
  const formula = String(value || '').trim();
  if (!formula) return '';
  if (/^(?:\$\$[\s\S]*\$\$|\$[\s\S]*\$|\\\[[\s\S]*\\\]|\\\([\s\S]*\\\))$/.test(formula)) return texifyText(formula);
  return `\\(${formula}\\)`;
}
function solutionTex(data) {
  const sections = [];
  if (Array.isArray(data.solutions) && data.solutions.length) {
    data.solutions.forEach((solution, index) => {
      let section = `\\section*{Question ${index + 1}}\n${texifyText(solution.question)}\n`;
      if (solution.reply) section += `${texifyText(solution.reply)}\n`;
      if (solution.steps && solution.steps.length) {
        section += '\\subsection*{Steps}\n\\begin{enumerate}\n' + solution.steps.map((step) => `\\item \\textbf{${escapeTexText(step.title)}.} ${texifyText(step.explanation)}`).join('\n') + '\n\\end{enumerate}\n';
      }
      if (solution.formulas && solution.formulas.length) section += '\\subsection*{Formulas used}\n\\begin{itemize}\n' + solution.formulas.map((formula) => `\\item ${texMath(formula)}`).join('\n') + '\n\\end{itemize}\n';
      if (solution.answer) section += `\\subsection*{Answer}\n${texifyText(solution.answer)}\n`;
      sections.push(section);
    });
  } else {
    if (data.reply) sections.push(texifyText(data.reply));
    if (data.steps && data.steps.length) sections.push('\\section*{Steps}\n\\begin{enumerate}\n' + data.steps.map((step) => `\\item \\textbf{${escapeTexText(step.title)}.} ${texifyText(step.explanation)}`).join('\n') + '\n\\end{enumerate}');
    if (data.formulas && data.formulas.length) sections.push('\\section*{Formulas used}\n\\begin{itemize}\n' + data.formulas.map((formula) => `\\item ${texMath(formula)}`).join('\n') + '\n\\end{itemize}');
    if (data.answer) sections.push(`\\section*{Answer}\n${texifyText(data.answer)}`);
  }
  if (data.sheet && data.sheet.length) {
    sections.push('\\section*{Formula sheet}\n\\begin{description}\n' + data.sheet.map((row) =>
      `\\item[${escapeTexText(row.name)}] ${texMath(row.formula)} ${texifyText(row.note || '')}`).join('\n') + '\n\\end{description}');
  }
  return `\\documentclass[11pt]{article}
\\usepackage[margin=1in]{geometry}
\\usepackage{amsmath,amssymb,mathtools}
\\begin{document}
\\begin{center}\\Large Engineering Mathematics Solution\\end{center}
${sections.join('\n\n')}
\\end{document}
`;
}
function prepareExportNode(bodyNode, topic) {
  const hadStyle = bodyNode.hasAttribute('style'), oldStyle = bodyNode.getAttribute('style');
  const title = document.createElement('h1');
  title.className = 'export-title';
  title.textContent = topic || 'Engineering Mathematics Solution';
  bodyNode.prepend(title);
  bodyNode.classList.add('exporting');
  Object.entries({ '--text': '#111111', '--muted': '#555555', '--border': '#aaaaaa', '--surface': '#ffffff', '--bg': '#ffffff', '--ans': '#f4f4f4', '--accent': '#111111', '--user': '#ffffff' })
    .forEach(([name, value]) => bodyNode.style.setProperty(name, value));
  bodyNode.style.color = '#111111';
  bodyNode.style.backgroundColor = '#ffffff';
  return () => {
    title.remove();
    bodyNode.classList.remove('exporting');
    if (hadStyle) bodyNode.setAttribute('style', oldStyle);
    else bodyNode.removeAttribute('style');
  };
}
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob), link = document.createElement('a');
  link.href = url; link.download = filename; link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function loadDocxLibrary() {
  if (!docxLibraryPromise) {
    docxLibraryPromise = Promise.all([
      import('https://esm.sh/docx@9.16.2?bundle'),
      import('https://esm.sh/docx@9.16.2/html?bundle')
    ]).then(([docx, html]) => ({ docx, html })).catch((error) => {
      docxLibraryPromise = null;
      throw new Error(`Word export library could not be loaded: ${error.message}`);
    });
  }
  return docxLibraryPromise;
}
async function exportSolution(data, format, button, status, bodyNode) {
  button.disabled = true;
  status.textContent = `Preparing ${format.toUpperCase()}...`;
  const filename = safeFilename(data.topic || 'mathematics-solution');
  let restore;
  try {
    if (format === 'tex') {
      downloadBlob(new Blob([solutionTex(data)], { type: 'application/x-tex;charset=utf-8' }), `${filename}.tex`);
    } else {
      if (format === 'pdf') {
        if (typeof window.html2pdf !== 'function') throw new Error('PDF export library did not load. Check your connection and try again.');
        restore = prepareExportNode(bodyNode, data.topic);
        const worker = window.html2pdf().set({
          margin: 12, filename: `${filename}.pdf`, image: { type: 'jpeg', quality: 0.98 },
          html2canvas: { scale: 2, useCORS: true, backgroundColor: '#ffffff' },
          jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' },
          pagebreak: { mode: ['css', 'legacy'], avoid: ['.steps li', '.multi-solution', '.answer'] }
        }).from(bodyNode).toPdf();
        const pdf = await worker.get('pdf');
        const blob = pdf.output('blob');
        if (!blob || blob.size < 8) throw new Error('The PDF could not be generated.');
        downloadBlob(blob, `${filename}.pdf`);
      } else {
        const { docx, html } = await loadDocxLibrary();
        if (!docx.Document || !docx.Packer || !html.htmlToContent) throw new Error('Word export library did not load correctly.');
        restore = prepareExportNode(bodyNode, data.topic);
        const content = bodyNode.cloneNode(true);
        content.querySelectorAll('.plot').forEach((plot) => plot.remove());
        const children = html.htmlToContent(content.innerHTML);
        const doc = new docx.Document({ sections: [{ children }] });
        const blob = await docx.Packer.toBlob(doc);
        downloadBlob(blob, `${filename}.docx`);
      }
    }
    status.textContent = `${format.toUpperCase()} downloaded.`;
  } catch (error) {
    status.textContent = `${format.toUpperCase()} export failed: ${error.message}`;
  } finally {
    if (restore) restore();
    button.disabled = false;
  }
}

function preparePlot(p) {
  if (!window.math || !p || !Array.isArray(p.expressions)) return null;
  let lo = Number(p.xmin), hi = Number(p.xmax);
  if (!isFinite(lo)) lo = -10;
  if (!isFinite(hi) || hi <= lo) hi = lo + 20;
  const mathjs = window.math;
  const compiled = p.expressions.slice(0, 3).map((source) => {
    try {
      const expression = normalizeExpression(source);
      return { expression, fn: mathjs.compile(expression) };
    } catch (err) {
      return null;
    }
  }).filter(Boolean);
  if (!compiled.length) return null;
  const features = compiled.length === 1 ? plotFeatures(compiled[0].fn, compiled[0].expression, lo, hi) : null;
  return { lo, hi, compiled, features };
}

function drawPlot(el, p, prepared) {
  if (!window.Plotly || !window.math) {
    el.textContent = 'Graphing is unavailable.';
    return;
  }
  const graph = prepared || preparePlot(p);
  if (!graph) {
    el.textContent = 'Could not plot this expression. Use a function of x, for example y = x^2 - 4x + 3.';
    return;
  }
  const { lo, hi, compiled, features } = graph;
  const xs = Array.from({ length: 601 }, (_, i) => lo + (hi - lo) * i / 600);
  const traces = compiled.map(({ expression, fn }) => {
    let validSamples = 0;
    const y = xs.map((x) => {
      try {
        const value = fn.evaluate({ x });
        if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) >= 1e6) return null;
        validSamples++;
        return value;
      } catch (err) {
        return null;
      }
    });
    return validSamples ? { x: xs, y, mode: 'lines', name: expression, line: { width: 2 } } : null;
  }).filter(Boolean);
  if (!traces.length) {
    el.textContent = 'Could not plot this expression because it has no real values in the selected range.';
    return;
  }
  if (features) {
    if (features.roots.length) traces.push({
      x: features.roots, y: features.roots.map(() => 0), mode: 'markers+text',
      text: features.roots.map((x) => `(${formatNumber(x)}, 0)`), textposition: 'bottom center',
      name: 'Roots', showlegend: false, marker: { size: 9, color: '#77766F', line: { color: '#202020', width: 1 } },
      hovertemplate: 'Root: (%{x:.4g}, 0)<extra></extra>'
    });
    if (features.yIntercept !== null) traces.push({
      x: [0], y: [features.yIntercept], mode: 'markers+text', text: ['Y-intercept'],
      textposition: 'top right', name: 'Y-intercept', showlegend: false,
      marker: { size: 9, color: '#77766F', line: { color: '#202020', width: 1 } },
      hovertemplate: 'Y-intercept: (0, %{y:.4g})<extra></extra>'
    });
    if (features.vertex) traces.push({
      x: [features.vertex.x], y: [features.vertex.y], mode: 'markers+text',
      text: [`Vertex (${formatNumber(features.vertex.x)}, ${formatNumber(features.vertex.y)})`],
      textposition: 'top center', name: 'Vertex', showlegend: false,
      marker: { size: 10, symbol: 'diamond', color: '#202020', line: { color: '#E8E1D5', width: 1 } },
      hovertemplate: 'Vertex: (%{x:.4g}, %{y:.4g})<extra></extra>'
    });
  }
  const css = getComputedStyle(document.documentElement);
  const fg = css.getPropertyValue('--text').trim(), grid = css.getPropertyValue('--border').trim();
  const layouts = {
    title: { text: p.title || '', font: { size: 14 } }, margin: { l: 48, r: 16, t: p.title ? 38 : 12, b: 40 },
    colorway: [fg], paper_bgcolor: 'rgba(0,0,0,0)', plot_bgcolor: 'rgba(0,0,0,0)',
    font: { color: fg, family: 'Inter, sans-serif' }, showlegend: compiled.length > 1, legend: { orientation: 'h' },
    hovermode: 'closest',
    xaxis: { title: { text: 'x' }, gridcolor: grid, zerolinecolor: fg, zerolinewidth: 1.5, showline: true, linecolor: grid },
    yaxis: { title: { text: 'y' }, gridcolor: grid, zerolinecolor: fg, zerolinewidth: 1.5, showline: true, linecolor: grid }
  };
  if (features && features.vertex) {
    layouts.shapes = [{ type: 'line', xref: 'x', yref: 'paper', x0: features.vertex.x, x1: features.vertex.x, y0: 0, y1: 1, line: { color: grid, width: 1, dash: 'dot' } }];
  }
  const options = { responsive: true, displaylogo: false, modeBarButtonsToRemove: ['lasso2d', 'select2d', 'autoScale2d'], toImageButtonOptions: { filename: 'graph' } };
  el.setAttribute('aria-label', 'Interactive graph');
  let started = false, rendered = false;
  let observer = null;
  const showError = () => {
    observer?.disconnect();
    el.textContent = 'The graph could not be rendered. Please try again.';
  };
  const renderWhenSized = () => {
    if (!el.isConnected) {
      observer?.disconnect();
      return;
    }
    if (!el.clientWidth || !el.clientHeight) return;
    if (started) {
      if (rendered && window.Plotly.Plots?.resize) {
        Promise.resolve(window.Plotly.Plots.resize(el)).catch(showError);
      }
      return;
    }
    started = true;
    try {
      Promise.resolve(window.Plotly.newPlot(el, traces, layouts, options)).then(() => {
        rendered = true;
        if (el.isConnected && window.Plotly.Plots?.resize) return window.Plotly.Plots.resize(el);
      }).catch(showError);
    } catch (err) {
      showError();
    }
  };
  if (window.ResizeObserver) {
    observer = new ResizeObserver(renderWhenSized);
    observer.observe(el);
  } else {
    let attempts = 0;
    const retry = () => {
      renderWhenSized();
      if (!started && el.isConnected && attempts++ < 20) setTimeout(retry, 50);
    };
    retry();
  }
  requestAnimationFrame(renderWhenSized);
}

function normalizeExpression(value) {
  let expression = String(value || '').trim()
    .replace(/^\$+|\$+$/g, '')
    .replace(/^\\\(|\\\)$/g, '')
    .replace(/^\\\[|\\\]$/g, '')
    .replace(/\\(?:left|right)\b/g, '')
    .replace(/\\(?:,|;|!|quad|qquad)/g, ' ')
    .replace(/\\(?:cdot|times)/g, '*')
    .replace(/\\div/g, '/')
    .replace(/[×·]/g, '*')
    .replace(/÷/g, '/')
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]/g, (digit) => `^${'⁰¹²³⁴⁵⁶⁷⁸⁹'.indexOf(digit)}`)
    .replace(/\\log\s*_\s*\{?\s*(\d+)\s*\}?/g, 'log_$1')
    .replace(/\blog\s*_\s*\{?\s*(\d+)\s*\}?/g, 'log_$1');
  const fractions = /\\(?:d?frac|tfrac)\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g;
  while (fractions.test(expression)) {
    expression = expression.replace(fractions, '(($1)/($2))');
    fractions.lastIndex = 0;
  }
  expression = expression
    .replace(/\\sqrt\s*\{([^{}]*)\}/g, 'sqrt($1)')
    .replace(/\^\s*\{([^{}]+)\}/g, '^($1)')
    .replace(/\\log_\{?(\d+)\}?\s*\(([^()]*)\)/g, (_, base, argument) => base === '10' ? `log10(${argument})` : `log(${argument}, ${base})`)
    .replace(/\blog_\{?(\d+)\}?\s*\(([^()]*)\)/g, (_, base, argument) => base === '10' ? `log10(${argument})` : `log(${argument}, ${base})`)
    .replace(/\\(?:sin|cos|tan|asin|acos|atan|sinh|cosh|tanh|exp|sqrt|abs|log|ln)\b/g, (fn) => fn === '\\ln' ? 'log' : fn.slice(1))
    .replace(/\\pi\b/g, 'pi')
    .replace(/\\e\b/g, 'e')
    .replace(/[{}]/g, (brace) => brace === '{' ? '(' : ')')
    .replace(/\bln\s*\(/g, 'log(')
    .replace(/^\s*(?:y|f\s*\(\s*x\s*\))\s*=\s*/i, '')
    .trim();
  return expression;
}

function formatNumber(n) {
  if (Math.abs(n) < 1e-10) return '0';
  return Number(n.toFixed(4)).toString();
}

function plotFeatures(fn, expression, lo, hi) {
  const mathjs = window.math;
  const evaluate = (x) => {
    try {
      const value = fn.evaluate({ x });
      return typeof value === 'number' && Number.isFinite(value) ? value : null;
    } catch (err) {
      return null;
    }
  };
  const yIntercept = evaluate(0);
  const roots = [];
  const sampleCount = 800;
  const sampleZeroTolerance = Number.EPSILON * 16;
  let scale = 1;
  let previousX = lo, previousY = evaluate(lo);
  if (previousY !== null) scale = Math.max(scale, Math.min(Math.abs(previousY), 1e6));
  const addRoot = (x) => {
    if (!roots.some((root) => Math.abs(root - x) < 1e-5)) roots.push(x);
  };
  for (let i = 1; i <= sampleCount; i++) {
    const x = lo + (hi - lo) * i / sampleCount;
    const y = evaluate(x);
    if (y !== null) scale = Math.max(scale, Math.min(Math.abs(y), 1e6));
    if (previousY !== null && Math.abs(previousY) <= sampleZeroTolerance * scale) addRoot(previousX);
    if (previousY !== null && y !== null && previousY * y < 0) {
      let a = previousX, b = x, fa = previousY;
      let validBracket = true;
      for (let j = 0; j < 50; j++) {
        const mid = (a + b) / 2, fm = evaluate(mid);
        if (fm === null || Math.abs(fm) > 1e8) { validBracket = false; break; }
        if (Math.abs(fm) < 1e-10) { a = b = mid; break; }
        if (fa * fm < 0) b = mid;
        else { a = mid; fa = fm; }
      }
      if (validBracket) addRoot((a + b) / 2);
    }
    previousX = x;
    previousY = y;
  }
  if (previousY !== null && Math.abs(previousY) <= sampleZeroTolerance * scale) addRoot(hi);
  const features = { roots: roots.sort((a, b) => a - b), yIntercept, vertex: null };
  try {
    const firstNode = mathjs.derivative(expression, 'x');
    const first = firstNode.compile();
    const derivativeAt = (x) => {
      try {
        const value = first.evaluate({ x });
        return typeof value === 'number' && Number.isFinite(value) ? value : null;
      } catch (err) {
        return null;
      }
    };
    const rootTolerance = 1e-12 * scale;
    let previousDerivativeX = lo;
    let previousDerivative = derivativeAt(lo);
    for (let i = 1; i <= sampleCount; i++) {
      const x = lo + (hi - lo) * i / sampleCount;
      const derivative = derivativeAt(x);
      if (previousDerivative !== null && derivative !== null && previousDerivative * derivative < 0) {
        let a = previousDerivativeX, b = x, fa = previousDerivative;
        let validBracket = true;
        for (let j = 0; j < 50; j++) {
          const mid = (a + b) / 2, fm = derivativeAt(mid);
          if (fm === null) { validBracket = false; break; }
          if (Math.abs(fm) < 1e-10) { a = b = mid; break; }
          if (fa * fm < 0) b = mid;
          else { a = mid; fa = fm; }
        }
        if (validBracket) {
          const criticalPoint = (a + b) / 2, value = evaluate(criticalPoint);
          if (value !== null && Math.abs(value) <= rootTolerance) addRoot(criticalPoint);
        }
      }
      previousDerivativeX = x;
      previousDerivative = derivative;
    }
    const second = mathjs.derivative(firstNode, 'x').compile();
    const curvature = second.evaluate({ x: 0 });
    const secondValues = [-2.7, -0.8, 0.6, 1.9, 3.4].map((x) => second.evaluate({ x }));
    const constantSecond = typeof curvature === 'number' && Number.isFinite(curvature) &&
      secondValues.every((value) => typeof value === 'number' && Math.abs(value - curvature) <= 1e-7 * Math.max(1, Math.abs(curvature)));
    if (constantSecond && Math.abs(curvature) > 1e-8) {
      const slope = first.evaluate({ x: 0 });
      const x = -slope / curvature, y = evaluate(x);
      if (Number.isFinite(x) && y !== null) {
        features.vertex = { x, y };
        if (Math.abs(y) <= rootTolerance) addRoot(x);
      }
    }
    features.roots.sort((a, b) => a - b);
  } catch (err) {}
  return features;
}

function plotDetails(features) {
  if (!features) return '';
  const details = [];
  if (features.roots.length) details.push(`Roots: ${features.roots.map((x) => `(${formatNumber(x)}, 0)`).join(' and ')}`);
  if (features.vertex) {
    details.push(`Vertex: (${formatNumber(features.vertex.x)}, ${formatNumber(features.vertex.y)})`);
    details.push(`Axis of symmetry: x = ${formatNumber(features.vertex.x)}`);
  }
  if (features.yIntercept !== null) details.push(`Y-intercept: (0, ${formatNumber(features.yIntercept)})`);
  return details.join(' · ');
}

function buildA(m, last) {
  const d = m.data || {}, e = document.createElement('div');
  e.className = 'msg a';
  const b = document.createElement('div');
  b.className = 'body' + (FRESH.delete(m) ? ' reveal' : '');
  let h = md(d.reply);
  if (Array.isArray(d.solutions) && d.solutions.length) {
    h += d.solutions.map((solution, index) => {
      let section = `<section class="multi-solution"><h4>Question ${index + 1}</h4>${md(solution.question)}`;
      if (solution.reply) section += md(solution.reply);
      if (solution.steps && solution.steps.length) section += '<h4>Steps</h4><ol class="steps">' + solution.steps.map((s) => `<li><strong>${esc(s.title || '')}</strong>${md(s.explanation)}</li>`).join('') + '</ol>';
      if (solution.formulas && solution.formulas.length) section += '<h4>Formulas used</h4><ul>' + solution.formulas.map((f) => `<li>${formulaMarkup(f)}</li>`).join('') + '</ul>';
      if (solution.answer) section += `<h4>Answer</h4><div class="answer">${md(solution.answer)}</div>`;
      return section + '</section>';
    }).join('');
  } else {
    if (d.steps && d.steps.length) h += '<h4>Steps</h4><ol class="steps">' + d.steps.map((s) => `<li><strong>${esc(s.title || '')}</strong>${md(s.explanation)}</li>`).join('') + '</ol>';
    if (d.formulas && d.formulas.length) h += '<h4>Formulas used</h4><ul>' + d.formulas.map((f) => `<li>${formulaMarkup(f)}</li>`).join('') + '</ul>';
    if (d.answer) h += `<h4>Answer</h4><div class="answer">${md(d.answer)}</div>`;
  }
  if (d.sheet && d.sheet.length) h += '<h4>Formula sheet</h4><div class="tw"><table><tr><th>Name</th><th>Formula</th><th>Explanation</th></tr>' + d.sheet.map((r) => {
    return `<tr><td>${esc(r.name || '')}</td><td>${formulaMarkup(r.formula)}</td><td>${markdownMath(r.note || r.explanation || '')}</td></tr>`;
  }).join('') + '</table></div>';
  b.innerHTML = h;
  if (d.plot) {
    const p = document.createElement('div'); p.className = 'plot'; b.appendChild(p);
    const prepared = preparePlot(d.plot);
    PLOTS.push([p, d.plot, prepared]);
    const details = plotDetails(prepared && prepared.features);
    if (details) {
      const info = document.createElement('div'); info.className = 'plot-info';
      info.textContent = details; b.appendChild(info);
    }
  }
  [...b.children].forEach((c, i) => c.style.setProperty('--i', i));
  e.appendChild(b);
  const a = document.createElement('div');
  a.className = 'acts';
  const cp = document.createElement('button');
  cp.innerHTML = I.copy; cp.title = 'Copy'; cp.setAttribute('aria-label', 'Copy answer');
    cp.onclick = async () => {
      const text = plain(d);
      const status = e.querySelector('.copy-status');
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(text);
        } else {
          fallbackCopy(text);
        }
        cp.classList.add('ok');
        if (status) status.textContent = 'Copied';
        cp.title = 'Copied';
        cp.setAttribute('aria-label', 'Copied answer');
      } catch (err) {
        try {
          fallbackCopy(text);
          cp.classList.add('ok');
          if (status) status.textContent = 'Copied';
          cp.title = 'Copied';
          cp.setAttribute('aria-label', 'Copied answer');
        } catch (fallbackError) {
          if (status) status.textContent = 'Copy failed';
          cp.title = 'Copy failed';
          cp.setAttribute('aria-label', 'Copy failed');
        }
      }
      setTimeout(() => {
        cp.classList.remove('ok');
        cp.title = 'Copy';
        cp.setAttribute('aria-label', 'Copy answer');
        if (status) status.textContent = '';
      }, 1800);
    };
  a.appendChild(cp);
    const copyStatus = document.createElement('span');
    copyStatus.className = 'copy-status';
    copyStatus.setAttribute('role', 'status');
    a.appendChild(copyStatus);
  const exportStatus = document.createElement('span');
  exportStatus.className = 'export-status';
  exportStatus.setAttribute('role', 'status');
  [['PDF', 'pdf'], ['Word', 'docx'], ['LaTeX', 'tex']].forEach(([label, format]) => {
    const button = document.createElement('button');
    button.className = 'export-btn';
    button.textContent = label;
    button.title = `Download solution as ${label}`;
    button.setAttribute('aria-label', `Download solution as ${label}`);
    button.onclick = () => exportSolution(d, format, button, exportStatus, b);
    a.appendChild(button);
  });
  a.appendChild(exportStatus);
  if (last) {
    const rg = document.createElement('button');
    rg.innerHTML = I.redo; rg.title = 'Regenerate'; rg.setAttribute('aria-label', 'Regenerate answer');
    rg.onclick = regen; a.appendChild(rg);
  }
  e.appendChild(a);
  return e;
}

async function deleteConversationOnServer(id) {
  const pendingWrite = pendingConversationWrites.get(id);
  if (pendingWrite) await pendingWrite.catch(() => {});
  try {
    await api('DELETE', '/api/v1/conversations/' + id);
  } catch (error) {
    if (error.status !== 404 && error.code !== 'NOT_FOUND') throw error;
  }
}
async function deleteConversation(session) {
  if (!window.confirm(`Delete "${session.title}"? This cannot be undone.`)) return;
  deletedSessionIds.add(session.id);
  S.sessions = S.sessions.filter((item) => item.id !== session.id);
  if (S.cur === session.id) setCurrentSession(null);
  persistHistory();
  render();
  try {
    await deleteConversationOnServer(session.id);
    deletedSessionIds.delete(session.id);
    persistHistory();
  } catch (error) {
    setHistoryStatus('This chat is hidden here, but its server copy could not be deleted. Deletion will retry on your next visit.');
  }
}
async function clearAllConversations() {
  if (!window.confirm('Delete all saved conversations? This cannot be undone.')) return;
  await historyLoadPromise;
  const ids = S.sessions.map((session) => session.id);
  ids.forEach((id) => deletedSessionIds.add(id));
  S.sessions = [];
  setCurrentSession(null);
  persistHistory();
  $('#menu').hidden = true;
  render();
  const results = await Promise.allSettled(ids.map((id) => deleteConversationOnServer(id)));
  results.forEach((result, index) => {
    if (result.status === 'fulfilled') deletedSessionIds.delete(ids[index]);
  });
  persistHistory();
  if (results.some((result) => result.status === 'rejected')) {
    setHistoryStatus('History was cleared here, but some server copies could not be deleted. Deletion will retry on your next visit.');
  }
}
async function retryPendingConversationDeletes() {
  const ids = [...deletedSessionIds];
  const results = await Promise.allSettled(ids.map((id) => deleteConversationOnServer(id)));
  results.forEach((result, index) => {
    if (result.status === 'fulfilled') deletedSessionIds.delete(ids[index]);
  });
  persistHistory();
  if (results.some((result) => result.status === 'rejected')) {
    setHistoryStatus('Some deleted chats could not yet be removed from the server. They remain hidden and will retry.');
  }
}
function renderList() {
  const l = $('#list');
  l.textContent = '';
  S.sessions.forEach((s) => {
    const row = document.createElement('div');
    row.className = 'row' + (s.id === S.cur ? ' on' : '');
    const t = document.createElement('button');
    s.title = conversationTitle(s.messages);
    t.className = 'ti';
    const title = document.createElement('span');
    title.className = 'history-title';
    title.textContent = s.title;
    t.appendChild(title);
    t.title = s.title;
    t.onclick = () => { setView('chat'); setCurrentSession(s.id); ERR = null; if (small()) $('#app').classList.add('collapsed'); render(); };
    const d = document.createElement('button');
    d.className = 'del'; d.innerHTML = I.x; d.setAttribute('aria-label', 'Delete chat');
    d.title = `Delete "${s.title}"`;
    d.onclick = () => { void deleteConversation(s); };
    row.append(t, d); l.appendChild(row);
  });
  if (!l.children.length) { const p = document.createElement('p'); p.className = 'empty'; p.textContent = 'No chats yet'; l.appendChild(p); }
  math(l);
}

function render() {
  const s = cur(), msgs = s ? s.messages : [], box = $('#msgs');
  $('#welcome').hidden = msgs.length > 0;
  box.textContent = '';
  msgs.forEach((m, i) => {
    if (m.role === 'user') {
      const e = document.createElement('div'), d = document.createElement('div');
      e.className = 'msg u'; d.innerHTML = markdownMath(m.text);
      const image = m.image || MESSAGE_IMAGES.get(m);
      if (image) {
        const preview = document.createElement('img');
        preview.className = 'user-image';
        preview.alt = image.name ? `Attached image: ${image.name}` : 'Attached mathematical question';
        preview.src = `data:${image.mimeType};base64,${image.data}`;
        d.appendChild(preview);
      }
      e.appendChild(d); box.appendChild(e);
    } else box.appendChild(buildA(m, i === msgs.length - 1 && !busy));
  });
  if (busy) {
    const t = document.createElement('div');
    t.className = 'think'; t.innerHTML = '<span class="dots"><i></i><i></i><i></i></span>Thinking';
    box.appendChild(t);
  }
  if (ERR) {
    const e = document.createElement('div');
    e.className = 'err'; e.textContent = ERR.msg;
    if (ERR.text) { const r = document.createElement('button'); r.textContent = 'Retry'; r.onclick = () => { const { text, image } = ERR; ERR = null; ask(text, true, image); }; e.appendChild(r); }
    box.appendChild(e);
  }
  math(box);
  PLOTS.splice(0).forEach(([el, p, prepared]) => drawPlot(el, p, prepared));
  renderList();
  sync();
  requestAnimationFrame(() => $('#thread').scrollTo({ top: $('#thread').scrollHeight, behavior: 'smooth' }));
}

function sync() {
  const message = syncComposerSource();
  const incompleteMath = getComposerMathFields().some(isIncompleteMathField);
  const composerError = $('#composerError');
  composerError.textContent = incompleteMath ? 'Complete the empty parts of each equation before sending.' : '';
  composerError.hidden = !incompleteMath;
  const send = $('#send');
  send.innerHTML = busy ? I.stop : I.send;
  send.setAttribute('aria-label', busy ? 'Stop' : 'Send');
  send.disabled = !busy && ((!message.trim() && !attachment) || incompleteMath);
}

const opt = (k) => document.querySelector(`[data-opt="${k}"]`).getAttribute('aria-pressed') === 'true';

async function ask(text, redo, image) {
  text = (text || '').trim();
  if (busy || (!text && !image)) return;
  if (!text && image) text = 'Please read and solve the mathematical question shown in the attached image.';
  let s = cur();
  if (!s) {
    s = { id: newConversationId(), title: 'Math question', category: '', messages: [], updated: Date.now() };
    S.sessions.unshift(s); S.cur = s.id;
    setCurrentSession(s.id);
  }
  let userMessage;
  if (!redo) {
    userMessage = { role: 'user', text };
    if (image) {
      userMessage.image = normalizeImage(image);
      MESSAGE_IMAGES.set(userMessage, image);
    }
    s.messages.push(userMessage);
  } else {
    userMessage = s.messages.at(-1);
    image = image || (userMessage && (userMessage.image || MESSAGE_IMAGES.get(userMessage)));
    if (image && userMessage) {
      userMessage.image = normalizeImage(image);
      MESSAGE_IMAGES.set(userMessage, image);
    }
  }
  s.title = conversationTitle(s.messages);
  s.updated = Math.max(Date.now(), Number(s.updated || 0) + 1);
  persistHistory();
  ERR = null; busy = true; ctrl = new AbortController();
  render();
  try {
    if (!key) key = (await (await fetch('/api/config', { signal: ctrl.signal })).json()).demoKey;
    const history = s.messages.slice(0, -1).slice(-6).map((m) => ({ role: m.role, text: m.role === 'user' ? m.text : plain(m.data).slice(0, 600) }));
    const r = await fetch('/api/v1/chat', {
      method: 'POST', signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', 'x-api-key': key },
      body: JSON.stringify({ message: text, history, image: image ? { mimeType: image.mimeType, data: image.data } : undefined,
        options: { steps: opt('steps'), plot: opt('plot'), sheet: opt('sheet') } })
    });
    const j = await r.json();
    if (!r.ok) throw new Error((j.error && j.error.message) || 'Request failed.');
    const m = { role: 'assistant', data: j.result };
    FRESH.add(m); s.messages.push(m);
    if (j.result.category && (j.result.category !== 'other' || !s.category)) s.category = j.result.category;
    save(s);
  } catch (e) {
    ERR = e.name === 'AbortError' ? { msg: 'Stopped.' } : { msg: e.message === 'Failed to fetch' ? 'Could not reach the server.' : e.message, text, image };
    save(s);
  } finally { busy = false; ctrl = null; render(); }
}

function regen() {
  const s = cur();
  if (!s || busy) return;
  if (s.messages.length && s.messages[s.messages.length - 1].role === 'assistant') s.messages.pop();
  const u = s.messages[s.messages.length - 1];
  if (u && u.role === 'user') ask(u.text, true, u.image || MESSAGE_IMAGES.get(u));
}

function submit() {
  const t = syncComposerSource();
  const image = attachment;
  if (getComposerMathFields().some(isIncompleteMathField)) {
    sync();
    return;
  }
  if (!t.trim() && !image) return;
  $('#composerEditor').replaceChildren();
  $('#in').value = '';
  composerRange = null;
  pendingMathfield = null;
  pendingMathfieldActions = [];
  selectedMathField = null;
  editorUndoStack.length = 0;
  editorRedoStack.length = 0;
  grow();
  refreshEquationList();
  updateEditorHistoryControls();
  if (image) clearAttachment();
  ask(t.trim() || 'Please read and solve the mathematical question shown in the attached image.', false, image);
}
function grow() { const t = $('#composerEditor'); t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 200) + 'px'; sync(); }

function setUploadError(message) {
  const error = $('#uploadError');
  error.textContent = message || '';
  error.hidden = !message;
}
function clearAttachment() {
  attachment = null;
  $('#uploadPreview').hidden = true;
  $('#uploadThumb').removeAttribute('src');
  $('#uploadName').textContent = '';
  $('#imageInput').value = '';
  sync();
}
function readDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('Could not read the selected image.'));
    reader.onerror = () => reject(new Error('Could not read the selected image.'));
    reader.readAsDataURL(file);
  });
}
async function selectImage(file) {
  setUploadError('');
  if (file.size > 3 * 1024 * 1024) {
    setUploadError('Choose an image no larger than 3 MB.');
    return;
  }
  if (!file.size) {
    setUploadError('The selected image is empty.');
    return;
  }
  try {
    const bytes = new Uint8Array(await file.slice(0, 24).arrayBuffer());
    const tail = new Uint8Array(await file.slice(-8).arrayBuffer());
    const png = bytes.length >= 24 && [137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => bytes[i] === v) &&
      String.fromCharCode(...bytes.slice(12, 16)) === 'IHDR' && String.fromCharCode(...tail.slice(0, 4)) === 'IEND';
    const jpeg = bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 &&
      tail.length >= 2 && tail[tail.length - 2] === 255 && tail[tail.length - 1] === 217;
    const mimeType = png ? 'image/png' : jpeg ? 'image/jpeg' : '';
    const typeMatches = !file.type || file.type === mimeType || (mimeType === 'image/jpeg' && file.type === 'image/jpg');
    if (!mimeType || !typeMatches) {
      setUploadError('Choose a valid PNG or JPEG image.');
      return;
    }
    const dataUrl = await readDataUrl(file);
    const data = dataUrl.slice(dataUrl.indexOf(',') + 1);
    attachment = { mimeType, data, name: file.name || 'mathematics-image' };
    $('#uploadThumb').src = dataUrl;
    $('#uploadName').textContent = attachment.name;
    $('#uploadPreview').hidden = false;
    sync();
  } catch (error) {
    setUploadError(error.message);
  }
}
let composerRange = null;
let pendingMathfield = null;
let pendingMathfieldActions = [];
let selectedMathField = null;
let nextEquationId = 0;
const editorUndoStack = [], editorRedoStack = [];
function getComposerMathFields() { return [...$('#composerEditor').querySelectorAll('math-field')]; }
function snapshotEditorNode(node) {
  if (node.nodeType === Node.TEXT_NODE) return { kind: 'text', value: node.nodeValue || '' };
  if (node.nodeType !== Node.ELEMENT_NODE) return null;
  if (node.matches('math-field')) return { kind: 'math', value: node.value, id: node.dataset.equationId };
  if (node.tagName === 'BR') return { kind: 'br' };
  return {
    kind: 'element',
    tag: ['DIV', 'P', 'SPAN'].includes(node.tagName) ? node.tagName : 'SPAN',
    className: node.className || '',
    children: [...node.childNodes].map(snapshotEditorNode).filter(Boolean)
  };
}
function captureEditorState() {
  return JSON.stringify({
    nodes: [...$('#composerEditor').childNodes].map(snapshotEditorNode).filter(Boolean),
    matrix: {
      rows: matrixShape.rows,
      cols: matrixShape.cols,
      values: matrixShape.values.map((row) => row.slice())
    }
  });
}
function createMathField(value = '', id = '') {
  const field = document.createElement('math-field');
  field.classList.add('inline-math-field');
  field.tabIndex = 0;
  field.setAttribute('aria-label', 'Editable mathematical expression');
  field.dataset.equationId = id || `equation-${++nextEquationId}`;
  const existingId = Number(/-(\d+)$/.exec(field.dataset.equationId)?.[1]);
  if (existingId) nextEquationId = Math.max(nextEquationId, existingId);
  field.value = value;
  field.addEventListener('input', updateComposer);
  field.addEventListener('change', updateComposer);
  field.addEventListener('focus', () => {
    selectedMathField = field;
    forwardPendingMathfieldInput(field);
    refreshEquationList();
  });
  return field;
}
function refreshEquationList() {
  const list = $('#equationList');
  if (!list) return;
  list.replaceChildren();
  const fields = getComposerMathFields();
  if (!fields.length) {
    const empty = document.createElement('span');
    empty.className = 'equation-empty';
    empty.textContent = 'No equations yet. Add one or insert a calculator key.';
    list.appendChild(empty);
    return;
  }
  fields.forEach((field, index) => {
    const item = document.createElement('div');
    item.className = 'equation-item';
    item.setAttribute('role', 'listitem');
    const select = document.createElement('button');
    select.type = 'button';
    select.textContent = `Equation ${index + 1}`;
    select.title = `Select and edit equation ${index + 1}`;
    select.setAttribute('aria-pressed', String(field === selectedMathField));
    select.onclick = () => {
      selectedMathField = field;
      field.focus();
      setEditorStatus(`Equation ${index + 1} selected.`);
    };
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = 'Delete';
    remove.title = `Delete equation ${index + 1}`;
    remove.setAttribute('aria-label', `Delete equation ${index + 1}`);
    remove.onclick = () => deleteMathField(field);
    item.append(select, remove);
    list.appendChild(item);
  });
}
function updateEditorHistoryControls() {
  const state = captureEditorState();
  $('#undoEquation').disabled = !editorUndoStack.length || editorUndoStack.at(-1) === state;
  $('#redoEquation').disabled = !editorRedoStack.length || editorRedoStack.at(-1) === state;
}
function recordEditorUndo() {
  const state = captureEditorState();
  if (editorUndoStack.at(-1) !== state) editorUndoStack.push(state);
  if (editorUndoStack.length > 80) editorUndoStack.shift();
  editorRedoStack.length = 0;
  updateEditorHistoryControls();
}
function renderEditorNode(snapshot) {
  if (snapshot.kind === 'text') return document.createTextNode(snapshot.value);
  if (snapshot.kind === 'math') return createMathField(snapshot.value, snapshot.id);
  if (snapshot.kind === 'br') return document.createElement('br');
  const node = document.createElement(snapshot.tag);
  node.className = snapshot.className;
  snapshot.children.forEach((child) => node.appendChild(renderEditorNode(child)));
  return node;
}
function restoreEditorState(state) {
  const snapshot = JSON.parse(state);
  pendingMathfield = null;
  pendingMathfieldActions = [];
  selectedMathField = null;
  $('#composerEditor').replaceChildren(...snapshot.nodes.map(renderEditorNode));
  if (snapshot.matrix) {
    matrixShape = snapshot.matrix;
    $('#matrixRows').value = String(matrixShape.rows);
    $('#matrixCols').value = String(matrixShape.cols);
    renderMatrix(matrixShape.rows, matrixShape.cols);
  }
  selectedMathField = getComposerMathFields().at(-1) || null;
  updateComposer();
}
function undoEditor() {
  const current = captureEditorState(), previous = editorUndoStack.pop();
  if (!previous || previous === current) {
    setEditorStatus('Nothing to undo.');
    updateEditorHistoryControls();
    return;
  }
  editorRedoStack.push(current);
  restoreEditorState(previous);
  setEditorStatus('Last edit undone.');
}
function redoEditor() {
  const current = captureEditorState(), next = editorRedoStack.pop();
  if (!next || next === current) {
    setEditorStatus('Nothing to redo.');
    updateEditorHistoryControls();
    return;
  }
  editorUndoStack.push(current);
  restoreEditorState(next);
  setEditorStatus('Edit restored.');
}
function setEditorStatus(message) { $('#editorStatus').textContent = message; }
function isIncompleteMathField(field) {
  const latex = String(field.value || '');
  return !latex.trim() || /\{\s*\}|\\placeholder(?:\[[^\]]*\])?\s*\{\s*\}/.test(latex) ||
    (Array.isArray(field.errors) && field.errors.length > 0);
}
function serializeComposerNode(node, root) {
  if (node.nodeType === Node.TEXT_NODE) return node.nodeValue || '';
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  if (node.matches('math-field')) return node.value ? `$${node.value}$` : '';
  if (node.tagName === 'BR') return '\n';
  let content = [...node.childNodes].map((child) => serializeComposerNode(child, root)).join('');
  if (node !== root && /^(DIV|P)$/.test(node.tagName) && !content.endsWith('\n')) content += '\n';
  return content;
}
function syncComposerSource() {
  const editor = $('#composerEditor');
  const source = serializeComposerNode(editor, editor).replace(/\u00a0/g, ' ');
  $('#in').value = source;
  return source;
}
function rememberComposerRange() {
  const editor = $('#composerEditor'), selection = window.getSelection();
  if (!selection || !selection.rangeCount) return;
  const range = selection.getRangeAt(0);
  const within = (node) => node === editor || editor.contains(node);
  if (within(range.startContainer) && within(range.endContainer)) composerRange = range.cloneRange();
}
function getComposerRange() {
  const editor = $('#composerEditor'), selection = window.getSelection();
  if (selection && selection.rangeCount) {
    const range = selection.getRangeAt(0);
    const within = (node) => node === editor || editor.contains(node);
    if (within(range.startContainer) && within(range.endContainer)) return range.cloneRange();
  }
  if (composerRange && editor.contains(composerRange.startContainer) &&
      editor.contains(composerRange.endContainer)) return composerRange.cloneRange();
  const range = document.createRange();
  range.selectNodeContents(editor);
  range.collapse(false);
  return range;
}
function activeComposerMathField() {
  const active = document.activeElement;
  return active?.matches?.('math-field') && $('#composerEditor').contains(active) ? active : null;
}
function forwardPendingMathfieldInput(field) {
  if (pendingMathfield !== field) return;
  pendingMathfield = null;
  const actions = pendingMathfieldActions;
  pendingMathfieldActions = [];
  actions.forEach((action) => field.executeCommand(['insert', action.value, ...(action.kind === 'latex' ? [{ selectionMode: 'placeholder' }] : [])]));
}
function updateComposer() {
  syncComposerSource();
  grow();
  updateMathPreview();
  $('#calculatorResult').hidden = true;
  rememberComposerRange();
  refreshEquationList();
  updateEditorHistoryControls();
}
function insertAtCursor(value) {
  if (!window.customElements?.get('math-field')) {
    $('#composerError').textContent = 'The visual math editor is unavailable. Reload the page and try again.';
    $('#composerError').hidden = false;
    return;
  }
  const editableLatex = value.replace(/\{\}/g, '{\\placeholder{}}');
  const activeField = activeComposerMathField();
  const targetField = activeField || (pendingMathfield?.isConnected ? pendingMathfield : null) ||
    (selectedMathField?.isConnected ? selectedMathField : null);
  if (targetField) {
    recordEditorUndo();
    if (activeField) targetField.executeCommand(['insert', editableLatex, { selectionMode: 'placeholder' }]);
    else {
      if (pendingMathfield !== targetField) {
        pendingMathfield = targetField;
        pendingMathfieldActions = [];
      }
      pendingMathfieldActions.push({ kind: 'latex', value: editableLatex });
      targetField.focus();
    }
    selectedMathField = targetField;
    updateComposer();
    return;
  }
  const editor = $('#composerEditor'), range = getComposerRange();
  const selectedText = range.toString();
  recordEditorUndo();
  range.deleteContents();
  const field = createMathField(selectedText ? selectedText + editableLatex : '');
  pendingMathfield = field;
  pendingMathfieldActions = [];
  range.insertNode(field);
  const spacer = document.createTextNode(' ');
  field.after(spacer);
  const afterField = document.createRange();
  afterField.setStartAfter(spacer);
  afterField.collapse(true);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(afterField);
  composerRange = afterField.cloneRange();
  if (selectedText) field.executeCommand('moveToNextPlaceholder');
  else field.executeCommand(['insert', editableLatex, { selectionMode: 'placeholder' }]);
  selectedMathField = field;
  field.focus();
  requestAnimationFrame(() => { if (editor.contains(field)) field.focus(); });
  updateComposer();
}
let matrixShape = { rows: 2, cols: 2, values: [['0', '0'], ['0', '0']] };
function renderMatrix(rows, cols) {
  const old = matrixShape.values, grid = $('#matrixGrid');
  matrixShape = {
    rows, cols,
    values: Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => old[r]?.[c] ?? '0'))
  };
  grid.textContent = '';
  grid.style.gridTemplateColumns = `repeat(${cols}, minmax(46px, 1fr))`;
  matrixShape.values.forEach((row, r) => row.forEach((value, c) => {
    const input = document.createElement('input');
    input.type = 'text';
    input.maxLength = 50;
    input.value = value;
    input.placeholder = `a${r + 1}${c + 1}`;
    input.setAttribute('aria-label', `Matrix row ${r + 1}, column ${c + 1}`);
    input.addEventListener('beforeinput', recordEditorUndo);
    input.addEventListener('input', () => {
      matrixShape.values[r][c] = input.value;
      $('#calculatorResult').hidden = true;
      updateMathPreview();
      updateEditorHistoryControls();
    });
    grid.appendChild(input);
  }));
}
function matrixExpression(determinant) {
  const error = $('#matrixError');
  error.hidden = true;
  if (determinant && matrixShape.rows !== matrixShape.cols) {
    error.textContent = 'A determinant requires a square matrix.';
    error.hidden = false;
    return '';
  }
  if (matrixShape.values.some((row) => row.some((value) => !value.trim()))) {
    error.textContent = 'Fill every matrix cell before inserting it.';
    error.hidden = false;
    return '';
  }
  const rows = matrixShape.values.map((row) => row.map((value) => value.trim()).join(' & ')).join(' \\\\ ');
  const environment = determinant ? 'vmatrix' : 'bmatrix';
  return `\\begin{${environment}}${rows}\\end{${environment}}`;
}
function addEquation() {
  const unfinished = getComposerMathFields().find(isIncompleteMathField);
  if (unfinished) {
    selectedMathField = unfinished;
    unfinished.focus();
    setEditorStatus('Complete the current equation before adding another.');
    return;
  }
  recordEditorUndo();
  const field = createMathField('\\placeholder{}');
  const row = document.createElement('div');
  row.className = 'composer-equation';
  row.appendChild(field);
  $('#composerEditor').appendChild(row);
  pendingMathfield = field;
  pendingMathfieldActions = [];
  selectedMathField = field;
  field.focus();
  updateComposer();
  setEditorStatus('Equation added. Enter a value or choose a calculator key.');
}
function deleteMathField(field) {
  if (!field?.isConnected) return;
  recordEditorUndo();
  if (pendingMathfield === field) {
    pendingMathfield = null;
    pendingMathfieldActions = [];
  }
  const equationRow = field.closest('.composer-equation');
  if (equationRow) equationRow.remove();
  else {
    const spacer = field.nextSibling;
    field.remove();
    if (spacer?.nodeType === Node.TEXT_NODE && /^\s$/.test(spacer.nodeValue || '')) spacer.remove();
  }
  if (selectedMathField === field) selectedMathField = getComposerMathFields().at(-1) || null;
  updateComposer();
  setEditorStatus('Equation deleted. Use Undo to restore it.');
}
function clearWorkspace(resetMatrix = false) {
  const hasContent = Boolean(syncComposerSource().trim() || attachment);
  if (hasContent && !window.confirm('Clear all unsent text, equations, and image attachments?')) return;
  recordEditorUndo();
  $('#composerEditor').replaceChildren();
  pendingMathfield = null;
  pendingMathfieldActions = [];
  selectedMathField = null;
  if (attachment) clearAttachment();
  if (resetMatrix) {
    matrixShape = { rows: 2, cols: 2, values: [['0', '0'], ['0', '0']] };
    $('#matrixRows').value = '2';
    $('#matrixCols').value = '2';
    renderMatrix(2, 2);
  }
  $('#calculatorResult').hidden = true;
  $('#calculatorResult').textContent = '';
  $('#composerError').hidden = true;
  updateComposer();
  setEditorStatus(resetMatrix ? 'Workspace reset.' : 'Workspace cleared.');
}
function splitMathTopLevel(source, delimiter) {
  const parts = [];
  let depth = 0, start = 0;
  for (let index = 0; index < source.length; index++) {
    if (source[index] === '(' || source[index] === '[') depth++;
    else if (source[index] === ')' || source[index] === ']') depth--;
    else if (source[index] === delimiter && depth === 0) {
      parts.push(source.slice(start, index).trim());
      start = index + 1;
    }
  }
  parts.push(source.slice(start).trim());
  return parts;
}
function matrixTupleToArray(source) {
  const outer = source.trim();
  if (!outer.startsWith('(') || !outer.endsWith(')')) throw new Error('Could not read the determinant matrix.');
  const rows = splitMathTopLevel(outer.slice(1, -1), ',').map((row) => {
    const tuple = row.trim();
    if (!tuple.startsWith('(') || !tuple.endsWith(')')) throw new Error('Could not read the determinant matrix.');
    return `[${splitMathTopLevel(tuple.slice(1, -1), ',').join(',')}]`;
  });
  return `[${rows.join(',')}]`;
}
function evaluateMathField(field) {
  if (!field || isIncompleteMathField(field)) {
    setEditorStatus('Complete an equation before evaluating it.');
    return;
  }
  if (!window.math || typeof field.getValue !== 'function') {
    setEditorStatus('The calculator is unavailable. Try reloading the page.');
    return;
  }
  try {
    const expression = normalizeMathFieldExpression(field);
    const allowed = new Set(['pi', 'e', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'sqrt', 'abs', 'log', 'exp', 'det']);
    const names = expression.match(/\b[A-Za-z_][A-Za-z0-9_]*\b/g) || [];
    if (!/^[\dA-Za-z_+\-*/^!().,\[\]\s]+$/.test(expression) || names.some((name) => !allowed.has(name))) {
      throw new Error('This expression needs variables or symbolic calculus; use Send to ask your tutor.');
    }
    const result = window.math.evaluate(expression);
    if (typeof result === 'function') throw new Error('Enter a complete numeric expression.');
    $('#calculatorResult').textContent = `Result: ${window.math.format(result, { precision: 12 })}`;
    $('#calculatorResult').hidden = false;
    setEditorStatus('Expression evaluated in radians.');
  } catch (error) {
    $('#calculatorResult').textContent = error.message || 'This expression could not be evaluated.';
    $('#calculatorResult').hidden = false;
    setEditorStatus('Calculator could not evaluate this expression.');
  }
}
function normalizeMathFieldExpression(field) {
  let expression = String(field.getValue('ascii-math') || '').trim();
  const matrixEnvironment = /\\begin\{(v|b)matrix\}/.exec(field.value || '');
  if (matrixEnvironment) {
    const matrix = matrixTupleToArray(expression);
    expression = matrixEnvironment[1] === 'v' ? `det(${matrix})` : matrix;
  }
  return expression
    .replace(/[−–]/g, '-')
    .replace(/[×∗]/g, '*')
    .replace(/÷/g, '/')
    .replace(/\s*-\s*:/g, '/')
    .replace(/\bln\b/gi, 'log')
    .replace(/\barcsin\b/gi, 'asin')
    .replace(/\barccos\b/gi, 'acos')
    .replace(/\barctan\b/gi, 'atan')
    .replace(/\blog\s*_\s*\((\d+(?:\.\d+)?)\)\s*\(([^()]*)\)/g, 'log($2,$1)');
}
function evaluateSelectedEquation() {
  const field = activeComposerMathField() || (selectedMathField?.isConnected ? selectedMathField : null) ||
    getComposerMathFields().at(-1);
  evaluateMathField(field);
}
function appendMathPreviewText(preview, text, options) {
  const command = /\\(?:[a-zA-Z]+|[{}]|[,;!])/.exec(text);
  if (!command) {
    preview.appendChild(document.createTextNode(text));
    return false;
  }
  if (command.index) preview.appendChild(document.createTextNode(text.slice(0, command.index)));
  const formula = document.createElement('span');
  preview.appendChild(formula);
  window.katex.render(text.slice(command.index), formula, { ...options, displayMode: false });
  return true;
}
function renderDelimitedMathPreview(source, preview, options) {
  const delimiters = /(\$\$[\s\S]*?\$\$|\$[^$\n]+\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\))/g;
  let position = 0, match, rendered = false;
  while ((match = delimiters.exec(source))) {
    rendered = appendMathPreviewText(preview, source.slice(position, match.index), options) || rendered;
    const token = match[0];
    const display = token.startsWith('$$') || token.startsWith('\\[');
    const formula = document.createElement(display ? 'div' : 'span');
    const latex = token.startsWith('$$') ? token.slice(2, -2)
      : token.startsWith('$') ? token.slice(1, -1) : token.slice(2, -2);
    preview.appendChild(formula);
    window.katex.render(latex, formula, { ...options, displayMode: display });
    rendered = true;
    position = delimiters.lastIndex;
  }
  rendered = appendMathPreviewText(preview, source.slice(position), options) || rendered;
  return rendered;
}
function updateMathPreview() {
  const preview = $('#mathPreview');
  if (!preview) return;
  const value = ($('#in').value || '').trim();
  preview.textContent = '';
  preview.removeAttribute('aria-invalid');
  preview.classList.remove('preview-error');
  if (!value) {
    preview.textContent = 'Type an expression or insert a symbol to preview it.';
    preview.classList.add('empty');
    return;
  }
  preview.classList.remove('empty');
  const displaySource = value
    .replace(/\\placeholder(?:\[[^\]]*\])?\{\s*\}/g, '\\square')
    .replace(/\{\}/g, '{\\square}');
  const options = { throwOnError: true, displayMode: true, strict: false };
  const explicitMath = /(?:\$\$[\s\S]*?\$\$|\$[^$\n]+\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\))/.test(displaySource);
  if (!explicitMath && !displaySource.includes('\\') && /\b(?:please|find|solve|differentiate|integrate|evaluate|calculate|show|explain|plot|what|how|the|of|for)\b/i.test(displaySource)) {
    preview.textContent = displaySource;
    return;
  }
  let renderError = null;
  if (window.katex && explicitMath) {
    try {
      preview.textContent = '';
      if (renderDelimitedMathPreview(displaySource, preview, options)) return;
    } catch (error) {
      renderError = error;
    }
  }
  if (window.katex) {
    const commandIndex = displaySource.search(/\\(?:[a-zA-Z]+|[{}])/);
    const prefix = commandIndex > 0 ? displaySource.slice(0, commandIndex) : '';
    const prosePrefix = /[A-Za-z]{3,}/.test(prefix) && !/[=<>+\-*/^_]/.test(prefix);
    const expression = commandIndex >= 0 ? (prosePrefix ? displaySource.slice(commandIndex) : displaySource) : displaySource;
    preview.textContent = '';
    if (prosePrefix) preview.appendChild(document.createTextNode(prefix));
    const formula = document.createElement('span');
    preview.appendChild(formula);
    try {
      window.katex.render(expression, formula, options);
      if (formula.querySelector('.katex')) return;
    } catch (error) {
      renderError = error;
    }
  }
  preview.textContent = window.katex
    ? (renderError ? 'Expression is incomplete or invalid; continue editing it in the message field.' : 'The expression could not be rendered; your equation remains editable.')
    : 'KaTeX is unavailable; your source is preserved and can still be submitted.';
  preview.classList.add('preview-error');
  preview.setAttribute('aria-invalid', 'true');
}
function setupComposerTools() {
  [$('#matrixRows'), $('#matrixCols')].forEach((select) => {
    for (let size = 1; size <= 6; size++) {
      const option = document.createElement('option');
      option.value = String(size);
      option.textContent = String(size);
      if (size === 2) option.selected = true;
      select.appendChild(option);
    }
  });
  renderMatrix(2, 2);
  const resizeMatrix = () => renderMatrix(Number($('#matrixRows').value), Number($('#matrixCols').value));
  $('#matrixRows').onchange = () => { recordEditorUndo(); resizeMatrix(); updateEditorHistoryControls(); };
  $('#matrixCols').onchange = () => { recordEditorUndo(); resizeMatrix(); updateEditorHistoryControls(); };
  $('#insertMatrix').onclick = () => { const expression = matrixExpression(false); if (expression) insertAtCursor(expression); };
  $('#insertDeterminant').onclick = () => { const expression = matrixExpression(true); if (expression) insertAtCursor(expression); };
  $('#addEquation').onclick = addEquation;
  $('#undoEquation').onclick = undoEditor;
  $('#redoEquation').onclick = redoEditor;
  $('#evaluateEquation').onclick = evaluateSelectedEquation;
  $('#clearWorkspace').onclick = () => clearWorkspace(false);
  $('#resetWorkspace').onclick = () => clearWorkspace(true);
  if (!window.customElements?.get('math-field')) {
    document.querySelectorAll('[data-insert], #insertMatrix, #insertDeterminant').forEach((button) => { button.disabled = true; });
    $('#mathLiveStatus').textContent = 'The visual math editor could not load. Check your connection and reload the page.';
    $('#mathLiveStatus').hidden = false;
  }
  $('#mathToggle').onclick = () => {
    const editor = $('#mathEditor'), open = editor.hidden;
    editor.hidden = !open;
    $('#mathToggle').setAttribute('aria-expanded', String(open));
    $('#mathSourceLabel').hidden = !open;
    $('#mathSourceHelp').hidden = !open;
    $('#composerEditor').setAttribute('aria-label', open ? 'Message with editable mathematical expressions' : 'Message');
  };
  document.querySelectorAll('[data-insert], #insertMatrix, #insertDeterminant, #equationList button').forEach((button) => {
    button.addEventListener('mousedown', (event) => event.preventDefault());
  });
  document.querySelectorAll('[data-insert]').forEach((button) => button.addEventListener('click', () => insertAtCursor(button.dataset.insert)));
  $('#attach').onclick = () => $('#imageInput').click();
  $('#imageInput').onchange = (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = '';
    if (file) selectImage(file);
  };
  $('#removeImage').onclick = () => { clearAttachment(); setUploadError(''); };
  refreshEquationList();
  updateEditorHistoryControls();
}

// ---- library and practice ----
const TOPICS = ['Differentiation', 'Integration', 'Matrices', 'Eigenvalues', 'Differential equations', 'Laplace transforms', 'Fourier series', 'Vector calculus', 'Probability', 'Numerical methods', 'Complex analysis'];
async function api(method, url, body) {
  if (!key) key = (await (await fetch('/api/config')).json()).demoKey;
  const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json', 'x-api-key': key, 'x-client-id': cid }, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json();
  if (!r.ok) {
    const error = new Error((d.error && d.error.message) || 'Request failed.');
    error.status = r.status;
    error.code = d.error && d.error.code;
    throw error;
  }
  return d.result;
}
function setView(v) {
  $('#app').dataset.view = v;
  document.querySelectorAll('#nav button').forEach((b) => b.setAttribute('aria-current', b.dataset.view === v ? 'page' : 'false'));
  if (small()) $('#app').classList.add('collapsed');
}
const showErr = (out, e) => { out.innerHTML = '<div class="err"></div>'; out.firstChild.textContent = e.message === 'Failed to fetch' ? 'Could not reach the server.' : e.message; };
const loading = (out) => { out.innerHTML = '<div class="think"><span class="dots"><i></i><i></i><i></i></span>Loading</div>'; };
async function lookup(t) {
  t = (t || '').trim();
  if (!t) return;
  $('#lq').value = t;
  const out = $('#lres');
  loading(out);
  try {
    const r = await api('GET', '/api/v1/formulas?topic=' + encodeURIComponent(t));
    out.textContent = '';
    const h = document.createElement('h3');
    h.textContent = r.topic || t; out.appendChild(h);
    const formulas = Array.isArray(r.formulas) ? r.formulas : [];
    if (!formulas.length) {
      const empty = document.createElement('p'); empty.className = 'empty';
      empty.textContent = 'No formulas found for this topic.'; out.appendChild(empty);
    }
    formulas.forEach((f) => {
      const raw = String(f.formula || '').replace(/^\$+|\$+$/g, '');
      const c = document.createElement('div');
      c.className = 'fcard';
      c.innerHTML = `<div class="fh"><strong>${esc(f.name || '')}</strong><button aria-label="Copy formula">${I.copy}</button></div><div class="fm">${formulaMarkup(raw)}</div>${f.note ? `<p class="muted">${markdownMath(f.note)}</p>` : ''}`;
      c.querySelector('button').onclick = () => navigator.clipboard.writeText(raw).catch(() => {});
      out.appendChild(c);
    });
    math(out);
  } catch (e) { showErr(out, e); }
}
const PRACTICE_TOPICS = ['Calculus', 'Linear Algebra', 'Differential Equations', 'Laplace Transforms', 'Fourier Series', 'Vector Calculus', 'Eigenvalues'];
function practiceStorageSave() {
  try {
    localStorage.setItem('ema_practice_history', JSON.stringify(PRACTICE_HISTORY.slice(0, 30)));
  } catch (e) {}
}
function practiceActiveSave() {
  try {
    if (PRACTICE_SESSION && !PRACTICE_SESSION.completed) {
      localStorage.setItem(PRACTICE_ACTIVE_KEY, JSON.stringify(PRACTICE_SESSION));
    } else {
      localStorage.removeItem(PRACTICE_ACTIVE_KEY);
    }
  } catch (e) {}
}
function practiceActiveRestore() {
  try {
    const saved = JSON.parse(localStorage.getItem(PRACTICE_ACTIVE_KEY) || 'null');
    if (!saved || saved.completed || !Array.isArray(saved.questions) || !saved.questions.length) return;
    if (!PRACTICE_TOPICS.includes(saved.topic) || !['easy', 'medium', 'hard'].includes(saved.difficulty)) return;
    const results = saved.results && typeof saved.results === 'object' ? saved.results : {};
    PRACTICE_SESSION = {
      ...saved,
      index: Math.max(0, Math.min(Number(saved.index || 0), saved.questions.length - 1)),
      answers: saved.answers && typeof saved.answers === 'object' ? saved.answers : {},
      results,
      attemptedQuestions: saved.attemptedQuestions && typeof saved.attemptedQuestions === 'object'
        ? saved.attemptedQuestions : Object.fromEntries(Object.keys(results).map((id) => [id, true])),
      checkedAnswers: saved.checkedAnswers && typeof saved.checkedAnswers === 'object'
        ? saved.checkedAnswers : Object.fromEntries(Object.keys(results).map((id) => [id, saved.answers?.[id] || ''])),
      skippedQuestions: saved.skippedQuestions && typeof saved.skippedQuestions === 'object' ? saved.skippedQuestions : {},
      hintVisible: saved.hintVisible && typeof saved.hintVisible === 'object' ? saved.hintVisible : {},
      solutionVisible: saved.solutionVisible && typeof saved.solutionVisible === 'object' ? saved.solutionVisible : {},
      feedbacks: saved.feedbacks && typeof saved.feedbacks === 'object' ? saved.feedbacks : {}
    };
    practiceUpdateSessionStats();
  } catch (e) {}
}
function practiceTally(session) {
  const questions = Array.isArray(session?.questions) ? session.questions : [];
  const total = Number(session?.total) || questions.length;
  const results = session?.results && typeof session.results === 'object' ? session.results : {};
  const attemptedQuestions = session?.attemptedQuestions && typeof session.attemptedQuestions === 'object'
    ? session.attemptedQuestions : {};
  const skippedQuestions = session?.skippedQuestions && typeof session.skippedQuestions === 'object'
    ? session.skippedQuestions : {};
  let attempted = 0, answered = 0, skipped = 0, correct = 0, incorrect = 0, inconclusive = 0;
  questions.forEach((question) => {
    const id = question.id;
    const status = results[id];
    const checked = ['correct', 'incorrect', 'inconclusive'].includes(status);
    if (attemptedQuestions[id] || checked) attempted++;
    if (checked) answered++;
    if (status === 'correct') correct++;
    else if (status === 'incorrect') incorrect++;
    else if (status === 'inconclusive') inconclusive++;
    if (skippedQuestions[id] && !checked) skipped++;
  });
  const judged = correct + incorrect;
  return {
    total, attempted, answered, skipped, correct, incorrect, inconclusive,
    unanswered: Math.max(0, total - answered),
    accuracy: judged ? Math.round(correct / judged * 100) : 0
  };
}
function practiceUpdateSessionStats() {
  if (!PRACTICE_SESSION) return null;
  const stats = practiceTally(PRACTICE_SESSION);
  Object.assign(PRACTICE_SESSION, stats);
  return stats;
}
function renderPracticeProgress() {
  const stats = practiceTally(PRACTICE_SESSION);
  const progress = stats.total ? Math.round(Math.min(stats.total, stats.answered + stats.skipped) / stats.total * 100) : 0;
  $('#practiceProgress').setAttribute('aria-valuenow', String(progress));
  $('#practiceProgressBar').style.width = progress + '%';
}
function latexStructureLooksValid(value) {
  const text = String(value || '');
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '{') depth++;
    if (text[i] === '}') depth--;
    if (depth < 0) return false;
  }
  if (depth !== 0) return false;
  const dollars = (text.match(/\$/g) || []).length;
  if (dollars % 2 !== 0) return false;
  const remainingFractions = text.replace(/\\(?:dfrac|tfrac|frac)\s*\{[^{}]*\}\s*\{[^{}]*\}/g, '');
  if (/\\(?:dfrac|tfrac|frac)\b/.test(remainingFractions)) return false;
  const remainingRoots = text.replace(/\\sqrt(?:\[[^\]]*\])?\s*\{[^{}]*\}/g, '');
  if (/\\sqrt\b/.test(remainingRoots)) return false;
  return true;
}
function safePracticeMarkup(value) {
  const text = String(value || '').trim();
  if (!text) return '<p class="practice-empty">No practice content was provided.</p>';
  if (!latexStructureLooksValid(text)) {
    return '<p class="practice-invalid">This mathematical expression could not be rendered safely. Please retry the practice session.</p>';
  }
  return md(text);
}
function cleanLatexAnswer(value) {
  let text = String(value || '').trim()
    .replace(/^\$\$(.*)\$\$$/, '$1')
    .replace(/^\$(.*)\$$/, '$1')
    .replace(/^\\\(([\s\S]*?)\\\)$/, '$1')
    .replace(/^\\\[([\s\S]*?)\\\]$/, '$1');
  text = text.replace(/\\begin\{(bmatrix|pmatrix|Bmatrix|vmatrix|Vmatrix|matrix)\}([\s\S]*?)\\end\{\1\}/g, (_match, environment, body) => {
    const rows = body.split(/\\\\/).map((row) => `[${row.split('&').map((cell) => cell.trim()).join(',')}]`);
    const matrix = `[${rows.join(',')}]`;
    return /^(?:v|V)matrix$/.test(environment) ? `det(${matrix})` : matrix;
  });
  text = text
    .replace(/\\boxed\s*\{/g, '')
    .replace(/\\(?:text|mathrm|operatorname)\s*\{([^{}]*)\}/g, '$1')
    .replace(/\\(?:left|right)\b/g, '')
    .replace(/\\cdot|\\times/g, '*')
    .replace(/\\div/g, '/')
    .replace(/\\pi\b/g, 'pi')
    .replace(/\\(?:ln|log)\b/g, 'log')
    .replace(/\bln(?=\s*\()/gi, 'log')
    .replace(/π/g, 'pi')
    .replace(/θ/g, 'theta')
    .replace(/×|·|⋅/g, '*')
    .replace(/÷/g, '/')
    .replace(/≤|\\leq?\b/g, '<=')
    .replace(/≥|\\geq?\b/g, '>=')
    .replace(/⁻?[⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, (digits) => {
      const superscripts = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9' };
      return (digits.startsWith('⁻') ? '^-' : '^') + [...digits.replace('⁻', '')].map((digit) => superscripts[digit]).join('');
    })
    .replace(/\\exp\b/g, 'exp')
    .replace(/\\sqrt\s*\{([^{}]*)\}/g, 'sqrt($1)');
  for (let i = 0; i < 5; i++) {
    const previous = text;
    text = text.replace(/\\(?:dfrac|tfrac|frac)\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '(($1)/($2))');
    if (text === previous) break;
  }
  text = text.replace(/\^\\{?([0-9]+)\\}?/g, '^$1')
    .replace(/\b([0-9.]+)\s*%/g, '(($1)/100)');
  text = text.replace(/\\(?:,|;|!|quad|qquad)/g, ' ')
    .replace(/[{}]/g, '');
  return text.replace(/\s+/g, ' ').trim().replace(/−/g, '-').replace(/∞/g, 'Infinity');
}
function numericAnswer(value) {
  const cleaned = cleanLatexAnswer(value).replace(/\s+/g, '');
  if (!cleaned || cleaned.length > 500 || !window.math) return null;
  const fraction = /^([-+]?(?:\d+(?:\.\d*)?|\.\d+)\/[-+]?(?:\d+(?:\.\d*)?|\.\d+))$/.exec(cleaned);
  if (fraction) {
    const parts = cleaned.split('/');
    if (Number(parts[1]) !== 0) {
      const result = Number(parts[0]) / Number(parts[1]);
      if (Number.isFinite(result)) return result;
    }
  }
  try {
    const result = window.math.evaluate(cleaned);
    return typeof result === 'number' && Number.isFinite(result) ? result : null;
  } catch (e) {
    return null;
  }
}
const PRACTICE_NUMBER_ATOM = String.raw`(?:\(\s*[-+]?(?:\d+(?:\.\d*)?|\.\d+)\s*\)|[-+]?(?:\d+(?:\.\d*)?|\.\d+))`;
const PRACTICE_NUMBER_TOKEN = `${PRACTICE_NUMBER_ATOM}(?:\\s*\\/\\s*${PRACTICE_NUMBER_ATOM})?`;
const PRACTICE_INCONCLUSIVE = {
  status: 'inconclusive',
  message: 'Unable to verify automatically. Compare it with the solution.'
};
function compareMathStructures(student, answer) {
  if (!window.math) return null;
  try {
    const toNative = (value) => window.math.isMatrix?.(value) ? value.toArray() : value;
    const studentValue = toNative(window.math.evaluate(student));
    const answerValue = toNative(window.math.evaluate(answer));
    const compare = (left, right) => {
      if (typeof left === 'number' && Number.isFinite(left) &&
        typeof right === 'number' && Number.isFinite(right)) {
        return { verified: true, equal: Math.abs(left - right) <= Math.max(1e-10, Math.abs(right) * 1e-10) };
      }
      if (Array.isArray(left) && Array.isArray(right)) {
        if (left.length !== right.length) return { verified: true, equal: false };
        const values = left.map((value, index) => compare(value, right[index]));
        if (values.some((value) => !value?.verified)) return null;
        return { verified: true, equal: values.every((value) => value.equal) };
      }
      if ((Array.isArray(left) && typeof right === 'number') || (Array.isArray(right) && typeof left === 'number')) {
        return { verified: true, equal: false };
      }
      return null;
    };
    const result = compare(studentValue, answerValue);
    return result?.verified ? result : null;
  } catch (e) {
    return null;
  }
}
function isIntegrationQuestion(context) {
  return /integrat|antiderivative|primitive|∫|\\int/i.test(String(context || ''));
}
function compareScalarAnswers(student, answer, context = '') {
  const studentText = cleanLatexAnswer(student);
  const answerText = cleanLatexAnswer(answer);
  if (!studentText || !answerText) return PRACTICE_INCONCLUSIVE;
  const studentNumber = numericAnswer(studentText);
  const answerNumber = numericAnswer(answerText);
  if (studentNumber !== null && answerNumber !== null) {
    const tolerance = Math.max(1e-10, Math.abs(answerNumber) * 1e-10);
    return Math.abs(studentNumber - answerNumber) <= tolerance
      ? { status: 'correct', message: 'Correct — equivalent numerical value.' }
      : { status: 'incorrect', message: 'Not equivalent yet. Review the solution and try again.' };
  }
  const structures = compareMathStructures(studentText, answerText);
  if (structures) {
    return structures.equal
      ? { status: 'correct', message: 'Correct — equivalent mathematical values.' }
      : { status: 'incorrect', message: 'Not equivalent yet. Review the solution and try again.' };
  }
  if (!window.math) return PRACTICE_INCONCLUSIVE;
  try {
    const studentExpression = window.math.parse(studentText);
    const answerExpression = window.math.parse(answerText);
    const difference = window.math.simplify(
      `(${studentExpression.toString()})-(${answerExpression.toString()})`
    ).toString();
    if (/^(?:0|0\.0+)$/.test(difference)) {
      return { status: 'correct', message: 'Correct — equivalent expressions.' };
    }
    if (isIntegrationQuestion(context)) {
      const studentDerivative = window.math.derivative(studentText, 'x').toString();
      const answerDerivative = window.math.derivative(answerText, 'x').toString();
      const derivativeDifference = window.math.simplify(
        `(${studentDerivative})-(${answerDerivative})`
      ).toString();
      if (/^(?:0|0\.0+)$/.test(derivativeDifference)) {
        return { status: 'correct', message: 'Correct — both expressions have the same derivative.' };
      }
    }
  } catch (e) {
    return PRACTICE_INCONCLUSIVE;
  }
  return PRACTICE_INCONCLUSIVE;
}
function splitPracticeAnswerParts(value) {
  const parts = [];
  let part = '', depth = 0;
  const flush = () => {
    if (part.trim()) parts.push(part.trim());
    part = '';
  };
  for (let i = 0; i < value.length; i++) {
    const character = value[i];
    if ('([{'.includes(character)) depth++;
    else if (')]}'.includes(character)) depth = Math.max(0, depth - 1);
    const commaContinuesCoordinate = character === ',' && /^\s*(?:y|value)\s*(?:=|:|is)\s*/i.test(value.slice(i + 1));
    if (depth === 0 && (character === ';' || character === '\n' ||
      (character === ',' && !commaContinuesCoordinate))) {
      flush();
      continue;
    }
    if (depth === 0 && /^\s+and\s+/i.test(value.slice(i))) {
      flush();
      i += /^\s+and\s+/i.exec(value.slice(i))[0].length - 1;
      continue;
    }
    part += character;
  }
  flush();
  return parts;
}
function practiceExtremum(value) {
  const roleMatch = /\b(maximum|minimum|max|min)\b/i.exec(value);
  if (!roleMatch) return null;
  const role = /^(?:max|maximum)$/i.test(roleMatch[1]) ? 'maximum' : 'minimum';
  const pointPattern = new RegExp(String.raw`\(\s*(${PRACTICE_NUMBER_TOKEN})\s*,\s*(${PRACTICE_NUMBER_TOKEN})\s*\)`);
  const point = pointPattern.exec(value);
  if (point) return { role, x: point[1], value: point[2] };

  const xPattern = new RegExp(String.raw`\bx(?:\s*[- ]?\s*coordinate)?\s*(?:=|:|is)\s*(${PRACTICE_NUMBER_TOKEN})`, 'i');
  const xMatch = xPattern.exec(value);
  const withoutX = xMatch ? value.replace(xPattern, ' ') : value;
  const valuePattern = new RegExp(String.raw`\b(?:value|y)\s*(?:is|=|:)\s*(${PRACTICE_NUMBER_TOKEN})`, 'i');
  const valueMatch = valuePattern.exec(withoutX);
  const numberPattern = new RegExp(PRACTICE_NUMBER_TOKEN, 'g');
  const firstValue = numberPattern.exec(withoutX)?.[0];
  return {
    role,
    x: xMatch?.[1] || '',
    value: valueMatch?.[1] || firstValue || ''
  };
}
function comparePracticeParts(student, answer, context = '') {
  const studentExtremum = practiceExtremum(student);
  const answerExtremum = practiceExtremum(answer);
  if (studentExtremum || answerExtremum) {
    if (!studentExtremum || !answerExtremum || studentExtremum.role !== answerExtremum.role ||
      !studentExtremum.x || !answerExtremum.x || !studentExtremum.value || !answerExtremum.value) {
      return PRACTICE_INCONCLUSIVE;
    }
    const xResult = compareScalarAnswers(studentExtremum.x, answerExtremum.x, context);
    const valueResult = compareScalarAnswers(studentExtremum.value, answerExtremum.value, context);
    if (xResult.status === 'incorrect' || valueResult.status === 'incorrect') {
      return { status: 'incorrect', message: 'Not equivalent yet. Review the solution and try again.' };
    }
    if (xResult.status === 'correct' && valueResult.status === 'correct') {
      return { status: 'correct', message: 'Correct — equivalent values and coordinates.' };
    }
    return PRACTICE_INCONCLUSIVE;
  }

  const assignment = (value) => {
    const match = /^\s*([a-z]\w*)\s*=\s*(.+)$/i.exec(value);
    return match ? { variable: match[1].toLowerCase(), expression: match[2] } : null;
  };
  const studentAssignment = assignment(student), answerAssignment = assignment(answer);
  if (studentAssignment && answerAssignment) {
    if (studentAssignment.variable !== answerAssignment.variable) return PRACTICE_INCONCLUSIVE;
    return compareScalarAnswers(studentAssignment.expression, answerAssignment.expression, context);
  }
  return compareScalarAnswers(studentAssignment?.expression || student, answerAssignment?.expression || answer, context);
}
function evaluateMathEquivalence(student, answer, context = '') {
  const studentText = cleanLatexAnswer(student);
  const answerText = cleanLatexAnswer(answer);
  if (!studentText || !answerText) return { status: 'inconclusive', message: 'Enter an answer before checking.' };
  const studentParts = splitPracticeAnswerParts(studentText);
  const answerParts = splitPracticeAnswerParts(answerText);
  if (studentParts.length !== answerParts.length) return PRACTICE_INCONCLUSIVE;

  const results = studentParts.map((studentPart) =>
    answerParts.map((answerPart) => comparePracticeParts(studentPart, answerPart, context))
  );
  const match = (index, used) => {
    if (index === studentParts.length) return true;
    for (let candidate = 0; candidate < answerParts.length; candidate++) {
      if (!used.has(candidate) && results[index][candidate].status === 'correct') {
        used.add(candidate);
        if (match(index + 1, used)) return true;
        used.delete(candidate);
      }
    }
    return false;
  };
  if (match(0, new Set())) return { status: 'correct', message: 'Correct — equivalent answer.' };
  if (results.flat().some((result) => result.status === 'inconclusive')) return PRACTICE_INCONCLUSIVE;
  return { status: 'incorrect', message: 'Not equivalent yet. Review the solution and try again.' };
}
const PRACTICE_MATH_KEY_GROUPS = [
  { title: 'Numbers and symbols', keys: [
    ['zero', '0', '0'], ['one', '1', '1'], ['two', '2', '2'], ['three', '3', '3'], ['four', '4', '4'],
    ['five', '5', '5'], ['six', '6', '6'], ['seven', '7', '7'], ['eight', '8', '8'], ['nine', '9', '9'],
    ['plus', '+', '+'], ['minus', '−', '-'], ['multiply', '×', '\\times'], ['divide', '÷', '\\div'],
    ['pi', 'π', '\\pi'], ['theta', 'θ', '\\theta'], ['infinity', '∞', '\\infty'], ['plus-minus', '±', '\\pm'],
    ['less-equal', '≤', '\\leq'], ['greater-equal', '≥', '\\geq'], ['equals', '=', '='], ['decimal', '.', '.']
  ] },
  { title: 'Fractions, powers and brackets', keys: [
    ['fraction', 'Fraction', '\\frac{}{}'], ['nested-fraction', 'Nested fraction', '\\frac{\\frac{}{}}{\\frac{}{}}'],
    ['power', 'Power', '^{}'], ['subscript', 'Subscript', '_{}'], ['square-root', '√', '\\sqrt{}'],
    ['nth-root', 'Nth root', '\\sqrt[n]{}'], ['parentheses', '( )', '\\left({}\\right)'],
    ['brackets', '[ ]', '\\left[{}\\right]'], ['absolute-value', '| |', '\\left|{}\\right|']
  ] },
  { title: 'Calculus and series', keys: [
    ['integral', 'Indefinite integral', '\\int {}\\,dx'], ['definite-integral', 'Definite integral', '\\int_{}^{} {}\\,dx'],
    ['derivative', 'Derivative', '\\frac{d}{dx}\\left({}\\right)'],
    ['partial-derivative', 'Partial derivative', '\\frac{\\partial}{\\partial x}\\left({}\\right)'],
    ['limit', 'Limit', '\\lim_{x\\to {}} {}'], ['summation', 'Summation', '\\sum_{n=1}^{\\infty} {}']
  ] },
  { title: 'Matrices and determinants', keys: [
    ['matrix', 'Matrix', '\\begin{bmatrix}{} & {} \\\\ {} & {}\\end{bmatrix}'],
    ['determinant', 'Determinant', '\\begin{vmatrix}{} & {} \\\\ {} & {}\\end{vmatrix}']
  ] },
  { title: 'Functions', keys: [
    ['sin', 'sin', '\\sin\\left({}\\right)'], ['cos', 'cos', '\\cos\\left({}\\right)'],
    ['tan', 'tan', '\\tan\\left({}\\right)'], ['log', 'log', '\\log_{10}\\left({}\\right)'],
    ['ln', 'ln', '\\ln\\left({}\\right)']
  ] }
];
let PRACTICE_KEYBOARD_TARGET = null;
let PRACTICE_KEYBOARD_INITIAL_LATEX = '';
function renderPracticeKeyboardPreview() {
  const field = $('#practiceMathField');
  const preview = $('#practiceMathPreview');
  const latex = String(field.value || '').replace(/\\placeholder(?:\[[^\]]*\])?\{\s*\}/g, '\\square');
  preview.replaceChildren();
  if (!latex) {
    preview.textContent = 'Your rendered equation will appear here.';
    return;
  }
  if (!window.katex) {
    preview.textContent = 'KaTeX is unavailable; your editable expression is preserved.';
    return;
  }
  try {
    window.katex.render(latex, preview, { displayMode: true, throwOnError: false, strict: false });
  } catch (error) {
    preview.textContent = 'Continue editing to complete this expression.';
  }
}
function setPracticeKeyboardOpen(open) {
  $('#practiceMathKeyboardBackdrop').hidden = !open;
  $('#practiceMathKeyboardToggle').setAttribute('aria-expanded', String(open));
}
function openPracticeMathKeyboard() {
  const input = $('#practiceAnswer');
  if (!window.customElements?.get('math-field')) {
    const status = $('#practiceKeyboardStatus');
    status.textContent = 'MathLive is unavailable. Reload the page and try again.';
    status.hidden = false;
    return;
  }
  const start = input.selectionStart ?? input.value.length;
  const end = input.selectionEnd ?? start;
  PRACTICE_KEYBOARD_TARGET = { start, end, selectedText: input.value.slice(start, end) };
  const field = $('#practiceMathField');
  field.value = PRACTICE_KEYBOARD_TARGET.selectedText;
  PRACTICE_KEYBOARD_INITIAL_LATEX = String(field.value || '');
  $('#practiceKeyboardStatus').hidden = true;
  setPracticeKeyboardOpen(true);
  renderPracticeKeyboardPreview();
  field.focus();
}
function closePracticeMathKeyboard(commit) {
  const field = $('#practiceMathField');
  const input = $('#practiceAnswer');
  const target = PRACTICE_KEYBOARD_TARGET;
  const changed = String(field.value || '') !== PRACTICE_KEYBOARD_INITIAL_LATEX;
  if (commit && changed) {
    const latex = String(field.value || '');
    if (/\\placeholder(?:\[[^\]]*\])?\{\s*\}|\{\s*\}/.test(latex) ||
      (Array.isArray(field.errors) && field.errors.length > 0)) {
      const status = $('#practiceKeyboardStatus');
      status.textContent = 'Fill the highlighted parts of the expression before inserting it.';
      status.hidden = false;
      return;
    }
    let expression;
    try {
      expression = normalizeMathFieldExpression(field);
    } catch (error) {
      const status = $('#practiceKeyboardStatus');
      status.textContent = 'This expression could not be converted. Continue editing or clear it.';
      status.hidden = false;
      return;
    }
    input.setRangeText(expression, target.start, target.end, 'end');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  setPracticeKeyboardOpen(false);
  PRACTICE_KEYBOARD_TARGET = null;
  input.focus();
}
function setupPracticeMathKeyboard() {
  const container = $('#practiceMathKeys');
  PRACTICE_MATH_KEY_GROUPS.forEach((group) => {
    const details = document.createElement('details');
    details.className = 'practice-math-key-group';
    details.open = group.title === 'Fractions, powers and brackets';
    const summary = document.createElement('summary');
    summary.textContent = group.title;
    const grid = document.createElement('div');
    grid.className = 'practice-math-key-grid';
    grid.setAttribute('aria-label', group.title);
    group.keys.forEach(([id, label, latex]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.practiceKey = id;
      button.dataset.latex = latex;
      button.textContent = label;
      button.title = `Insert ${label}`;
      button.addEventListener('mousedown', (event) => event.preventDefault());
      button.onclick = () => {
        const field = $('#practiceMathField');
        const editableLatex = latex.replace(/\{\}/g, '{\\placeholder{}}');
        field.executeCommand(['insert', editableLatex, { selectionMode: 'placeholder' }]);
        field.focus();
        $('#practiceKeyboardStatus').hidden = true;
        renderPracticeKeyboardPreview();
      };
      grid.appendChild(button);
    });
    details.append(summary, grid);
    container.appendChild(details);
  });
  $('#practiceMathKeyboardToggle').onclick = () => {
    if ($('#practiceMathKeyboardBackdrop').hidden) openPracticeMathKeyboard();
    else closePracticeMathKeyboard(false);
  };
  $('#practiceMathField').addEventListener('input', renderPracticeKeyboardPreview);
  $('#practiceKeyboardBackspace').onclick = () => $('#practiceMathField').executeCommand('deleteBackward');
  $('#practiceKeyboardClear').onclick = () => {
    $('#practiceMathField').value = '';
    $('#practiceMathField').focus();
    $('#practiceKeyboardStatus').hidden = true;
    renderPracticeKeyboardPreview();
  };
  $('#practiceKeyboardDone').onclick = () => closePracticeMathKeyboard(true);
  $('#practiceMathKeyboardBackdrop').addEventListener('click', (event) => {
    if (event.target === $('#practiceMathKeyboardBackdrop')) closePracticeMathKeyboard(false);
  });
  document.addEventListener('keydown', (event) => {
    if (!$('#practiceMathKeyboardBackdrop').hidden && event.key === 'Escape') {
      event.preventDefault();
      closePracticeMathKeyboard(false);
    }
  });
}
function practiceSaveHistory() {
  if (PRACTICE_SESSION) {
    practiceUpdateSessionStats();
    if (PRACTICE_SESSION.completed) {
      PRACTICE_HISTORY = [PRACTICE_SESSION, ...PRACTICE_HISTORY.filter((session) => session.id !== PRACTICE_SESSION.id)].slice(0, 30);
    } else {
      practiceActiveSave();
    }
  }
  practiceStorageSave();
  renderPracticeHistory();
}
function renderPracticeHistory() {
  const container = $('#practiceHistory');
  if (!container) return;
  container.textContent = '';
  if (!PRACTICE_HISTORY.length) {
    const empty = document.createElement('p');
    empty.className = 'practice-empty';
    empty.textContent = 'No completed practice sessions yet.';
    container.appendChild(empty);
    return;
  }
  PRACTICE_HISTORY.forEach((session) => {
    const item = document.createElement('details');
    item.className = 'practice-history-item';
    const stats = practiceTally(session);
    const accuracy = stats.correct + stats.incorrect ? stats.accuracy + '%' : 'N/A';
    const dateValue = session.completedAt || session.date;
    const parsedDate = new Date(dateValue);
    const completedDate = Number.isNaN(parsedDate.getTime()) ? 'Date unavailable' : parsedDate.toLocaleString();
    const title = document.createElement('summary');
    title.innerHTML = `<span class="practice-history-title"><strong>${esc(session.topic)}</strong><span>${esc(session.difficulty)} · ${session.endedEarly ? 'Ended early' : 'Completed'} · ${esc(completedDate)}</span></span><span class="practice-history-score">${stats.correct}/${stats.total}<small>${accuracy}</small></span>`;
    item.appendChild(title);
    const detail = document.createElement('div');
    detail.className = 'practice-history-detail';
    const metrics = [
      ['Total', stats.total], ['Answered', stats.answered], ['Correct', stats.correct],
      ['Incorrect', stats.incorrect], ['Unanswered', stats.unanswered], ['Accuracy', accuracy],
      ['Attempted', stats.attempted], ['Skipped', stats.skipped], ['Unverified', stats.inconclusive]
    ];
    detail.innerHTML = `<div class="practice-history-metrics">${metrics.map(([label, value]) => `<span>${label}<strong>${value}</strong></span>`).join('')}</div>`;
    session.questions.forEach((question, index) => {
      const status = session.results?.[question.id];
      const statusLabel = status === 'correct' ? 'Correct' : status === 'incorrect' ? 'Incorrect' :
        status === 'inconclusive' ? 'Not verified' : 'Unanswered';
      const response = session.answers?.[question.id] || '';
      const row = document.createElement('article');
      row.className = 'practice-history-question';
      row.innerHTML = `<div class="practice-history-question-head"><strong>Question ${index + 1}</strong><span class="practice-result-${status || 'unanswered'}">${statusLabel}</span></div>${safePracticeMarkup(question.question)}<div><strong>Your answer:</strong> ${response ? safePracticeMarkup(response) : '—'}</div><div><strong>Expected answer:</strong> ${safePracticeMarkup(question.answer)}</div>`;
      detail.appendChild(row);
    });
    item.appendChild(detail);
    container.appendChild(item);
    math(item);
  });
}
function renderPracticeQuestion() {
  if (!PRACTICE_SESSION) return;
  const index = PRACTICE_SESSION.index, question = PRACTICE_SESSION.questions[index];
  if (!question) return;
  PRACTICE_SESSION.hintVisible = PRACTICE_SESSION.hintVisible || {};
  PRACTICE_SESSION.solutionVisible = PRACTICE_SESSION.solutionVisible || {};
  PRACTICE_SESSION.feedbacks = PRACTICE_SESSION.feedbacks || {};
  $('#practiceCounter').textContent = `Question ${index + 1} of ${PRACTICE_SESSION.questions.length}`;
  $('#practiceQuestionTitle').textContent = `${PRACTICE_SESSION.topic} · ${PRACTICE_SESSION.difficulty}`;
  $('#practiceQuestion').innerHTML = safePracticeMarkup(question.question);
  $('#practiceAnswer').value = PRACTICE_SESSION.answers[question.id] || '';
  const savedFeedback = PRACTICE_SESSION.feedbacks[question.id];
  if (savedFeedback) renderPracticeFeedback(question, savedFeedback);
  else {
    $('#practiceFeedback').hidden = true;
    $('#practiceFeedback').textContent = '';
    $('#practiceFeedback').className = 'practice-feedback';
  }
  $('#practiceHintText').hidden = !PRACTICE_SESSION.hintVisible[question.id];
  $('#practiceSolutionText').hidden = !PRACTICE_SESSION.solutionVisible[question.id];
  $('#practiceHintText').innerHTML = question.hint ? safePracticeMarkup(question.hint) : '<p class="muted">No hint was provided.</p>';
  const steps = Array.isArray(question.steps) ? question.steps : [];
  $('#practiceSolutionText').innerHTML = steps.length
    ? '<h4>Step-by-step solution</h4><ol class="steps">' + steps.map((step) => `<li><strong>${esc(step.title)}</strong>${safePracticeMarkup(step.explanation)}</li>`).join('') + '</ol><h4>Final answer</h4><div class="answer">' + safePracticeMarkup(question.answer) + '</div>'
    : '<h4>Solution</h4>' + safePracticeMarkup(question.answer);
  renderPracticeProgress();
  $('#practicePrevious').disabled = index === 0;
  $('#practiceNext').textContent = index === PRACTICE_SESSION.questions.length - 1 ? 'Complete session' : 'Next question';
  math($('#practiceWorkspace'));
}
function selectedPracticeCount() {
  if ($('#pn').value !== 'custom') return Number($('#pn').value);
  const value = $('#pnCustom').value.trim();
  if (!/^\d+$/.test(value)) return NaN;
  return Number(value);
}
function practiceShowSummary(endedEarly = false) {
  PRACTICE_SESSION.completed = true;
  PRACTICE_SESSION.endedEarly = endedEarly;
  PRACTICE_SESSION.completedAt = new Date().toISOString();
  const stats = practiceUpdateSessionStats();
  practiceSaveHistory();
  practiceActiveSave();
  $('#practiceWorkspace').hidden = true;
  $('#practiceSetup').hidden = true;
  const summary = $('#practiceSummary');
  summary.hidden = false;
  const date = new Date(PRACTICE_SESSION.completedAt).toLocaleString();
  const metrics = [
    ['Total questions', stats.total], ['Answered', stats.answered], ['Correct', stats.correct],
    ['Incorrect', stats.incorrect], ['Unanswered', stats.unanswered],
    ['Accuracy', stats.correct + stats.incorrect ? stats.accuracy + '%' : 'N/A']
  ];
  summary.innerHTML = `<h3>${endedEarly ? 'Session ended early' : 'Session complete'}</h3><p>${esc(PRACTICE_SESSION.topic)} · ${esc(PRACTICE_SESSION.difficulty)} · ${esc(date)}</p><div class="practice-summary-stats">${metrics.map(([label, value]) => `<div><span>${label}</span><strong>${value}</strong></div>`).join('')}</div><div class="practice-summary-actions"><button id="practiceAgain" type="button" class="pri">Practise Again</button><button id="practiceBack" type="button" class="sec">Back to Practice Centre</button></div>`;
  $('#practiceAgain').onclick = () => generate();
  $('#practiceBack').onclick = () => {
    summary.hidden = true;
    $('#practiceSetup').hidden = false;
  };
}
async function generate() {
  if (PRACTICE_BUSY) return;
  const topic = $('#pq').value;
  const difficulty = $('#pd').value;
  const count = selectedPracticeCount();
  const standardCount = $('#pn').value !== 'custom' && [5, 10, 15, 20].includes(count);
  const customCount = $('#pn').value === 'custom' && Number.isInteger(count) && count >= 1 && count <= 100;
  if (!PRACTICE_TOPICS.includes(topic) || !['easy', 'medium', 'hard'].includes(difficulty) || (!standardCount && !customCount)) {
    PRACTICE_ERROR = 'Choose a supported topic and difficulty, then select 5, 10, 15 or 20 questions, or enter a custom count from 1 to 100.';
  } else {
    PRACTICE_ERROR = null;
  }
  const error = $('#practiceError');
  if (PRACTICE_ERROR) {
    error.hidden = false;
    error.textContent = PRACTICE_ERROR;
    return;
  }
  PRACTICE_BUSY = true;
  error.hidden = false;
  error.textContent = 'Generating a new practice session...';
  $('#practiceSetup').setAttribute('aria-busy', 'true');
  try {
    const questions = [];
    for (let offset = 0; offset < count; offset += 10) {
      const batchCount = Math.min(10, count - offset);
      error.textContent = count > 10
        ? `Generating questions ${offset + 1}–${offset + batchCount} of ${count}...`
        : 'Generating practice questions...';
      const r = await api('POST', '/api/v1/practice', { topic, difficulty, count: batchCount });
      const batch = (Array.isArray(r.questions) ? r.questions : []).map((q, i) => ({
        id: `${offset}-${String(q.id || '').trim().slice(0, 100) || `practice-${Date.now()}-${i + 1}`}`,
        question: String(q.question || '').trim(),
        hint: String(q.hint || '').trim(),
        steps: Array.isArray(q.steps) ? q.steps.map((step) => ({
          title: String(step?.title || '').trim(),
          explanation: String(step?.explanation || '').trim()
        })) : [],
        answer: String(q.answer || '').trim()
      })).filter((q) => q.question && q.hint && q.steps.length &&
        q.steps.every((step) => step.title && step.explanation) && q.answer &&
        [q.question, q.hint, q.answer, ...q.steps.map((step) => step.explanation)].every(latexStructureLooksValid));
      if (batch.length !== batchCount || new Set(batch.map((q) => q.id)).size !== batchCount) {
        throw new Error('The practice service returned an incomplete or invalid session. Please retry.');
      }
      questions.push(...batch);
    }
    PRACTICE_SESSION = {
      id: 'practice-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10),
      topic, difficulty, total: count,
      date: new Date().toISOString(), completed: false,
      attempted: 0, answered: 0, skipped: 0, correct: 0, incorrect: 0,
      index: 0, questions, answers: {}, results: {}, attemptedQuestions: {}, checkedAnswers: {}, skippedQuestions: {}, feedbacks: {},
      hintVisible: {}, solutionVisible: {}
    };
    selectPracticeTopic(topic);
    error.hidden = true;
    $('#practiceSetup').hidden = true;
    $('#practiceSummary').hidden = true;
    $('#practiceWorkspace').hidden = false;
    practiceActiveSave();
    renderPracticeQuestion();
  } catch (e) {
    error.hidden = false;
    error.innerHTML = esc(e.message === 'Failed to fetch' ? 'Could not reach the practice service.' : e.message) + ' <button type="button" id="practiceRetry" class="sec">Retry</button>';
    $('#practiceRetry').onclick = generate;
  } finally {
    PRACTICE_BUSY = false;
    $('#practiceSetup').removeAttribute('aria-busy');
  }
}
TOPICS.forEach((t) => { const b = document.createElement('button'); b.textContent = t; b.onclick = () => lookup(t); $('#topics').appendChild(b); });
$('#lf').onsubmit = (e) => { e.preventDefault(); lookup($('#lq').value); };
function selectPracticeTopic(topic) {
  document.querySelectorAll('.practice-topic').forEach((b) => b.classList.remove('selected'));
  const selected = [...document.querySelectorAll('.practice-topic')].find((button) => button.dataset.practiceTopic === topic);
  selected?.classList.add('selected');
  $('#pq').value = topic;
}
function renderPracticeFeedback(question, result) {
  const feedback = $('#practiceFeedback');
  feedback.hidden = false;
  feedback.className = 'practice-feedback ' + result.status;
  feedback.innerHTML = esc(result.message) + (result.status === 'incorrect' || result.status === 'inconclusive'
    ? `<div class="practice-feedback-expected"><strong>Expected answer:</strong>${safePracticeMarkup(question.answer)}</div>`
    : '');
  math(feedback);
}
document.querySelectorAll('.practice-topic').forEach((button) => button.onclick = () => selectPracticeTopic(button.dataset.practiceTopic));
document.querySelector('.practice-topic[data-practice-topic="Calculus"]')?.classList.add('selected');
$('#pn').addEventListener('change', () => {
  const custom = $('#pn').value === 'custom';
  $('#practiceCustomCountLabel').hidden = !custom;
  $('#pnCustom').required = custom;
});
$('#pf').onsubmit = (e) => { e.preventDefault(); generate(); };
$('#practiceAnswer').addEventListener('input', () => {
  if (PRACTICE_SESSION) {
    const question = PRACTICE_SESSION.questions[PRACTICE_SESSION.index];
    const id = question.id;
    const answer = $('#practiceAnswer').value;
    PRACTICE_SESSION.answers[id] = answer;
    if (Object.hasOwn(PRACTICE_SESSION.checkedAnswers || {}, id) &&
      answer.trim() !== PRACTICE_SESSION.checkedAnswers[id]) {
      delete PRACTICE_SESSION.results[id];
      delete PRACTICE_SESSION.checkedAnswers[id];
      delete PRACTICE_SESSION.feedbacks?.[id];
      $('#practiceFeedback').hidden = true;
      $('#practiceFeedback').textContent = '';
      $('#practiceFeedback').className = 'practice-feedback';
      practiceUpdateSessionStats();
      renderPracticeProgress();
      practiceSaveHistory();
    } else {
      practiceActiveSave();
    }
  }
});
$('#practiceCheck').onclick = () => {
  if (!PRACTICE_SESSION) return;
  const question = PRACTICE_SESSION.questions[PRACTICE_SESSION.index];
  const answer = $('#practiceAnswer').value.trim();
  if (!answer) {
    const feedback = $('#practiceFeedback');
    feedback.hidden = false;
    feedback.className = 'practice-feedback inconclusive';
    feedback.textContent = 'Enter an answer before checking.';
    return;
  }
  PRACTICE_SESSION.answers[question.id] = answer;
  const result = evaluateMathEquivalence(answer, question.answer, question.question);
  PRACTICE_SESSION.attemptedQuestions = PRACTICE_SESSION.attemptedQuestions || {};
  PRACTICE_SESSION.checkedAnswers = PRACTICE_SESSION.checkedAnswers || {};
  PRACTICE_SESSION.skippedQuestions = PRACTICE_SESSION.skippedQuestions || {};
  PRACTICE_SESSION.attemptedQuestions[question.id] = true;
  PRACTICE_SESSION.checkedAnswers[question.id] = answer;
  delete PRACTICE_SESSION.skippedQuestions[question.id];
  PRACTICE_SESSION.results[question.id] = result.status;
  PRACTICE_SESSION.feedbacks = PRACTICE_SESSION.feedbacks || {};
  PRACTICE_SESSION.feedbacks[question.id] = result;
  practiceUpdateSessionStats();
  renderPracticeFeedback(question, result);
  renderPracticeProgress();
  practiceSaveHistory();
};
$('#practiceHint').onclick = () => {
  if (!PRACTICE_SESSION) return;
  const id = PRACTICE_SESSION.questions[PRACTICE_SESSION.index].id;
  PRACTICE_SESSION.hintVisible = PRACTICE_SESSION.hintVisible || {};
  PRACTICE_SESSION.hintVisible[id] = true;
  $('#practiceHintText').hidden = false;
  practiceActiveSave();
};
$('#practiceSolution').onclick = () => {
  if (!PRACTICE_SESSION) return;
  const id = PRACTICE_SESSION.questions[PRACTICE_SESSION.index].id;
  PRACTICE_SESSION.solutionVisible = PRACTICE_SESSION.solutionVisible || {};
  PRACTICE_SESSION.solutionVisible[id] = true;
  $('#practiceSolutionText').hidden = false;
  practiceActiveSave();
};
$('#practicePrevious').onclick = () => {
  if (!PRACTICE_SESSION || PRACTICE_SESSION.index === 0) return;
  const currentQuestion = PRACTICE_SESSION.questions[PRACTICE_SESSION.index];
  PRACTICE_SESSION.answers[currentQuestion.id] = $('#practiceAnswer').value;
  PRACTICE_SESSION.index--;
  const previousQuestion = PRACTICE_SESSION.questions[PRACTICE_SESSION.index];
  delete PRACTICE_SESSION.skippedQuestions?.[previousQuestion.id];
  practiceActiveSave();
  renderPracticeQuestion();
};
$('#practiceNext').onclick = () => {
  if (!PRACTICE_SESSION) return;
  const question = PRACTICE_SESSION.questions[PRACTICE_SESSION.index];
  PRACTICE_SESSION.answers[question.id] = $('#practiceAnswer').value;
  PRACTICE_SESSION.skippedQuestions = PRACTICE_SESSION.skippedQuestions || {};
  if (!['correct', 'incorrect', 'inconclusive'].includes(PRACTICE_SESSION.results[question.id])) {
    PRACTICE_SESSION.skippedQuestions[question.id] = true;
  }
  practiceUpdateSessionStats();
  if (PRACTICE_SESSION.index === PRACTICE_SESSION.questions.length - 1) {
    PRACTICE_SESSION.index = PRACTICE_SESSION.questions.length - 1;
    practiceShowSummary();
  } else {
    PRACTICE_SESSION.index++;
    practiceActiveSave();
    renderPracticeQuestion();
  }
};
$('#practiceExit').onclick = () => {
  if (!PRACTICE_SESSION) return;
  if (!window.confirm('End this practice session? Your progress will be saved in session history.')) return;
  const question = PRACTICE_SESSION.questions[PRACTICE_SESSION.index];
  PRACTICE_SESSION.answers[question.id] = $('#practiceAnswer').value;
  practiceShowSummary(true);
};
$('#practiceClearHistory').onclick = () => {
  if (!window.confirm('Clear all saved practice session history?')) return;
  PRACTICE_HISTORY = [];
  practiceStorageSave();
  renderPracticeHistory();
};
practiceActiveRestore();
if (PRACTICE_SESSION) {
  selectPracticeTopic(PRACTICE_SESSION.topic);
  $('#practiceSetup').hidden = true;
  $('#practiceSummary').hidden = true;
  $('#practiceWorkspace').hidden = false;
  renderPracticeQuestion();
}
renderPracticeHistory();
math($('#prac'));
document.querySelectorAll('#nav button').forEach((b) => b.onclick = () => setView(b.dataset.view));

// ---- wiring ----
$('#tog').innerHTML = I.menu; $('#gear').innerHTML = I.gear;
$('#tog').onclick = () => $('#app').classList.toggle('collapsed');
const sidebarMedia = typeof matchMedia === 'function' ? matchMedia('(max-width:800px)') : null;
const applySidebarLayout = (event) => {
  if (!event.matches) $('#app').classList.remove('collapsed');
  else $('#app').classList.add('collapsed');
};
if (sidebarMedia) {
  applySidebarLayout(sidebarMedia);
  if (typeof sidebarMedia.addEventListener === 'function') sidebarMedia.addEventListener('change', applySidebarLayout);
  else if (typeof sidebarMedia.addListener === 'function') sidebarMedia.addListener(applySidebarLayout);
}
window.addEventListener('resize', () => applySidebarLayout({ matches: window.innerWidth <= 800 }));
$('#new').onclick = () => { if (busy) return; setView('chat'); setCurrentSession(null); ERR = null; if (small()) $('#app').classList.add('collapsed'); render(); $('#composerEditor').focus(); };
setupComposerTools();
setupPracticeMathKeyboard();
syncComposerSource();
updateMathPreview();
const composerEditor = $('#composerEditor');
composerEditor.addEventListener('input', updateComposer);
composerEditor.addEventListener('keyup', rememberComposerRange);
composerEditor.addEventListener('mouseup', rememberComposerRange);
document.addEventListener('focusin', (event) => {
  if (pendingMathfield && event.target !== pendingMathfield) {
    pendingMathfield = null;
    pendingMathfieldActions = [];
  }
  if (event.target === composerEditor) selectedMathField = null;
});
composerEditor.addEventListener('beforeinput', (event) => {
  if (event.inputType === 'historyUndo') { event.preventDefault(); undoEditor(); return; }
  if (event.inputType === 'historyRedo') { event.preventDefault(); redoEditor(); return; }
  if (event.target === composerEditor && pendingMathfield?.isConnected &&
      ['insertText', 'insertCompositionText'].includes(event.inputType) && event.data) {
    event.preventDefault();
    recordEditorUndo();
    pendingMathfieldActions.push({ kind: 'text', value: event.data });
    pendingMathfield.focus();
    return;
  }
  recordEditorUndo();
});
composerEditor.addEventListener('keydown', (event) => {
  const inMathField = event.target instanceof Element && event.target.closest('math-field');
  const modifier = event.ctrlKey || event.metaKey;
  if (modifier && event.key.toLowerCase() === 'z') {
    event.preventDefault();
    event.shiftKey ? redoEditor() : undoEditor();
    return;
  }
  if (modifier && event.key.toLowerCase() === 'y') {
    event.preventDefault();
    redoEditor();
    return;
  }
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && !inMathField) {
    event.preventDefault();
    submit();
  }
});
composerEditor.addEventListener('paste', (event) => {
  event.preventDefault();
  const text = event.clipboardData?.getData('text/plain') || '';
  if (!text) return;
  if (pendingMathfield?.isConnected) {
    recordEditorUndo();
    pendingMathfieldActions.push({ kind: 'text', value: text });
    pendingMathfield.focus();
    return;
  }
  recordEditorUndo();
  const range = getComposerRange();
  range.deleteContents();
  const pasted = document.createTextNode(text);
  range.insertNode(pasted);
  range.setStartAfter(pasted);
  range.collapse(true);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  composerRange = range.cloneRange();
  updateComposer();
});
document.addEventListener('selectionchange', rememberComposerRange);
$('#send').onclick = () => { if (busy) ctrl && ctrl.abort(); else submit(); };
document.querySelectorAll('.chip').forEach((c) => c.onclick = () => c.setAttribute('aria-pressed', c.getAttribute('aria-pressed') !== 'true'));
STARTERS.forEach((t) => {
  const b = document.createElement('button');
  b.textContent = t; b.onclick = () => ask(t);
  $('#starters').appendChild(b);
});
math($('#starters'));
$('#gear').onclick = () => { $('#menu').hidden = !$('#menu').hidden; };
$('#clear').onclick = () => { void clearAllConversations(); };
const th = localStorage.getItem('ema_theme') || 'auto';
document.documentElement.dataset.theme = th; $('#theme').value = th;
$('#theme').onchange = (e) => { document.documentElement.dataset.theme = e.target.value; try { localStorage.setItem('ema_theme', e.target.value); } catch (x) {} render(); };
historyLoadPromise = api('GET', '/api/v1/conversations').then((r) => {
  const localSessions = new Map(S.sessions.map((session) => [session.id, session]));
  const remoteSessions = new Map(normalizeSessions(r.conversations || [])
    .filter((session) => !deletedSessionIds.has(session.id))
    .map((session) => [session.id, session]));
  const merged = new Map();
  for (const id of new Set([...localSessions.keys(), ...remoteSessions.keys()])) {
    if (deletedSessionIds.has(id)) continue;
    const local = localSessions.get(id), remote = remoteSessions.get(id);
    if (busy && id === S.cur && local) {
      merged.set(id, local);
      continue;
    }
    merged.set(id, local && remote ? mergeConversation(local, remote) : local || remote);
  }
  S.sessions = [...merged.values()].sort((a, b) => b.updated - a.updated).slice(0, MAX_SAVED_SESSIONS);
  if (S.cur && !S.sessions.some((session) => session.id === S.cur)) setCurrentSession(null);
  persistHistory();
  for (const session of S.sessions) {
    const remote = remoteSessions.get(session.id);
    if (!remote || JSON.stringify(remoteConversation(session)) !== JSON.stringify(remoteConversation(remote))) {
      push(session).catch(() => setHistoryStatus('Chat history is saved in this browser but could not be synced to the server.'));
    }
  }
  render();
  void retryPendingConversationDeletes();
}).catch(() => {
  setHistoryStatus('Chat history is available on this browser, but the server could not be reached.');
  render();
});
render();
})();
