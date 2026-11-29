// The annotations of the transactions that the table editor makes (ARCHITECTURE.md section 12). The update listener
// in table.ts, the table controller and its parts read and write them.
import { Annotation } from '@codemirror/state';

/** A main transaction that a table made from a cell editor. Its value is the controller of that table. */
export const cellEdit = Annotation.define<object>();
/** After this main transaction, the cell at the main cursor gets focus. */
export const focusCell = Annotation.define<boolean>();
/** A cell transaction that copies a change from the main document. */
export const fromMain = Annotation.define<boolean>();
