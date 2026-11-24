import { useEffect, useState } from 'react';
import { EditorContent, Extension, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import TextAlign from '@tiptap/extension-text-align';
import Underline from '@tiptap/extension-underline';
import { sanitizeHtml } from '@/utils/sanitizeHtml';
import { cn } from '@/utils/cn';
import { EditorToolbar } from './EditorToolbar';

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    paragraphIndent: {
      indent: () => ReturnType;
      outdent: () => ReturnType;
    };
  }
}

const INDENT_STEP_PX = 24;
const MAX_INDENT_PX = 144;

const ParagraphIndentExtension = Extension.create({
  name: 'paragraphIndent',

  addGlobalAttributes() {
    return [
      {
        types: ['paragraph', 'heading'],
        attributes: {
          indent: {
            default: 0,
            parseHTML: (element: HTMLElement) => {
              const raw = element.style.marginLeft;
              if (!raw) return 0;
              const parsed = Number.parseInt(raw, 10);
              return Number.isNaN(parsed) ? 0 : parsed;
            },
            renderHTML: (attributes: Record<string, unknown>) => {
              const indent =
                typeof attributes.indent === 'number' ? attributes.indent : 0;
              if (indent <= 0) return {};
              return { style: `margin-left: ${indent}px` };
            },
          },
        },
      },
    ];
  },

  addCommands() {
    return {
      indent:
        () =>
        ({ tr, state, dispatch }) => {
          const { from, to } = state.selection;
          let updated = false;

          state.doc.nodesBetween(from, to, (node, pos) => {
            if (node.type.name === 'paragraph' || node.type.name === 'heading') {
              const current =
                typeof node.attrs.indent === 'number' ? node.attrs.indent : 0;
              const next = Math.min(current + INDENT_STEP_PX, MAX_INDENT_PX);
              if (next !== current) {
                tr.setNodeMarkup(pos, undefined, {
                  ...node.attrs,
                  indent: next,
                });
                updated = true;
              }
            }
          });

          if (updated && dispatch) {
            dispatch(tr);
          }
          return updated;
        },

      outdent:
        () =>
        ({ tr, state, dispatch }) => {
          const { from, to } = state.selection;
          let updated = false;

          state.doc.nodesBetween(from, to, (node, pos) => {
            if (node.type.name === 'paragraph' || node.type.name === 'heading') {
              const current =
                typeof node.attrs.indent === 'number' ? node.attrs.indent : 0;
              const next = Math.max(current - INDENT_STEP_PX, 0);
              if (next !== current) {
                tr.setNodeMarkup(pos, undefined, {
                  ...node.attrs,
                  indent: next,
                });
                updated = true;
              }
            }
          });

          if (updated && dispatch) {
            dispatch(tr);
          }
          return updated;
        },
    };
  },
});

export interface RichTextEditorProps {
  error?: string;
  disabled?: boolean;
  onChange: (payload: {
    html: string;
    json: Record<string, unknown>;
    isEmpty: boolean;
  }) => void;
}

export function RichTextEditor({
  error,
  disabled = false,
  onChange,
}: RichTextEditorProps) {
  const [, setToolbarTick] = useState(0);
  const [isEmpty, setIsEmpty] = useState(true);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: {
          levels: [1, 2, 3],
        },
      }),
      Underline,
      TextAlign.configure({
        types: ['heading', 'paragraph'],
      }),
      ParagraphIndentExtension,
    ],
    editable: !disabled,
    onUpdate({ editor: currentEditor }) {
      const empty = currentEditor.isEmpty;
      setIsEmpty(empty);
      onChange({
        html: sanitizeHtml(currentEditor.getHTML()),
        json: currentEditor.getJSON() as Record<string, unknown>,
        isEmpty: empty,
      });
    },
    onTransaction() {
      setToolbarTick((prev) => prev + 1);
    },
  });

  useEffect(() => {
    if (editor) {
      editor.setEditable(!disabled);
    }
  }, [editor, disabled]);

  const handleContainerClick = () => {
    if (!disabled && editor && !editor.isFocused) {
      editor.chain().focus().run();
    }
  };

  return (
    <div>
      <div
        onClick={handleContainerClick}
        className={cn(
          'zm-tiptap-editor flex min-h-[430px] cursor-text flex-col rounded-[var(--zm-radius-lg)] bg-[var(--zm-bg-editor)] p-4 sm:p-5',
          Boolean(error) && 'ring-1 ring-[var(--zm-color-danger)]'
        )}
      >
        
        

        {/* White pill-shaped formatting toolbar */}
        <div
          onClick={(event) => event.stopPropagation()}
          className="mb-4 w-[calc(100%-2rem)] cursor-default"
        >
          <EditorToolbar editor={editor} disabled={disabled} />
        </div>


        {isEmpty ? (
            <div className="mb-3 min-h-[20px]">
            <span className="pointer-events-none select-none text-[13.5px] text-[var(--zm-text-muted)]">
              Type Your Reply...
            </span>
            </div>
          ) : null}

        {/* Generous TipTap rich-text writing surface */}
        <div className="flex-1">
          <EditorContent editor={editor} />
        </div>
      </div>

      {error ? (
        <p
          role="alert"
          className="mt-1.5 text-[12px] text-[var(--zm-color-danger)]"
        >
          {error}
        </p>
      ) : null}
    </div>
  );
}
