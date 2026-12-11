// The fake Shell's answers to the shellCall methods of the page (ARCHITECTURE.md 19.4), with the fake agents, the
// fake license notices and the applications menu entry they report.
import { canShowTable, isViewMode } from '../../src/modes';
import { paneById, panesOf, type PaneNode, type PaneSide } from '../../src/panes';
import type { ShellMessage } from '../../src/protocol';
import type { ShellCallMessage } from '../../src/shell';
import { AGENT_ACTIONS } from '../../src/ui/settings/model';
import { baseName, dirOf, HOST_ONLY, NO_HOST, PRESET, SAMPLE_DIR, samplePath, SEP, TAURI } from '../env';
import { LANGUAGES } from '../fakespell';
import { $ } from '../kit';
import { redraw } from './redraw';
import { applySettings } from './settings';
import {
  active,
  closedTabs,
  closeTabCalls,
  dirty,
  fakeClipboard,
  fakePaneId,
  fakeRecovery,
  fakeSettings,
  fakeTree,
  nextFakeId,
  order,
  paths,
  setFakePaneId,
  setFakePanesCollapsed,
  setFakePrivacySeen,
  setWindowNote,
  tabModes,
} from './state';
import {
  closeWithQuestion,
  fakeDrops,
  fakeMove,
  needTab,
  newUntitled,
  openDoc,
  openSample,
  SAMPLES,
  setViewMode,
  showDoc,
  syncFakeTree,
  tabInfo,
  tabStateSoon,
} from './tabs';
import { send } from './transport';
import { runUpdate, sendWindowState } from './window';

/** The shellCall methods that a Shell without the window UI answers. */
const HOST_ONLY_METHODS = new Set(['getSettings', 'updateSettings', 'spellInfo', 'folderDialog', 'openExternal', 'readNotices', 'agentsInfo', 'agentConnect', 'setAgentPermissions']);

/** The real THIRD_PARTY_NOTICES.md of the repository (about 400 KB), for noticesSizeCheck. */
export const REAL_NOTICES: string =
  Object.values(import.meta.glob<string>('../../../THIRD_PARTY_NOTICES.md', { query: '?raw', import: 'default', eager: true }))[0] ?? '';

/** A fake THIRD_PARTY_NOTICES.md: headings and license texts in code fences, long enough to scroll. */
export const FAKE_NOTICES = [
  '# Third-party notices',
  '',
  'Zettelblock includes the third-party software below. Each part stays under its own license.',
  ...['CodeMirror (MIT)', 'Lezer (MIT)', 'KaTeX (MIT)', 'Cascadia Code (SIL OFL 1.1)'].flatMap((name) => [
    '',
    `## ${name}`,
    '',
    '```',
    ...Array.from({ length: 18 }, (_, i) => `Fake license text of the harness for ${name}, line ${i + 1}.`),
    '```',
  ]),
].join('\n');
/** What the fake Shell answers to readNotices: the small fake, or the real file during noticesSizeCheck. */
let noticesText = FAKE_NOTICES;
export const setNoticesText = (text: string) => {
  noticesText = text;
};

/** The fake applications menu entry of the AppImage (18.6). */
let fakeAppMenuAdded = false;

/* Settings, Agents (8.1): Claude Code is found and connected, Codex is found but out of date, OpenCode is not found. */
const HOME = TAURI && PRESET.platform !== 'windows' ? (PRESET.platform === 'macos' ? '/Users/ana' : '/home/ana') : 'C:\\Users\\ana';
const homePath = (...parts: string[]) => [HOME, ...parts].join(SEP);
const fakeAgents = [
  { id: 'claude', name: 'Claude Code', detected: true, installed: true, current: true, path: homePath('.claude', 'skills', 'zettelblock', 'SKILL.md') },
  { id: 'codex', name: 'Codex', detected: true, installed: true, current: false, path: homePath('.agents', 'skills', 'zettelblock', 'SKILL.md') },
  { id: 'opencode', name: 'OpenCode', detected: false, installed: false, current: false, path: homePath('.config', 'opencode', 'skills', 'zettelblock', 'SKILL.md') },
];
const FAKE_SKILL = '---\nname: zettelblock\ndescription: Show and edit markdown files in Zettelblock while the user watches. Uses the zblock command line.\n---\n\n# Zettelblock\n\n(the full skill text comes from agents/skills/zettelblock/SKILL.md)\n';

