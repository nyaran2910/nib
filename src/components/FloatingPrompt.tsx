import { onMount } from "solid-js";
import { Portal } from "solid-js/web";
import { isComposingKey } from "../utils/listCursor";

/**
 * A one-line question floating in the middle of the screen, like a Neovim floating window: a name
 * for a new note or folder, or a new name. Enter answers, Esc or a click outside lets it go.
 */
export function FloatingPrompt(props: {
  title: string;
  value: string;
  placeholder?: string;
  /** Selects the text, e.g. the old name, so typing replaces it */
  select?: boolean;
  onInput: (value: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  let inputRef: HTMLInputElement | undefined;

  onMount(() => {
    queueMicrotask(() => {
      inputRef?.focus();
      if (props.select) inputRef?.select();
    });
  });

  return (
    <Portal>
      <div
        class="nib-float-prompt-layer"
        onPointerDown={(e) => {
          if (e.target !== e.currentTarget) return;
          e.preventDefault();
          props.onCancel();
        }}
      >
        <div class="nib-float-prompt" role="dialog" aria-label={props.title}>
          <span class="nib-float-prompt-title">{props.title}</span>
          <input
            ref={inputRef}
            class="nib-float-prompt-input"
            type="text"
            autocorrect="off"
            autocapitalize="off"
            spellcheck={false}
            enterkeyhint="done"
            placeholder={props.placeholder}
            value={props.value}
            onInput={(e) => props.onInput(e.currentTarget.value)}
            onBlur={() => props.onSubmit()}
            onKeyDown={(e) => {
              if (isComposingKey(e)) return;
              e.stopPropagation();
              if (e.key === "Enter") {
                e.preventDefault();
                props.onSubmit();
              } else if (e.key === "Escape") {
                e.preventDefault();
                props.onCancel();
              }
            }}
          />
        </div>
      </div>
    </Portal>
  );
}
