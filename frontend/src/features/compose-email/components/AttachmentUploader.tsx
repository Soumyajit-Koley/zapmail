import {
  forwardRef,
  useImperativeHandle,
  useRef,
  type ChangeEvent,
} from 'react';

export interface AttachmentUploaderHandle {
  openPicker: () => void;
}

export interface AttachmentUploaderProps {
  onFilesSelected: (files: File[]) => void;
  disabled?: boolean;
}

export const AttachmentUploader = forwardRef<
  AttachmentUploaderHandle,
  AttachmentUploaderProps
>(function AttachmentUploader({ onFilesSelected, disabled = false }, ref) {
  const inputRef = useRef<HTMLInputElement>(null);

  useImperativeHandle(ref, () => ({
    openPicker() {
      if (!disabled) {
        inputRef.current?.click();
      }
    },
  }));

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    const fileList = event.target.files;
    if (fileList && fileList.length > 0) {
      onFilesSelected(Array.from(fileList));
    }
    // Reset so selecting the same file again after removal still fires change
    event.target.value = '';
  };

  return (
    <input
      ref={inputRef}
      type="file"
      multiple
      onChange={handleChange}
      disabled={disabled}
      tabIndex={-1}
      aria-hidden="true"
      className="sr-only"
    />
  );
});
