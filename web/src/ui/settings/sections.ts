// The Settings sections (ARCHITECTURE.md 19.5): each one draws itself from the settings and sends a change with
// `apply`, which calls `updateSettings`. The Shell checks each value, as for an agent.
import { about } from './about';
import { agents } from './agents';
import { appearance } from './appearance';
import { editor } from './editor';
import { files } from './files';
import { keyboard } from './keyboard';
import { permissions } from './permissions';
import { spell } from './spell';
import { updates } from './updates';
import type { SettingsCtx } from './context';
import type { SectionId } from './model';

export const SECTION_RENDER: Record<SectionId, (ctx: SettingsCtx) => Node[]> = {
  appearance,
  editor,
  spell,
  files,
  agents,
  permissions,
  keyboard,
  updates,
  about,
};
