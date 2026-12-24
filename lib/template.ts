// The markup is built with DOM calls rather than parsed from an HTML string:
// parsing strings throws on pages that enforce Trusted Types
// (`require-trusted-types-for 'script'`).

const SVG_NS = 'http://www.w3.org/2000/svg';

type Attrs = Record<string, string>;
type Child = Element | string;

function fill(el: Element, attrs: Attrs, children: Child[]) {
  for (const name of Object.keys(attrs)) el.setAttribute(name, attrs[name]);
  for (const child of children) {
    el.appendChild(typeof child === 'string' ? el.ownerDocument.createTextNode(child) : child);
  }
}

export function createTemplate(doc: Document): HTMLElement {
  const h = (tag: string, attrs: Attrs = {}, ...children: Child[]): HTMLElement => {
    const el = doc.createElement(tag);
    fill(el, attrs, children);
    return el;
  };
  const div = (cls: string, ...children: Child[]) => h('div', { class: cls }, ...children);

  const svg = (tag: string, attrs: Attrs, ...children: Child[]): Element => {
    const el = doc.createElementNS(SVG_NS, tag);
    fill(el, attrs, children);
    return el;
  };
  const icon = (...shapes: Element[]) => svg('svg', {
    width: '20', height: '20', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
    'aria-hidden': 'true', focusable: 'false',
  }, ...shapes);
  const polyline = (points: string) => svg('polyline', { points });
  const line = (x1: string, y1: string, x2: string, y2: string) => svg('line', { x1, y1, x2, y2 });

  const iconButton = (cls: string, title: string, label: string, $icon: Element) =>
    h('button', { type: 'button', class: 'easyepoch-icon ' + cls, title, 'aria-label': label }, $icon);
  const textButton = (cls: string, label: string) =>
    h('button', { type: 'button', class: cls + ' easyepoch-btn', title: label }, label);

  const range = (n: number) => Array.from({ length: n });
  // Every cell starts at tabindex="-1" (roving tabindex): render() only ever
  // has to touch the single cell it promotes to / demotes from tabindex="0".
  const row = () => h('tr', { role: 'row' },
    ...range(7).map(() => h('td', { role: 'gridcell', tabindex: '-1' })));

  return h('div', {
    class: 'easyepoch-wrapper', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Date picker',
  },
    div('easyepoch-date-picker',
      div('easyepoch-day-header'),
      div('easyepoch-date-section',
        div('easyepoch-month-and-year'),
        div('easyepoch-date'),
        div('easyepoch-select-pane',
          iconButton('easyepoch-icon-calender active', 'Select date from calendar!', 'Select date from calendar',
            icon(svg('rect', { x: '3', y: '4', width: '18', height: '18', rx: '2', ry: '2' }),
              line('16', '2', '16', '6'), line('8', '2', '8', '6'), line('3', '10', '21', '10'))),
          div('easyepoch-time', '12:00 PM'),
          iconButton('easyepoch-icon-time', 'Select time', 'Select time',
            icon(svg('circle', { cx: '12', cy: '12', r: '10' }), polyline('12 6 12 12 16 14'))))),
      div('easyepoch-picker-section',
        div('easyepoch-calender-section',
          div('easyepoch-month-switcher easyepoch-select-pane',
            iconButton('easyepoch-icon-previous', 'Previous month', 'Previous month', icon(polyline('15 18 9 12 15 6'))),
            h('div', { class: 'easyepoch-selected-date', 'aria-live': 'polite' }),
            iconButton('easyepoch-icon-next', 'Next month', 'Next month', icon(polyline('9 18 15 12 9 6')))),
          div('easyepoch-calender',
            h('table', { role: 'grid' },
              h('thead', {},
                h('tr', { role: 'row' },
                  ...['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => h('th', { scope: 'col' }, d)))),
              h('tbody', {}, ...range(6).map(row))))),
        div('easyepoch-time-section',
          h('input', { type: 'time', value: '12:00', 'aria-label': 'Time' }))),
      div('easyepoch-bottom-part',
        textButton('easyepoch-cancel-btn', 'Cancel'),
        textButton('easyepoch-ok-btn', 'OK'))));
}
