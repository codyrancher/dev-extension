// Tables in a note: the four nodes ProseMirror's table module edits, and the commands the toolbar
// gives them.
//
// Written here on `@tiptap/pm/tables` rather than taken from @tiptap/extension-table, which is not
// installed: a new package changes the lockfile every workspace's node_modules is shared by. What
// they do is the same - a table holds rows, a row holds header and body cells, a cell holds blocks,
// and prosemirror-tables' `tableEditing` gives cell selection, Tab between cells and fixing a table
// an edit left ragged.
//
// No column resizing: a note's table is as wide as the note, its columns as wide as what is in
// them, and the HTML a note keeps carries no widths for the Markdown it is read as to lose.
import { Node, mergeAttributes, findParentNodeClosestToPos } from '@tiptap/core';
import type { Editor } from '@tiptap/core';
import type { Schema } from '@tiptap/pm/model';
import { TextSelection } from '@tiptap/pm/state';
import {
  tableEditing, goToNextCell, addRowAfter, addRowBefore, addColumnAfter, addColumnBefore,
  deleteRow, deleteColumn, deleteTable, toggleHeaderRow, isInTable, CellSelection,
} from '@tiptap/pm/tables';

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    strataTable: {
      /** A table where the selection is, its first row a header row unless asked otherwise. */
      insertTable: (options?: { rows?: number; cols?: number; withHeaderRow?: boolean }) => ReturnType;
      addRowBefore: () => ReturnType;
      addRowAfter: () => ReturnType;
      addColumnBefore: () => ReturnType;
      addColumnAfter: () => ReturnType;
      deleteRow: () => ReturnType;
      deleteColumn: () => ReturnType;
      deleteTable: () => ReturnType;
      toggleHeaderRow: () => ReturnType;
      goToNextCell: () => ReturnType;
      goToPreviousCell: () => ReturnType;
    };
  }
}

/** The part each node plays for prosemirror-tables, which reads it off the schema. */
const TABLE_ROLES: Record<string, string> = {
  table: 'table', tableRow: 'row', tableCell: 'cell', tableHeader: 'header_cell',
};

/** A cell's span, as the HTML says it and only when it is not 1. */
const span = (name: 'colspan' | 'rowspan') => ({
  default:    1,
  parseHTML:  (el: HTMLElement) => Number(el.getAttribute(name) || 1) || 1,
  renderHTML: (attrs: Record<string, unknown>) => (attrs[name] && attrs[name] !== 1 ? { [name]: attrs[name] } : {}),
});

const cellAttributes = () => ({
  colspan:  span('colspan'),
  rowspan:  span('rowspan'),
  // prosemirror-tables carries a width through its edits; a note keeps none, so it is never written.
  colwidth: { default: null, rendered: false },
});

