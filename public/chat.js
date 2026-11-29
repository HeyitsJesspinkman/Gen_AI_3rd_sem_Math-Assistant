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

let S = { sessions: [], cur: null };
let busy = false, ctrl = null, key = '', ERR = null;
const cid = (() => { try { let c = localStorage.getItem('ema_cid'); if (!c) { c = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(''); localStorage.setItem('ema_cid', c); } return c; } catch (e) { return 'anonymous-session-id'; } })();
const FRESH = new WeakSet(), PLOTS = [];
try { S.sessions = JSON.parse(localStorage.getItem('ema_sessions') || '[]'); } catch (e) {}
const save = (s) => { try { localStorage.setItem('ema_sessions', JSON.stringify(S.sessions.slice(0, 50))); } catch (e) {} if (s) push(s); };
function push(s) { api('PUT', '/api/v1/conversations/' + s.id, { title: s.title, category: s.category, updated: s.updated, messages: s.messages }).catch(() => {}); }
const cur = () => S.sessions.find((s) => s.id === S.cur);
const small = () => matchMedia('(max-width:800px)').matches;

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const inl = (s) => s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/`(.+?)`/g, '<code>$1</code>');
const mathDelimiters = /(?:\$\$?[\s\S]*?\$\$?|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\])/;
function formulaMarkup(value) {
  const formula = String(value || '').trim();
  if (!formula) return '';
  return mathDelimiters.test(formula) ? esc(formula) : '$' + esc(formula) + '$';
}
function markdownMath(value) {
  const text = String(value || '');
  if (mathDelimiters.test(text)) return esc(text);
  const command = /\\([A-Za-z]+)/g;
  const allowed = new Set(['frac','dfrac','tfrac','sqrt','lim','int','sum','prod','Delta','delta','alpha','beta','gamma','theta','pi','sigma','omega','mu','lambda','phi','epsilon','cdot','times','div','leq','geq','neq','to','infty','partial','nabla','log','ln','sin','cos','tan','exp','mathrm','text','operatorname']);
  const withoutCommands = text.replace(/\\[A-Za-z]+/g, ' ').replace(/\b(?:sin|cos|tan|exp|ln|log|sqrt)\b/g, ' ');
  const mathOnly = !/\b[A-Za-z]{3,}\b/.test(withoutCommands) && /[\\^_{}=+*/-]/.test(text);
  if (mathOnly) return '$' + esc(text) + '$';

  const readArgument = (source, start) => {
    let index = start;
    while (/\s/.test(source[index] || '') && index < source.length) index++;
    if (source[index] === '{') {
      let depth = 1;
      for (index++; index < source.length && depth; index++) {
        if (source[index] === '\\') { index++; continue; }
        if (source[index] === '{') depth++;
        if (source[index] === '}') depth--;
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
    if (!allowed.has(name)) continue;
    let end = command.lastIndex;
    const args = name === 'frac' || name === 'dfrac' || name === 'tfrac' ? 2 : name === 'sqrt' || name === 'mathrm' || name === 'text' || name === 'operatorname' ? 1 : 0;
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
  (d.steps || []).forEach((s, i) => p.push(`${i + 1}. ${s.title}: ${s.explanation}`));
  if (d.answer) p.push('Answer: ' + d.answer);
  return p.filter(Boolean).join('\n');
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
  if (d.steps && d.steps.length) h += '<h4>Steps</h4><ol class="steps">' + d.steps.map((s) => `<li><strong>${esc(s.title || '')}</strong>${md(s.explanation)}</li>`).join('') + '</ol>';
  if (d.formulas && d.formulas.length) h += '<h4>Formulas used</h4><ul>' + d.formulas.map((f) => `<li>${formulaMarkup(f)}</li>`).join('') + '</ul>';
  if (d.answer) h += `<h4>Answer</h4><div class="answer">${md(d.answer)}</div>`;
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
  cp.onclick = () => { navigator.clipboard.writeText(plain(d)).then(() => { cp.classList.add('ok'); setTimeout(() => cp.classList.remove('ok'), 1200); }).catch(() => {}); };
  a.appendChild(cp);
  if (last) {
    const rg = document.createElement('button');
    rg.innerHTML = I.redo; rg.title = 'Regenerate'; rg.setAttribute('aria-label', 'Regenerate answer');
    rg.onclick = regen; a.appendChild(rg);
  }
  e.appendChild(a);
  return e;
}

function renderList() {
  const l = $('#list');
  l.textContent = '';
  S.sessions.forEach((s) => {
    const row = document.createElement('div');
    row.className = 'row' + (s.id === S.cur ? ' on' : '');
    const t = document.createElement('button');
    t.className = 'ti'; t.textContent = s.title; t.title = s.title;
    t.onclick = () => { setView('chat'); S.cur = s.id; ERR = null; if (small()) $('#app').classList.add('collapsed'); render(); };
    const d = document.createElement('button');
    d.className = 'del'; d.innerHTML = I.x; d.setAttribute('aria-label', 'Delete chat');
    d.onclick = () => { S.sessions = S.sessions.filter((x) => x !== s); if (S.cur === s.id) S.cur = null; api('DELETE', '/api/v1/conversations/' + s.id).catch(() => {}); save(); render(); };
    row.append(t, d); l.appendChild(row);
  });
  if (!l.children.length) { const p = document.createElement('p'); p.className = 'empty'; p.textContent = 'No chats yet'; l.appendChild(p); }
}

function render() {
  const s = cur(), msgs = s ? s.messages : [], box = $('#msgs');
  $('#welcome').hidden = msgs.length > 0;
  box.textContent = '';
  msgs.forEach((m, i) => {
    if (m.role === 'user') {
      const e = document.createElement('div'), d = document.createElement('div');
      e.className = 'msg u'; d.textContent = m.text; e.appendChild(d); box.appendChild(e);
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
    if (ERR.text) { const r = document.createElement('button'); r.textContent = 'Retry'; r.onclick = () => { const t = ERR.text; ERR = null; ask(t, true); }; e.appendChild(r); }
    box.appendChild(e);
  }
  math(box);
  PLOTS.splice(0).forEach(([el, p, prepared]) => drawPlot(el, p, prepared));
  renderList();
  sync();
  requestAnimationFrame(() => $('#thread').scrollTo({ top: $('#thread').scrollHeight, behavior: 'smooth' }));
}

function sync() {
  const send = $('#send');
  send.innerHTML = busy ? I.stop : I.send;
  send.setAttribute('aria-label', busy ? 'Stop' : 'Send');
  send.disabled = !busy && !$('#in').value.trim();
}

const opt = (k) => document.querySelector(`[data-opt="${k}"]`).getAttribute('aria-pressed') === 'true';

async function ask(text, redo) {
  text = (text || '').trim();
  if (busy || !text) return;
  let s = cur();
  if (!s) {
    s = { id: 'c' + Date.now(), title: text.replace(/\$/g, '').slice(0, 48), category: '', messages: [], updated: Date.now() };
    S.sessions.unshift(s); S.cur = s.id;
  }
  if (!redo) s.messages.push({ role: 'user', text });
  ERR = null; busy = true; ctrl = new AbortController();
  render();
  try {
    if (!key) key = (await (await fetch('/api/config', { signal: ctrl.signal })).json()).demoKey;
    const history = s.messages.slice(0, -1).slice(-6).map((m) => ({ role: m.role, text: m.role === 'user' ? m.text : plain(m.data).slice(0, 600) }));
    const r = await fetch('/api/v1/chat', {
      method: 'POST', signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', 'x-api-key': key },
      body: JSON.stringify({ message: text, history, options: { steps: opt('steps'), plot: opt('plot'), sheet: opt('sheet') } })
    });
    const j = await r.json();
    if (!r.ok) throw new Error((j.error && j.error.message) || 'Request failed.');
    const m = { role: 'assistant', data: j.result };
    FRESH.add(m); s.messages.push(m);
    if (j.result.category && (j.result.category !== 'other' || !s.category)) s.category = j.result.category;
    s.updated = Date.now(); save(s);
  } catch (e) {
    ERR = e.name === 'AbortError' ? { msg: 'Stopped.' } : { msg: e.message === 'Failed to fetch' ? 'Could not reach the server.' : e.message, text };
  } finally { busy = false; ctrl = null; render(); }
}

function regen() {
  const s = cur();
  if (!s || busy) return;
  if (s.messages.length && s.messages[s.messages.length - 1].role === 'assistant') s.messages.pop();
  const u = s.messages[s.messages.length - 1];
  if (u && u.role === 'user') ask(u.text, true);
}

function submit() {
  const t = $('#in').value;
  if (!t.trim()) return;
  $('#in').value = ''; grow(); ask(t);
}
function grow() { const t = $('#in'); t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 200) + 'px'; sync(); }

// ---- library and practice ----
const TOPICS = ['Differentiation', 'Integration', 'Matrices', 'Eigenvalues', 'Differential equations', 'Laplace transforms', 'Fourier series', 'Vector calculus', 'Probability', 'Numerical methods', 'Complex analysis'];
async function api(method, url, body) {
  if (!key) key = (await (await fetch('/api/config')).json()).demoKey;
  const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json', 'x-api-key': key, 'x-client-id': cid }, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json();
  if (!r.ok) throw new Error((d.error && d.error.message) || 'Request failed.');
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
async function generate() {
  const t = $('#pq').value.trim(), out = $('#pres');
  if (!t) return;
  loading(out);
  try {
    const r = await api('POST', '/api/v1/practice', { topic: t, count: +$('#pn').value, difficulty: $('#pd').value });
    out.textContent = '';
    const questions = Array.isArray(r.questions) ? r.questions : [];
    if (!questions.length) {
      const empty = document.createElement('p'); empty.className = 'empty';
      empty.textContent = 'No questions were generated. Try another topic.'; out.appendChild(empty);
    }
    questions.forEach((q, i) => {
      const c = document.createElement('div');
      c.className = 'fcard';
      const hint = String(q.hint || '').replace(/^\s*hint:\s*/i, '');
      c.innerHTML = `<strong>Question ${i + 1}</strong>${md(q.question)}${hint ? `<p class="muted">${markdownMath('Hint: ' + hint)}</p>` : ''}<textarea placeholder="Write your answer here" aria-label="Your answer"></textarea><button class="sec">Submit and show solution</button><div class="sol" hidden><strong>Solution</strong>${md(q.answer)}</div>`;
      c.querySelector('button').onclick = (e) => { c.querySelector('.sol').hidden = false; e.target.hidden = true; math(c); };
      out.appendChild(c);
    });
    math(out);
  } catch (e) { showErr(out, e); }
}
TOPICS.forEach((t) => { const b = document.createElement('button'); b.textContent = t; b.onclick = () => lookup(t); $('#topics').appendChild(b); });
$('#lf').onsubmit = (e) => { e.preventDefault(); lookup($('#lq').value); };
$('#pf').onsubmit = (e) => { e.preventDefault(); generate(); };
document.querySelectorAll('#nav button').forEach((b) => b.onclick = () => setView(b.dataset.view));

// ---- wiring ----
$('#tog').innerHTML = I.menu; $('#gear').innerHTML = I.gear;
$('#tog').onclick = () => $('#app').classList.toggle('collapsed');
if (small()) $('#app').classList.add('collapsed');
$('#new').onclick = () => { if (busy) return; setView('chat'); S.cur = null; ERR = null; if (small()) $('#app').classList.add('collapsed'); render(); $('#in').focus(); };
$('#in').addEventListener('input', grow);
$('#in').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); } });
$('#send').onclick = () => { if (busy) ctrl && ctrl.abort(); else submit(); };
document.querySelectorAll('.chip').forEach((c) => c.onclick = () => c.setAttribute('aria-pressed', c.getAttribute('aria-pressed') !== 'true'));
STARTERS.forEach((t) => {
  const b = document.createElement('button');
  b.textContent = t; b.onclick = () => ask(t);
  $('#starters').appendChild(b);
});
math($('#starters'));
$('#gear').onclick = () => { $('#menu').hidden = !$('#menu').hidden; };
$('#clear').onclick = () => { if (confirm('Delete all saved chats?')) { S.sessions.forEach((s) => api('DELETE', '/api/v1/conversations/' + s.id).catch(() => {})); S.sessions = []; S.cur = null; save(); $('#menu').hidden = true; render(); } };
const th = localStorage.getItem('ema_theme') || 'auto';
document.documentElement.dataset.theme = th; $('#theme').value = th;
$('#theme').onchange = (e) => { document.documentElement.dataset.theme = e.target.value; try { localStorage.setItem('ema_theme', e.target.value); } catch (x) {} render(); };
api('GET', '/api/v1/conversations').then((r) => {
  if (busy) return;
  const known = new Set((r.conversations || []).map((c) => c.id)), m = new Map(S.sessions.map((s) => [s.id, s]));
  (r.conversations || []).forEach((c) => { const l = m.get(c.id); if (!l || (c.updated || 0) > (l.updated || 0)) m.set(c.id, c); });
  S.sessions = [...m.values()].sort((a, b) => (b.updated || 0) - (a.updated || 0));
  S.sessions.forEach((s) => { if (!known.has(s.id) && s.messages.length) push(s); });
  save(); render();
}).catch(() => {});
render();
})();
