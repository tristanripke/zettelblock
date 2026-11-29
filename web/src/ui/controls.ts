// The window controls of the chrome row (ARCHITECTURE.md 19.3): Windows
// buttons with Segoe Fluent Icons, the Linux styles yaru, breeze, and
// neutral from windowState.buttonLayout, and none on macOS or with the Linux
// system title bar. Each button sends windowCommand.
import { h } from '../widgets/dom';
import type { ControlsLayout } from './chromemodel';
import type { ButtonName, WindowState } from './state';
import { shellCall } from './store';
import { t } from '../i18n';

const LABELS: Record<ButtonName, string> = { get minimize() {
    return t('ui.controls.minimize');
  }, get maximize() {
    return t('ui.controls.maximize');
  }, get close() {
    return t('ui.controls.close');
  } };

/** Segoe Fluent Icons code points (18.3.8): minimize, maximize, restore, close. */
const GLYPHS = { minimize: String.fromCodePoint(0xe921), maximize: String.fromCodePoint(0xe922), restore: String.fromCodePoint(0xe923), close: String.fromCodePoint(0xe8bb) };

/** Small line icons for the Linux styles, on a 16 x 16 box. */
function linuxIcon(name: ButtonName, restore: boolean) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  const d =
    name === 'minimize'
      ? 'M4 8.5h8'
      : name === 'close'
        ? 'M4.5 4.5l7 7M11.5 4.5l-7 7'
        : restore
          ? 'M5.5 6.5h5v5h-5z M7 4.5h4.5v4.5'
          : 'M4.5 4.5h7v7h-7z';
  path.setAttribute('d', d);
  svg.appendChild(path);
  return svg;
}

export function command(action: 'minimize' | 'maximize' | 'restore' | 'close') {
  // Close can ask a save question for each untitled tab first (19.6): no time limit.
  void shellCall('windowCommand', { action }, action === 'close' ? { timeoutMs: 0 } : undefined).catch((e) => console.warn('[zettelblock] windowCommand failed', e));
}

/** The buttons in their order. Maximize turns into restore while the window is maximized. */
export function renderControls(layout: ControlsLayout, w: WindowState): HTMLElement | null {
  if (layout.side === null || layout.buttons.length === 0) return null;
  const restore = w.maximized || w.fullscreen;
  return h(
    'div',
    { class: `zb-controls zb-controls-${layout.style} zb-controls-${layout.side}` },
    layout.buttons.map((name) => {
      const label = name === 'maximize' && restore ? t('ui.controls.restore') : LABELS[name];
      const action = name === 'maximize' ? (restore ? 'restore' : 'maximize') : name;
      return h(
        'button',
        {
          type: 'button',
          class: `zb-control zb-control-${name}`,
          'aria-label': label,
          title: label,
          tabindex: -1,
          'data-control': name,
          on: { click: () => command(action) },
        },
        layout.style === 'windows'
          ? h('span', { class: 'zb-glyph', 'aria-hidden': 'true' }, name === 'maximize' && restore ? GLYPHS.restore : GLYPHS[name])
          : h('span', { class: 'zb-control-face' }, linuxIcon(name, restore)),
      );
    }),
  );
}
