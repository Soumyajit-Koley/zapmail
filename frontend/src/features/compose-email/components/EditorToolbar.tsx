import { useEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  ChevronsUpDown,
  IndentDecrease,
  IndentIncrease,
  Italic,
  List,
  ListOrdered,
  Quote,
  Redo2,
  RemoveFormatting,
  Strikethrough,
  Underline,
  Undo2,
} from 'lucide-react';
import { cn } from '@/utils/cn';
import { EditorButton } from './EditorButton';

export interface EditorToolbarProps {
  editor: Editor | null;
  disabled?: boolean;
}

type TextStyleLevel = 'paragraph' | 1 | 2 | 3;

const TEXT_STYLE_OPTIONS: readonly { label: string; value: TextStyleLevel }[] = [
  { label: 'Normal text', value: 'paragraph' },
  { label: 'Heading 1', value: 1 },
  { label: 'Heading 2', value: 2 },
  { label: 'Heading 3', value: 3 },
] as const;

export function EditorToolbar({
  editor,
  disabled = false,
}: EditorToolbarProps) {
  const [styleMenuOpen, setStyleMenuOpen] = useState(false);
  const styleMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!styleMenuOpen) return;

    const handlePointerDown = (event: MouseEvent) => {
      if (
        styleMenuRef.current &&
        !styleMenuRef.current.contains(event.target as Node)
      ) {
        setStyleMenuOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setStyleMenuOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [styleMenuOpen]);

  const isDisabled = disabled || !editor;

  const canUndo = Boolean(editor?.can().chain().focus().undo().run());
  const canRedo = Boolean(editor?.can().chain().focus().redo().run());

  const handleTextStyleSelect = (value: TextStyleLevel) => {
    if (!editor) return;
    if (value === 'paragraph') {
      editor.chain().focus().setParagraph().run();
    } else {
      editor.chain().focus().toggleHeading({ level: value }).run();
    }
    setStyleMenuOpen(false);
  };

  const handleCycleAlignment = () => {
    if (!editor) return;
    if (editor.isActive({ textAlign: 'left' }) || (!editor.isActive({ textAlign: 'center' }) && !editor.isActive({ textAlign: 'right' }))) {
      editor.chain().focus().setTextAlign('center').run();
    } else if (editor.isActive({ textAlign: 'center' })) {
      editor.chain().focus().setTextAlign('right').run();
    } else {
      editor.chain().focus().setTextAlign('left').run();
    }
  };

  const handleIndent = () => {
    if (!editor) return;
    if (editor.isActive('listItem')) {
      editor.chain().focus().sinkListItem('listItem').run();
    } else {
      editor.chain().focus().indent().run();
    }
  };

  const handleOutdent = () => {
    if (!editor) return;
    if (editor.isActive('listItem')) {
      editor.chain().focus().liftListItem('listItem').run();
    } else {
      editor.chain().focus().outdent().run();
    }
  };

  const activeAlignmentIcon = editor?.isActive({ textAlign: 'center' }) ? (
    <AlignCenter size={15} strokeWidth={1.7} aria-hidden="true" />
  ) : editor?.isActive({ textAlign: 'right' }) ? (
    <AlignRight size={15} strokeWidth={1.7} aria-hidden="true" />
  ) : (
    <AlignLeft size={15} strokeWidth={1.7} aria-hidden="true" />
  );

  return (
    <div
      role="toolbar"
      aria-label="Email formatting toolbar"
      className="inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-full border border-[var(--zm-border-subtle)]/80 bg-[var(--zm-bg-page)] px-3 py-1.5"
    >
      {/* Group 1: Undo / Redo */}
      <EditorButton
        label="Undo"
        disabled={isDisabled || !canUndo}
        onClick={() => editor?.chain().focus().undo().run()}
      >
        <Undo2 size={15} strokeWidth={1.7} aria-hidden="true" />
      </EditorButton>

      <EditorButton
        label="Redo"
        disabled={isDisabled || !canRedo}
        onClick={() => editor?.chain().focus().redo().run()}
      >
        <Redo2 size={15} strokeWidth={1.7} aria-hidden="true" />
      </EditorButton>

      <span
        aria-hidden="true"
        className="mx-1.5 h-4 w-px bg-[var(--zm-border-subtle)]"
      />

      {/* Group 2: Text Style Selector */}
      <div ref={styleMenuRef} className="relative">
        <button
          type="button"
          disabled={isDisabled}
          title="Text style"
          aria-label="Text style"
          aria-expanded={styleMenuOpen}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setStyleMenuOpen((prev) => !prev)}
          className={cn(
            'inline-flex h-7 items-center gap-0.5 rounded-[var(--zm-radius-sm)] px-2 text-[var(--zm-text-secondary)] transition-colors duration-150',
            editor?.isActive('heading')
              ? 'bg-[var(--zm-bg-brand-soft)] text-[var(--zm-color-primary)]'
              : 'hover:bg-[var(--zm-bg-surface-subtle)] hover:text-[var(--zm-text-primary)]',
            'disabled:cursor-not-allowed disabled:opacity-40'
          )}
        >
          <span className="text-[13px] font-medium tracking-tight">Tt</span>
          <ChevronsUpDown size={12} strokeWidth={1.7} aria-hidden="true" />
        </button>

        {styleMenuOpen ? (
          <div
            role="menu"
            className="absolute left-0 top-[calc(100%+6px)] z-[var(--zm-z-popover)] w-40 rounded-[var(--zm-radius-md)] border border-[var(--zm-border-input)] bg-[var(--zm-bg-page)] p-1 shadow-[var(--zm-shadow-popover)]"
          >
            {TEXT_STYLE_OPTIONS.map((option) => {
              const active =
                option.value === 'paragraph'
                  ? Boolean(editor?.isActive('paragraph'))
                  : Boolean(editor?.isActive('heading', { level: option.value }));

              return (
                <button
                  key={String(option.value)}
                  type="button"
                  role="menuitem"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => handleTextStyleSelect(option.value)}
                  className={cn(
                    'flex w-full items-center rounded-[var(--zm-radius-sm)] px-2.5 py-1.5 text-left text-[12.5px] transition-colors',
                    active
                      ? 'bg-[var(--zm-bg-brand-soft)] font-medium text-[var(--zm-color-primary)]'
                      : 'text-[var(--zm-text-secondary)] hover:bg-[var(--zm-bg-surface-subtle)] hover:text-[var(--zm-text-primary)]'
                  )}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        ) : null}
      </div>

      <span
        aria-hidden="true"
        className="mx-1.5 h-4 w-px bg-[var(--zm-border-subtle)]"
      />

      {/* Group 3: Bold, Italic, Underline */}
      <EditorButton
        label="Bold"
        isActive={Boolean(editor?.isActive('bold'))}
        disabled={isDisabled}
        onClick={() => editor?.chain().focus().toggleBold().run()}
      >
        <Bold size={15} strokeWidth={1.85} aria-hidden="true" />
      </EditorButton>

      <EditorButton
        label="Italic"
        isActive={Boolean(editor?.isActive('italic'))}
        disabled={isDisabled}
        onClick={() => editor?.chain().focus().toggleItalic().run()}
      >
        <Italic size={15} strokeWidth={1.7} aria-hidden="true" />
      </EditorButton>

      <EditorButton
        label="Underline"
        isActive={Boolean(editor?.isActive('underline'))}
        disabled={isDisabled}
        onClick={() => editor?.chain().focus().toggleUnderline().run()}
      >
        <Underline size={15} strokeWidth={1.7} aria-hidden="true" />
      </EditorButton>

      <span
        aria-hidden="true"
        className="mx-1.5 h-4 w-px bg-[var(--zm-border-subtle)]"
      />

      {/* Group 4: Text Alignment */}
      <EditorButton
        label="Text alignment (Left / Center / Right)"
        isActive={Boolean(
          editor?.isActive({ textAlign: 'center' }) ||
            editor?.isActive({ textAlign: 'right' })
        )}
        disabled={isDisabled}
        onClick={handleCycleAlignment}
      >
        {activeAlignmentIcon}
      </EditorButton>

      <EditorButton
        label="Reset alignment to left"
        disabled={isDisabled}
        onClick={() => editor?.chain().focus().setTextAlign('left').run()}
      >
        <ChevronsUpDown size={14} strokeWidth={1.7} aria-hidden="true" />
      </EditorButton>

      <span
        aria-hidden="true"
        className="mx-1.5 h-4 w-px bg-[var(--zm-border-subtle)]"
      />

      {/* Group 5: Numbered List, Bulleted List, Indent, Outdent, Blockquote, Clear Formatting */}
      <EditorButton
        label="Numbered list"
        isActive={Boolean(editor?.isActive('orderedList'))}
        disabled={isDisabled}
        onClick={() => editor?.chain().focus().toggleOrderedList().run()}
      >
        <ListOrdered size={15} strokeWidth={1.7} aria-hidden="true" />
      </EditorButton>

      <EditorButton
        label="Bulleted list"
        isActive={Boolean(editor?.isActive('bulletList'))}
        disabled={isDisabled}
        onClick={() => editor?.chain().focus().toggleBulletList().run()}
      >
        <List size={15} strokeWidth={1.7} aria-hidden="true" />
      </EditorButton>

      <EditorButton
        label="Indent"
        disabled={isDisabled}
        onClick={handleIndent}
      >
        <IndentIncrease size={15} strokeWidth={1.7} aria-hidden="true" />
      </EditorButton>

      <EditorButton
        label="Outdent"
        disabled={isDisabled}
        onClick={handleOutdent}
      >
        <IndentDecrease size={15} strokeWidth={1.7} aria-hidden="true" />
      </EditorButton>

      <EditorButton
        label="Blockquote"
        isActive={Boolean(editor?.isActive('blockquote'))}
        disabled={isDisabled}
        onClick={() => editor?.chain().focus().toggleBlockquote().run()}
      >
        <Quote size={15} strokeWidth={1.7} aria-hidden="true" />
      </EditorButton>

      <EditorButton
        label="Clear formatting"
        disabled={isDisabled}
        onClick={() =>
          editor?.chain().focus().clearNodes().unsetAllMarks().run()
        }
      >
        <RemoveFormatting size={15} strokeWidth={1.7} aria-hidden="true" />
      </EditorButton>

      <span
        aria-hidden="true"
        className="mx-1.5 h-4 w-px bg-[var(--zm-border-subtle)]"
      />

      {/* Group 6: Strikethrough */}
      <EditorButton
        label="Strikethrough"
        isActive={Boolean(editor?.isActive('strike'))}
        disabled={isDisabled}
        onClick={() => editor?.chain().focus().toggleStrike().run()}
      >
        <Strikethrough size={15} strokeWidth={1.7} aria-hidden="true" />
      </EditorButton>
    </div>
  );
}
