const ICONS = {
  bus: 'M5 17h14V7a3 3 0 0 0-3-3H8a3 3 0 0 0-3 3v10Zm0-7h14M7 17v3m10-3v3M8 14h1m6 0h1',
  bolt: 'm13 2-9 12h7l-1 8 10-12h-7l1-8Z',
  book: 'M12 7c-3-2-6-2-9-2v13c3 0 6 0 9 2 3-2 6-2 9-2V5c-3 0-6 0-9 2Zm0 0v13',
  dashboard: 'M3 3h8v8H3zM14 3h7v5h-7zM14 11h7v10h-7zM3 14h8v7H3z',
  chart: 'M4 4v16h16M9 15v-3m5 3V8m5 7V5',
  settings: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Zm0-5v2m0 14v2m9-9h-2M5 12H3m15.36-6.36-1.42 1.42M7.06 16.94l-1.42 1.42m12.72 0-1.42-1.42M7.06 7.06 5.64 5.64',
  moon: 'M20.5 15.5A8.5 8.5 0 0 1 8.5 3.5 8.5 8.5 0 1 0 20.5 15.5Z',
  sun: 'M12 3v2m0 14v2m9-9h-2M5 12H3m15.36-6.36-1.42 1.42M7.06 16.94l-1.42 1.42m12.72 0-1.42-1.42M7.06 7.06 5.64 5.64M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
  close: 'm18 6-12 12M6 6l12 12',
  shuffle: 'M3 6h3c4 0 7 12 12 12h3m-4-4 4 4-4 4M3 18h3c1.5 0 3-2 4-4m4-5c1-2 2-3 4-3h3m-4-4 4 4-4 4',
  layers: 'm12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5',
  review: 'M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v5l3 2',
  chevron: 'm6 9 6 6 6-6',
  arrow: 'M4 12h15m-6-6 6 6-6 6',
  check: 'm5 12 4 4L19 6',
  download: 'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
  upload: 'M12 16V4m-5 5 5-5 5 5M4 16v4h16v-4'
};

export function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const path = document.createElementNS(ns, 'path');
  for (const [key, value] of Object.entries({
    class: 'icon', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true'
  })) svg.setAttribute(key, value);
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value !== undefined && value !== null) node.setAttribute(name, value);
  }
  for (const child of children.flat(Infinity)) {
    if (child !== undefined && child !== null) node.append(child);
  }
  return node;
}

export function button(label, className, action, { symbol, pressed, disabled, id } = {}) {
  const node = el('button', {
    type: 'button', class: className, id, 'aria-pressed': pressed,
    disabled: disabled ? '' : null
  }, symbol ? icon(symbol) : null, label);
  node.addEventListener('click', action);
  return node;
}

export function select(label, options, selected, change) {
  const input = el('select', {}, options.map(([value, name]) => el('option', { value }, name)));
  input.value = selected;
  input.addEventListener('change', () => change(input.value));
  return el('label', { class: 'label' }, label, input);
}

export function section(title, secondary, ...children) {
  return el('section', { class: 'section' },
    el('div', { class: 'section-head' }, el('h2', {}, title), secondary ? el('span', {}, secondary) : null),
    children);
}

export function heading(title, description, id = 'page-title') {
  return el('header', { class: 'page-heading' }, el('h1', { id, tabindex: '-1' }, title),
    el('p', { class: 'subtle' }, description));
}

function inlineMarkup(text) {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/u).map(part => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) return el('strong', {}, part.slice(2, -2));
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) return el('code', {}, part.slice(1, -1));
    return part;
  });
}

export function theory(topic, label, open = false) {
  const lines = topic.pilula_teorica.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
  const examples = lines.filter(line => /^(?:\*\*)?exemplo\b/iu.test(line));
  const points = lines.filter(line => !examples.includes(line)).slice(0, 4);
  return el('details', { class: 'theory', open: open ? '' : null },
    el('summary', {}, el('span', {}, label), icon('chevron')),
    el('div', { class: 'theory-body' },
      el('ul', {}, points.map(line => el('li', {}, inlineMarkup(line.replace(/^[-*•]\s+/u, ''))))),
      examples.length ? el('p', { class: 'example' }, inlineMarkup(examples[0])) : null));
}

export function metric(value, title, tone) {
  return el('div', { class: 'metric tone-' + tone }, el('strong', {}, String(value)), el('span', {}, title));
}

export function formatDate(key, withYear = false) {
  const [year, month, day] = key.split('-');
  return day + '/' + month + (withYear ? '/' + year : '');
}

export function empty(message) {
  return el('p', { class: 'empty' }, message);
}
