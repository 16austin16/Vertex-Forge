// The tab strip above the editor tabs (shown by main.js while there is more than one tab).
import { tip } from './src/ui/tips.js';

const bar = document.getElementById('tabs');
const make = (tag, cls, text) => { const n = document.createElement(tag); n.className = cls; if (text != null) n.textContent = text; return n; };

window.vfTabs.onState(({ active, tabs }) => {
  bar.replaceChildren(...tabs.map((t) => {
    const n = make('div', 'tab' + (t.id === active ? ' active' : ''));
    n.title = `${t.title}\n${tip(t.closable ? 'tab strip/tab' : 'tab strip/my tab')}${t.busy ? `\n${tip('tab strip/busy')}` : ''}`;
    if (t.busy) n.append(make('span', 'busy'));
    n.append(make('span', 'label', t.label));
    if (t.dirty) n.append(make('span', 'dirty', '•'));
    if (t.closable) {
      const x = make('span', 'x', '×');
      x.title = tip('tab strip/close');
      x.addEventListener('click', (e) => { e.stopPropagation(); window.vfTabs.close(t.id); });
      n.append(x);
    }
    n.addEventListener('mousedown', (e) => { if (e.button === 0) window.vfTabs.select(t.id); });
    n.addEventListener('auxclick', (e) => { if (e.button === 1 && t.closable) window.vfTabs.close(t.id); });
    return n;
  }));
});
window.vfTabs.ready();