export const TableCell = Node.create({
  name:      'tableCell',
  content:   'block+',
  isolating: true,
  addAttributes: cellAttributes,
  parseHTML() {
    return [{ tag: 'td' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['td', mergeAttributes(HTMLAttributes), 0];
  },
});

export const TableHeader = Node.create({
  name:      'tableHeader',
  content:   'block+',
  isolating: true,
  addAttributes: cellAttributes,
  parseHTML() {
    return [{ tag: 'th' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['th', mergeAttributes(HTMLAttributes), 0];
  },
});

export const TableRow = Node.create({
  name:    'tableRow',
  content: '(tableCell | tableHeader)*',
  parseHTML() {
    return [{ tag: 'tr' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['tr', mergeAttributes(HTMLAttributes), 0];
  },
});

function createTable(schema: Schema, rows: number, cols: number, withHeaderRow: boolean) {
  const { table, tableRow, tableCell, tableHeader } = schema.nodes;
  const made = [];

  for (let r = 0; r < rows; r++) {
    const cells = [];

    for (let c = 0; c < cols; c++) {
      const cell = (r === 0 && withHeaderRow ? tableHeader : tableCell).createAndFill();

      if (cell) {
        cells.push(cell);
      }
    }
    made.push(tableRow.createChecked(null, cells));
  }

  return table.createChecked(null, made);
}

/** Backspace or Delete with every cell selected takes the table, rather than leaving it empty. */
function deleteWhenAllCellsSelected({ editor }: { editor: Editor }): boolean {
  const { selection } = editor.state;

  if (!(selection instanceof CellSelection)) {
    return false;
  }
  const table = findParentNodeClosestToPos(selection.ranges[0].$from, (node) => node.type.name === 'table');
  let cells = 0;

  table?.node.descendants((node) => {
    if (node.type.name === 'table') {
      return false;
    }
    if (node.type.name === 'tableCell' || node.type.name === 'tableHeader') {
      cells++;
    }
  });
  if (cells !== selection.ranges.length) {
    return false;
  }

  return editor.commands.deleteTable();
}

export const Table = Node.create({
  name:      'table',
  group:     'block',
  content:   'tableRow+',
  isolating: true,
  // Above SingleIndent, which takes Tab everywhere: in a table Tab moves between cells.
  priority:  150,

  parseHTML() {
    return [{ tag: 'table' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['table', mergeAttributes(HTMLAttributes), ['tbody', 0]];
  },

  // Every node extension's schema is extended by this, so the four nodes say their parts here.
  extendNodeSchema(extension) {
    const role = TABLE_ROLES[extension.name];

    return role ? { tableRole: role } : {};
  },

  addCommands() {
    return {
      insertTable: ({ rows = 3, cols = 3, withHeaderRow = true } = {}) => ({ tr, dispatch, editor }) => {
        if (dispatch) {
          const at = tr.selection.from + 1;

          tr.replaceSelectionWith(createTable(editor.schema, rows, cols, withHeaderRow)).scrollIntoView();
          tr.setSelection(TextSelection.near(tr.doc.resolve(at)));
        }

        return true;
      },
      addRowBefore:     () => ({ state, dispatch }) => addRowBefore(state, dispatch),
      addRowAfter:      () => ({ state, dispatch }) => addRowAfter(state, dispatch),
      addColumnBefore:  () => ({ state, dispatch }) => addColumnBefore(state, dispatch),
      addColumnAfter:   () => ({ state, dispatch }) => addColumnAfter(state, dispatch),
      deleteRow:        () => ({ state, dispatch }) => deleteRow(state, dispatch),
      deleteColumn:     () => ({ state, dispatch }) => deleteColumn(state, dispatch),
      deleteTable:      () => ({ state, dispatch }) => deleteTable(state, dispatch),
      toggleHeaderRow:  () => ({ state, dispatch }) => toggleHeaderRow(state, dispatch),
      goToNextCell:     () => ({ state, dispatch }) => goToNextCell(1)(state, dispatch),
      goToPreviousCell: () => ({ state, dispatch }) => goToNextCell(-1)(state, dispatch),
    };
  },

  addKeyboardShortcuts() {
    return {
      // From the last cell, Tab makes the next row and goes into it, the way a spreadsheet does.
      Tab: () => {
        if (!isInTable(this.editor.state)) {
          return false;
        }

        return this.editor.commands.goToNextCell() || this.editor.chain().addRowAfter().goToNextCell().run();
      },
      'Shift-Tab': () => isInTable(this.editor.state) && this.editor.commands.goToPreviousCell(),
      Backspace:   deleteWhenAllCellsSelected,
      'Mod-Backspace': deleteWhenAllCellsSelected,
      Delete:      deleteWhenAllCellsSelected,
      'Mod-Delete': deleteWhenAllCellsSelected,
    };
  },

  addProseMirrorPlugins() {
    return [tableEditing({ allowTableNodeSelection: false })];
  },
});

/** The four, for an editor's extension list. */
export const TableExtensions = [Table, TableRow, TableHeader, TableCell];