function fakeAgentsInfo() {
  const cli = samplePath('zblock.exe');
  // Each agent has its own copy, also OpenCode.
  return {
    agents: fakeAgents.map((a) => ({ ...a })),
    cli,
    skill: FAKE_SKILL,
    agentsMd:
      '## Zettelblock\n\nZettelblock, a markdown editor with live preview, runs on this computer. Use the `zblock` command line\nto show files to me and to edit files that I have open: `zblock open <file>`, `zblock read <file>`,\n`zblock replace <file> --old <file> --new <file>`. Text for edits comes from a file or stdin.\nRun `zblock help` for all commands.\n',
    mcpJson: JSON.stringify({ mcpServers: { zettelblock: { command: cli, args: ['mcp'] } } }, null, 2),
  };
}

/** The fake answers to the methods of 19.4. A thrown error becomes `shellReply.error`. */
function fakeCall(method: string, p: Record<string, unknown>): unknown {
  switch (method) {
    case 'open': {
      const list = Array.isArray(p.paths) ? (p.paths as unknown[]).filter((x): x is string => typeof x === 'string') : [];
      if (list.length === 0) throw new Error('open needs paths.');
      const ids = list.map((path) => {
        const name = baseName(path);
        if (!order.includes(name)) openDoc(name, SAMPLES[name] ?? '', path, isViewMode(p.mode) ? p.mode : undefined);
        return name;
      });
      // As the Shell's open (ARCHITECTURE.md 7): the files wait in the background unless focus or front asks for the last one.
      if (p.focus === true || p.front === true) showDoc(ids[ids.length - 1]);
      return { tabs: ids.map(tabInfo) };
    }
    case 'new':
      newUntitled();
      return { tab: tabInfo(active) };
    case 'closeTab': {
      const id = needTab(p.tabId);
      closeTabCalls.push(id);
      return closeWithQuestion(id);
    }
    case 'recoveryAction': {
      // The buttons of the recovery bar (3.2): open the kept edits in a new tab, or discard them. Then recoveryDone.
      const id = needTab(p.tabId);
      fakeRecovery.calls.push({ tabId: id, action: String(p.action) });
      if (fakeRecovery.fail) throw new Error('The kept edits could not be read.');
      const offer = fakeRecovery.offers.get(id);
      if (!offer) throw new Error('This tab has no kept edits.');
      if (p.action === 'openSeparately') {
        const name = `recovered_${baseName(paths.get(id) ?? `${id}.md`)}`;
        openDoc(name, offer.text, samplePath(name));
        showDoc(name);
      } else if (p.action !== 'discard') throw new Error('action must be openSeparately or discard.');
      fakeRecovery.offers.delete(id);
      send({ type: 'recoveryDone', docId: id });
      return { ok: true };
    }
    case 'focusTab':
      showDoc(needTab(p.tabId));
      return { ok: true };
    case 'save': {
      const id = needTab(p.tabId);
      const path = paths.get(id);
      if (!path) throw new Error('The tab has no file yet. Use saveDialog.');
      dirty.delete(id);
      send({ type: 'saved', docId: id, path, dir: dirOf(path) });
      tabStateSoon();
      return { ok: true };
    }
    case 'rename': {
      const id = needTab(p.tabId);
      const name = typeof p.name === 'string' ? p.name.trim() : '';
      if (!name || /[\\/]/.test(name)) throw new Error('The name must be a file name, not a path.');
      const old = paths.get(id);
      if (!old) throw new Error('The tab has no file yet.');
      const path = samplePath(name);
      paths.set(id, path);
      send({ type: 'saved', docId: id, path, dir: dirOf(path) });
      tabStateSoon();
      return { tab: tabInfo(id) };
    }
    case 'setViewMode': {
      const id = needTab(p.tabId);
      if (!isViewMode(p.mode)) throw new Error('mode must be markdown, plain, or table.');
      if (p.mode === 'table' && !canShowTable(tabModes.get(id)?.fileType ?? null)) throw new Error('This file type has no table view.');
      setViewMode(p.mode, id);
      return { tab: tabInfo(id) };
    }
    case 'setTheme': {
      const patch: Record<string, unknown> = {};
      if (p.mode !== undefined) patch.mode = p.mode;
      if (p.name !== undefined) patch.name = p.name;
      const s = applySettings(patch);
      return { mode: s.mode, name: s.name };
    }
    case 'getSettings':
      return { ...fakeSettings };
    case 'updateSettings':
      return applySettings(p);
    case 'setAgentPermissions': {
      // The page-only call of Settings, Agent permissions (8.2): known keys, true or false, all checked first.
      const current = fakeSettings.agentPermissions as Record<string, boolean>;
      for (const [key, v] of Object.entries(p)) {
        if (!AGENT_ACTIONS.some((a) => a.key === key)) throw new Error(`Unknown agent action "${key}".`);
        if (typeof v !== 'boolean') throw new Error(`The switch of ${key} must be true or false.`);
      }
      fakeSettings.agentPermissions = { ...current, ...(p as Record<string, boolean>) };
      if (TAURI) send({ type: 'settingsChanged', ...fakeSettings });
      return { ...fakeSettings };
    }
    case 'setContentWidth':
      return { width: (applySettings({ contentWidth: p.width ?? null }) as { contentWidth: number | null }).contentWidth };
    case 'windowCommand':
      switch (p.action) {
        case 'minimize':
          sendWindowState({ focused: false }, 'minimized');
          break;
        case 'maximize':
          sendWindowState({ maximized: true }, 'maximized');
          break;
        case 'restore':
          sendWindowState({ maximized: false, fullscreen: false }, 'restored');
          break;
        case 'close':
          setWindowNote('the window would close now');
          break;
        case 'startDrag':
        case 'startResize':
        case 'showMenu':
          setWindowNote(`${p.action}${p.edge ? ` ${String(p.edge)}` : ''}${typeof p.x === 'number' ? ` at ${p.x},${p.y}` : ''}`);
          break;
        default:
          throw new Error(`Unknown window action "${String(p.action)}".`);
      }
      return { ok: true };
    case 'tabOrder': {
      const next = Array.isArray(p.order) ? (p.order as unknown[]) : [];
      const same = next.length === order.length && next.every((id) => typeof id === 'string' && order.includes(id));
      if (!same) throw new Error('tabOrder must list each open tab once.');
      order.splice(0, order.length, ...(next as string[]));
      // With the tree, the order holds inside each pane.
      for (const pane of panesOf(fakeTree)) pane.tabIds.sort((a, b) => order.indexOf(a) - order.indexOf(b));
      syncFakeTree();
      if (typeof p.activeTabId === 'string' && p.activeTabId !== active) showDoc(needTab(p.activeTabId));
      tabStateSoon();
      redraw.tabs();
      return { ok: true };
    }
    case 'paneMoveTab': {
      fakeMove(needTab(p.tabId), String(p.paneId), (p.side as PaneSide | null) ?? null, typeof p.index === 'number' ? p.index : undefined);
      return { ok: true };
    }
    case 'paneFocus': {
      syncFakeTree();
      const showing = paneById(fakeTree, String(p.paneId))?.showing;
      setFakePaneId(String(p.paneId));
      if (showing && showing !== active) showDoc(showing);
      return { ok: true };
    }
    case 'paneSizes': {
      const walk = (node: PaneNode) => {
        if (node.type === 'pane') return;
        if (node.id === p.splitId) node.sizes = [...(p.sizes as number[])];
        node.children.forEach(walk);
      };
      walk(fakeTree);
      return { ok: true };
    }
    case 'panesCollapsed':
      setFakePanesCollapsed(p.collapsed === true);
      return { ok: true };
    case 'fileDropPlace': {
      const name = fakeDrops.get(String(p.dropId)) ?? 'Dropped.md';
      const docId = `dropped-${nextFakeId()}`;
      const target = typeof p.paneId === 'string' ? p.paneId : fakePaneId;
      setFakePaneId(target);
      openDoc(docId, `# ${name}\n\nA file dropped in from outside the window.\n`, `C:\\Dropped\\${name}`);
      syncFakeTree();
      if (p.side) fakeMove(docId, target, p.side as PaneSide, undefined);
      else fakeMove(docId, target, null, typeof p.index === 'number' ? p.index : undefined);
      return { ok: true };
    }
    case 'reopenClosedTab': {
      const last = closedTabs.pop();
      if (!last) return { tab: null };
      openDoc(last.docId, last.text, last.path, last.mode);
      showDoc(last.docId);
      return { tab: tabInfo(last.docId) };
    }
    case 'closeOtherTabs': {
      const keep = needTab(p.tabId);
      // An interactive close, as the user's own action. A Cancel stops the rest (as the Shell).
      return (async () => {
        for (const id of [...order]) {
          if (id !== keep && !(await closeWithQuestion(id)).ok) break;
        }
        return { ok: true };
      })();
    }
    case 'revealInFolder':
      setWindowNote(`reveal ${paths.get(needTab(p.tabId)) ?? '(no file)'}`);
      return { ok: true };
    case 'openDialog': {
      if ($<HTMLInputElement>('cancel-dialogs')?.checked) return { paths: [] };
      const picked = Object.keys(SAMPLES).filter((n) => !order.includes(n)).slice(0, p.multiple ? 2 : 1);
      // The Shell opens the picked files itself (19.4).
      picked.forEach((n) => openSample(n));
      return { paths: picked.map(samplePath) };
    }
    case 'saveDialog': {
      const id = needTab(p.tabId);
      if ($<HTMLInputElement>('cancel-dialogs')?.checked) return { path: null };
      const path = samplePath(`${id}.md`);
      paths.set(id, path);
      dirty.delete(id);
      send({ type: 'saved', docId: id, path, dir: SAMPLE_DIR });
      tabStateSoon();
      return { path };
    }
    case 'folderDialog':
      return { path: $<HTMLInputElement>('cancel-dialogs')?.checked ? null : SAMPLE_DIR };
    case 'clipboardRead':
      // The text, and the copied HTML fragment or null.
      return { ...fakeClipboard };
    case 'privacyNoticeSeen':
      if (typeof p.version !== 'string') throw new Error('privacyNoticeSeen needs a version.');
      setFakePrivacySeen(p.version);
      redraw.whatsNew();
      return { ok: true };
    case 'spellInfo':
      return { supported: LANGUAGES.map((tag) => ({ tag, name: tag === 'de-DE' ? 'German (Germany)' : 'English (United States)' })), addHint: PRESET.spellHint };
    case 'openExternal':
      if (typeof p.target !== 'string') throw new Error('openExternal needs a target.');
      setWindowNote(`open ${p.target}`);
      return { ok: true };
    case 'agentsInfo':
      return fakeAgentsInfo();
    case 'agentConnect': {
      const agent = fakeAgents.find((a) => a.id === p.agent);
      if (!agent) throw new Error('agent must be claude, codex, or opencode.');
      agent.installed = p.remove !== true;
      agent.current = agent.installed;
      return { ok: true, path: agent.installed ? agent.path : null };
    }
    case 'updateCommand':
      runUpdate(p.action);
      return { ok: true };
    case 'readNotices':
      return { text: noticesText };
    case 'appMenu': {
      // The Linux presets play an AppImage, except "system title bar", which plays a .deb install.
      const available = TAURI && PRESET.platform === 'linux' && PRESET.id !== 'linux-system';
      const path = available ? '/home/ana/.local/share/applications/app.zettelblock.desktop' : null;
      if (p.action === 'add' || p.action === 'remove') {
        if (!available) throw new Error('The applications menu entry is only for the AppImage.');
        fakeAppMenuAdded = p.action === 'add';
      } else if (p.action !== 'status') throw new Error('Parameter action must be status, add, or remove.');
      return { available, added: available && fakeAppMenuAdded, path };
    }
    default:
      throw new Error(`Unknown method "${method}".`);
  }
}

export async function answerShellCall(msg: ShellCallMessage) {
  // A Shell without `host` takes no shellCall, and the page does not send one there.
  if (NO_HOST) return;
  let reply: ShellMessage;
  try {
    const method = String(msg.method);
    if (HOST_ONLY && !HOST_ONLY_METHODS.has(method)) throw new Error(`This Shell does not take ${method}.`);
    reply = { type: 'shellReply', callId: msg.callId, result: await fakeCall(method, (msg.params ?? {}) as Record<string, unknown>) };
  } catch (e) {
    reply = { type: 'shellReply', callId: msg.callId, error: { message: e instanceof Error ? e.message : String(e) } };
  }
  send(reply);
}
